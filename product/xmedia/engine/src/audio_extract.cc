// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "audio_extract.h"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/avutil.h>
#include <libavutil/channel_layout.h>
#include <libavutil/dict.h>
#include <libavutil/mathematics.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
}

#include "base/logging.h"

namespace xmedia_bridge {

namespace {

std::string AvErrStr(int err) {
  char buf[AV_ERROR_MAX_STRING_SIZE] = {0};
  av_strerror(err, buf, sizeof(buf));
  return std::string(buf);
}

bool StartsWithIcase(const std::string& s, const char* prefix) {
  const size_t n = std::strlen(prefix);
  if (s.size() < n) return false;
  for (size_t i = 0; i < n; ++i) {
    char a = s[i];
    char b = prefix[i];
    if (a >= 'A' && a <= 'Z') a = static_cast<char>(a - 'A' + 'a');
    if (b >= 'A' && b <= 'Z') b = static_cast<char>(b - 'A' + 'a');
    if (a != b) return false;
  }
  return true;
}

bool IsRtspUrl(const std::string& url) {
  return StartsWithIcase(url, "rtsp://") || StartsWithIcase(url, "rtsps://");
}

bool IsNetworkUrl(const std::string& url) {
  const size_t pos = url.find("://");
  return pos != std::string::npos && pos > 0;
}

void PutLe16(uint8_t* dst, uint16_t v) {
  dst[0] = static_cast<uint8_t>(v & 0xFF);
  dst[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
}

void PutLe32(uint8_t* dst, uint32_t v) {
  dst[0] = static_cast<uint8_t>(v & 0xFF);
  dst[1] = static_cast<uint8_t>((v >> 8) & 0xFF);
  dst[2] = static_cast<uint8_t>((v >> 16) & 0xFF);
  dst[3] = static_cast<uint8_t>((v >> 24) & 0xFF);
}

void BuildWavHeader(uint8_t hdr[44], int sample_rate, int channels, uint32_t data_bytes) {
  const uint16_t ch = static_cast<uint16_t>(channels);
  const uint16_t bits_per_sample = 16;
  const uint16_t block_align = static_cast<uint16_t>(ch * (bits_per_sample / 8));
  const uint32_t byte_rate = static_cast<uint32_t>(sample_rate) * block_align;
  const uint32_t riff_size = (data_bytes <= 0xFFFFFFFFu - 36u) ? (36u + data_bytes) : 0xFFFFFFFFu;

  std::memcpy(hdr + 0, "RIFF", 4);
  PutLe32(hdr + 4, riff_size);
  std::memcpy(hdr + 8, "WAVE", 4);
  std::memcpy(hdr + 12, "fmt ", 4);
  PutLe32(hdr + 16, 16u);  // PCM fmt chunk size
  PutLe16(hdr + 20, 1u);   // AudioFormat = PCM
  PutLe16(hdr + 22, ch);
  PutLe32(hdr + 24, static_cast<uint32_t>(sample_rate));
  PutLe32(hdr + 28, byte_rate);
  PutLe16(hdr + 32, block_align);
  PutLe16(hdr + 34, bits_per_sample);
  std::memcpy(hdr + 36, "data", 4);
  PutLe32(hdr + 40, data_bytes);
}

int ConnectUnixSocket(const std::string& sock_path, std::string* err) {
  struct sockaddr_un addr;
  std::memset(&addr, 0, sizeof(addr));
  if (sock_path.empty() || sock_path.size() >= sizeof(addr.sun_path)) {
    if (err) *err = "invalid Unix domain socket path length: " + sock_path;
    return -1;
  }
  const int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) {
    if (err) *err = std::string("socket(AF_UNIX) failed: ") + std::strerror(errno);
    return -1;
  }
  addr.sun_family = AF_UNIX;
  std::memcpy(addr.sun_path, sock_path.c_str(), sock_path.size() + 1);
  if (::connect(fd, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
    if (err) *err = std::string("connect(") + sock_path + ") failed: " + std::strerror(errno);
    ::close(fd);
    return -1;
  }
  return fd;
}

// Writes |len| bytes to socket |fd|. Returns:
//   1  on success,
//   0  on clean peer disconnect (EPIPE/ECONNRESET) or cancellation,
//  -1  on I/O error (populating |err|).
int WriteAllSocket(int fd, const uint8_t* data, size_t len,
                   const std::atomic<bool>& cancel, std::string* err) {
  size_t offset = 0;
  while (offset < len) {
    if (cancel.load(std::memory_order_relaxed)) return 0;
    const ssize_t n = ::write(fd, data + offset, len - offset);
    if (n > 0) {
      offset += static_cast<size_t>(n);
      continue;
    }
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
      continue;
    }
    if (n == 0 || errno == EPIPE || errno == ECONNRESET) {
      return 0;
    }
    if (err) *err = std::string("PCM socket write failed: ") + std::strerror(errno);
    return -1;
  }
  return 1;
}

}  // namespace

AudioExtractRunner::AudioExtractRunner(
    AudioExtractConfig cfg,
    std::function<void(int)> on_progress,
    std::function<void(bool ok, std::string error)> on_done,
    std::function<void(std::string diag)> on_diag)
    : cfg_(std::move(cfg)),
      on_progress_(std::move(on_progress)),
      on_done_(std::move(on_done)),
      on_diag_(std::move(on_diag)) {
  cfg_.sample_rate = std::clamp(cfg_.sample_rate > 0 ? cfg_.sample_rate : 16000, 8000, 48000);
  cfg_.channels = std::clamp(cfg_.channels > 0 ? cfg_.channels : 1, 1, 2);
}

AudioExtractRunner::~AudioExtractRunner() {
  Cancel();
  if (worker_thread_.joinable()) worker_thread_.join();
}

int AudioExtractRunner::InterruptCallback(void* opaque) {
  auto* self = static_cast<AudioExtractRunner*>(opaque);
  return (self && self->cancel_.load(std::memory_order_relaxed)) ? 1 : 0;
}

bool AudioExtractRunner::Start() {
  if (started_.exchange(true)) return false;
  if (cfg_.input.empty() || cfg_.output.empty()) {
    if (on_done_) on_done_(false, "audio extract requires input and output");
    return false;
  }
  worker_thread_ = std::thread(&AudioExtractRunner::WorkerLoop, this);
  return true;
}

void AudioExtractRunner::Cancel() {
  cancel_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void AudioExtractRunner::Pause() {
  paused_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void AudioExtractRunner::Resume() {
  paused_.store(false, std::memory_order_relaxed);
  cv_.notify_all();
}

void AudioExtractRunner::SleepInterruptibleMs(int ms) {
  std::unique_lock<std::mutex> lk(cv_mu_);
  cv_.wait_for(lk, std::chrono::milliseconds(ms), [this]() {
    return cancel_.load(std::memory_order_relaxed);
  });
}

void AudioExtractRunner::WorkerLoop() {
  auto fail_and_exit = [this](const std::string& err) {
    LOG(ERROR) << "[audio-extract] " << err;
    if (on_diag_) on_diag_(err);
    if (on_done_) on_done_(false, err);
  };

  // 1. Open destination sink first (Unix socket for live PCM or WAV file for offline).
  int sock_fd = -1;
  std::FILE* wav_fp = nullptr;
  if (cfg_.pcm_stream) {
    std::string sock_err;
    sock_fd = ConnectUnixSocket(cfg_.output, &sock_err);
    if (sock_fd < 0) {
      fail_and_exit(sock_err);
      return;
    }
  } else {
    wav_fp = std::fopen(cfg_.output.c_str(), "wb");
    if (!wav_fp) {
      fail_and_exit("fopen(" + cfg_.output + ") failed: " + std::strerror(errno));
      return;
    }
    uint8_t hdr[44];
    BuildWavHeader(hdr, cfg_.sample_rate, cfg_.channels, 0);
    if (std::fwrite(hdr, 1, sizeof(hdr), wav_fp) != sizeof(hdr)) {
      std::fclose(wav_fp);
      std::remove(cfg_.output.c_str());
      fail_and_exit("failed to write initial WAV header: " + cfg_.output);
      return;
    }
  }

  auto close_sink = [&](bool ok, uint64_t data_bytes) {
    if (sock_fd >= 0) {
      ::close(sock_fd);
      sock_fd = -1;
    }
    if (wav_fp) {
      if (ok) {
        const uint32_t data_u32 =
            data_bytes > 0xFFFFFFFFull ? 0xFFFFFFFFu : static_cast<uint32_t>(data_bytes);
        uint8_t hdr[44];
        BuildWavHeader(hdr, cfg_.sample_rate, cfg_.channels, data_u32);
        std::fseek(wav_fp, 0, SEEK_SET);
        std::fwrite(hdr, 1, sizeof(hdr), wav_fp);
        std::fflush(wav_fp);
      }
      std::fclose(wav_fp);
      wav_fp = nullptr;
      if (!ok) {
        std::remove(cfg_.output.c_str());
      }
    }
  };

  // 2. Open input container & audio decoder.
  AVFormatContext* in_fmt = avformat_alloc_context();
  if (!in_fmt) {
    close_sink(false, 0);
    fail_and_exit("avformat_alloc_context failed");
    return;
  }
  in_fmt->interrupt_callback.callback = &AudioExtractRunner::InterruptCallback;
  in_fmt->interrupt_callback.opaque = this;

  AVDictionary* opts = nullptr;
  if (IsRtspUrl(cfg_.input)) {
    av_dict_set(&opts, "rtsp_transport", "tcp", 0);
  }
  if (IsNetworkUrl(cfg_.input)) {
    av_dict_set(&opts, "rw_timeout", cfg_.pcm_stream ? "5000000" : "10000000", 0);
    if (cfg_.pcm_stream) {
      av_dict_set(&opts, "fflags", "nobuffer", 0);
      av_dict_set(&opts, "analyzeduration", "1500000", 0);
      av_dict_set(&opts, "probesize", "1048576", 0);
    }
  }

  const int open_ret = avformat_open_input(&in_fmt, cfg_.input.c_str(), nullptr, &opts);
  av_dict_free(&opts);
  if (open_ret < 0) {
    avformat_free_context(in_fmt);
    close_sink(false, 0);
    if (cancel_.load(std::memory_order_relaxed)) {
      if (on_done_) on_done_(true, "");
      return;
    }
    fail_and_exit("avformat_open_input failed (" + cfg_.input + "): " + AvErrStr(open_ret));
    return;
  }

  const int info_ret = avformat_find_stream_info(in_fmt, nullptr);
  if (info_ret < 0) {
    avformat_close_input(&in_fmt);
    close_sink(false, 0);
    fail_and_exit("avformat_find_stream_info failed: " + AvErrStr(info_ret));
    return;
  }

  const int a_idx = av_find_best_stream(in_fmt, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
  if (a_idx < 0) {
    avformat_close_input(&in_fmt);
    close_sink(false, 0);
    fail_and_exit("no audio stream found in input: " + cfg_.input);
    return;
  }

  AVStream* ast = in_fmt->streams[a_idx];
  const AVCodec* adec = avcodec_find_decoder(ast->codecpar->codec_id);
  AVCodecContext* actx = adec ? avcodec_alloc_context3(adec) : nullptr;
  if (!actx || avcodec_parameters_to_context(actx, ast->codecpar) < 0 ||
      avcodec_open2(actx, adec, nullptr) < 0) {
    if (actx) avcodec_free_context(&actx);
    avformat_close_input(&in_fmt);
    close_sink(false, 0);
    fail_and_exit("failed to open audio decoder for input: " + cfg_.input);
    return;
  }

  // 3. Configure libswresample -> S16 interleaved, target sample_rate & channels.
  AVChannelLayout out_layout;
  av_channel_layout_default(&out_layout, cfg_.channels);
  SwrContext* swr = nullptr;
  const int swr_alloc_ret = swr_alloc_set_opts2(
      &swr, &out_layout, AV_SAMPLE_FMT_S16, cfg_.sample_rate,
      &actx->ch_layout, actx->sample_fmt, actx->sample_rate, 0, nullptr);
  av_channel_layout_uninit(&out_layout);
  if (swr_alloc_ret < 0 || !swr || swr_init(swr) < 0) {
    if (swr) swr_free(&swr);
    avcodec_free_context(&actx);
    avformat_close_input(&in_fmt);
    close_sink(false, 0);
    fail_and_exit("failed to initialize libswresample for " + std::to_string(cfg_.sample_rate) +
                  "Hz " + std::to_string(cfg_.channels) + "ch s16le");
    return;
  }

  LOG(INFO) << "[audio-extract] " << (cfg_.pcm_stream ? "PCM-STREAM" : "WAV")
            << " " << cfg_.input << " -> " << cfg_.output
            << " (" << cfg_.sample_rate << "Hz, " << cfg_.channels << "ch, s16le)";
  if (on_progress_) on_progress_(cfg_.pcm_stream ? 50 : 5);

  AVPacket* pkt = av_packet_alloc();
  AVFrame* frame = av_frame_alloc();
  std::vector<uint8_t> pcm_buf;
  uint64_t total_data_bytes = 0;
  std::string write_err;
  bool peer_closed = false;
  int last_progress = cfg_.pcm_stream ? 50 : 5;

  const int bytes_per_sample = cfg_.channels * 2;  // S16 = 2 bytes/sample
  const int64_t total_duration_us =
      (in_fmt->duration != AV_NOPTS_VALUE && in_fmt->duration > 0) ? in_fmt->duration : 0;

  auto emit_pcm = [&](const uint8_t* data, size_t nbytes) -> bool {
    if (nbytes == 0) return true;
    if (cfg_.pcm_stream) {
      const int w = WriteAllSocket(sock_fd, data, nbytes, cancel_, &write_err);
      if (w == 0) {
        peer_closed = true;
        return false;
      }
      if (w < 0) return false;
      total_data_bytes += nbytes;
      return true;
    }
    if (std::fwrite(data, 1, nbytes, wav_fp) != nbytes) {
      write_err = "WAV write failed: " + std::string(std::strerror(errno));
      return false;
    }
    total_data_bytes += nbytes;
    return true;
  };

  auto convert_and_emit = [&](const uint8_t* const* in_data, int in_nb_samples) -> bool {
    const int64_t delay = swr_get_delay(swr, actx->sample_rate);
    const int max_out_samples = static_cast<int>(av_rescale_rnd(
        delay + in_nb_samples, cfg_.sample_rate, actx->sample_rate, AV_ROUND_UP));
    if (max_out_samples <= 0) return true;
    const size_t needed = static_cast<size_t>(max_out_samples) * static_cast<size_t>(bytes_per_sample);
    if (pcm_buf.size() < needed) pcm_buf.resize(needed);
    uint8_t* out_planes[1] = {pcm_buf.data()};
    const int converted = swr_convert(
        swr, out_planes, max_out_samples,
        const_cast<const uint8_t**>(in_data), in_nb_samples);
    if (converted < 0) {
      write_err = "swr_convert failed: " + AvErrStr(converted);
      return false;
    }
    if (converted == 0) return true;
    return emit_pcm(pcm_buf.data(),
                    static_cast<size_t>(converted) * static_cast<size_t>(bytes_per_sample));
  };

  // 4. Main decode -> resample -> emit loop.
  while (!cancel_.load(std::memory_order_relaxed) && !peer_closed && write_err.empty()) {
    if (paused_.load(std::memory_order_relaxed)) {
      SleepInterruptibleMs(50);
      continue;
    }
    const int rd = av_read_frame(in_fmt, pkt);
    if (rd < 0) {
      if (rd != AVERROR_EOF && !cancel_.load(std::memory_order_relaxed)) {
        write_err = "av_read_frame failed: " + AvErrStr(rd);
      }
      break;
    }
    if (pkt->stream_index != a_idx) {
      av_packet_unref(pkt);
      continue;
    }
    const int sret = avcodec_send_packet(actx, pkt);
    av_packet_unref(pkt);
    if (sret < 0 && sret != AVERROR(EAGAIN) && sret != AVERROR_EOF) {
      write_err = "avcodec_send_packet failed: " + AvErrStr(sret);
      break;
    }
    while (!cancel_.load(std::memory_order_relaxed) && !peer_closed && write_err.empty()) {
      const int rret = avcodec_receive_frame(actx, frame);
      if (rret == AVERROR(EAGAIN) || rret == AVERROR_EOF) break;
      if (rret < 0) {
        write_err = "avcodec_receive_frame failed: " + AvErrStr(rret);
        break;
      }
      const bool ok = convert_and_emit(
          const_cast<const uint8_t* const*>(frame->extended_data), frame->nb_samples);
      if (!cfg_.pcm_stream && total_duration_us > 0 && frame->pts != AV_NOPTS_VALUE) {
        const int64_t pts_us = av_rescale_q(frame->pts, ast->time_base, AVRational{1, 1000000});
        const int pct = std::clamp(static_cast<int>((pts_us * 95) / total_duration_us), 5, 95);
        if (pct > last_progress) {
          last_progress = pct;
          if (on_progress_) on_progress_(pct);
        }
      }
      av_frame_unref(frame);
      if (!ok) break;
    }
  }

  // 5. Flush decoder & resampler on clean EOF.
  if (write_err.empty() && !peer_closed && !cancel_.load(std::memory_order_relaxed)) {
    avcodec_send_packet(actx, nullptr);
    while (!cancel_.load(std::memory_order_relaxed) && !peer_closed && write_err.empty()) {
      const int rret = avcodec_receive_frame(actx, frame);
      if (rret == AVERROR(EAGAIN) || rret == AVERROR_EOF) break;
      if (rret < 0) break;
      const bool ok = convert_and_emit(
          const_cast<const uint8_t* const*>(frame->extended_data), frame->nb_samples);
      av_frame_unref(frame);
      if (!ok) break;
    }
    if (write_err.empty() && !peer_closed && !cancel_.load(std::memory_order_relaxed)) {
      convert_and_emit(nullptr, 0);
    }
  }

  const bool cancelled = cancel_.load(std::memory_order_relaxed);
  const bool success = write_err.empty() && (cfg_.pcm_stream ? (cancelled || peer_closed || total_data_bytes > 0) : !cancelled);

  av_packet_free(&pkt);
  av_frame_free(&frame);
  swr_free(&swr);
  avcodec_free_context(&actx);
  avformat_close_input(&in_fmt);
  close_sink(success, total_data_bytes);

  if (success && on_progress_) on_progress_(100);
  if (on_done_) {
    if (success) {
      on_done_(true, "");
    } else {
      on_done_(false, write_err.empty() ? (cancelled ? "cancelled" : "audio extract failed") : write_err);
    }
  }
}

}  // namespace xmedia_bridge

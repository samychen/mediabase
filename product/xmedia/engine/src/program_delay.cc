// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "program_delay.h"

#include <algorithm>
#include <cmath>
#include <memory>
#include <utility>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/avutil.h>
#include <libavutil/dict.h>
#include <libavutil/mathematics.h>
#include <libavutil/mem.h>
}

#include "base/logging.h"
#include "media/transcode/flv_rtmp_reassembler.h"

namespace xmedia_bridge {

namespace {

constexpr size_t kMaxBufferBytes = 256ULL * 1024ULL * 1024ULL;  // 256 MB cap
constexpr AVRational kMsTimeBase{1, 1000};

std::string AvErrStr(int err) {
  char buf[AV_ERROR_MAX_STRING_SIZE] = {0};
  av_strerror(err, buf, sizeof(buf));
  return std::string(buf);
}

bool IsRtmpUrl(const std::string& url) {
  const size_t scheme_end = url.find("://");
  if (scheme_end == std::string::npos) return false;
  return url.compare(0, 4, "rtmp") == 0;
}

// librtmp's RTMP_Write() only accepts whole FLV tags starting on a tag
// boundary. FFmpeg's default 32 KiB AVIO buffer splits FLV tags across writes,
// causing librtmp to return 0 which FFmpeg maps to AVERROR_EOF ("End of file").
// Wrapping the RTMP AVIO with FlvRtmpReassembler mirrors xmedia-kit's
// FFmpegEncodeMuxer and keeps long-running RTMP outputs rock-solid.
struct FlvRtmpWriter {
  AVIOContext* real_pb = nullptr;
  xmedia::media::FlvRtmpReassembler reassembler;
};

int WriteRawToUrl(AVIOContext* pb, const uint8_t* data, int size) {
  if (!pb || !pb->write_packet) return -1;
  const int ret = pb->write_packet(pb->opaque, data, size);
  if (ret < 0) pb->error = ret;
  return ret;
}

int WriteFlvTagsToRtmp(void* opaque, const uint8_t* buf, int buf_size) {
  auto* w = static_cast<FlvRtmpWriter*>(opaque);
  if (!w || !w->real_pb || buf_size <= 0) return -1;
  const int ready = w->reassembler.Feed(buf, static_cast<size_t>(buf_size));
  if (ready < 0) return -1;
  if (ready > 0) {
    int offset = 0;
    while (offset < ready) {
      const int written = WriteRawToUrl(
          w->real_pb, w->reassembler.buffer().data() + offset, ready - offset);
      if (written <= 0) {
        if (w->real_pb->error == 0) {
          w->real_pb->error = written < 0 ? written : AVERROR(EIO);
        }
        return written < 0 ? written : AVERROR(EIO);
      }
      offset += written;
    }
    w->reassembler.Consume(static_cast<size_t>(ready));
  }
  return w->real_pb->error ? w->real_pb->error : buf_size;
}

struct OutputHandle {
  AVFormatContext* fmt = nullptr;
  AVIOContext* outer_pb = nullptr;
  std::unique_ptr<FlvRtmpWriter> rtmp_writer;

  void Close(bool write_trailer) {
    if (!fmt) return;
    if (write_trailer && !rtmp_writer) {
      fmt->interrupt_callback.callback = nullptr;
    }
    if (write_trailer) {
      av_write_trailer(fmt);
    }
    if (outer_pb) {
      avio_flush(outer_pb);
      av_freep(&outer_pb->buffer);
      avio_context_free(&outer_pb);
      fmt->pb = nullptr;
    }
    if (rtmp_writer && rtmp_writer->real_pb) {
      avio_closep(&rtmp_writer->real_pb);
      fmt->pb = nullptr;
    } else if (!(fmt->oformat->flags & AVFMT_NOFILE) && fmt->pb) {
      avio_closep(&fmt->pb);
    }
    rtmp_writer.reset();
    avformat_free_context(fmt);
    fmt = nullptr;
  }
};

}  // namespace

ProgramDelayRunner::ProgramDelayRunner(
    std::string input,
    std::string output,
    std::string format,
    int delay_sec,
    bool include_audio,
    std::function<void(int)> on_progress,
    std::function<void(bool ok, std::string error)> on_done,
    std::function<void(std::string diag)> on_diag)
    : input_(std::move(input)),
      output_(std::move(output)),
      format_(format.empty() ? "flv" : std::move(format)),
      delay_sec_(std::max(1, std::min(3600, delay_sec))),
      include_audio_(include_audio),
      on_progress_(std::move(on_progress)),
      on_done_(std::move(on_done)),
      on_diag_(std::move(on_diag)) {}

ProgramDelayRunner::~ProgramDelayRunner() {
  Cancel();
  if (reader_thread_.joinable()) reader_thread_.join();
  if (writer_thread_.joinable()) writer_thread_.join();
  {
    std::lock_guard<std::mutex> lk(mu_);
    ClearQueueLocked();
    if (video_par_) {
      avcodec_parameters_free(&video_par_);
      video_par_ = nullptr;
    }
    if (audio_par_) {
      avcodec_parameters_free(&audio_par_);
      audio_par_ = nullptr;
    }
  }
}

int ProgramDelayRunner::InterruptCallback(void* opaque) {
  auto* self = static_cast<ProgramDelayRunner*>(opaque);
  return (self && self->cancel_.load(std::memory_order_relaxed)) ? 1 : 0;
}

bool ProgramDelayRunner::Start() {
  if (started_.exchange(true)) return false;
  reader_thread_ = std::thread(&ProgramDelayRunner::ReaderLoop, this);
  writer_thread_ = std::thread(&ProgramDelayRunner::WriterLoop, this);
  return true;
}

void ProgramDelayRunner::Cancel() {
  cancel_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void ProgramDelayRunner::Pause() {
  paused_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void ProgramDelayRunner::Resume() {
  paused_.store(false, std::memory_order_relaxed);
  cv_.notify_all();
}

void ProgramDelayRunner::SleepInterruptibleMs(int ms) {
  std::unique_lock<std::mutex> lk(mu_);
  cv_.wait_for(lk, std::chrono::milliseconds(ms), [this]() {
    return cancel_.load(std::memory_order_relaxed);
  });
}

void ProgramDelayRunner::ClearQueueLocked() {
  while (!queue_.empty()) {
    if (queue_.front().pkt) av_packet_free(&queue_.front().pkt);
    queue_.pop_front();
  }
  queued_bytes_ = 0;
}

void ProgramDelayRunner::ReaderLoop() {
  using Clock = std::chrono::steady_clock;

  bool has_ever_read = false;
  int64_t global_max_dts_ms = 0;
  int64_t last_stream_dts_ms[2] = {-1, -1};
  bool pace_anchored = false;
  Clock::time_point pace_wall_origin;
  int64_t pace_dts_origin_ms = 0;

  auto report_diag = [this](const std::string& msg) {
    if (on_diag_) on_diag_(msg);
  };

  while (!cancel_.load(std::memory_order_relaxed)) {
    AVFormatContext* in_fmt = avformat_alloc_context();
    if (!in_fmt) {
      SleepInterruptibleMs(500);
      continue;
    }
    in_fmt->interrupt_callback.callback = &ProgramDelayRunner::InterruptCallback;
    in_fmt->interrupt_callback.opaque = this;

    AVDictionary* opts = nullptr;
    av_dict_set(&opts, "rw_timeout", "5000000", 0);
    av_dict_set(&opts, "fflags", "nobuffer", 0);
    av_dict_set(&opts, "analyzeduration", "2000000", 0);
    av_dict_set(&opts, "probesize", "1048576", 0);
    if (IsRtmpUrl(input_)) {
      // librtmp defaults to VOD (start=0) and a 30s client buffer unless told
      // the stream is live.
      av_dict_set(&opts, "rtmp_live", "live", 0);
      av_dict_set(&opts, "rtmp_buffer", "1000", 0);
    }

    const int open_ret = avformat_open_input(&in_fmt, input_.c_str(), nullptr, &opts);
    av_dict_free(&opts);
    if (open_ret < 0) {
      avformat_free_context(in_fmt);
      if (cancel_.load(std::memory_order_relaxed)) break;
      const std::string err = AvErrStr(open_ret);
      LOG(WARNING) << "[program-delay] waiting for source " << input_ << ": " << err;
      report_diag("等待源流连接: " + err);
      SleepInterruptibleMs(500);
      continue;
    }

    const int info_ret = avformat_find_stream_info(in_fmt, nullptr);
    if (info_ret < 0) {
      avformat_close_input(&in_fmt);
      if (cancel_.load(std::memory_order_relaxed)) break;
      const std::string err = AvErrStr(info_ret);
      LOG(WARNING) << "[program-delay] find_stream_info failed for " << input_ << ": " << err;
      report_diag("解析源流信息失败: " + err);
      SleepInterruptibleMs(500);
      continue;
    }

    int in_video_idx = -1;
    int in_audio_idx = -1;
    for (unsigned i = 0; i < in_fmt->nb_streams; ++i) {
      const AVMediaType t = in_fmt->streams[i]->codecpar->codec_type;
      if (t == AVMEDIA_TYPE_VIDEO && in_video_idx < 0) {
        in_video_idx = static_cast<int>(i);
      } else if (include_audio_ && t == AVMEDIA_TYPE_AUDIO && in_audio_idx < 0) {
        in_audio_idx = static_cast<int>(i);
      }
    }
    if (in_video_idx < 0) {
      LOG(WARNING) << "[program-delay] source has no video stream yet: " << input_;
      report_diag("源流暂无视频轨，重试中…");
      avformat_close_input(&in_fmt);
      SleepInterruptibleMs(500);
      continue;
    }

    {
      std::lock_guard<std::mutex> lk(mu_);
      if (!has_codecpar_) {
        video_par_ = avcodec_parameters_alloc();
        avcodec_parameters_copy(video_par_, in_fmt->streams[in_video_idx]->codecpar);
        video_par_->codec_tag = 0;
        if (in_audio_idx >= 0) {
          audio_par_ = avcodec_parameters_alloc();
          avcodec_parameters_copy(audio_par_, in_fmt->streams[in_audio_idx]->codecpar);
          audio_par_->codec_tag = 0;
        }
        has_codecpar_ = true;
        cv_.notify_all();
      }
    }

    report_diag("");
    LOG(INFO) << "[program-delay] connected to source " << input_
              << " (video=" << in_video_idx << " audio=" << in_audio_idx
              << " delay=" << delay_sec_ << "s)";

    bool conn_has_first_dts = false;
    int64_t conn_first_raw_dts_ms = 0;
    const int64_t conn_out_base_ms = has_ever_read ? (global_max_dts_ms + 33) : 0;

    AVPacket* raw_pkt = av_packet_alloc();
    while (!cancel_.load(std::memory_order_relaxed)) {
      const int rd = av_read_frame(in_fmt, raw_pkt);
      if (rd < 0) {
        if (!cancel_.load(std::memory_order_relaxed)) {
          LOG(INFO) << "[program-delay] source stream ended/interrupted ("
                    << AvErrStr(rd) << "), reconnecting seamlessly while buffer drains";
        }
        break;
      }

      const bool is_video = (raw_pkt->stream_index == in_video_idx);
      const bool is_audio = (in_audio_idx >= 0 && raw_pkt->stream_index == in_audio_idx);
      if (!is_video && !is_audio) {
        av_packet_unref(raw_pkt);
        continue;
      }

      const int out_idx = is_video ? 0 : 1;
      const AVRational in_tb = in_fmt->streams[raw_pkt->stream_index]->time_base;
      const int64_t raw_dts = (raw_pkt->dts != AV_NOPTS_VALUE)
          ? raw_pkt->dts
          : ((raw_pkt->pts != AV_NOPTS_VALUE) ? raw_pkt->pts : 0);
      const int64_t raw_pts = (raw_pkt->pts != AV_NOPTS_VALUE) ? raw_pkt->pts : raw_dts;
      const int64_t raw_dts_ms = av_rescale_q(raw_dts, in_tb, kMsTimeBase);
      const int64_t raw_pts_ms = av_rescale_q(raw_pts, in_tb, kMsTimeBase);
      const int64_t cts_ms = std::max<int64_t>(0, raw_pts_ms - raw_dts_ms);

      if (!conn_has_first_dts) {
        conn_has_first_dts = true;
        conn_first_raw_dts_ms = raw_dts_ms;
      }

      int64_t dts_ms = conn_out_base_ms + std::max<int64_t>(0, raw_dts_ms - conn_first_raw_dts_ms);
      if (last_stream_dts_ms[out_idx] >= 0 && dts_ms <= last_stream_dts_ms[out_idx]) {
        dts_ms = last_stream_dts_ms[out_idx] + 1;
      }
      last_stream_dts_ms[out_idx] = dts_ms;
      if (dts_ms > global_max_dts_ms) global_max_dts_ms = dts_ms;
      has_ever_read = true;

      const int64_t pts_ms = dts_ms + cts_ms;
      const auto now = Clock::now();
      if (!pace_anchored) {
        pace_anchored = true;
        pace_wall_origin = now;
        pace_dts_origin_ms = dts_ms;
      } else {
        const auto expected_now = pace_wall_origin + std::chrono::milliseconds(dts_ms - pace_dts_origin_ms);
        const auto drift_ms = std::chrono::duration_cast<std::chrono::milliseconds>(now - expected_now).count();
        if (std::abs(drift_ms) > 2000) {
          pace_wall_origin = now;
          pace_dts_origin_ms = dts_ms;
        }
      }

      const auto emit_at = pace_wall_origin +
          std::chrono::milliseconds(dts_ms - pace_dts_origin_ms) +
          std::chrono::seconds(delay_sec_);

      AVPacket* cloned = av_packet_clone(raw_pkt);
      av_packet_unref(raw_pkt);
      if (!cloned) continue;

      QueuedPkt qp;
      qp.pkt = cloned;
      qp.out_stream_idx = out_idx;
      qp.dts_ms = dts_ms;
      qp.pts_ms = pts_ms;
      qp.is_video = is_video;
      qp.is_keyframe = is_video && ((cloned->flags & AV_PKT_FLAG_KEY) != 0);
      qp.emit_at = emit_at;

      {
        std::lock_guard<std::mutex> lk(mu_);
        const size_t pkt_sz = static_cast<size_t>(std::max(0, cloned->size));
        while (queued_bytes_ + pkt_sz > kMaxBufferBytes && !queue_.empty()) {
          queued_bytes_ -= static_cast<size_t>(std::max(0, queue_.front().pkt->size));
          av_packet_free(&queue_.front().pkt);
          queue_.pop_front();
        }
        queued_bytes_ += pkt_sz;
        queue_.push_back(qp);
      }
      cv_.notify_one();
    }

    av_packet_free(&raw_pkt);
    avformat_close_input(&in_fmt);
    if (!cancel_.load(std::memory_order_relaxed)) {
      SleepInterruptibleMs(300);
    }
  }
}

void ProgramDelayRunner::WriterLoop() {
  using Clock = std::chrono::steady_clock;

  const bool is_network_out = output_.find("://") != std::string::npos;
  OutputHandle out;
  bool header_written = false;
  bool has_out_origin = false;
  int64_t out_dts_origin_ms = 0;
  int64_t last_written_dts[2] = {-1, -1};
  int last_progress = -1;

  auto report_diag = [this](const std::string& msg) {
    if (on_diag_) on_diag_(msg);
  };

  auto open_output = [&]() -> bool {
    out.Close(false);
    header_written = false;
    has_out_origin = false;
    last_written_dts[0] = -1;
    last_written_dts[1] = -1;

    AVCodecParameters* vpar = nullptr;
    AVCodecParameters* apar = nullptr;
    {
      std::lock_guard<std::mutex> lk(mu_);
      if (!has_codecpar_ || !video_par_) return false;
      vpar = video_par_;
      apar = audio_par_;
    }

    if (avformat_alloc_output_context2(&out.fmt, nullptr, format_.c_str(), output_.c_str()) < 0 || !out.fmt) {
      LOG(WARNING) << "[program-delay] avformat_alloc_output_context2 failed for " << output_;
      report_diag("创建输出复用器失败");
      return false;
    }
    out.fmt->interrupt_callback.callback = &ProgramDelayRunner::InterruptCallback;
    out.fmt->interrupt_callback.opaque = this;

    AVStream* vstream = avformat_new_stream(out.fmt, nullptr);
    if (!vstream || avcodec_parameters_copy(vstream->codecpar, vpar) < 0) {
      out.Close(false);
      return false;
    }
    vstream->codecpar->codec_tag = 0;
    vstream->time_base = kMsTimeBase;

    if (apar) {
      AVStream* astream = avformat_new_stream(out.fmt, nullptr);
      if (!astream || avcodec_parameters_copy(astream->codecpar, apar) < 0) {
        out.Close(false);
        return false;
      }
      astream->codecpar->codec_tag = 0;
      astream->time_base = kMsTimeBase;
    }

    if (!(out.fmt->oformat->flags & AVFMT_NOFILE)) {
      AVDictionary* io_opts = nullptr;
      av_dict_set(&io_opts, "rw_timeout", "5000000", 0);
      AVIOInterruptCB cb{&ProgramDelayRunner::InterruptCallback, this};
      const bool is_net = output_.find("://") != std::string::npos;
      const int io_ret = avio_open2(&out.fmt->pb, output_.c_str(), AVIO_FLAG_WRITE, is_net ? &cb : nullptr, &io_opts);
      av_dict_free(&io_opts);
      if (io_ret < 0) {
        const std::string err = AvErrStr(io_ret);
        LOG(WARNING) << "[program-delay] avio_open2 failed for " << output_ << ": " << err;
        report_diag("目标推流连接失败: " + err);
        out.Close(false);
        return false;
      }
      if (IsRtmpUrl(output_)) {
        out.rtmp_writer = std::make_unique<FlvRtmpWriter>();
        out.rtmp_writer->real_pb = out.fmt->pb;
        constexpr int kOuterBufferSize = 64 * 1024;
        uint8_t* outer_buffer = static_cast<uint8_t*>(av_malloc(kOuterBufferSize));
        if (!outer_buffer) {
          out.Close(false);
          return false;
        }
        out.outer_pb = avio_alloc_context(
            outer_buffer, kOuterBufferSize, 1, out.rtmp_writer.get(), nullptr,
            &WriteFlvTagsToRtmp, nullptr);
        if (!out.outer_pb) {
          av_freep(&outer_buffer);
          out.Close(false);
          return false;
        }
        out.fmt->pb = out.outer_pb;
      }
    }

    const int hdr_ret = avformat_write_header(out.fmt, nullptr);
    if (hdr_ret < 0) {
      const std::string err = AvErrStr(hdr_ret);
      LOG(WARNING) << "[program-delay] avformat_write_header failed for " << output_ << ": " << err;
      report_diag("写入输出流头失败: " + err);
      out.Close(false);
      return false;
    }
    header_written = true;
    report_diag("");
    LOG(INFO) << "[program-delay] continuous delayed output LIVE -> " << output_;
    return true;
  };

  while (!cancel_.load(std::memory_order_relaxed)) {
    QueuedPkt item;
    {
      std::unique_lock<std::mutex> lk(mu_);
      if (!header_written) {
        int pct = 0;
        if (has_codecpar_ && !queue_.empty()) {
          const auto now = Clock::now();
          const int64_t delay_ms = static_cast<int64_t>(delay_sec_) * 1000;
          const int64_t rem_ms = std::max<int64_t>(
              0, std::chrono::duration_cast<std::chrono::milliseconds>(
                     queue_.front().emit_at - now).count());
          pct = static_cast<int>(std::clamp<int64_t>(
              ((delay_ms - rem_ms) * 100) / std::max<int64_t>(1, delay_ms), 1, 99));
        }
        if (pct != last_progress && on_progress_) {
          last_progress = pct;
          lk.unlock();
          on_progress_(pct);
          lk.lock();
        }
      }

      if (paused_.load(std::memory_order_relaxed)) {
        cv_.wait_for(lk, std::chrono::milliseconds(100), [this]() {
          return cancel_.load(std::memory_order_relaxed) || !paused_.load(std::memory_order_relaxed);
        });
        continue;
      }

      if (!has_codecpar_ || queue_.empty()) {
        cv_.wait_for(lk, std::chrono::milliseconds(200), [this]() {
          return cancel_.load(std::memory_order_relaxed) || (has_codecpar_ && !queue_.empty());
        });
        continue;
      }

      const auto now = Clock::now();
      const auto next_emit = queue_.front().emit_at;
      if (now < next_emit) {
        const auto wait_until = std::min(next_emit, now + std::chrono::milliseconds(250));
        cv_.wait_until(lk, wait_until, [this]() {
          return cancel_.load(std::memory_order_relaxed);
        });
        continue;
      }

      item = queue_.front();
      queue_.pop_front();
      queued_bytes_ -= static_cast<size_t>(std::max(0, item.pkt->size));
    }

    if (!header_written) {
      // Wait for an IDR keyframe so WHEP/HLS viewers decode frame 0 immediately.
      if (!item.is_keyframe) {
        av_packet_free(&item.pkt);
        continue;
      }
      if (!open_output()) {
        av_packet_free(&item.pkt);
        SleepInterruptibleMs(500);
        continue;
      }
      if (on_progress_ && last_progress != 100) {
        last_progress = 100;
        on_progress_(100);
      }
    }

    if (!has_out_origin) {
      has_out_origin = true;
      out_dts_origin_ms = item.dts_ms;
    }

    const int sidx = item.out_stream_idx;
    if (sidx < 0 || static_cast<unsigned>(sidx) >= out.fmt->nb_streams) {
      av_packet_free(&item.pkt);
      continue;
    }

    int64_t out_dts = std::max<int64_t>(0, item.dts_ms - out_dts_origin_ms);
    if (last_written_dts[sidx] >= 0 && out_dts <= last_written_dts[sidx]) {
      out_dts = last_written_dts[sidx] + 1;
    }
    last_written_dts[sidx] = out_dts;
    const int64_t out_pts = std::max(out_dts, item.pts_ms - out_dts_origin_ms);

    AVStream* ostream = out.fmt->streams[sidx];
    item.pkt->stream_index = sidx;
    item.pkt->dts = av_rescale_q(out_dts, kMsTimeBase, ostream->time_base);
    item.pkt->pts = av_rescale_q(out_pts, kMsTimeBase, ostream->time_base);
    item.pkt->duration = 0;
    item.pkt->pos = -1;

    const int wr = av_interleaved_write_frame(out.fmt, item.pkt);
    av_packet_free(&item.pkt);
    if (wr >= 0 && is_network_out && out.fmt->pb) {
      avio_flush(out.fmt->pb);
    }
    if (wr < 0) {
      if (!cancel_.load(std::memory_order_relaxed)) {
        const std::string err = AvErrStr(wr);
        LOG(WARNING) << "[program-delay] write frame failed (" << err
                     << "), will reopen output on next keyframe";
        report_diag("推流写入中断，重连中: " + err);
      }
      out.Close(false);
      header_written = false;
      has_out_origin = false;
      SleepInterruptibleMs(300);
    }
  }

  out.Close(header_written);
  {
    std::lock_guard<std::mutex> lk(mu_);
    ClearQueueLocked();
  }
  if (on_done_) {
    const bool cancelled = cancel_.load(std::memory_order_relaxed);
    on_done_(cancelled, cancelled ? "" : "program delay stopped");
  }
}

}  // namespace xmedia_bridge

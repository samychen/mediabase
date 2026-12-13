// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "multi_input_composite.h"

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <utility>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
#include <libavformat/avformat.h>
#include <libavutil/audio_fifo.h>
#include <libavutil/avutil.h>
#include <libavutil/channel_layout.h>
#include <libavutil/dict.h>
#include <libavutil/mathematics.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

#include "base/logging.h"
#include "media/transcode/flv_rtmp_reassembler.h"
#include "video_decoder_helper.h"
#include "video_encoder_helper.h"

namespace xmedia_bridge {

namespace {

constexpr AVRational kMsTimeBase{1, 1000};
constexpr size_t kMaxQueuedAudioPkts = 256;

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

bool IsRtmpUrl(const std::string& url) {
  return StartsWithIcase(url, "rtmp://") || StartsWithIcase(url, "rtmps://");
}

bool IsRtspUrl(const std::string& url) {
  return StartsWithIcase(url, "rtsp://") || StartsWithIcase(url, "rtsps://");
}

bool IsNetworkUrl(const std::string& url) {
  const size_t pos = url.find("://");
  return pos != std::string::npos && pos > 0;
}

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

// Parse input pad labels like "0:v", "1:v", "in0", "in1", "" -> 0-based index.
int ParseInputPadIndex(const std::string& label) {
  if (label.empty() || label == "in") return 0;
  std::string digits;
  const size_t colon = label.find(':');
  if (colon != std::string::npos && colon > 0) {
    digits = label.substr(0, colon);
  } else if (label.rfind("in", 0) == 0) {
    digits = label.substr(2);
  } else {
    digits = label;
  }
  if (digits.empty()) return -1;
  char* end = nullptr;
  const long idx = std::strtol(digits.c_str(), &end, 10);
  if (end == digits.c_str() || *end != '\0' || idx < 0) return -1;
  return static_cast<int>(idx);
}

}  // namespace

MultiInputCompositeRunner::MultiInputCompositeRunner(
    MultiInputCompositeConfig cfg,
    std::function<void(int)> on_progress,
    std::function<void(bool ok, std::string error)> on_done,
    std::function<void(std::string diag)> on_diag)
    : cfg_(std::move(cfg)),
      on_progress_(std::move(on_progress)),
      on_done_(std::move(on_done)),
      on_diag_(std::move(on_diag)) {
  if (cfg_.format.empty()) cfg_.format = "flv";
  if (cfg_.video_codec.empty()) cfg_.video_codec = "libx264";
  if (cfg_.preset.empty()) cfg_.preset = "veryfast";
  if (cfg_.tune.empty()) cfg_.tune = "zerolatency";
  if (cfg_.profile.empty()) cfg_.profile = "baseline";
  cfg_.fps = std::clamp(cfg_.fps > 0 ? cfg_.fps : 30, 10, 60);
  cfg_.gop = cfg_.gop > 0 ? cfg_.gop : cfg_.fps;
  cfg_.video_bitrate_kbps = std::clamp(
      cfg_.video_bitrate_kbps > 0 ? cfg_.video_bitrate_kbps : 4000, 500, 50000);
  cfg_.width = cfg_.width > 0 ? ((cfg_.width + 1) & ~1) : 1280;
  cfg_.height = cfg_.height > 0 ? ((cfg_.height + 1) & ~1) : 720;
}

MultiInputCompositeRunner::~MultiInputCompositeRunner() {
  Cancel();
  for (auto& t : reader_threads_) {
    if (t.joinable()) t.join();
  }
  if (compositor_thread_.joinable()) compositor_thread_.join();
  for (auto& slot : slots_) {
    if (!slot) continue;
    std::lock_guard<std::mutex> lk(slot->mu);
    if (slot->latest_yuv) av_frame_free(&slot->latest_yuv);
  }
  {
    std::lock_guard<std::mutex> lk(audio_mu_);
    while (!audio_queue_.empty()) {
      if (audio_queue_.front().pkt) av_packet_free(&audio_queue_.front().pkt);
      audio_queue_.pop_front();
    }
  }
}

int MultiInputCompositeRunner::InterruptCallback(void* opaque) {
  auto* self = static_cast<MultiInputCompositeRunner*>(opaque);
  return (self && self->cancel_.load(std::memory_order_relaxed)) ? 1 : 0;
}

AVFrame* MultiInputCompositeRunner::AllocBlackYuv420p(int w, int h) const {
  AVFrame* f = av_frame_alloc();
  if (!f) return nullptr;
  f->format = AV_PIX_FMT_YUV420P;
  f->width = w;
  f->height = h;
  if (av_frame_get_buffer(f, 32) < 0) {
    av_frame_free(&f);
    return nullptr;
  }
  for (int y = 0; y < h; ++y) {
    std::memset(f->data[0] + y * f->linesize[0], 16, static_cast<size_t>(w));
  }
  const int uv_w = w / 2;
  const int uv_h = h / 2;
  for (int y = 0; y < uv_h; ++y) {
    std::memset(f->data[1] + y * f->linesize[1], 128, static_cast<size_t>(uv_w));
    std::memset(f->data[2] + y * f->linesize[2], 128, static_cast<size_t>(uv_w));
  }
  return f;
}

bool MultiInputCompositeRunner::Start() {
  if (started_.exchange(true)) return false;
  if (cfg_.inputs.empty() || cfg_.filter_complex.empty() || cfg_.output.empty()) {
    if (on_done_) on_done_(false, "multi-input composite requires inputs, filterComplex, and output");
    return false;
  }
  slots_.clear();
  slots_.reserve(cfg_.inputs.size());
  for (size_t i = 0; i < cfg_.inputs.size(); ++i) {
    auto slot = std::make_unique<InputSlot>();
    slot->latest_yuv = AllocBlackYuv420p(cfg_.width, cfg_.height);
    slots_.push_back(std::move(slot));
  }
  reader_threads_.reserve(cfg_.inputs.size());
  for (size_t i = 0; i < cfg_.inputs.size(); ++i) {
    reader_threads_.emplace_back(&MultiInputCompositeRunner::ReaderLoop, this, i);
  }
  compositor_thread_ = std::thread(&MultiInputCompositeRunner::CompositorLoop, this);
  return true;
}

void MultiInputCompositeRunner::Cancel() {
  cancel_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void MultiInputCompositeRunner::Pause() {
  paused_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void MultiInputCompositeRunner::Resume() {
  paused_.store(false, std::memory_order_relaxed);
  cv_.notify_all();
}

void MultiInputCompositeRunner::SleepInterruptibleMs(int ms) {
  std::unique_lock<std::mutex> lk(cv_mu_);
  cv_.wait_for(lk, std::chrono::milliseconds(ms), [this]() {
    return cancel_.load(std::memory_order_relaxed);
  });
}

void MultiInputCompositeRunner::ReaderLoop(size_t index) {
  const std::string& uri = cfg_.inputs[index];
  const bool capture_audio = (index == 0) && cfg_.include_audio;
  const int dst_w = cfg_.width;
  const int dst_h = cfg_.height;

  SwsContext* sws = nullptr;
  int sws_in_w = 0;
  int sws_in_h = 0;
  int sws_in_fmt = -1;
  // Keep AAC sample timeline monotonic across source reconnects.
  int64_t audio_pts_samples = 0;

  while (!cancel_.load(std::memory_order_relaxed)) {
    AVFormatContext* in_fmt = avformat_alloc_context();
    if (!in_fmt) {
      SleepInterruptibleMs(500);
      continue;
    }
    in_fmt->interrupt_callback.callback = &MultiInputCompositeRunner::InterruptCallback;
    in_fmt->interrupt_callback.opaque = this;

    AVDictionary* opts = nullptr;
    if (IsRtspUrl(uri)) {
      av_dict_set(&opts, "rtsp_transport", "tcp", 0);
    }
    if (IsNetworkUrl(uri)) {
      av_dict_set(&opts, "rw_timeout", "5000000", 0);
      av_dict_set(&opts, "fflags", "nobuffer", 0);
      av_dict_set(&opts, "analyzeduration", "1500000", 0);
      av_dict_set(&opts, "probesize", "1048576", 0);
    }
    if (IsRtmpUrl(uri)) {
      av_dict_set(&opts, "rtmp_live", "live", 0);
      av_dict_set(&opts, "rtmp_buffer", "1000", 0);
    }

    const int open_ret = avformat_open_input(&in_fmt, uri.c_str(), nullptr, &opts);
    av_dict_free(&opts);
    if (open_ret < 0) {
      avformat_free_context(in_fmt);
      if (cancel_.load(std::memory_order_relaxed)) break;
      LOG(WARNING) << "[multi-composite] input[" << index << "] open failed ("
                   << uri << "): " << AvErrStr(open_ret);
      SleepInterruptibleMs(500);
      continue;
    }

    if (avformat_find_stream_info(in_fmt, nullptr) < 0) {
      avformat_close_input(&in_fmt);
      if (cancel_.load(std::memory_order_relaxed)) break;
      SleepInterruptibleMs(500);
      continue;
    }

    const int v_idx = av_find_best_stream(in_fmt, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    if (v_idx < 0) {
      avformat_close_input(&in_fmt);
      if (cancel_.load(std::memory_order_relaxed)) break;
      SleepInterruptibleMs(500);
      continue;
    }

    const AVCodec* vdec = avcodec_find_decoder(in_fmt->streams[v_idx]->codecpar->codec_id);
    AVCodecContext* vctx = vdec ? avcodec_alloc_context3(vdec) : nullptr;
    HwVideoDecoder hw_dec;
    bool vdec_ok = false;
    if (vctx && avcodec_parameters_to_context(vctx, in_fmt->streams[v_idx]->codecpar) >= 0) {
      const bool hw_attached = hw_dec.Attach(vctx, vdec, "multi-composite");
      if (avcodec_open2(vctx, vdec, nullptr) >= 0) {
        vdec_ok = true;
      } else if (hw_attached) {
        avcodec_free_context(&vctx);
        hw_dec.Reset();
        vctx = avcodec_alloc_context3(vdec);
        if (vctx && avcodec_parameters_to_context(vctx, in_fmt->streams[v_idx]->codecpar) >= 0 &&
            avcodec_open2(vctx, vdec, nullptr) >= 0) {
          vdec_ok = true;
        }
      }
    }
    if (!vdec_ok) {
      if (vctx) avcodec_free_context(&vctx);
      hw_dec.Reset();
      avformat_close_input(&in_fmt);
      SleepInterruptibleMs(500);
      continue;
    }

    // Optional audio decode -> resample (48kHz stereo FLTP) -> AVAudioFifo -> AAC encode for input 0.
    int a_idx = -1;
    AVCodecContext* actx = nullptr;
    AVCodecContext* aenc = nullptr;
    SwrContext* swr = nullptr;
    AVAudioFifo* afifo = nullptr;
    if (capture_audio) {
      a_idx = av_find_best_stream(in_fmt, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
      if (a_idx >= 0) {
        const AVCodec* adec = avcodec_find_decoder(in_fmt->streams[a_idx]->codecpar->codec_id);
        const AVCodec* enc = avcodec_find_encoder_by_name("aac");
        if (adec && enc) {
          actx = avcodec_alloc_context3(adec);
          aenc = avcodec_alloc_context3(enc);
          if (actx && aenc &&
              avcodec_parameters_to_context(actx, in_fmt->streams[a_idx]->codecpar) >= 0 &&
              avcodec_open2(actx, adec, nullptr) >= 0) {
            aenc->sample_rate = 48000;
            av_channel_layout_default(&aenc->ch_layout, 2);
            aenc->sample_fmt = AV_SAMPLE_FMT_FLTP;
            aenc->bit_rate = cfg_.audio_bitrate_bps;
            aenc->time_base = AVRational{1, 48000};
            aenc->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
            if (avcodec_open2(aenc, enc, nullptr) >= 0) {
              AVChannelLayout out_layout;
              av_channel_layout_default(&out_layout, 2);
              AVChannelLayout in_layout;
              if (actx->ch_layout.nb_channels > 0) {
                av_channel_layout_copy(&in_layout, &actx->ch_layout);
              } else {
                av_channel_layout_default(&in_layout, 2);
              }
              swr_alloc_set_opts2(
                  &swr, &out_layout, AV_SAMPLE_FMT_FLTP, 48000,
                  &in_layout, actx->sample_fmt, actx->sample_rate, 0, nullptr);
              if (swr && swr_init(swr) < 0) {
                swr_free(&swr);
              }
              av_channel_layout_uninit(&in_layout);
              av_channel_layout_uninit(&out_layout);
              if (swr) {
                afifo = av_audio_fifo_alloc(AV_SAMPLE_FMT_FLTP, 2, 4096);
              }
            } else {
              avcodec_free_context(&aenc);
            }
          } else {
            if (actx) avcodec_free_context(&actx);
            if (aenc) avcodec_free_context(&aenc);
          }
        }
      }
    }

    LOG(INFO) << "[multi-composite] input[" << index << "] connected: " << uri;

    AVPacket* pkt = av_packet_alloc();
    AVFrame* dec_frame = av_frame_alloc();
    AVFrame* sw_frame = av_frame_alloc();
    AVFrame* a_dec = av_frame_alloc();
    AVPacket* a_enc_pkt = av_packet_alloc();
    // Reusable audio frames avoid 90+ heap alloc/free cycles per second in the hot loop.
    AVFrame* resampled = av_frame_alloc();
    int resampled_cap = 0;
    AVFrame* enc_frame = av_frame_alloc();
    const int enc_frame_size = (aenc && aenc->frame_size > 0) ? aenc->frame_size : 1024;
    if (enc_frame && aenc) {
      enc_frame->nb_samples = enc_frame_size;
      av_channel_layout_default(&enc_frame->ch_layout, 2);
      enc_frame->format = AV_SAMPLE_FMT_FLTP;
      enc_frame->sample_rate = 48000;
      if (av_frame_get_buffer(enc_frame, 0) < 0) {
        av_frame_free(&enc_frame);
      }
    }
    // Ping-pong reusable YUV420P pool for sws_scale path (zero allocs when refcount == 1).
    AVFrame* scale_pool[2] = {nullptr, nullptr};
    int scale_pool_idx = 0;

    while (!cancel_.load(std::memory_order_relaxed)) {
      const int rd = av_read_frame(in_fmt, pkt);
      if (rd < 0) break;

      if (pkt->stream_index == v_idx) {
        if (avcodec_send_packet(vctx, pkt) >= 0) {
          while (avcodec_receive_frame(vctx, dec_frame) >= 0) {
            AVFrame* src = hw_dec.EnsureSwFrame(dec_frame, sw_frame);
            if (!src || src->width <= 0 || src->height <= 0) {
              av_frame_unref(dec_frame);
              continue;
            }
            // Zero-copy fast path: skip sws_scale entirely when decoded frame already
            // matches canvas dimensions and YUV420P layout.
            if (src->width == dst_w && src->height == dst_h &&
                src->format == AV_PIX_FMT_YUV420P) {
              AVFrame* ref_frame = av_frame_alloc();
              if (ref_frame && av_frame_ref(ref_frame, src) >= 0) {
                std::lock_guard<std::mutex> lk(slots_[index]->mu);
                if (slots_[index]->latest_yuv) av_frame_free(&slots_[index]->latest_yuv);
                slots_[index]->latest_yuv = ref_frame;
                slots_[index]->has_frame = true;
              } else if (ref_frame) {
                av_frame_free(&ref_frame);
              }
              av_frame_unref(dec_frame);
              continue;
            }

            if (!sws || sws_in_w != src->width || sws_in_h != src->height ||
                sws_in_fmt != src->format) {
              if (sws) sws_freeContext(sws);
              sws = sws_getContext(
                  src->width, src->height,
                  static_cast<AVPixelFormat>(src->format),
                  dst_w, dst_h, AV_PIX_FMT_YUV420P,
                  SWS_FAST_BILINEAR, nullptr, nullptr, nullptr);
              sws_in_w = src->width;
              sws_in_h = src->height;
              sws_in_fmt = src->format;
            }
            if (sws) {
              AVFrame*& slot_buf = scale_pool[scale_pool_idx & 1];
              scale_pool_idx ^= 1;
              if (!slot_buf) {
                slot_buf = av_frame_alloc();
                if (slot_buf) {
                  slot_buf->format = AV_PIX_FMT_YUV420P;
                  slot_buf->width = dst_w;
                  slot_buf->height = dst_h;
                  if (av_frame_get_buffer(slot_buf, 32) < 0) {
                    av_frame_free(&slot_buf);
                  }
                }
              }
              if (slot_buf && av_frame_make_writable(slot_buf) >= 0) {
                sws_scale(sws, src->data, src->linesize, 0,
                          src->height, slot_buf->data, slot_buf->linesize);
                AVFrame* shared = av_frame_clone(slot_buf);
                if (shared) {
                  std::lock_guard<std::mutex> lk(slots_[index]->mu);
                  if (slots_[index]->latest_yuv) av_frame_free(&slots_[index]->latest_yuv);
                  slots_[index]->latest_yuv = shared;
                  slots_[index]->has_frame = true;
                }
              }
            }
            av_frame_unref(dec_frame);
          }
        }
      } else if (capture_audio && a_idx >= 0 && pkt->stream_index == a_idx && actx && aenc && swr && afifo && resampled && enc_frame) {
        if (avcodec_send_packet(actx, pkt) >= 0) {
          while (avcodec_receive_frame(actx, a_dec) >= 0) {
            const int out_nb = static_cast<int>(av_rescale_rnd(
                swr_get_delay(swr, actx->sample_rate) + a_dec->nb_samples,
                48000, actx->sample_rate, AV_ROUND_UP));
            if (out_nb > 0) {
              if (out_nb > resampled_cap) {
                av_frame_unref(resampled);
                resampled->nb_samples = out_nb;
                av_channel_layout_default(&resampled->ch_layout, 2);
                resampled->format = AV_SAMPLE_FMT_FLTP;
                resampled->sample_rate = 48000;
                resampled_cap = (av_frame_get_buffer(resampled, 0) >= 0) ? out_nb : 0;
              }
              if (resampled_cap >= out_nb && av_frame_make_writable(resampled) >= 0) {
                const int converted = swr_convert(
                    swr, resampled->data, out_nb,
                    const_cast<const uint8_t**>(a_dec->extended_data), a_dec->nb_samples);
                if (converted > 0) {
                  const int needed = av_audio_fifo_size(afifo) + converted;
                  if (av_audio_fifo_realloc(afifo, needed) >= 0) {
                    av_audio_fifo_write(afifo, reinterpret_cast<void**>(resampled->data), converted);
                  }
                }
              }
            }
            av_frame_unref(a_dec);

            // Drain fixed-size AAC frames (1024 samples @ 48kHz stereo FLTP) so
            // heterogeneous input rates (44.1kHz, 16kHz, Opus 960) never fail encoding.
            while (av_audio_fifo_size(afifo) >= enc_frame_size) {
              if (av_frame_make_writable(enc_frame) < 0) break;
              enc_frame->nb_samples = enc_frame_size;
              if (av_audio_fifo_read(afifo, reinterpret_cast<void**>(enc_frame->data), enc_frame_size) < enc_frame_size) {
                break;
              }
              enc_frame->pts = audio_pts_samples;
              audio_pts_samples += enc_frame_size;
              if (avcodec_send_frame(aenc, enc_frame) >= 0) {
                while (avcodec_receive_packet(aenc, a_enc_pkt) >= 0) {
                  AVPacket* cloned = av_packet_clone(a_enc_pkt);
                  if (cloned) {
                    const int64_t pts_ms = av_rescale_q(
                        cloned->pts != AV_NOPTS_VALUE ? cloned->pts : audio_pts_samples,
                        aenc->time_base, kMsTimeBase);
                    std::lock_guard<std::mutex> alk(audio_mu_);
                    if (audio_queue_.size() >= kMaxQueuedAudioPkts) {
                      av_packet_free(&audio_queue_.front().pkt);
                      audio_queue_.pop_front();
                    }
                    audio_queue_.push_back({cloned, pts_ms});
                  }
                  av_packet_unref(a_enc_pkt);
                }
              }
            }
          }
        }
      }
      av_packet_unref(pkt);
    }

    if (scale_pool[0]) av_frame_free(&scale_pool[0]);
    if (scale_pool[1]) av_frame_free(&scale_pool[1]);
    if (enc_frame) av_frame_free(&enc_frame);
    if (resampled) av_frame_free(&resampled);
    av_packet_free(&pkt);
    av_packet_free(&a_enc_pkt);
    av_frame_free(&dec_frame);
    av_frame_free(&sw_frame);
    av_frame_free(&a_dec);
    if (afifo) av_audio_fifo_free(afifo);
    if (swr) swr_free(&swr);
    if (aenc) avcodec_free_context(&aenc);
    if (actx) avcodec_free_context(&actx);
    avcodec_free_context(&vctx);
    hw_dec.Reset();
    avformat_close_input(&in_fmt);

    if (!cancel_.load(std::memory_order_relaxed)) {
      SleepInterruptibleMs(400);
    }
  }

  if (sws) sws_freeContext(sws);
}

void MultiInputCompositeRunner::CompositorLoop() {
  using Clock = std::chrono::steady_clock;

  auto fail_and_exit = [this](const std::string& err) {
    LOG(ERROR) << "[multi-composite] " << err;
    if (on_diag_) on_diag_(err);
    if (on_done_) on_done_(false, err);
  };

  // 1. Build libavfilter graph with N buffer sources and 1 buffersink.
  const AVFilter* buffer_flt = avfilter_get_by_name("buffer");
  const AVFilter* buffersink_flt = avfilter_get_by_name("buffersink");
  if (!buffer_flt || !buffersink_flt) {
    fail_and_exit("libavfilter buffer/buffersink unavailable in linked FFmpeg");
    return;
  }

  AVFilterGraph* graph = avfilter_graph_alloc();
  if (!graph) {
    fail_and_exit("avfilter_graph_alloc failed");
    return;
  }

  AVFilterInOut* user_in = nullptr;
  AVFilterInOut* user_out = nullptr;
  const int parse_ret = avfilter_graph_parse_ptr(
      graph, cfg_.filter_complex.c_str(), &user_in, &user_out, nullptr);
  if (parse_ret < 0) {
    avfilter_inout_free(&user_in);
    avfilter_inout_free(&user_out);
    avfilter_graph_free(&graph);
    fail_and_exit("avfilter_graph_parse_ptr failed (" + AvErrStr(parse_ret) +
                  "): " + cfg_.filter_complex);
    return;
  }

  std::vector<AVFilterContext*> srcs(cfg_.inputs.size(), nullptr);
  std::string graph_err;
  for (AVFilterInOut* io = user_in; io; io = io->next) {
    const std::string label = io->name ? io->name : "";
    const int idx = ParseInputPadIndex(label);
    if (idx < 0 || static_cast<size_t>(idx) >= cfg_.inputs.size()) {
      graph_err = "invalid input pad label '" + label + "' (inputs=" +
                  std::to_string(cfg_.inputs.size()) + ")";
      break;
    }
    const size_t uidx = static_cast<size_t>(idx);
    if (!srcs[uidx]) {
      const std::string args =
          "video_size=" + std::to_string(cfg_.width) + "x" + std::to_string(cfg_.height) +
          ":pix_fmt=" + std::to_string(static_cast<int>(AV_PIX_FMT_YUV420P)) +
          ":time_base=1/" + std::to_string(cfg_.fps) +
          ":pixel_aspect=1/1:frame_rate=" + std::to_string(cfg_.fps) + "/1";
      const std::string name = "in" + std::to_string(idx);
      const int create_ret = avfilter_graph_create_filter(
          &srcs[uidx], buffer_flt, name.c_str(), args.c_str(), nullptr, graph);
      if (create_ret < 0) {
        graph_err = "create buffer source '" + name + "' failed: " + AvErrStr(create_ret);
        break;
      }
    }
    const int link_ret = avfilter_link(
        srcs[uidx], 0, io->filter_ctx, static_cast<unsigned>(io->pad_idx));
    if (link_ret < 0) {
      graph_err = "link input[" + std::to_string(idx) + "] failed: " + AvErrStr(link_ret);
      break;
    }
  }

  AVFilterContext* sink = nullptr;
  if (graph_err.empty()) {
    AVFilterInOut* chosen_out = user_out;
    for (AVFilterInOut* io = user_out; io; io = io->next) {
      if (io->name && std::strcmp(io->name, "vout") == 0) {
        chosen_out = io;
        break;
      }
    }
    if (!chosen_out) {
      graph_err = "filter_complex has no open output pad";
    } else {
      const int sink_ret = avfilter_graph_create_filter(
          &sink, buffersink_flt, "out", nullptr, nullptr, graph);
      if (sink_ret < 0) {
        graph_err = "create buffersink failed: " + AvErrStr(sink_ret);
      } else {
        const AVPixelFormat pix_fmts[] = {AV_PIX_FMT_YUV420P, AV_PIX_FMT_NONE};
        av_opt_set_int_list(sink, "pix_fmts", pix_fmts, AV_PIX_FMT_NONE, AV_OPT_SEARCH_CHILDREN);
        const int link_ret = avfilter_link(
            chosen_out->filter_ctx, static_cast<unsigned>(chosen_out->pad_idx), sink, 0);
        if (link_ret < 0) {
          graph_err = "link output pad to buffersink failed: " + AvErrStr(link_ret);
        }
      }
    }
  }
  avfilter_inout_free(&user_in);
  avfilter_inout_free(&user_out);

  if (!graph_err.empty()) {
    avfilter_graph_free(&graph);
    fail_and_exit("composite filter graph error: " + graph_err);
    return;
  }
  const int cfg_ret = avfilter_graph_config(graph, nullptr);
  if (cfg_ret < 0) {
    avfilter_graph_free(&graph);
    fail_and_exit("avfilter_graph_config failed for filter_complex: " + AvErrStr(cfg_ret));
    return;
  }

  const int out_w = av_buffersink_get_w(sink);
  const int out_h = av_buffersink_get_h(sink);

  // 2. Open video encoder (prefer h264_videotoolbox hardware acceleration on macOS,
  //    transparently falling back to libx264 baseline zerolatency).
  H264EncoderParams enc_params;
  enc_params.requested_codec = cfg_.video_codec;
  enc_params.width = out_w;
  enc_params.height = out_h;
  enc_params.fps = cfg_.fps;
  enc_params.gop = cfg_.gop;
  enc_params.bitrate_kbps = cfg_.video_bitrate_kbps;
  enc_params.preset = cfg_.preset;
  enc_params.tune = cfg_.tune;
  enc_params.profile = cfg_.profile;
  enc_params.realtime = true;
  std::string chosen_encoder;
  std::string enc_err;
  AVCodecContext* venc = OpenOptimalH264Encoder(enc_params, &chosen_encoder, &enc_err);
  if (!venc) {
    avfilter_graph_free(&graph);
    fail_and_exit("open video encoder failed: " + enc_err);
    return;
  }

  // 3. Open RTMP/FLV output muxer (with FlvRtmpReassembler for RTMP).
  OutputHandle out;
  if (avformat_alloc_output_context2(&out.fmt, nullptr, cfg_.format.c_str(), cfg_.output.c_str()) < 0 || !out.fmt) {
    avcodec_free_context(&venc);
    avfilter_graph_free(&graph);
    fail_and_exit("avformat_alloc_output_context2 failed for " + cfg_.output);
    return;
  }
  out.fmt->interrupt_callback.callback = &MultiInputCompositeRunner::InterruptCallback;
  out.fmt->interrupt_callback.opaque = this;

  AVStream* vstream = avformat_new_stream(out.fmt, nullptr);
  if (!vstream || avcodec_parameters_from_context(vstream->codecpar, venc) < 0) {
    out.Close(false);
    avcodec_free_context(&venc);
    avfilter_graph_free(&graph);
    fail_and_exit("failed to configure output video stream");
    return;
  }
  vstream->codecpar->codec_tag = 0;
  vstream->time_base = kMsTimeBase;

  int astream_idx = -1;
  if (cfg_.include_audio) {
    AVStream* astream = avformat_new_stream(out.fmt, nullptr);
    if (astream) {
      astream->codecpar->codec_type = AVMEDIA_TYPE_AUDIO;
      astream->codecpar->codec_id = AV_CODEC_ID_AAC;
      astream->codecpar->sample_rate = 48000;
      av_channel_layout_default(&astream->codecpar->ch_layout, 2);
      astream->codecpar->bit_rate = cfg_.audio_bitrate_bps;
      astream->codecpar->codec_tag = 0;
      // Standard 2-byte ISO/IEC 14496-3 AudioSpecificConfig for AAC-LC 48kHz stereo
      // so FLV/RTMP muxers emit the required AAC Sequence Header.
      astream->codecpar->extradata = static_cast<uint8_t*>(
          av_mallocz(2 + AV_INPUT_BUFFER_PADDING_SIZE));
      if (astream->codecpar->extradata) {
        astream->codecpar->extradata[0] = 0x11;
        astream->codecpar->extradata[1] = 0x90;
        astream->codecpar->extradata_size = 2;
      }
      astream->time_base = kMsTimeBase;
      astream_idx = astream->index;
    }
  }

  if (!(out.fmt->oformat->flags & AVFMT_NOFILE)) {
    AVDictionary* io_opts = nullptr;
    av_dict_set(&io_opts, "rw_timeout", "5000000", 0);
    AVIOInterruptCB cb{&MultiInputCompositeRunner::InterruptCallback, this};
    const int io_ret = avio_open2(
        &out.fmt->pb, cfg_.output.c_str(), AVIO_FLAG_WRITE,
        IsNetworkUrl(cfg_.output) ? &cb : nullptr, &io_opts);
    av_dict_free(&io_opts);
    if (io_ret < 0) {
      const std::string err = "avio_open2 failed for " + cfg_.output + ": " + AvErrStr(io_ret);
      out.Close(false);
      avcodec_free_context(&venc);
      avfilter_graph_free(&graph);
      fail_and_exit(err);
      return;
    }
    if (IsRtmpUrl(cfg_.output)) {
      out.rtmp_writer = std::make_unique<FlvRtmpWriter>();
      out.rtmp_writer->real_pb = out.fmt->pb;
      constexpr int kOuterBufferSize = 64 * 1024;
      uint8_t* outer_buffer = static_cast<uint8_t*>(av_malloc(kOuterBufferSize));
      if (!outer_buffer) {
        out.Close(false);
        avcodec_free_context(&venc);
        avfilter_graph_free(&graph);
        fail_and_exit("av_malloc failed for RTMP reassembler");
        return;
      }
      out.outer_pb = avio_alloc_context(
          outer_buffer, kOuterBufferSize, 1, out.rtmp_writer.get(), nullptr,
          &WriteFlvTagsToRtmp, nullptr);
      if (!out.outer_pb) {
        av_freep(&outer_buffer);
        out.Close(false);
        avcodec_free_context(&venc);
        avfilter_graph_free(&graph);
        fail_and_exit("avio_alloc_context failed");
        return;
      }
      out.fmt->pb = out.outer_pb;
    }
  }

  const int hdr_ret = avformat_write_header(out.fmt, nullptr);
  if (hdr_ret < 0) {
    const std::string err = "avformat_write_header failed: " + AvErrStr(hdr_ret);
    out.Close(false);
    avcodec_free_context(&venc);
    avfilter_graph_free(&graph);
    fail_and_exit(err);
    return;
  }

  const bool is_network_out = IsNetworkUrl(cfg_.output);
  LOG(INFO) << "[multi-composite] LIVE " << cfg_.inputs.size() << " inputs ("
            << out_w << "x" << out_h << "@" << cfg_.fps << "fps, enc=" << chosen_encoder
            << ") -> " << cfg_.output;
  if (on_progress_) on_progress_(50);

  // 4. Synchronized wall-clock tick loop: push latest frames -> pull -> encode -> mux.
  AVFrame* filtered = av_frame_alloc();
  AVPacket* out_pkt = av_packet_alloc();
  int64_t frame_idx = 0;
  int64_t last_audio_dts_ms = -1;
  const auto frame_period = std::chrono::microseconds(1000000 / cfg_.fps);
  auto next_tick = Clock::now();
  std::string write_err;

  while (!cancel_.load(std::memory_order_relaxed)) {
    if (paused_.load(std::memory_order_relaxed)) {
      SleepInterruptibleMs(50);
      next_tick = Clock::now();
      continue;
    }

    const auto now = Clock::now();
    if (now < next_tick) {
      std::unique_lock<std::mutex> lk(cv_mu_);
      cv_.wait_until(lk, next_tick, [this]() {
        return cancel_.load(std::memory_order_relaxed);
      });
      if (cancel_.load(std::memory_order_relaxed)) break;
    }
    next_tick += frame_period;
    if (Clock::now() - next_tick > std::chrono::milliseconds(500)) {
      next_tick = Clock::now() + frame_period;
    }

    // Push each referenced input slot's latest frame into its buffer source.
    for (size_t i = 0; i < srcs.size(); ++i) {
      if (!srcs[i]) continue;
      AVFrame* cloned = nullptr;
      {
        std::lock_guard<std::mutex> lk(slots_[i]->mu);
        if (slots_[i]->latest_yuv) {
          cloned = av_frame_clone(slots_[i]->latest_yuv);
        }
      }
      if (!cloned) continue;
      cloned->pts = frame_idx;
      const int push_ret = av_buffersrc_add_frame_flags(srcs[i], cloned, AV_BUFFERSRC_FLAG_PUSH);
      av_frame_free(&cloned);
      if (push_ret < 0) {
        LOG(WARNING) << "[multi-composite] buffersrc[" << i << "] add frame failed: "
                     << AvErrStr(push_ret);
      }
    }
    ++frame_idx;

    // Drain composed frames from buffersink -> H.264 encoder -> FLV/RTMP muxer.
    while (!cancel_.load(std::memory_order_relaxed)) {
      const int gret = av_buffersink_get_frame(sink, filtered);
      if (gret == AVERROR(EAGAIN) || gret == AVERROR_EOF) break;
      if (gret < 0) {
        write_err = "av_buffersink_get_frame failed: " + AvErrStr(gret);
        break;
      }
      filtered->pict_type = AV_PICTURE_TYPE_NONE;
      if (avcodec_send_frame(venc, filtered) >= 0) {
        while (avcodec_receive_packet(venc, out_pkt) >= 0) {
          out_pkt->stream_index = vstream->index;
          out_pkt->pos = -1;
          av_packet_rescale_ts(out_pkt, venc->time_base, vstream->time_base);
          const int wr = av_interleaved_write_frame(out.fmt, out_pkt);
          av_packet_unref(out_pkt);
          if (wr < 0) {
            write_err = "av_interleaved_write_frame failed: " + AvErrStr(wr);
            break;
          }
          if (is_network_out && out.fmt->pb) avio_flush(out.fmt->pb);
        }
      }
      av_frame_unref(filtered);
      if (!write_err.empty()) break;
    }
    if (!write_err.empty()) break;

    // Interleave queued AAC audio packets from input 0 if enabled.
    // Clamp negative AAC priming timestamps and enforce strict monotonicity so
    // FLV/RTMP muxers never reject packets with AVERROR(EINVAL) on start or reconnect.
    if (astream_idx >= 0) {
      std::deque<QueuedAudioPkt> batch;
      {
        std::lock_guard<std::mutex> alk(audio_mu_);
        batch.swap(audio_queue_);
      }
      for (auto& ap : batch) {
        if (!ap.pkt) continue;
        int64_t dts_ms = std::max<int64_t>(0, ap.pts_ms);
        if (last_audio_dts_ms >= 0 && dts_ms <= last_audio_dts_ms) {
          dts_ms = last_audio_dts_ms + 1;
        }
        last_audio_dts_ms = dts_ms;
        ap.pkt->stream_index = astream_idx;
        ap.pkt->pts = dts_ms;
        ap.pkt->dts = dts_ms;
        ap.pkt->duration = 0;
        ap.pkt->pos = -1;
        const int wr = av_interleaved_write_frame(out.fmt, ap.pkt);
        av_packet_free(&ap.pkt);
        if (wr < 0) {
          write_err = "audio write failed: " + AvErrStr(wr);
          break;
        }
      }
      for (auto& ap : batch) {
        if (ap.pkt) av_packet_free(&ap.pkt);
      }
      if (!write_err.empty()) break;
    }
  }

  av_frame_free(&filtered);
  av_packet_free(&out_pkt);
  out.Close(write_err.empty());
  avcodec_free_context(&venc);
  avfilter_graph_free(&graph);

  const bool cancelled = cancel_.load(std::memory_order_relaxed);
  if (on_done_) {
    if (cancelled && write_err.empty()) {
      on_done_(true, "");
    } else {
      on_done_(false, write_err.empty() ? "composite stopped" : write_err);
    }
  }
}

}  // namespace xmedia_bridge

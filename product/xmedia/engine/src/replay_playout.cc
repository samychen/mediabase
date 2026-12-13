// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "replay_playout.h"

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
#include <libavutil/avutil.h>
#include <libavutil/dict.h>
#include <libavutil/mathematics.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
}

#include "base/logging.h"
#include "media/transcode/flv_rtmp_reassembler.h"
#include "video_decoder_helper.h"
#include "video_encoder_helper.h"

namespace xmedia_bridge {

namespace {

constexpr AVRational kMsTimeBase{1, 1000};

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

struct ClipInput {
  std::string url;
  AVFormatContext* fmt = nullptr;
  AVCodecContext* dec = nullptr;
  HwVideoDecoder hw_dec;
  AVPacket* pkt = nullptr;
  AVFrame* pending_frame = nullptr;
  AVFrame* hw_scratch = nullptr;
  int video_idx = -1;
  AVRational time_base{1, 90000};
  AVRational frame_rate{30, 1};
  AVRational sar{1, 1};
  int width = 0;
  int height = 0;
  AVPixelFormat pix_fmt = AV_PIX_FMT_NONE;
  int64_t decoded_frames = 0;
  bool demux_eof = false;
  bool eof = false;

  ~ClipInput() { Close(); }

  void Close() {
    if (pending_frame) av_frame_free(&pending_frame);
    if (hw_scratch) av_frame_free(&hw_scratch);
    if (pkt) av_packet_free(&pkt);
    if (dec) avcodec_free_context(&dec);
    hw_dec.Reset();
    if (fmt) avformat_close_input(&fmt);
  }

  // Decode the next video frame into |out_frame|. Returns 1 on frame, 0 on EOF, <0 on error.
  int ReadNextFrame(AVFrame* out_frame) {
    if (eof) return 0;
    if (pending_frame) {
      av_frame_move_ref(out_frame, pending_frame);
      av_frame_free(&pending_frame);
      return 1;
    }

    while (true) {
      const int recv = avcodec_receive_frame(dec, out_frame);
      if (recv == 0) {
        if (hw_dec.active()) {
          AVFrame* sw = hw_dec.EnsureSwFrame(out_frame, hw_scratch);
          if (!sw) {
            av_frame_unref(out_frame);
            continue;
          }
          if (sw == hw_scratch) {
            av_frame_unref(out_frame);
            av_frame_move_ref(out_frame, hw_scratch);
          }
        }
        if (out_frame->pts == AV_NOPTS_VALUE) {
          out_frame->pts = out_frame->best_effort_timestamp;
        }
        if (out_frame->pts == AV_NOPTS_VALUE) {
          const int64_t step = (frame_rate.num > 0 && time_base.num > 0)
              ? av_rescale_q(1, av_inv_q(frame_rate), time_base)
              : 1;
          out_frame->pts = decoded_frames * std::max<int64_t>(1, step);
        }
        ++decoded_frames;
        return 1;
      }
      if (recv == AVERROR_EOF) {
        eof = true;
        return 0;
      }
      if (recv != AVERROR(EAGAIN)) {
        eof = true;
        return recv;
      }

      if (demux_eof) {
        eof = true;
        return 0;
      }

      const int rd = av_read_frame(fmt, pkt);
      if (rd < 0) {
        demux_eof = true;
        avcodec_send_packet(dec, nullptr);
        continue;
      }
      if (pkt->stream_index != video_idx) {
        av_packet_unref(pkt);
        continue;
      }
      const int send = avcodec_send_packet(dec, pkt);
      av_packet_unref(pkt);
      if (send < 0 && send != AVERROR(EAGAIN) && send != AVERROR_EOF) {
        eof = true;
        return send;
      }
    }
  }
};

}  // namespace

ReplayPlayoutRunner::ReplayPlayoutRunner(
    ReplayPlayoutConfig cfg,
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
  cfg_.fps = std::clamp(cfg_.fps > 0 ? cfg_.fps : 30, 15, 60);
  cfg_.gop = cfg_.gop > 0 ? cfg_.gop : cfg_.fps;
  cfg_.video_bitrate_kbps = std::clamp(
      cfg_.video_bitrate_kbps > 0 ? cfg_.video_bitrate_kbps : 4000, 500, 50000);
  cfg_.width = cfg_.width > 0 ? ((cfg_.width + 1) & ~1) : 1280;
  cfg_.height = cfg_.height > 0 ? ((cfg_.height + 1) & ~1) : 720;
}

ReplayPlayoutRunner::~ReplayPlayoutRunner() {
  Cancel();
  if (worker_thread_.joinable()) worker_thread_.join();
}

int ReplayPlayoutRunner::InterruptCallback(void* opaque) {
  auto* self = static_cast<ReplayPlayoutRunner*>(opaque);
  return (self && self->cancel_.load(std::memory_order_relaxed)) ? 1 : 0;
}

bool ReplayPlayoutRunner::Start() {
  if (started_.exchange(true)) return false;
  if (cfg_.inputs.empty() || cfg_.filter_complex.empty() || cfg_.output.empty()) {
    if (on_done_) on_done_(false, "replay playout requires inputs, filterComplex, and output");
    return false;
  }
  worker_thread_ = std::thread(&ReplayPlayoutRunner::WorkerLoop, this);
  return true;
}

void ReplayPlayoutRunner::Cancel() {
  cancel_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void ReplayPlayoutRunner::Pause() {
  paused_.store(true, std::memory_order_relaxed);
  cv_.notify_all();
}

void ReplayPlayoutRunner::Resume() {
  paused_.store(false, std::memory_order_relaxed);
  cv_.notify_all();
}

void ReplayPlayoutRunner::SleepInterruptibleMs(int ms) {
  std::unique_lock<std::mutex> lk(cv_mu_);
  cv_.wait_for(lk, std::chrono::milliseconds(ms), [this]() {
    return cancel_.load(std::memory_order_relaxed);
  });
}

void ReplayPlayoutRunner::WorkerLoop() {
  auto fail_and_exit = [this](const std::string& err) {
    LOG(ERROR) << "[replay-playout] " << err;
    if (on_diag_) on_diag_(err);
    if (on_done_) on_done_(false, err);
  };

  // 1. Open all finite VOD clip inputs and probe their first frame so every
  //    buffer source gets exact width/height/pix_fmt/time_base/SAR.
  std::vector<std::unique_ptr<ClipInput>> inputs;
  inputs.reserve(cfg_.inputs.size());

  for (size_t i = 0; i < cfg_.inputs.size(); ++i) {
    if (cancel_.load(std::memory_order_relaxed)) {
      if (on_done_) on_done_(true, "");
      return;
    }

    auto clip = std::make_unique<ClipInput>();
    clip->url = cfg_.inputs[i];
    clip->fmt = avformat_alloc_context();
    if (!clip->fmt) {
      fail_and_exit("avformat_alloc_context failed for clip " + std::to_string(i));
      return;
    }
    clip->fmt->interrupt_callback.callback = &ReplayPlayoutRunner::InterruptCallback;
    clip->fmt->interrupt_callback.opaque = this;

    AVDictionary* opts = nullptr;
    if (IsNetworkUrl(clip->url)) {
      av_dict_set(&opts, "rw_timeout", "10000000", 0);
      av_dict_set(&opts, "reconnect", "1", 0);
      av_dict_set(&opts, "reconnect_streamed", "1", 0);
      av_dict_set(&opts, "reconnect_delay_max", "2", 0);
    }

    const int open_ret = avformat_open_input(&clip->fmt, clip->url.c_str(), nullptr, &opts);
    av_dict_free(&opts);
    if (open_ret < 0) {
      if (cancel_.load(std::memory_order_relaxed)) {
        if (on_done_) on_done_(true, "");
        return;
      }
      fail_and_exit("open clip[" + std::to_string(i) + "] failed (" + clip->url + "): " +
                    AvErrStr(open_ret));
      return;
    }

    const int info_ret = avformat_find_stream_info(clip->fmt, nullptr);
    if (info_ret < 0) {
      fail_and_exit("find_stream_info clip[" + std::to_string(i) + "] failed: " +
                    AvErrStr(info_ret));
      return;
    }

    clip->video_idx = av_find_best_stream(clip->fmt, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    if (clip->video_idx < 0) {
      fail_and_exit("no video stream in clip[" + std::to_string(i) + "]: " + clip->url);
      return;
    }

    AVStream* st = clip->fmt->streams[clip->video_idx];
    const AVCodec* vdec = avcodec_find_decoder(st->codecpar->codec_id);
    clip->dec = vdec ? avcodec_alloc_context3(vdec) : nullptr;
    bool dec_ok = false;
    if (clip->dec && avcodec_parameters_to_context(clip->dec, st->codecpar) >= 0) {
      const bool hw_attached = clip->hw_dec.Attach(clip->dec, vdec, "replay-playout");
      if (avcodec_open2(clip->dec, vdec, nullptr) >= 0) {
        dec_ok = true;
      } else if (hw_attached) {
        avcodec_free_context(&clip->dec);
        clip->hw_dec.Reset();
        clip->dec = avcodec_alloc_context3(vdec);
        if (clip->dec && avcodec_parameters_to_context(clip->dec, st->codecpar) >= 0 &&
            avcodec_open2(clip->dec, vdec, nullptr) >= 0) {
          dec_ok = true;
        }
      }
    }
    if (!dec_ok) {
      fail_and_exit("open video decoder failed for clip[" + std::to_string(i) + "]");
      return;
    }

    clip->pkt = av_packet_alloc();
    clip->hw_scratch = av_frame_alloc();
    clip->time_base = (st->time_base.num > 0 && st->time_base.den > 0)
        ? st->time_base
        : AVRational{1, 90000};
    clip->frame_rate = (st->avg_frame_rate.num > 0 && st->avg_frame_rate.den > 0)
        ? st->avg_frame_rate
        : ((st->r_frame_rate.num > 0 && st->r_frame_rate.den > 0)
               ? st->r_frame_rate
               : AVRational{cfg_.fps, 1});

    // Decode first frame so pix_fmt/width/height/SAR are guaranteed valid.
    AVFrame* first = av_frame_alloc();
    const int got = first ? clip->ReadNextFrame(first) : -1;
    if (got <= 0) {
      if (first) av_frame_free(&first);
      fail_and_exit("clip[" + std::to_string(i) + "] yielded no decodable video frame: " +
                    clip->url);
      return;
    }
    clip->width = first->width;
    clip->height = first->height;
    clip->pix_fmt = static_cast<AVPixelFormat>(first->format);
    clip->sar = (first->sample_aspect_ratio.num > 0 && first->sample_aspect_ratio.den > 0)
        ? first->sample_aspect_ratio
        : ((st->sample_aspect_ratio.num > 0 && st->sample_aspect_ratio.den > 0)
               ? st->sample_aspect_ratio
               : AVRational{1, 1});
    clip->pending_frame = first;
    inputs.push_back(std::move(clip));
  }

  // 2. Build libavfilter graph with N per-clip buffer sources -> [vout] buffersink.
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

  std::vector<AVFilterContext*> srcs(inputs.size(), nullptr);
  std::string graph_err;
  for (AVFilterInOut* io = user_in; io; io = io->next) {
    const std::string label = io->name ? io->name : "";
    const int idx = ParseInputPadIndex(label);
    if (idx < 0 || static_cast<size_t>(idx) >= inputs.size()) {
      graph_err = "invalid input pad label '" + label + "' (inputs=" +
                  std::to_string(inputs.size()) + ")";
      break;
    }
    const size_t uidx = static_cast<size_t>(idx);
    if (!srcs[uidx]) {
      const auto& c = inputs[uidx];
      const std::string args =
          "video_size=" + std::to_string(c->width) + "x" + std::to_string(c->height) +
          ":pix_fmt=" + std::to_string(static_cast<int>(c->pix_fmt)) +
          ":time_base=" + std::to_string(c->time_base.num) + "/" + std::to_string(c->time_base.den) +
          ":pixel_aspect=" + std::to_string(c->sar.num) + "/" + std::to_string(c->sar.den) +
          ":frame_rate=" + std::to_string(c->frame_rate.num) + "/" + std::to_string(c->frame_rate.den);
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
    fail_and_exit("replay playout filter graph error: " + graph_err);
    return;
  }
  const int cfg_ret = avfilter_graph_config(graph, nullptr);
  if (cfg_ret < 0) {
    avfilter_graph_free(&graph);
    fail_and_exit("avfilter_graph_config failed for replay playout filter_complex: " +
                  AvErrStr(cfg_ret));
    return;
  }

  const int out_w = av_buffersink_get_w(sink);
  const int out_h = av_buffersink_get_h(sink);
  const AVRational sink_tb = av_buffersink_get_time_base(sink);

  // 3. Open video encoder (prefer h264_videotoolbox hardware acceleration on macOS,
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
  enc_params.realtime = IsNetworkUrl(cfg_.output);
  std::string chosen_encoder;
  std::string enc_err;
  AVCodecContext* venc = OpenOptimalH264Encoder(enc_params, &chosen_encoder, &enc_err);
  if (!venc) {
    avfilter_graph_free(&graph);
    fail_and_exit("open video encoder failed: " + enc_err);
    return;
  }

  // 4. Open FLV/RTMP output muxer (using FlvRtmpReassembler for RTMP).
  OutputHandle out;
  if (avformat_alloc_output_context2(&out.fmt, nullptr, cfg_.format.c_str(), cfg_.output.c_str()) < 0 || !out.fmt) {
    avcodec_free_context(&venc);
    avfilter_graph_free(&graph);
    fail_and_exit("avformat_alloc_output_context2 failed for " + cfg_.output);
    return;
  }
  out.fmt->interrupt_callback.callback = &ReplayPlayoutRunner::InterruptCallback;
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

  if (!(out.fmt->oformat->flags & AVFMT_NOFILE)) {
    AVDictionary* io_opts = nullptr;
    av_dict_set(&io_opts, "rw_timeout", "5000000", 0);
    AVIOInterruptCB cb{&ReplayPlayoutRunner::InterruptCallback, this};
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
  LOG(INFO) << "[replay-playout] LIVE " << inputs.size() << " clips ("
            << out_w << "x" << out_h << "@" << cfg_.fps << "fps, enc=" << chosen_encoder
            << ") -> " << cfg_.output;
  if (on_progress_) on_progress_(10);

  // 5. Demand-driven filtergraph execution loop:
  //    Pull from buffersink; on EAGAIN, feed whichever buffer source requested
  //    frames (via av_buffersrc_get_nb_failed_requests) so concat and xfade
  //    never deadlock and never buffer unnecessary clips in memory.
  AVFrame* decoded = av_frame_alloc();
  AVFrame* filtered = av_frame_alloc();
  AVPacket* out_pkt = av_packet_alloc();
  int64_t next_enc_pts = 0;
  std::string write_err;

  auto encode_and_mux = [&](AVFrame* frame) -> bool {
    if (frame) {
      if (frame->pts != AV_NOPTS_VALUE && sink_tb.num > 0 && sink_tb.den > 0) {
        const int64_t scaled = av_rescale_q(frame->pts, sink_tb, venc->time_base);
        frame->pts = std::max(next_enc_pts, scaled);
      } else {
        frame->pts = next_enc_pts;
      }
      next_enc_pts = frame->pts + 1;
      frame->pict_type = AV_PICTURE_TYPE_NONE;
    }
    const int sret = avcodec_send_frame(venc, frame);
    if (sret < 0 && sret != AVERROR_EOF) {
      write_err = "avcodec_send_frame failed: " + AvErrStr(sret);
      return false;
    }
    while (true) {
      const int rret = avcodec_receive_packet(venc, out_pkt);
      if (rret == AVERROR(EAGAIN) || rret == AVERROR_EOF) break;
      if (rret < 0) {
        write_err = "avcodec_receive_packet failed: " + AvErrStr(rret);
        return false;
      }
      out_pkt->stream_index = vstream->index;
      out_pkt->pos = -1;
      av_packet_rescale_ts(out_pkt, venc->time_base, vstream->time_base);
      const int wr = av_interleaved_write_frame(out.fmt, out_pkt);
      av_packet_unref(out_pkt);
      if (wr < 0) {
        write_err = "av_interleaved_write_frame failed: " + AvErrStr(wr);
        return false;
      }
      if (is_network_out && out.fmt->pb) avio_flush(out.fmt->pb);
    }
    return true;
  };

  std::vector<bool> src_eof_sent(inputs.size(), false);
  bool graph_eof = false;

  while (!cancel_.load(std::memory_order_relaxed) && !graph_eof && write_err.empty()) {
    if (paused_.load(std::memory_order_relaxed)) {
      SleepInterruptibleMs(50);
      continue;
    }

    const int gret = av_buffersink_get_frame(sink, filtered);
    if (gret >= 0) {
      const bool ok = encode_and_mux(filtered);
      av_frame_unref(filtered);
      if (!ok) break;
      continue;
    }
    if (gret == AVERROR_EOF) {
      graph_eof = true;
      break;
    }
    if (gret != AVERROR(EAGAIN)) {
      write_err = "av_buffersink_get_frame failed: " + AvErrStr(gret);
      break;
    }

    // Select the active input most urgently requested by the filtergraph.
    int chosen = -1;
    unsigned best_req = 0;
    for (size_t i = 0; i < inputs.size(); ++i) {
      if (!srcs[i] || src_eof_sent[i]) continue;
      const unsigned req = av_buffersrc_get_nb_failed_requests(srcs[i]);
      if (req > best_req) {
        best_req = req;
        chosen = static_cast<int>(i);
      }
    }
    if (chosen < 0) {
      for (size_t i = 0; i < inputs.size(); ++i) {
        if (srcs[i] && !src_eof_sent[i]) {
          chosen = static_cast<int>(i);
          break;
        }
      }
    }
    if (chosen < 0) {
      // All referenced inputs have already signaled EOF.
      break;
    }

    const size_t idx = static_cast<size_t>(chosen);
    const int got = inputs[idx]->ReadNextFrame(decoded);
    if (got > 0) {
      const int pret = av_buffersrc_add_frame_flags(srcs[idx], decoded, AV_BUFFERSRC_FLAG_KEEP_REF);
      av_frame_unref(decoded);
      if (pret < 0 && pret != AVERROR_EOF) {
        write_err = "av_buffersrc_add_frame_flags[" + std::to_string(idx) + "] failed: " +
                    AvErrStr(pret);
        break;
      }
      if (pret == AVERROR_EOF) {
        src_eof_sent[idx] = true;
        // Immediately release finished clip's HTTP socket and decoder memory.
        inputs[idx]->Close();
      }
    } else {
      av_frame_unref(decoded);
      const int eof_ret = av_buffersrc_add_frame_flags(srcs[idx], nullptr, 0);
      (void)eof_ret;
      src_eof_sent[idx] = true;
      inputs[idx]->Close();
    }
  }

  // Flush encoder on clean natural completion.
  if (write_err.empty() && !cancel_.load(std::memory_order_relaxed)) {
    encode_and_mux(nullptr);
    if (on_progress_) on_progress_(100);
  }

  av_frame_free(&decoded);
  av_frame_free(&filtered);
  av_packet_free(&out_pkt);
  out.Close(write_err.empty());
  avcodec_free_context(&venc);
  avfilter_graph_free(&graph);

  const bool cancelled = cancel_.load(std::memory_order_relaxed);
  if (on_done_) {
    if (write_err.empty() && (graph_eof || cancelled)) {
      on_done_(true, "");
    } else {
      on_done_(false, write_err.empty() ? "replay playout stopped unexpectedly" : write_err);
    }
  }
}

}  // namespace xmedia_bridge

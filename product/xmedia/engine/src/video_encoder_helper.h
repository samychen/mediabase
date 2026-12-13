// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_BRIDGE_VIDEO_ENCODER_HELPER_H_
#define XMEDIA_BRIDGE_VIDEO_ENCODER_HELPER_H_

#include <cstdint>
#include <string>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/avutil.h>
#include <libavutil/dict.h>
#include <libavutil/pixfmt.h>
}

#include "base/logging.h"

namespace xmedia_bridge {

struct H264EncoderParams {
  std::string requested_codec;  // e.g. "libx264", "h264_videotoolbox", "h264", ""
  int width = 1280;
  int height = 720;
  int fps = 30;
  int gop = 30;
  int bitrate_kbps = 4000;
  std::string preset = "veryfast";
  std::string tune = "zerolatency";
  std::string profile = "baseline";
  bool realtime = true;
};

// Opens an H.264 AVCodecContext with AV_CODEC_FLAG_GLOBAL_HEADER and YUV420P input.
// On Apple platforms, prefers hardware-accelerated `h264_videotoolbox` when the
// caller requests H.264/libx264 (unless software is explicitly forced via
// XMEDIA_FORCE_SW_ENCODE=1), transparently falling back to `libx264` if hardware
// encoding is unavailable or fails initialization (e.g. sandbox/headless/odd dims).
inline AVCodecContext* OpenOptimalH264Encoder(
    const H264EncoderParams& p,
    std::string* chosen_name_out,
    std::string* err_out) {
  auto av_err_str = [](int err) {
    char buf[AV_ERROR_MAX_STRING_SIZE] = {0};
    av_strerror(err, buf, sizeof(buf));
    return std::string(buf);
  };

  auto try_open = [&](const char* codec_name, bool is_videotoolbox, std::string* local_err)
      -> AVCodecContext* {
    const AVCodec* codec = avcodec_find_encoder_by_name(codec_name);
    if (!codec) {
      if (local_err) *local_err = std::string("encoder not found: ") + codec_name;
      return nullptr;
    }
    AVCodecContext* ctx = avcodec_alloc_context3(codec);
    if (!ctx) {
      if (local_err) *local_err = "avcodec_alloc_context3 failed";
      return nullptr;
    }
    ctx->width = p.width;
    ctx->height = p.height;
    ctx->pix_fmt = AV_PIX_FMT_YUV420P;
    ctx->time_base = AVRational{1, p.fps};
    ctx->framerate = AVRational{p.fps, 1};
    ctx->gop_size = p.gop;
    ctx->max_b_frames = 0;
    ctx->bit_rate = static_cast<int64_t>(p.bitrate_kbps) * 1000;
    ctx->rc_max_rate = static_cast<int64_t>(p.bitrate_kbps) * 1150;
    ctx->rc_buffer_size = static_cast<int>(static_cast<int64_t>(p.bitrate_kbps) * 1500);
    ctx->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;

    AVDictionary* opts = nullptr;
    if (is_videotoolbox) {
      av_dict_set(&opts, "realtime", p.realtime ? "1" : "0", 0);
      av_dict_set(&opts, "allow_sw", "1", 0);
      av_dict_set(&opts, "profile", p.profile.empty() ? "baseline" : p.profile.c_str(), 0);
    } else {
      if (!p.preset.empty()) av_dict_set(&opts, "preset", p.preset.c_str(), 0);
      if (!p.tune.empty()) av_dict_set(&opts, "tune", p.tune.c_str(), 0);
      if (!p.profile.empty()) av_dict_set(&opts, "profile", p.profile.c_str(), 0);
    }

    const int ret = avcodec_open2(ctx, codec, &opts);
    av_dict_free(&opts);
    if (ret < 0) {
      if (local_err) *local_err = std::string(codec_name) + ": " + av_err_str(ret);
      avcodec_free_context(&ctx);
      return nullptr;
    }
    if (chosen_name_out) *chosen_name_out = codec_name;
    return ctx;
  };

  const bool wants_h264 = p.requested_codec.empty() ||
                          p.requested_codec == "libx264" ||
                          p.requested_codec == "h264" ||
                          p.requested_codec == "h264_videotoolbox";

#if defined(__APPLE__)
  const char* force_sw = std::getenv("XMEDIA_FORCE_SW_ENCODE");
  const bool allow_hw = !(force_sw && std::string(force_sw) == "1");
  if (wants_h264 && allow_hw) {
    std::string hw_err;
    if (AVCodecContext* hw = try_open("h264_videotoolbox", true, &hw_err)) {
      return hw;
    }
    LOG(INFO) << "[xmedia-bridge] h264_videotoolbox unavailable (" << hw_err
              << "), falling back to libx264";
  }
#endif

  std::string primary = p.requested_codec.empty() ? "libx264" : p.requested_codec;
  if (primary == "h264_videotoolbox" || primary == "h264") {
    primary = "libx264";
  }
  std::string sw_err;
  if (AVCodecContext* sw = try_open(primary.c_str(), false, &sw_err)) {
    return sw;
  }

  // Final fallback to generic AV_CODEC_ID_H264 encoder if requested name differed.
  if (wants_h264) {
    const AVCodec* fallback = avcodec_find_encoder(AV_CODEC_ID_H264);
    if (fallback && fallback->name && primary != fallback->name) {
      std::string fb_err;
      if (AVCodecContext* fb = try_open(fallback->name, false, &fb_err)) {
        return fb;
      }
      sw_err += "; " + fb_err;
    }
  }

  if (err_out) *err_out = sw_err.empty() ? ("video encoder unavailable: " + primary) : sw_err;
  return nullptr;
}

}  // namespace xmedia_bridge

#endif  // XMEDIA_BRIDGE_VIDEO_ENCODER_HELPER_H_

// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_BRIDGE_VIDEO_ENCODER_HELPER_H_
#define XMEDIA_BRIDGE_VIDEO_ENCODER_HELPER_H_

#include <cstdint>
#include <cstdlib>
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
  std::string requested_codec;  // e.g. "libx264", "h264_videotoolbox", "h264_nvenc", "hevc", "hevc_nvenc"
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

namespace detail {

inline bool EndsWith(const std::string& s, const char* suffix) {
  const std::string suf(suffix);
  return s.size() >= suf.size() &&
         s.compare(s.size() - suf.size(), suf.size(), suf) == 0;
}

// Maps libx264/libx265 preset names to modern FFmpeg NVENC presets (p1..p7).
inline std::string MapNvencPreset(const std::string& preset, bool realtime) {
  if (preset.size() == 2 && preset[0] == 'p' && preset[1] >= '1' && preset[1] <= '7') {
    return preset;
  }
  if (preset == "ultrafast" || preset == "superfast") return "p1";
  if (preset == "veryfast") return realtime ? "p2" : "p3";
  if (preset == "faster") return "p3";
  if (preset == "fast" || preset == "medium" || preset.empty()) return realtime ? "p3" : "p4";
  if (preset == "slow") return "p5";
  if (preset == "slower") return "p6";
  if (preset == "veryslow") return "p7";
  return "p4";
}

inline bool CodecSupportsPixFmt(const AVCodec* codec, AVPixelFormat fmt) {
  if (!codec) return true;
#if LIBAVCODEC_VERSION_INT >= AV_VERSION_INT(61, 13, 100)
  const void* fmts_ptr = nullptr;
  int num_fmts = 0;
  if (avcodec_get_supported_config(
          nullptr, codec, AV_CODEC_CONFIG_PIX_FORMAT, 0, &fmts_ptr, &num_fmts) < 0 ||
      !fmts_ptr || num_fmts <= 0) {
    return true;
  }
  const auto* fmts = static_cast<const AVPixelFormat*>(fmts_ptr);
  for (int i = 0; i < num_fmts; ++i) {
    if (fmts[i] == fmt) return true;
  }
  return false;
#else
  if (!codec->pix_fmts) return true;
  for (const AVPixelFormat* p = codec->pix_fmts; *p != AV_PIX_FMT_NONE; ++p) {
    if (*p == fmt) return true;
  }
  return false;
#endif
}

}  // namespace detail

// Opens an H.264 or HEVC AVCodecContext with AV_CODEC_FLAG_GLOBAL_HEADER and YUV420P input.
// - On Apple platforms, prefers `h264_videotoolbox` / `hevc_videotoolbox`.
// - On Linux platforms, prefers NVIDIA NVENC (`h264_nvenc` / `hevc_nvenc`), then
//   QSV (`h264_qsv` / `hevc_qsv`) if YUV420P input is accepted by the build.
// Hardware encoding can be disabled via XMEDIA_FORCE_SW_ENCODE=1, or overridden
// on Linux via XMEDIA_HW_ENCODER=(nvenc|qsv|none). Transparently falls back to
// `libx264` / `libx265` if hardware initialization fails.
inline AVCodecContext* OpenOptimalH264Encoder(
    const H264EncoderParams& p,
    std::string* chosen_name_out,
    std::string* err_out) {
  auto av_err_str = [](int err) {
    char buf[AV_ERROR_MAX_STRING_SIZE] = {0};
    av_strerror(err, buf, sizeof(buf));
    return std::string(buf);
  };

  const bool wants_hevc = p.requested_codec == "hevc" ||
                          p.requested_codec == "h265" ||
                          p.requested_codec == "libx265" ||
                          p.requested_codec == "hevc_videotoolbox" ||
                          p.requested_codec == "hevc_nvenc" ||
                          p.requested_codec == "hevc_vaapi" ||
                          p.requested_codec == "hevc_qsv" ||
                          p.requested_codec == "hevc_amf";
  const bool wants_h264 = !wants_hevc &&
                          (p.requested_codec.empty() ||
                           p.requested_codec == "libx264" ||
                           p.requested_codec == "h264" ||
                           p.requested_codec == "avc" ||
                           p.requested_codec == "h264_videotoolbox" ||
                           p.requested_codec == "h264_nvenc" ||
                           p.requested_codec == "h264_vaapi" ||
                           p.requested_codec == "h264_qsv" ||
                           p.requested_codec == "h264_amf");

  auto try_open = [&](const char* codec_name, std::string* local_err)
      -> AVCodecContext* {
    const AVCodec* codec = avcodec_find_encoder_by_name(codec_name);
    if (!codec) {
      if (local_err) *local_err = std::string("encoder not found: ") + codec_name;
      return nullptr;
    }
    if (!detail::CodecSupportsPixFmt(codec, AV_PIX_FMT_YUV420P)) {
      if (local_err) {
        *local_err = std::string(codec_name) + ": does not accept YUV420P software frames directly";
      }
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

    // HEVC does not have a "baseline" profile; normalize to "main".
    const std::string effective_profile =
        wants_hevc
            ? ((p.profile.empty() || p.profile == "baseline") ? "main" : p.profile)
            : (p.profile.empty() ? "baseline" : p.profile);

    const std::string name_str(codec_name);
    const bool is_videotoolbox = detail::EndsWith(name_str, "_videotoolbox");
    const bool is_nvenc = detail::EndsWith(name_str, "_nvenc");
    const bool is_qsv = detail::EndsWith(name_str, "_qsv");
    const bool is_vaapi = detail::EndsWith(name_str, "_vaapi");
    const bool is_amf = detail::EndsWith(name_str, "_amf");

    AVDictionary* opts = nullptr;
    if (is_videotoolbox) {
      av_dict_set(&opts, "realtime", p.realtime ? "1" : "0", 0);
      av_dict_set(&opts, "allow_sw", "1", 0);
      av_dict_set(&opts, "profile", effective_profile.c_str(), 0);
    } else if (is_nvenc) {
      const std::string nv_preset = detail::MapNvencPreset(p.preset, p.realtime);
      av_dict_set(&opts, "preset", nv_preset.c_str(), 0);
      av_dict_set(&opts, "tune", p.realtime ? "ll" : "hq", 0);
      av_dict_set(&opts, "rc", "vbr", 0);
      if (p.realtime) {
        av_dict_set(&opts, "zerolatency", "1", 0);
      }
      av_dict_set(&opts, "forced-idr", "1", 0);
      av_dict_set(&opts, "spatial-aq", "1", 0);
      if (!effective_profile.empty()) {
        av_dict_set(&opts, "profile", effective_profile.c_str(), 0);
      }
    } else if (is_qsv) {
      av_dict_set(&opts, "preset", p.realtime ? "veryfast" : "medium", 0);
      if (!effective_profile.empty()) {
        av_dict_set(&opts, "profile", effective_profile.c_str(), 0);
      }
    } else if (is_vaapi || is_amf) {
      if (!effective_profile.empty()) {
        av_dict_set(&opts, "profile", effective_profile.c_str(), 0);
      }
    } else {
      if (!p.preset.empty()) av_dict_set(&opts, "preset", p.preset.c_str(), 0);
      if (!p.tune.empty()) av_dict_set(&opts, "tune", p.tune.c_str(), 0);
      if (!effective_profile.empty()) av_dict_set(&opts, "profile", effective_profile.c_str(), 0);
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

  const char* force_sw = std::getenv("XMEDIA_FORCE_SW_ENCODE");
  const bool allow_hw = !(force_sw && std::string(force_sw) == "1");

  // If the caller explicitly requested a specific hardware encoder (e.g. h264_nvenc),
  // try it first before platform auto-probing.
  const bool explicit_hw =
      detail::EndsWith(p.requested_codec, "_videotoolbox") ||
      detail::EndsWith(p.requested_codec, "_nvenc") ||
      detail::EndsWith(p.requested_codec, "_qsv") ||
      detail::EndsWith(p.requested_codec, "_vaapi") ||
      detail::EndsWith(p.requested_codec, "_amf");
  if (explicit_hw && allow_hw) {
    std::string hw_err;
    if (AVCodecContext* hw = try_open(p.requested_codec.c_str(), &hw_err)) {
      return hw;
    }
    LOG(INFO) << "[xmedia-bridge] requested hardware encoder " << p.requested_codec
              << " unavailable (" << hw_err << "), falling back";
  }

#if defined(__APPLE__)
  if ((wants_h264 || wants_hevc) && allow_hw) {
    const char* hw_name = wants_hevc ? "hevc_videotoolbox" : "h264_videotoolbox";
    const char* sw_name = wants_hevc ? "libx265" : "libx264";
    if (p.requested_codec != hw_name) {
      std::string hw_err;
      if (AVCodecContext* hw = try_open(hw_name, &hw_err)) {
        return hw;
      }
      LOG(INFO) << "[xmedia-bridge] " << hw_name << " unavailable (" << hw_err
                << "), falling back to " << sw_name;
    }
  }
#elif defined(__linux__)
  if ((wants_h264 || wants_hevc) && allow_hw) {
    const char* hw_env = std::getenv("XMEDIA_HW_ENCODER");
    const std::string pref = hw_env ? std::string(hw_env) : std::string();
    if (pref != "none" && pref != "sw") {
      const char* candidates[2] = {nullptr, nullptr};
      int count = 0;
      if (pref == "qsv") {
        candidates[count++] = wants_hevc ? "hevc_qsv" : "h264_qsv";
      } else if (pref == "nvenc") {
        candidates[count++] = wants_hevc ? "hevc_nvenc" : "h264_nvenc";
      } else {
        candidates[count++] = wants_hevc ? "hevc_nvenc" : "h264_nvenc";
        candidates[count++] = wants_hevc ? "hevc_qsv" : "h264_qsv";
      }
      for (int i = 0; i < count; ++i) {
        const char* hw_name = candidates[i];
        if (!hw_name || p.requested_codec == hw_name) continue;
        std::string hw_err;
        if (AVCodecContext* hw = try_open(hw_name, &hw_err)) {
          LOG(INFO) << "[xmedia-bridge] Linux hardware encoder active: " << hw_name;
          return hw;
        }
        LOG(INFO) << "[xmedia-bridge] " << hw_name << " unavailable (" << hw_err << ")";
      }
    }
  }
#endif

  std::string primary = p.requested_codec.empty() ? "libx264" : p.requested_codec;
  if (primary == "h264_videotoolbox" || primary == "h264_nvenc" ||
      primary == "h264_vaapi" || primary == "h264_qsv" ||
      primary == "h264_amf" || primary == "h264" || primary == "avc") {
    primary = "libx264";
  } else if (primary == "hevc_videotoolbox" || primary == "hevc_nvenc" ||
             primary == "hevc_vaapi" || primary == "hevc_qsv" ||
             primary == "hevc_amf" || primary == "hevc" || primary == "h265") {
    primary = "libx265";
  }
  std::string sw_err;
  if (AVCodecContext* sw = try_open(primary.c_str(), &sw_err)) {
    return sw;
  }

  // Final fallback to generic encoder for the requested codec family if name differed.
  if (wants_h264 || wants_hevc) {
    const AVCodec* fallback = avcodec_find_encoder(wants_hevc ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264);
    if (fallback && fallback->name && primary != fallback->name) {
      std::string fb_err;
      if (AVCodecContext* fb = try_open(fallback->name, &fb_err)) {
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

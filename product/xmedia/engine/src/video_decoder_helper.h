// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_BRIDGE_VIDEO_DECODER_HELPER_H_
#define XMEDIA_BRIDGE_VIDEO_DECODER_HELPER_H_

#include <cstdlib>
#include <string>
#include <string_view>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/avutil.h>
#include <libavutil/buffer.h>
#include <libavutil/frame.h>
#include <libavutil/hwcontext.h>
#include <libavutil/pixfmt.h>
}

#include "base/logging.h"

namespace xmedia_bridge {

// Lightweight RAII helper that attaches platform hardware video decoding
// (VideoToolbox on macOS; CUDA/NVDEC -> VAAPI -> QSV on Linux) to an
// AVCodecContext before avcodec_open2(), with transparent fallback to CPU
// software decode when hardware decode is unavailable, unsupported by the
// codec, or disabled via XMEDIA_FORCE_SW_DECODE=1.
class HwVideoDecoder {
 public:
  HwVideoDecoder() = default;
  ~HwVideoDecoder() { Reset(); }

  HwVideoDecoder(const HwVideoDecoder&) = delete;
  HwVideoDecoder& operator=(const HwVideoDecoder&) = delete;

  void Reset() {
    if (hw_device_ctx_) {
      av_buffer_unref(&hw_device_ctx_);
    }
    hw_pix_fmt_ = AV_PIX_FMT_NONE;
    device_type_ = AV_HWDEVICE_TYPE_NONE;
    active_ = false;
  }

  // Must be called after avcodec_parameters_to_context() and before avcodec_open2().
  // Returns true if hardware decoding was attached; false means caller proceeds with SW decode.
  bool Attach(AVCodecContext* ctx, const AVCodec* dec, const char* tag = "hwdec") {
    Reset();
    if (!ctx || !dec) return false;

    const char* force_sw = std::getenv("XMEDIA_FORCE_SW_DECODE");
    if (force_sw && std::string_view(force_sw) == "1") return false;

    AVHWDeviceType candidates[4] = {
        AV_HWDEVICE_TYPE_NONE, AV_HWDEVICE_TYPE_NONE,
        AV_HWDEVICE_TYPE_NONE, AV_HWDEVICE_TYPE_NONE};
    int candidate_count = 0;

#if defined(__APPLE__)
    candidates[candidate_count++] = AV_HWDEVICE_TYPE_VIDEOTOOLBOX;
#elif defined(__linux__)
    const char* pref_env = std::getenv("XMEDIA_HW_DECODE");
    const std::string_view pref = pref_env ? std::string_view(pref_env) : std::string_view();
    if (pref == "none" || pref == "sw") {
      return false;
    } else if (pref == "cuda" || pref == "nvdec") {
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_CUDA;
    } else if (pref == "vaapi") {
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_VAAPI;
    } else if (pref == "qsv") {
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_QSV;
    } else {
      // Default Linux priority: NVIDIA NVDEC (CUDA) -> VAAPI -> Intel QSV.
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_CUDA;
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_VAAPI;
      candidates[candidate_count++] = AV_HWDEVICE_TYPE_QSV;
    }
#else
    return false;
#endif

    for (int c = 0; c < candidate_count; ++c) {
      const AVHWDeviceType target_type = candidates[c];
      if (target_type == AV_HWDEVICE_TYPE_NONE) continue;

      AVPixelFormat matched_fmt = AV_PIX_FMT_NONE;
      for (int i = 0;; ++i) {
        const AVCodecHWConfig* cfg = avcodec_get_hw_config(dec, i);
        if (!cfg) break;
        if ((cfg->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX) &&
            cfg->device_type == target_type) {
          matched_fmt = cfg->pix_fmt;
          break;
        }
      }
      if (matched_fmt == AV_PIX_FMT_NONE) continue;

      const char* device_arg = nullptr;
      if (target_type == AV_HWDEVICE_TYPE_VAAPI) {
        const char* vaapi_dev = std::getenv("XMEDIA_VAAPI_DEVICE");
        if (vaapi_dev && *vaapi_dev) device_arg = vaapi_dev;
      } else if (target_type == AV_HWDEVICE_TYPE_CUDA) {
        const char* cuda_dev = std::getenv("XMEDIA_CUDA_DEVICE");
        if (cuda_dev && *cuda_dev) device_arg = cuda_dev;
      }

      AVBufferRef* dev = nullptr;
      const int ret = av_hwdevice_ctx_create(&dev, target_type, device_arg, nullptr, 0);
      if (ret < 0 || !dev) {
        char buf[AV_ERROR_MAX_STRING_SIZE] = {0};
        av_strerror(ret, buf, sizeof(buf));
        const char* type_name = av_hwdevice_get_type_name(target_type);
        LOG(INFO) << "[" << tag << "] hardware decode (" << (type_name ? type_name : "unknown")
                  << ") unavailable (" << buf << ")";
        continue;
      }

      hw_device_ctx_ = dev;
      hw_pix_fmt_ = matched_fmt;
      device_type_ = target_type;
      ctx->hw_device_ctx = av_buffer_ref(hw_device_ctx_);
      ctx->opaque = this;
      ctx->get_format = &HwVideoDecoder::SelectHwFormat;
      active_ = true;
      const char* type_name = av_hwdevice_get_type_name(target_type);
      LOG(INFO) << "[" << tag << "] hardware decode active: " << (type_name ? type_name : "hw");
      return true;
    }

    return false;
  }

  // If |decoded| is a hardware surface matching this decoder's hw_pix_fmt,
  // transfers it into |sw_scratch| (copying timestamps/props) and returns |sw_scratch|.
  // Otherwise returns |decoded| directly with zero overhead.
  AVFrame* EnsureSwFrame(AVFrame* decoded, AVFrame* sw_scratch) const {
    if (!decoded) return nullptr;
    if (hw_pix_fmt_ == AV_PIX_FMT_NONE || decoded->format != hw_pix_fmt_) {
      return decoded;
    }
    if (!sw_scratch) return nullptr;
    av_frame_unref(sw_scratch);
    if (av_hwframe_transfer_data(sw_scratch, decoded, 0) < 0) {
      av_frame_unref(sw_scratch);
      return nullptr;
    }
    av_frame_copy_props(sw_scratch, decoded);
    return sw_scratch;
  }

  bool active() const { return active_; }
  AVHWDeviceType device_type() const { return device_type_; }
  const char* device_type_name() const {
    return device_type_ == AV_HWDEVICE_TYPE_NONE ? "none" : av_hwdevice_get_type_name(device_type_);
  }

 private:
  static AVPixelFormat SelectHwFormat(AVCodecContext* ctx,
                                      const AVPixelFormat* pix_fmts) {
    const auto* self = static_cast<const HwVideoDecoder*>(ctx->opaque);
    if (self && self->hw_pix_fmt_ != AV_PIX_FMT_NONE) {
      for (const AVPixelFormat* p = pix_fmts; *p != AV_PIX_FMT_NONE; ++p) {
        if (*p == self->hw_pix_fmt_) return *p;
      }
    }
    return pix_fmts[0];
  }

  AVBufferRef* hw_device_ctx_ = nullptr;
  AVPixelFormat hw_pix_fmt_ = AV_PIX_FMT_NONE;
  AVHWDeviceType device_type_ = AV_HWDEVICE_TYPE_NONE;
  bool active_ = false;
};

}  // namespace xmedia_bridge

#endif  // XMEDIA_BRIDGE_VIDEO_DECODER_HELPER_H_

// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.
//
// xmedia-composer — live video + transparent CEF/OGraf HTML overlay compositor.
//
// Spawned by xmedia-bridge for `compose.start` jobs. Composites two GPU layers
// inside an offscreen GlScene:
//   * z = 0:  base video source (decoded via FFmpeg from local file or live URL)
//   * z = 10: live transparent CEF OSR frame (bake_virtual_time = false;
//             transparent pixels preserve alpha so the hollow center shows the
//             base video untouched while borders/scoreboards alpha-blend on top)
//
// Hot-control protocol on stdin (non-blocking reader thread):
//   OVERLAY_DATA\t<json>      -> layer.SetHtmlData(json)
//   OVERLAY_ACTION\t<json>    -> layer.SetHtmlData({"__ografAction":...})
//   OVERLAY_VISIBLE\t0|1      -> scene->SetLayerVisible(overlay_layer, bool)
//   OVERLAY_URL\t<url>        -> reload overlay URL on live CEF layer
//   STOP                      -> graceful shutdown
//
// Structured status on stderr:
//   STATUS\t<stage>\t<frames>
//
// Live RTMP outputs pin libx264 baseline / bf=0 / gop=25 so MediaMTX WebRTC
// WHEP playback decodes immediately without black frames.

#define GLFW_INCLUDE_NONE
#include <GLFW/glfw3.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include "base/logging.h"
#include "media/base/audio_buffer.h"
#include "media/base/video_frame.h"
#include "media/cef/cef_app.h"
#include "media/cef/cef_layer_source.h"
#include "media/cef/cef_runtime.h"
#include "media/ffmpeg/audio_convert.h"
#include "media/ffmpeg/av_includes.h"
#include "media/ffmpeg/compat.h"
#include "media/ffmpeg/video_convert.h"
#include "media/gl/gl_present.h"
#include "media/gl/gl_scene.h"
#include "media/media_export.h"
#include "media/transcode/ffmpeg_audio_encoder.h"
#include "media/transcode/ffmpeg_encode_muxer.h"
#include "media/transcode/ffmpeg_video_encoder.h"

extern "C" {
#include <libavutil/audio_fifo.h>
}
#include "platform/glfw/glfw_gl_context.h"
#include "include/cef_app.h"
#include "include/wrapper/cef_library_loader.h"
#include "render/gl/gl_api.h"

#if !(defined(XMEDIA_HAS_CEF) && XMEDIA_HAS_CEF)
int main() {
  std::fprintf(stderr, "xmedia-composer: built without XMEDIA_ENABLE_CEF\n");
  return 1;
}
#else

namespace ff = xmedia::media::ffmpeg;

namespace xmedia::cef {
bool LoadFrameworkForHelperProcess() {
  static std::unique_ptr<CefScopedLibraryLoader> loader;
  if (!loader) {
    loader = std::make_unique<CefScopedLibraryLoader>();
  }
  return loader->LoadInHelper();
}
}  // namespace xmedia::cef

namespace {

using namespace xmedia;        // NOLINT -- product CLI, not the SDK.
using namespace xmedia::media; // NOLINT

std::atomic<bool> g_stop{false};

void OnSignal(int) { g_stop.store(true); }

constexpr int kExitOk = 0;
constexpr int kExitFailure = 1;
constexpr int kExitUsage = 2;
constexpr int kExitCancelled = 3;

struct Args {
  std::string input;
  std::string overlay_url;
  std::string out;
  std::string format = "flv";
  int width = 1280;
  int height = 720;
  int fps = 25;
  int gop = 25;
  std::string vcodec = "libx264";
  std::string preset = "veryfast";
  bool audio = true;
  std::string acodec = "aac";
  int abitrate_kbps = 128;
  std::string data_json;
  bool visible = true;
  bool loop_file = true;
};

Args ParseArgs(int argc, char** argv) {
  Args a;
  for (int i = 1; i < argc; ++i) {
    const std::string v = i + 1 < argc ? argv[i + 1] : "";
    if (std::strcmp(argv[i], "--input") == 0 && !v.empty()) a.input = v, ++i;
    else if ((std::strcmp(argv[i], "--overlay") == 0 || std::strcmp(argv[i], "--overlay-url") == 0) && !v.empty()) a.overlay_url = v, ++i;
    else if (std::strcmp(argv[i], "--out") == 0 && !v.empty()) a.out = v, ++i;
    else if (std::strcmp(argv[i], "--format") == 0 && !v.empty()) a.format = v, ++i;
    else if (std::strcmp(argv[i], "--width") == 0) a.width = std::max(128, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--height") == 0) a.height = std::max(64, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--fps") == 0) a.fps = std::clamp(std::atoi(v.c_str()), 1, 60), ++i;
    else if (std::strcmp(argv[i], "--gop") == 0) a.gop = std::max(1, std::atoi(v.c_str())), ++i;
    else if ((std::strcmp(argv[i], "--vcodec") == 0 || std::strcmp(argv[i], "--codec") == 0) && !v.empty()) a.vcodec = v, ++i;
    else if (std::strcmp(argv[i], "--preset") == 0 && !v.empty()) a.preset = v, ++i;
    else if (std::strcmp(argv[i], "--audio") == 0) a.audio = v != "0", ++i;
    else if (std::strcmp(argv[i], "--acodec") == 0 && !v.empty()) a.acodec = v, ++i;
    else if (std::strcmp(argv[i], "--abitrate") == 0) a.abitrate_kbps = std::max(32, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--data") == 0 && !v.empty()) a.data_json = v, ++i;
    else if (std::strcmp(argv[i], "--visible") == 0) a.visible = v != "0", ++i;
    else if (std::strcmp(argv[i], "--loop") == 0) a.loop_file = v != "0", ++i;
  }
  // Keep width/height even for YUV420p encoding.
  a.width = (a.width / 2) * 2;
  a.height = (a.height / 2) * 2;
  return a;
}

bool IsNetworkUrl(std::string_view url) {
  const size_t scheme = url.find("://");
  return scheme != std::string_view::npos && scheme > 0;
}

void EmitStatus(std::string_view stage, int64_t frames) {
  std::fprintf(stderr, "STATUS\t%.*s\t%lld\n",
               static_cast<int>(stage.size()), stage.data(),
               static_cast<long long>(frames));
}

struct ControlCmd {
  std::string kind;
  std::string payload;
};

struct ControlQueue {
  std::mutex mutex;
  std::deque<ControlCmd> queue;

  void Push(std::string kind, std::string payload) {
    std::lock_guard<std::mutex> lk(mutex);
    queue.push_back(ControlCmd{std::move(kind), std::move(payload)});
  }

  std::vector<ControlCmd> Drain() {
    std::lock_guard<std::mutex> lk(mutex);
    std::vector<ControlCmd> out;
    out.reserve(queue.size());
    while (!queue.empty()) {
      out.push_back(std::move(queue.front()));
      queue.pop_front();
    }
    return out;
  }
};

// Simple FFmpeg media decoder (video + optional audio) for the z=0 base layer.
class BaseVideoReader {
 public:
  BaseVideoReader() = default;
  ~BaseVideoReader() { Close(); }

  bool Open(const std::string& input, int target_w, int target_h, bool loop_file,
            bool enable_audio) {
    input_ = input;
    target_w_ = target_w;
    target_h_ = target_h;
    loop_file_ = loop_file && !IsNetworkUrl(input);

    AVDictionary* opts = nullptr;
    if (IsNetworkUrl(input)) {
      av_dict_set(&opts, "rw_timeout", "5000000", 0);
      av_dict_set(&opts, "stimeout", "5000000", 0);
    }
    const int open_ret = avformat_open_input(&fmt_, input.c_str(), nullptr, &opts);
    av_dict_free(&opts);
    if (open_ret < 0 || !fmt_) return false;
    if (avformat_find_stream_info(fmt_, nullptr) < 0) {
      Close();
      return false;
    }
    video_stream_ = av_find_best_stream(fmt_, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    if (video_stream_ < 0) {
      Close();
      return false;
    }
    AVStream* st = fmt_->streams[video_stream_];
    const AVCodec* dec = avcodec_find_decoder(st->codecpar->codec_id);
    if (!dec) {
      Close();
      return false;
    }
    dec_ = avcodec_alloc_context3(dec);
    if (!dec_ || avcodec_parameters_to_context(dec_, st->codecpar) < 0 ||
        avcodec_open2(dec_, dec, nullptr) < 0) {
      Close();
      return false;
    }
    if (enable_audio) {
      audio_stream_ = av_find_best_stream(fmt_, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
      if (audio_stream_ >= 0) {
        AVStream* ast = fmt_->streams[audio_stream_];
        const AVCodec* adec = avcodec_find_decoder(ast->codecpar->codec_id);
        if (adec) {
          aud_dec_ = avcodec_alloc_context3(adec);
          if (aud_dec_ && avcodec_parameters_to_context(aud_dec_, ast->codecpar) >= 0 &&
              avcodec_open2(aud_dec_, adec, nullptr) >= 0) {
            aud_raw_ = av_frame_alloc();
            aud_fifo_ = av_audio_fifo_alloc(AV_SAMPLE_FMT_FLTP, 2, 48000);
          }
        }
        if (!aud_dec_ || !aud_raw_ || !aud_fifo_) {
          std::fprintf(stderr, "xmedia-composer: audio decoder init failed, continuing video-only\n");
          if (aud_fifo_) { av_audio_fifo_free(aud_fifo_); aud_fifo_ = nullptr; }
          if (aud_raw_) av_frame_free(&aud_raw_);
          if (aud_dec_) avcodec_free_context(&aud_dec_);
          audio_stream_ = -1;
        }
      }
    }
    pkt_ = av_packet_alloc();
    raw_ = av_frame_alloc();
    return pkt_ != nullptr && raw_ != nullptr;
  }

  bool has_audio() const { return aud_dec_ != nullptr && aud_fifo_ != nullptr; }

  // Decodes the next video frame into an I420 VideoFrame scaled to target_w_ x target_h_.
  // Also demuxes/decodes/resamples any interleaved audio packets into aud_fifo_.
  // Returns nullptr on EOF (unless loop_file_ is enabled) or transient read failure.
  xmedia::base::scoped_refptr<VideoFrame> NextFrame(int64_t pts_ms, int64_t dur_ms) {
    if (!fmt_ || !dec_ || !pkt_ || !raw_) return nullptr;
    int video_packets = 0;
    for (int reads = 0; reads < 2048; ++reads) {
      const int recv = avcodec_receive_frame(dec_, raw_);
      if (recv == 0) {
        return ConvertToVideoFrame(pts_ms, dur_ms);
      }
      if (recv != AVERROR(EAGAIN) && recv != AVERROR_EOF) {
        std::fprintf(stderr, "xmedia-composer: avcodec_receive_frame failed: %d\n", recv);
        return nullptr;
      }
      const int read_ret = av_read_frame(fmt_, pkt_);
      if (read_ret < 0) {
        if (loop_file_) {
          av_seek_frame(fmt_, -1, 0, AVSEEK_FLAG_BACKWARD);
          avcodec_flush_buffers(dec_);
          if (aud_dec_) avcodec_flush_buffers(aud_dec_);
          continue;
        }
        return nullptr;
      }
      if (pkt_->stream_index == video_stream_) {
        const int sret = avcodec_send_packet(dec_, pkt_);
        if (sret < 0 && sret != AVERROR(EAGAIN)) {
          std::fprintf(stderr, "xmedia-composer: avcodec_send_packet failed: %d\n", sret);
        }
        if (++video_packets >= 256) {
          std::fprintf(stderr, "xmedia-composer: too many video packets without decoded frame\n");
          av_packet_unref(pkt_);
          return nullptr;
        }
      } else if (has_audio() && pkt_->stream_index == audio_stream_) {
        if (avcodec_send_packet(aud_dec_, pkt_) >= 0) {
          while (avcodec_receive_frame(aud_dec_, aud_raw_) == 0) {
            PushAudioFrame(*aud_raw_);
          }
        }
      }
      av_packet_unref(pkt_);
    }
    std::fprintf(stderr, "xmedia-composer: NextFrame exceeded max reads\n");
    return nullptr;
  }

  std::vector<xmedia::base::scoped_refptr<AudioBuffer>> PopAudioBuffers(int frame_size,
                                                                       bool flush_all) {
    std::vector<xmedia::base::scoped_refptr<AudioBuffer>> out;
    if (!has_audio() || frame_size <= 0) return out;
    if (flush_all) {
      avcodec_send_packet(aud_dec_, nullptr);
      while (avcodec_receive_frame(aud_dec_, aud_raw_) == 0) {
        PushAudioFrame(*aud_raw_);
      }
      if (aud_conv_.Configured()) {
        for (auto& f : aud_conv_.Flush()) {
          av_audio_fifo_write(aud_fifo_, reinterpret_cast<void**>(f->data), f->nb_samples);
        }
      }
    }
    while (av_audio_fifo_size(aud_fifo_) >= frame_size ||
           (flush_all && av_audio_fifo_size(aud_fifo_) > 0)) {
      const int n = std::min(frame_size, av_audio_fifo_size(aud_fifo_));
      std::vector<uint8_t> data(static_cast<size_t>(n) * 2 * sizeof(float));
      void* ptrs[2] = {data.data(), data.data() + static_cast<size_t>(n) * sizeof(float)};
      if (av_audio_fifo_read(aud_fifo_, ptrs, n) < n) break;
      const int64_t pts_us = audio_pts_samples_ * 1000000LL / 48000;
      const int64_t dur_us = static_cast<int64_t>(n) * 1000000LL / 48000;
      out.push_back(AudioBuffer::Create(
          SampleFormat::kF32P, ChannelLayout::kStereo, 2, 48000, n,
          xmedia::base::Microseconds(pts_us),
          xmedia::base::Microseconds(dur_us), 0, std::move(data)));
      audio_pts_samples_ += n;
    }
    return out;
  }

  void Close() {
    converter_.Reset();
    aud_conv_.Reset();
    if (aud_fifo_) { av_audio_fifo_free(aud_fifo_); aud_fifo_ = nullptr; }
    if (aud_raw_) av_frame_free(&aud_raw_);
    if (aud_dec_) avcodec_free_context(&aud_dec_);
    if (raw_) av_frame_free(&raw_);
    if (pkt_) av_packet_free(&pkt_);
    if (dec_) avcodec_free_context(&dec_);
    if (fmt_) avformat_close_input(&fmt_);
    video_stream_ = -1;
    audio_stream_ = -1;
  }

 private:
  void PushAudioFrame(const AVFrame& raw) {
    const int in_ch = raw.ch_layout.nb_channels > 0 ? raw.ch_layout.nb_channels : 2;
    if (raw.sample_rate <= 0 || raw.format < 0) return;
    if (!aud_conv_.Configure(raw.sample_rate, in_ch,
                             static_cast<AVSampleFormat>(raw.format),
                             48000, 2, AV_SAMPLE_FMT_FLTP)) {
      return;
    }
    for (auto& f : aud_conv_.Push(raw)) {
      av_audio_fifo_write(aud_fifo_, reinterpret_cast<void**>(f->data), f->nb_samples);
    }
  }

  xmedia::base::scoped_refptr<VideoFrame> ConvertToVideoFrame(int64_t pts_ms, int64_t dur_ms) {
    if (raw_->width <= 0 || raw_->height <= 0 || raw_->format < 0) return nullptr;
    if (!converter_.Configure(raw_->width, raw_->height,
                              static_cast<AVPixelFormat>(raw_->format),
                              target_w_, target_h_, AV_PIX_FMT_YUV420P)) {
      std::fprintf(stderr, "xmedia-composer: VideoConverter::Configure failed (%dx%d fmt=%d -> %dx%d)\n",
                   raw_->width, raw_->height, raw_->format, target_w_, target_h_);
      return nullptr;
    }
    auto out = VideoFrame::CreateBlackFrame(
        VideoFormat::kI420, Size{target_w_, target_h_},
        Size{target_w_, target_h_}, Rational{1, 1},
        xmedia::base::Milliseconds(pts_ms),
        xmedia::base::Milliseconds(dur_ms), 0);
    std::vector<uint8_t*> dst(4, nullptr);
    std::vector<int> dst_ls(4, 0);
    dst[0] = out->mutable_data(VideoFrame::kYPlane).data();
    dst_ls[0] = out->stride(VideoFrame::kYPlane);
    dst[1] = out->mutable_data(VideoFrame::kUPlane).data();
    dst_ls[1] = out->stride(VideoFrame::kUPlane);
    dst[2] = out->mutable_data(VideoFrame::kVPlane).data();
    dst_ls[2] = out->stride(VideoFrame::kVPlane);
    if (!converter_.Convert(*raw_, dst.data(), dst_ls.data())) {
      std::fprintf(stderr, "xmedia-composer: VideoConverter::Convert failed (%dx%d -> %dx%d)\n",
                   raw_->width, raw_->height, target_w_, target_h_);
      return nullptr;
    }
    return out;
  }

  std::string input_;
  int target_w_ = 0;
  int target_h_ = 0;
  bool loop_file_ = false;
  AVFormatContext* fmt_ = nullptr;
  AVCodecContext* dec_ = nullptr;
  AVCodecContext* aud_dec_ = nullptr;
  AVPacket* pkt_ = nullptr;
  AVFrame* raw_ = nullptr;
  AVFrame* aud_raw_ = nullptr;
  AVAudioFifo* aud_fifo_ = nullptr;
  int video_stream_ = -1;
  int audio_stream_ = -1;
  int64_t audio_pts_samples_ = 0;
  ff::VideoConverter converter_;
  ff::AudioConverter aud_conv_;
};

}  // namespace

int main(int argc, char** argv) {
  // Helper interception FIRST (macOS CEF .app bundle contract).
  for (int i = 0; i < argc; ++i) {
    if (std::strncmp(argv[i], "--type=", 7) == 0) {
      if (!xmedia::cef::LoadFrameworkForHelperProcess()) {
        std::fprintf(stderr, "xmedia-composer: helper framework load failed\n");
        return kExitFailure;
      }
      CefMainArgs main_args(argc, argv);
      CefRefPtr<xmedia::cef::MediaCefApp> app(new xmedia::cef::MediaCefApp);
      return CefExecuteProcess(main_args, app.get(), nullptr);
    }
  }

  std::signal(SIGTERM, OnSignal);
  std::signal(SIGINT, OnSignal);
  std::signal(SIGPIPE, SIG_IGN);

  const Args args = ParseArgs(argc, argv);
  if (args.input.empty() || args.out.empty()) {
    std::fprintf(stderr,
                 "usage: xmedia-composer --input <src> --out <rtmp://...|path> "
                 "[--overlay <http://...>] [--format flv] [--width 1280] "
                 "[--height 720] [--fps 25] [--vcodec libx264] [--data json] "
                 "[--visible 0|1]\n");
    return kExitUsage;
  }

  std::fprintf(stderr,
               "[xmedia-composer] input=%s overlay=%s out=%s format=%s %dx%d@%dfps vcodec=%s\n",
               args.input.c_str(), args.overlay_url.c_str(), args.out.c_str(),
               args.format.c_str(), args.width, args.height, args.fps,
               args.vcodec.c_str());
  EmitStatus("init", 0);

  // Offscreen GLFW + GlScene setup.
#if defined(__APPLE__) && defined(GLFW_COCOA_MENUBAR)
  // Prevent GLFW from setting NSApplicationActivationPolicyRegular (Dock icon).
  glfwInitHint(GLFW_COCOA_MENUBAR, GLFW_FALSE);
#endif
  if (glfwInit() != GLFW_TRUE) {
    std::fprintf(stderr, "xmedia-composer: glfwInit failed\n");
    return kExitFailure;
  }
  glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
  GLFWwindow* window = glfwCreateWindow(args.width, args.height,
                                        "xmedia-composer", nullptr, nullptr);
  if (!window) {
    std::fprintf(stderr, "xmedia-composer: glfwCreateWindow failed\n");
    glfwTerminate();
    return kExitFailure;
  }
  auto ctx = std::make_unique<GlfwGLContext>(window);
  if (!ctx->MakeCurrent()) {
    std::fprintf(stderr, "xmedia-composer: MakeCurrent failed\n");
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }
  GlPresenter presenter(std::move(ctx));
  if (!presenter.Init()) {
    std::fprintf(stderr, "xmedia-composer: presenter init failed\n");
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }
  std::string gl_error;
  auto scene = GlScene::Create(*presenter.api(), &gl_error);
  if (!scene) {
    std::fprintf(stderr, "xmedia-composer: scene create failed: %s\n", gl_error.c_str());
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }
  int drawable_w = args.width;
  int drawable_h = args.height;
  glfwGetFramebufferSize(window, &drawable_w, &drawable_h);
  drawable_w = (drawable_w / 2) * 2;
  drawable_h = (drawable_h / 2) * 2;

  // Open z=0 base video/audio reader.
  BaseVideoReader base_reader;
  if (!base_reader.Open(args.input, drawable_w, drawable_h, args.loop_file, args.audio)) {
    std::fprintf(stderr, "xmedia-composer: cannot open input %s\n", args.input.c_str());
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }

  // z=0 base video layer, z=10 transparent CEF overlay layer.
  const GlScene::LayerId video_layer = scene->AddVideoLayer(0);
  scene->SetLayerRect(video_layer, 0.f, 0.f, 1.f, 1.f);
  scene->SetLayerVisible(video_layer, true);

  const GlScene::LayerId overlay_layer = scene->AddVideoLayer(10);
  scene->SetLayerRect(overlay_layer, 0.f, 0.f, 1.f, 1.f);
  bool overlay_visible = args.visible && !args.overlay_url.empty();
  scene->SetLayerVisible(overlay_layer, overlay_visible);

  // Start live transparent CEF OSR source (real-time clock, no VirtualTime).
  std::unique_ptr<CefLayerSource> cef_layer;
  auto start_cef = [&](const std::string& url) -> bool {
    if (cef_layer) {
      cef_layer->Stop();
      cef_layer.reset();
    }
    if (url.empty()) return true;
    CefLayerSource::Config cfg;
    cfg.name = "xmedia-composer-overlay";
    cfg.width = args.width;
    cfg.height = args.height;
    cfg.fps = args.fps;
    cfg.transparent = true;
    cfg.url = url;
    cfg.bake_virtual_time = false;
    cfg.pump_on_caller_thread = true;
    auto next = std::make_unique<CefLayerSource>();
    if (!next->Start(cfg)) {
      std::fprintf(stderr, "xmedia-composer: CEF overlay failed to start (%s)\n", url.c_str());
      return false;
    }
    cef_layer = std::move(next);
    return true;
  };
  if (!args.overlay_url.empty() && !start_cef(args.overlay_url)) {
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }
  if (cef_layer && !args.data_json.empty()) {
    cef_layer->SetHtmlData(args.data_json);
  }

  // Configure WHEP-compatible live encoder (libx264 baseline, bf=0, short GOP).
  FFmpegVideoEncoder::Params ep;
  ep.codec_name = args.vcodec;
  ep.width = drawable_w;
  ep.height = drawable_h;
  ep.fps_num = args.fps;
  ep.fps_den = 1;
  ep.gop = args.gop;
  ep.preset = args.preset;
  if (IsNetworkUrl(args.out) && args.vcodec == "libx264") {
    ep.options["profile"] = "baseline";
    ep.options["bf"] = "0";
    ep.options["tune"] = "zerolatency";
  }
  FFmpegVideoEncoder encoder;
  if (!encoder.Initialize(ep)) {
    std::fprintf(stderr, "xmedia-composer: encoder %s init failed\n", args.vcodec.c_str());
    if (cef_layer) cef_layer->Stop();
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }

  ff::VideoConverter bgra_to_i420;
  if (!bgra_to_i420.Configure(drawable_w, drawable_h, AV_PIX_FMT_BGRA,
                              drawable_w, drawable_h, AV_PIX_FMT_YUV420P)) {
    std::fprintf(stderr, "xmedia-composer: BGRA->I420 setup failed\n");
    if (cef_layer) cef_layer->Stop();
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }

  FFmpegEncodeMuxer muxer;
  if (!muxer.Open(args.out, args.format)) {
    std::fprintf(stderr, "xmedia-composer: cannot open output %s (format=%s)\n",
                 args.out.c_str(), args.format.c_str());
    if (cef_layer) cef_layer->Stop();
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }
  FFmpegEncodeMuxer::VideoStreamParams vsp;
  vsp.codec_name = args.vcodec;
  vsp.width = drawable_w;
  vsp.height = drawable_h;
  const AVRational tb = encoder.time_base();
  vsp.time_base_num = tb.num;
  vsp.time_base_den = tb.den;
  if (encoder.codec_parameters()) {
    vsp.extradata.assign(
        encoder.codec_parameters()->extradata,
        encoder.codec_parameters()->extradata + encoder.codec_parameters()->extradata_size);
  }
  const int video_stream_idx = muxer.AddVideoStream(vsp);
  if (video_stream_idx < 0) {
    std::fprintf(stderr, "xmedia-composer: AddVideoStream failed\n");
    if (cef_layer) cef_layer->Stop();
    glfwDestroyWindow(window);
    glfwTerminate();
    return kExitFailure;
  }

  FFmpegAudioEncoder audio_encoder;
  int audio_stream_idx = -1;
  if (base_reader.has_audio()) {
    FFmpegAudioEncoder::Params ap;
    ap.codec_name = args.acodec;
    ap.sample_rate = 48000;
    ap.channels = 2;
    ap.bit_rate = args.abitrate_kbps * 1000;
    if (audio_encoder.Initialize(ap)) {
      FFmpegEncodeMuxer::AudioStreamParams asp;
      asp.sample_rate = 48000;
      asp.channels = 2;
      asp.codec_name = args.acodec;
      asp.extradata = audio_encoder.extradata();
      audio_stream_idx = muxer.AddAudioStream(asp);
      if (audio_stream_idx < 0) {
        std::fprintf(stderr, "xmedia-composer: AddAudioStream failed, continuing video-only\n");
      }
    } else {
      std::fprintf(stderr, "xmedia-composer: audio encoder %s init failed, continuing video-only\n",
                   args.acodec.c_str());
    }
  }

  // Non-blocking stdin hot-control reader thread.
  ControlQueue control_queue;
  std::thread stdin_thread([&control_queue]() {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.empty()) continue;
      if (line == "STOP") {
        g_stop.store(true);
        break;
      }
      const size_t tab = line.find('\t');
      if (tab == std::string::npos) continue;
      control_queue.Push(line.substr(0, tab), line.substr(tab + 1));
    }
  });
  stdin_thread.detach();

  EmitStatus("live", 0);
  const auto frame_interval = std::chrono::microseconds(1000000 / std::max(1, args.fps));
  auto next_tick = std::chrono::steady_clock::now();
  const size_t row_bytes = static_cast<size_t>(drawable_w) * 4;
  std::vector<uint8_t> bgra(static_cast<size_t>(drawable_w) * drawable_h * 4);
  std::vector<uint8_t> flip_row(row_bytes);

  int64_t frame_index = 0;
  bool mux_ok = true;
  while (!g_stop.load() && mux_ok) {
    // 1. Drain hot-control commands from bridge stdin.
    for (const auto& cmd : control_queue.Drain()) {
      if (cmd.kind == "OVERLAY_DATA" || cmd.kind == "OVERLAY_ACTION") {
        if (cef_layer) {
          cef_layer->SetHtmlData(cmd.payload);
          cef_layer->Invalidate();
        }
      } else if (cmd.kind == "OVERLAY_VISIBLE") {
        overlay_visible = cmd.payload != "0" && cmd.payload != "false";
        scene->SetLayerVisible(overlay_layer, overlay_visible);
      } else if (cmd.kind == "OVERLAY_URL") {
        if (cmd.payload.empty()) {
          overlay_visible = false;
          scene->SetLayerVisible(overlay_layer, false);
        } else if (cef_layer) {
          cef_layer->LoadUrl(cmd.payload);
          overlay_visible = true;
          scene->SetLayerVisible(overlay_layer, true);
        } else if (start_cef(cmd.payload)) {
          overlay_visible = true;
          scene->SetLayerVisible(overlay_layer, true);
        }
      }
    }

    // 2. Decode base video frame (z=0).
    const int64_t pts_ms = frame_index * 1000 / std::max(1, args.fps);
    const int64_t dur_ms = 1000 / std::max(1, args.fps);
    auto base_frame = base_reader.NextFrame(pts_ms, dur_ms);
    if (!base_frame) {
      if (IsNetworkUrl(args.input)) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        continue;
      }
      if (frame_index == 0) {
        std::fprintf(stderr, "xmedia-composer: failed to decode first video frame from %s\n",
                     args.input.c_str());
        mux_ok = false;
      }
      break;  // finite non-looping file finished
    }
    scene->Upload(video_layer, *base_frame);

    // 3. Pump live CEF overlay frame (z=10) and upload when available.
    if (cef_layer) {
      cef_layer->Pump();
      const auto ov = cef_layer->last_frame();
      if (ov && overlay_visible) {
        scene->Upload(overlay_layer, *ov);
      }
    }

    // 4. GPU alpha composite + readback + top-down flip + I420 encode + mux.
    if (!presenter.ComposeScene(*scene)) {
      std::fprintf(stderr, "xmedia-composer: ComposeScene failed at frame %lld\n",
                   static_cast<long long>(frame_index));
      mux_ok = false;
      break;
    }
    presenter.api()->context().ReadPixels(0, 0, drawable_w, drawable_h,
                                          GL_BGRA, GL_UNSIGNED_BYTE, bgra.data());
    for (int top = 0, bottom = drawable_h - 1; top < bottom; ++top, --bottom) {
      uint8_t* a = bgra.data() + static_cast<size_t>(top) * row_bytes;
      uint8_t* b = bgra.data() + static_cast<size_t>(bottom) * row_bytes;
      std::memcpy(flip_row.data(), a, row_bytes);
      std::memcpy(a, b, row_bytes);
      std::memcpy(b, flip_row.data(), row_bytes);
    }

    ff::FramePtr src = ff::MakeFrame();
    src->width = drawable_w;
    src->height = drawable_h;
    src->format = AV_PIX_FMT_BGRA;
    src->data[0] = bgra.data();
    src->linesize[0] = drawable_w * 4;

    auto out_frame = VideoFrame::CreateBlackFrame(
        VideoFormat::kI420, Size{drawable_w, drawable_h},
        Size{drawable_w, drawable_h}, Rational{1, 1},
        xmedia::base::Milliseconds(pts_ms),
        xmedia::base::Milliseconds(dur_ms), 0);
    std::vector<uint8_t*> dst(4, nullptr);
    std::vector<int> dst_ls(4, 0);
    dst[0] = out_frame->mutable_data(VideoFrame::kYPlane).data();
    dst_ls[0] = out_frame->stride(VideoFrame::kYPlane);
    dst[1] = out_frame->mutable_data(VideoFrame::kUPlane).data();
    dst_ls[1] = out_frame->stride(VideoFrame::kUPlane);
    dst[2] = out_frame->mutable_data(VideoFrame::kVPlane).data();
    dst_ls[2] = out_frame->stride(VideoFrame::kVPlane);
    if (!bgra_to_i420.Convert(*src, dst.data(), dst_ls.data())) {
      std::fprintf(stderr, "xmedia-composer: BGRA->I420 failed\n");
      mux_ok = false;
      break;
    }

    std::vector<EncodedPacket> packets;
    if (!encoder.Encode(std::move(out_frame), &packets)) {
      std::fprintf(stderr, "xmedia-composer: encode failed\n");
      mux_ok = false;
      break;
    }
    for (const auto& pkt : packets) {
      if (!muxer.WritePacket(video_stream_idx, pkt)) {
        std::fprintf(stderr, "xmedia-composer: muxer WritePacket failed\n");
        mux_ok = false;
        break;
      }
    }
    if (mux_ok && audio_stream_idx >= 0) {
      const int afs = audio_encoder.frame_size() > 0 ? audio_encoder.frame_size() : 1024;
      for (auto& abuf : base_reader.PopAudioBuffers(afs, false)) {
        std::vector<EncodedPacket> apkts;
        if (!audio_encoder.Encode(std::move(abuf), &apkts)) {
          std::fprintf(stderr, "xmedia-composer: audio encode failed\n");
          mux_ok = false;
          break;
        }
        for (const auto& pkt : apkts) {
          if (!muxer.WritePacket(audio_stream_idx, pkt)) {
            std::fprintf(stderr, "xmedia-composer: muxer WritePacket(audio) failed\n");
            mux_ok = false;
            break;
          }
        }
        if (!mux_ok) break;
      }
    }

    ++frame_index;
    if (frame_index % std::max(1, args.fps) == 0) {
      EmitStatus("live", frame_index);
    }

    // Real-time pacing.
    next_tick += frame_interval;
    const auto now = std::chrono::steady_clock::now();
    if (next_tick > now) {
      std::this_thread::sleep_until(next_tick);
    } else if (now - next_tick > std::chrono::milliseconds(500)) {
      next_tick = now;
    }
  }

  std::vector<EncodedPacket> flushed;
  encoder.Flush(&flushed);
  for (const auto& pkt : flushed) muxer.WritePacket(video_stream_idx, pkt);
  if (audio_stream_idx >= 0) {
    const int afs = audio_encoder.frame_size() > 0 ? audio_encoder.frame_size() : 1024;
    for (auto& abuf : base_reader.PopAudioBuffers(afs, true)) {
      std::vector<EncodedPacket> apkts;
      if (audio_encoder.Encode(std::move(abuf), &apkts)) {
        for (const auto& pkt : apkts) muxer.WritePacket(audio_stream_idx, pkt);
      }
    }
    std::vector<EncodedPacket> aflushed;
    audio_encoder.Flush(&aflushed);
    for (const auto& pkt : aflushed) muxer.WritePacket(audio_stream_idx, pkt);
  }
  muxer.Finish();
  if (cef_layer) cef_layer->Stop();
  base_reader.Close();
  glfwDestroyWindow(window);
  glfwTerminate();

  EmitStatus(g_stop.load() ? "stopped" : (mux_ok ? "done" : "failed"), frame_index);
  return g_stop.load() ? kExitCancelled : (mux_ok ? kExitOk : kExitFailure);
}

#endif  // XMEDIA_HAS_CEF

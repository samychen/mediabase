// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.
//
// xmedia-composer — live video + transparent CEF/OGraf HTML overlay compositor.
//
// Spawned by xmedia-bridge for `compose.start` jobs. Composites two GPU layers
// inside an offscreen GlScene:
//   * z = 0:  base video source (decoded asynchronously via FFmpeg reader thread
//             with automatic reconnect for network streams)
//   * z = 10: live transparent CEF OSR frame (bake_virtual_time = false;
//             transparent pixels preserve alpha so the hollow center shows the
//             base video untouched while borders/scoreboards alpha-blend on top)
//
// Hot-control protocol on stdin (poll + wake-pipe reader thread):
//   OVERLAY_DATA\t<json>      -> layer.SetHtmlData(json)
//   OVERLAY_ACTION\t<json>    -> layer.SetHtmlData({"__ografAction":...})
//   OVERLAY_VISIBLE\t0|1      -> scene->SetLayerVisible(overlay_layer, bool)
//   OVERLAY_URL\t<url>        -> reload overlay URL on live CEF layer
//   STOP                      -> graceful shutdown
//
// Structured status on stderr:
//   STATUS\t<stage>\t<frames>
//
// Live RTMP outputs pin baseline / bf=0 so MediaMTX WebRTC WHEP playback
// decodes immediately without black frames.

#define GLFW_INCLUDE_NONE
#include <GLFW/glfw3.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <memory>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include "base/logging.h"
#include "base/synchronization/atomic_flag.h"
#include "base/synchronization/condition_variable.h"
#include "base/synchronization/lock.h"
#include "base/threading/platform_thread.h"
#include "base/time/time.h"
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
#if defined(__APPLE__)
#include "include/wrapper/cef_library_loader.h"
#endif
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
#if defined(__APPLE__)
  static std::unique_ptr<CefScopedLibraryLoader> loader;
  if (!loader) {
    loader = std::make_unique<CefScopedLibraryLoader>();
  }
  return loader->LoadInHelper();
#else
  return true;
#endif
}
}  // namespace xmedia::cef

namespace {

using namespace xmedia;        // NOLINT -- product CLI, not the SDK.
using namespace xmedia::media; // NOLINT
namespace xb = xmedia::base;

xb::AtomicFlag g_stop;

void OnSignal(int) { g_stop.Set(); }

constexpr int kExitOk = 0;
constexpr int kExitFailure = 1;
constexpr int kExitUsage = 2;
constexpr int kExitCancelled = 3;

struct Args {
  std::string input;
  std::string overlay_url;
  std::string out;
  std::string format = "flv";
  std::string backup_out;
  std::string backup_format;
  int width = 1280;
  int height = 720;
  int fps = 30;
  int gop = 60;
  std::string vcodec = "libx264";
  std::string preset = "veryfast";
  int vbitrate_kbps = 2500;
  bool audio = true;
  std::string acodec = "aac";
  int abitrate_kbps = 128;
  std::string data_json;
  std::string control_sock;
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
    else if (std::strcmp(argv[i], "--backup-out") == 0 && !v.empty()) a.backup_out = v, ++i;
    else if (std::strcmp(argv[i], "--backup-format") == 0 && !v.empty()) a.backup_format = v, ++i;
    else if (std::strcmp(argv[i], "--width") == 0) a.width = std::max(128, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--height") == 0) a.height = std::max(64, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--fps") == 0) a.fps = std::clamp(std::atoi(v.c_str()), 1, 60), ++i;
    else if (std::strcmp(argv[i], "--gop") == 0) a.gop = std::max(1, std::atoi(v.c_str())), ++i;
    else if ((std::strcmp(argv[i], "--vcodec") == 0 || std::strcmp(argv[i], "--codec") == 0) && !v.empty()) a.vcodec = v, ++i;
    else if (std::strcmp(argv[i], "--preset") == 0 && !v.empty()) a.preset = v, ++i;
    else if ((std::strcmp(argv[i], "--vbitrate") == 0 || std::strcmp(argv[i], "--bitrate") == 0) && !v.empty()) a.vbitrate_kbps = std::clamp(std::atoi(v.c_str()), 200, 50000), ++i;
    else if (std::strcmp(argv[i], "--audio") == 0) a.audio = v != "0", ++i;
    else if (std::strcmp(argv[i], "--acodec") == 0 && !v.empty()) a.acodec = v, ++i;
    else if (std::strcmp(argv[i], "--abitrate") == 0) a.abitrate_kbps = std::max(32, std::atoi(v.c_str())), ++i;
    else if (std::strcmp(argv[i], "--data") == 0 && !v.empty()) a.data_json = v, ++i;
    else if (std::strcmp(argv[i], "--control-sock") == 0 && !v.empty()) a.control_sock = v, ++i;
    else if (std::strcmp(argv[i], "--visible") == 0) a.visible = v != "0", ++i;
    else if (std::strcmp(argv[i], "--loop") == 0) a.loop_file = v != "0", ++i;
  }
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

struct GlfwWindowGuard {
  GLFWwindow* window = nullptr;
  bool glfw_inited = false;

  ~GlfwWindowGuard() {
    if (window) {
      glfwDestroyWindow(window);
      window = nullptr;
    }
    if (glfw_inited) {
      glfwTerminate();
      glfw_inited = false;
    }
  }
};

struct ControlCmd {
  std::string kind;
  std::string payload;
};

struct ControlQueue {
  xb::Lock lock;
  std::deque<ControlCmd> queue GUARDED_BY(lock);

  void Push(std::string kind, std::string payload) {
    xb::AutoLock lk(lock);
    if (queue.size() >= 256) queue.pop_front();
    queue.push_back(ControlCmd{std::move(kind), std::move(payload)});
  }

  std::vector<ControlCmd> Drain() {
    xb::AutoLock lk(lock);
    std::vector<ControlCmd> out;
    out.reserve(queue.size());
    while (!queue.empty()) {
      out.push_back(std::move(queue.front()));
      queue.pop_front();
    }
    return out;
  }
};

// Joinable, wake-pipe backed stdin reader so shutdown never leaves a detached
// thread touching stack variables.
class StdinControlReader {
 public:
  StdinControlReader() = default;
  ~StdinControlReader() { Stop(); }

  void Start(ControlQueue* queue) {
    queue_ = queue;
    if (pipe(wake_pipe_) != 0) {
      wake_pipe_[0] = -1;
      wake_pipe_[1] = -1;
    } else {
      fcntl(wake_pipe_[0], F_SETFD, FD_CLOEXEC);
      fcntl(wake_pipe_[1], F_SETFD, FD_CLOEXEC);
    }
    stop_.Reset();
    thread_ = std::thread([this]() { Run(); });
  }

  void Stop() {
    stop_.Set();
    if (wake_pipe_[1] >= 0) {
      const char b = 1;
      const ssize_t ignored = ::write(wake_pipe_[1], &b, 1);
      (void)ignored;
    }
    if (thread_.joinable()) thread_.join();
    if (wake_pipe_[0] >= 0) { close(wake_pipe_[0]); wake_pipe_[0] = -1; }
    if (wake_pipe_[1] >= 0) { close(wake_pipe_[1]); wake_pipe_[1] = -1; }
  }

 private:
  void Run() {
    xb::platform_thread::SetName("xmedia-stdin");
    std::string buffer;
    char chunk[4096];
    while (!stop_.IsSet()) {
      struct pollfd fds[2];
      nfds_t nfds = 1;
      fds[0].fd = STDIN_FILENO;
      fds[0].events = POLLIN;
      fds[0].revents = 0;
      if (wake_pipe_[0] >= 0) {
        fds[1].fd = wake_pipe_[0];
        fds[1].events = POLLIN;
        fds[1].revents = 0;
        nfds = 2;
      }
      const int pr = ::poll(fds, nfds, 100);
      if (pr < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (nfds == 2 && (fds[1].revents & POLLIN)) break;
      if (fds[0].revents & (POLLHUP | POLLERR | POLLNVAL)) break;
      if (!(fds[0].revents & POLLIN)) continue;

      const ssize_t n = ::read(STDIN_FILENO, chunk, sizeof(chunk));
      if (n <= 0) break;
      buffer.append(chunk, static_cast<size_t>(n));
      size_t nl;
      while ((nl = buffer.find('\n')) != std::string::npos) {
        std::string line = buffer.substr(0, nl);
        buffer.erase(0, nl + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;
        if (line == "STOP") {
          g_stop.Set();
          return;
        }
        const size_t tab = line.find('\t');
        if (tab == std::string::npos) continue;
        if (queue_) queue_->Push(line.substr(0, tab), line.substr(tab + 1));
      }
    }
  }

  ControlQueue* queue_ = nullptr;
  int wake_pipe_[2] = {-1, -1};
  xb::AtomicFlag stop_;
  std::thread thread_;
};

struct LiveStatusShared {
  std::atomic<int64_t> frames{0};
  std::atomic<bool> visible{true};
};

// Unix domain socket control server so a restarted host can reattach to a
// running xmedia-composer without interrupting the live stream.
class SocketControlServer {
 public:
  SocketControlServer() = default;
  ~SocketControlServer() { Stop(); }

  bool Start(const std::string& sock_path, ControlQueue* queue, LiveStatusShared* shared) {
    if (sock_path.empty()) return false;
    sock_path_ = sock_path;
    queue_ = queue;
    shared_ = shared;

    const size_t slash = sock_path.find_last_of('/');
    if (slash != std::string::npos && slash > 0) {
      ::mkdir(sock_path.substr(0, slash).c_str(), 0755);
    }
    ::unlink(sock_path.c_str());

    listen_fd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
    if (listen_fd_ < 0) return false;
    fcntl(listen_fd_, F_SETFD, FD_CLOEXEC);
    fcntl(listen_fd_, F_SETFL, O_NONBLOCK);

    struct sockaddr_un addr {};
    addr.sun_family = AF_UNIX;
    if (sock_path.size() >= sizeof(addr.sun_path)) {
      close(listen_fd_);
      listen_fd_ = -1;
      return false;
    }
    std::strncpy(addr.sun_path, sock_path.c_str(), sizeof(addr.sun_path) - 1);
    if (::bind(listen_fd_, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0 ||
        ::listen(listen_fd_, 8) != 0) {
      close(listen_fd_);
      listen_fd_ = -1;
      return false;
    }

    if (pipe(wake_pipe_) != 0) {
      wake_pipe_[0] = -1;
      wake_pipe_[1] = -1;
    } else {
      fcntl(wake_pipe_[0], F_SETFD, FD_CLOEXEC);
      fcntl(wake_pipe_[1], F_SETFD, FD_CLOEXEC);
    }
    stop_.Reset();
    thread_ = std::thread([this]() { Run(); });
    return true;
  }

  void Stop() {
    stop_.Set();
    if (wake_pipe_[1] >= 0) {
      const char b = 1;
      const ssize_t ignored = ::write(wake_pipe_[1], &b, 1);
      (void)ignored;
    }
    if (thread_.joinable()) thread_.join();
    if (listen_fd_ >= 0) { close(listen_fd_); listen_fd_ = -1; }
    if (wake_pipe_[0] >= 0) { close(wake_pipe_[0]); wake_pipe_[0] = -1; }
    if (wake_pipe_[1] >= 0) { close(wake_pipe_[1]); wake_pipe_[1] = -1; }
    if (!sock_path_.empty()) {
      ::unlink(sock_path_.c_str());
      sock_path_.clear();
    }
  }

 private:
  void HandleClient(int fd) {
    std::string buffer;
    char chunk[4096];
    struct pollfd pfd { fd, POLLIN, 0 };
    while (!stop_.IsSet()) {
      const int pr = ::poll(&pfd, 1, 200);
      if (pr < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (pr == 0) break;
      if (pfd.revents & (POLLERR | POLLNVAL)) break;
      if (!(pfd.revents & POLLIN)) {
        if (pfd.revents & POLLHUP) break;
        continue;
      }
      const ssize_t n = ::read(fd, chunk, sizeof(chunk));
      if (n <= 0) break;
      buffer.append(chunk, static_cast<size_t>(n));
      size_t nl;
      while ((nl = buffer.find('\n')) != std::string::npos) {
        std::string line = buffer.substr(0, nl);
        buffer.erase(0, nl + 1);
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;
        if (line == "STATUS") {
          const int64_t f = shared_ ? shared_->frames.load() : 0;
          const int vis = (shared_ && shared_->visible.load()) ? 1 : 0;
          char resp[128];
          const int len = std::snprintf(resp, sizeof(resp), "STATUS\tlive\t%lld\t%d\n",
                                        static_cast<long long>(f), vis);
          if (len > 0) {
            const ssize_t ignored = ::write(fd, resp, static_cast<size_t>(len));
            (void)ignored;
          }
          continue;
        }
        if (line == "STOP") {
          const char ok[] = "OK\n";
          const ssize_t ignored = ::write(fd, ok, sizeof(ok) - 1);
          (void)ignored;
          g_stop.Set();
          return;
        }
        const size_t tab = line.find('\t');
        if (tab != std::string::npos && queue_) {
          queue_->Push(line.substr(0, tab), line.substr(tab + 1));
          const char ok[] = "OK\n";
          const ssize_t ignored = ::write(fd, ok, sizeof(ok) - 1);
          (void)ignored;
        }
      }
    }
  }

  void Run() {
    xb::platform_thread::SetName("xmedia-sock");
    while (!stop_.IsSet()) {
      struct pollfd fds[2];
      nfds_t nfds = 1;
      fds[0].fd = listen_fd_;
      fds[0].events = POLLIN;
      fds[0].revents = 0;
      if (wake_pipe_[0] >= 0) {
        fds[1].fd = wake_pipe_[0];
        fds[1].events = POLLIN;
        fds[1].revents = 0;
        nfds = 2;
      }
      const int pr = ::poll(fds, nfds, 100);
      if (pr < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (nfds == 2 && (fds[1].revents & POLLIN)) break;
      if (!(fds[0].revents & POLLIN)) continue;
      const int cfd = ::accept(listen_fd_, nullptr, nullptr);
      if (cfd < 0) continue;
      HandleClient(cfd);
      close(cfd);
    }
  }

  std::string sock_path_;
  ControlQueue* queue_ = nullptr;
  LiveStatusShared* shared_ = nullptr;
  int listen_fd_ = -1;
  int wake_pipe_[2] = {-1, -1};
  xb::AtomicFlag stop_;
  std::thread thread_;
};

// Asynchronous FFmpeg media decoder (video + optional audio) for the z=0 base
// layer. Runs demux/decode on a dedicated thread so network jitter never stalls
// the GL/CEF render loop, and automatically reconnects network streams.
class AsyncBaseReader {
 public:
  AsyncBaseReader() : vid_cv_space_(&vid_lock_) {}
  ~AsyncBaseReader() { Close(); }

  bool Open(const std::string& input, int target_w, int target_h, int target_fps,
            bool loop_file, bool enable_audio) {
    input_ = input;
    target_w_ = target_w;
    target_h_ = target_h;
    target_fps_ = std::max(1, target_fps);
    is_network_ = IsNetworkUrl(input);
    loop_file_ = loop_file && !is_network_;
    enable_audio_ = enable_audio;
    abort_io_.Reset();

    if (!OpenStream()) return false;
    if (enable_audio_ && audio_stream_ >= 0) {
      xb::AutoLock lk(aud_lock_);
      aud_fifo_ = av_audio_fifo_alloc(AV_SAMPLE_FMT_FLTP, 2, 48000 * 4);
      if (!aud_fifo_) {
        std::fprintf(stderr, "xmedia-composer: aud_fifo alloc failed, continuing video-only\n");
        CloseAudioDecoder();
      }
    }
    StartReaderThread();
    return true;
  }

  bool has_audio() const { return has_audio_.load(); }

  xb::scoped_refptr<VideoFrame> PopVideoFrame(bool* out_eof,
                                              size_t* out_q_depth = nullptr) {
    xb::AutoLock lk(vid_lock_);
    if (out_q_depth) *out_q_depth = vid_queue_.size();
    if (!vid_queue_.empty()) {
      auto frame = std::move(vid_queue_.front());
      vid_queue_.pop_front();
      vid_cv_space_.Signal();
      if (out_eof) *out_eof = false;
      return frame;
    }
    if (out_eof) *out_eof = eof_;
    return nullptr;
  }

  uint64_t dropped_frames() const { return dropped_frames_.load(); }

  std::vector<xb::scoped_refptr<AudioBuffer>> PopAudioBuffers(
      int frame_size, int64_t target_video_pts_us, bool flush_all) {
    std::vector<xb::scoped_refptr<AudioBuffer>> out;
    if (!has_audio() || frame_size <= 0) return out;
    xb::AutoLock lk(aud_lock_);
    if (!aud_fifo_) return out;

    if (!flush_all) {
      const int max_fifo_samples = 48000;
      const int avail = av_audio_fifo_size(aud_fifo_);
      if (avail > max_fifo_samples) {
        av_audio_fifo_drain(aud_fifo_, avail - 48000 / 4);
      }
      const int64_t audio_pts_us = audio_pts_samples_ * 1000000LL / 48000;
      const int64_t drift_us = target_video_pts_us - audio_pts_us;
      if (drift_us > 120000 && av_audio_fifo_size(aud_fifo_) < frame_size) {
        const int64_t frames_needed = (drift_us * 48000) / (1000000LL * frame_size);
        const int64_t count = std::min<int64_t>(frames_needed, 4);
        for (int64_t i = 0; i < count; ++i) {
          std::vector<uint8_t> silence(static_cast<size_t>(frame_size) * 2 * sizeof(float), 0);
          const int64_t pts_us = audio_pts_samples_ * 1000000LL / 48000;
          const int64_t dur_us = static_cast<int64_t>(frame_size) * 1000000LL / 48000;
          out.push_back(AudioBuffer::Create(
              SampleFormat::kF32P, ChannelLayout::kStereo, 2, 48000, frame_size,
              xb::Microseconds(pts_us), xb::Microseconds(dur_us), 0, std::move(silence)));
          audio_pts_samples_ += frame_size;
        }
        return out;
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
          xb::Microseconds(pts_us), xb::Microseconds(dur_us), 0, std::move(data)));
      audio_pts_samples_ += n;
    }
    return out;
  }

  void Close() {
    abort_io_.Set();
    reader_stop_.Set();
    {
      xb::AutoLock lk(vid_lock_);
      vid_cv_space_.Broadcast();
    }
    if (reader_thread_.joinable()) reader_thread_.join();
    CloseStream();
    xb::AutoLock lk(aud_lock_);
    if (aud_fifo_) {
      av_audio_fifo_free(aud_fifo_);
      aud_fifo_ = nullptr;
    }
  }

 private:
  static int InterruptCallback(void* opaque) {
    auto* self = static_cast<AsyncBaseReader*>(opaque);
    return (self->abort_io_.IsSet() || g_stop.IsSet()) ? 1 : 0;
  }

  bool OpenStream() {
    fmt_ = avformat_alloc_context();
    if (!fmt_) return false;
    fmt_->interrupt_callback.callback = &AsyncBaseReader::InterruptCallback;
    fmt_->interrupt_callback.opaque = this;

    AVDictionary* opts = nullptr;
    if (is_network_) {
      av_dict_set(&opts, "rw_timeout", "3000000", 0);
      av_dict_set(&opts, "stimeout", "3000000", 0);
    }
    const int open_ret = avformat_open_input(&fmt_, input_.c_str(), nullptr, &opts);
    av_dict_free(&opts);
    if (open_ret < 0 || !fmt_) {
      fmt_ = nullptr;
      return false;
    }
    if (avformat_find_stream_info(fmt_, nullptr) < 0) {
      CloseStream();
      return false;
    }
    video_stream_ = av_find_best_stream(fmt_, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
    if (video_stream_ < 0) {
      CloseStream();
      return false;
    }
    AVStream* st = fmt_->streams[video_stream_];
    const AVCodec* dec = avcodec_find_decoder(st->codecpar->codec_id);
    if (!dec) {
      CloseStream();
      return false;
    }
    dec_ = avcodec_alloc_context3(dec);
    if (dec_) {
      dec_->thread_count = 0;
      dec_->thread_type = FF_THREAD_FRAME | FF_THREAD_SLICE;
    }
    if (!dec_ || avcodec_parameters_to_context(dec_, st->codecpar) < 0 ||
        avcodec_open2(dec_, dec, nullptr) < 0) {
      CloseStream();
      return false;
    }
    src_fps_ = (st->avg_frame_rate.num > 0 && st->avg_frame_rate.den > 0)
                   ? av_q2d(st->avg_frame_rate)
                   : 0.0;
    if (enable_audio_) {
      audio_stream_ = av_find_best_stream(fmt_, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
      if (audio_stream_ >= 0) {
        AVStream* ast = fmt_->streams[audio_stream_];
        const AVCodec* adec = avcodec_find_decoder(ast->codecpar->codec_id);
        if (adec) {
          aud_dec_ = avcodec_alloc_context3(adec);
          if (aud_dec_ && avcodec_parameters_to_context(aud_dec_, ast->codecpar) >= 0 &&
              avcodec_open2(aud_dec_, adec, nullptr) >= 0) {
            aud_raw_ = av_frame_alloc();
          }
        }
        if (!aud_dec_ || !aud_raw_) {
          std::fprintf(stderr, "xmedia-composer: audio decoder init failed, continuing video-only\n");
          CloseAudioDecoder();
        } else {
          has_audio_.store(true);
        }
      }
    }
    pkt_ = av_packet_alloc();
    raw_ = av_frame_alloc();
    if (!pkt_ || !raw_) {
      CloseStream();
      return false;
    }
    return true;
  }

  void CloseAudioDecoder() {
    aud_conv_.Reset();
    if (aud_raw_) av_frame_free(&aud_raw_);
    if (aud_dec_) avcodec_free_context(&aud_dec_);
    audio_stream_ = -1;
  }

  void CloseStream() {
    converter_.Reset();
    CloseAudioDecoder();
    if (raw_) av_frame_free(&raw_);
    if (pkt_) av_packet_free(&pkt_);
    if (dec_) avcodec_free_context(&dec_);
    if (fmt_) avformat_close_input(&fmt_);
    video_stream_ = -1;
  }

  void StartReaderThread() {
    reader_stop_.Reset();
    reader_thread_ = std::thread([this]() { ReaderLoop(); });
  }

  void ReaderLoop() {
    xb::platform_thread::SetName("xmedia-decode");
    xb::platform_thread::SetCurrentThreadPriority(xb::ThreadPriority::kDisplayCritical);
    double src_frame_accum = 0.0;
    int reconnect_backoff_ms = 200;

    while (!reader_stop_.IsSet() && !g_stop.IsSet()) {
      if (!fmt_) {
        if (!is_network_) break;
        std::fprintf(stderr, "[xmedia-composer] reconnecting input %s in %dms\n",
                     input_.c_str(), reconnect_backoff_ms);
        for (int slept = 0; slept < reconnect_backoff_ms; slept += 50) {
          if (reader_stop_.IsSet() || g_stop.IsSet()) return;
          std::this_thread::sleep_for(xb::Milliseconds(50).ToChronoMicros());
        }
        if (OpenStream()) {
          std::fprintf(stderr, "[xmedia-composer] reconnected input %s\n", input_.c_str());
          reconnect_backoff_ms = 200;
          src_frame_accum = 0.0;
        } else {
          reconnect_backoff_ms = std::min(5000, reconnect_backoff_ms * 2);
          continue;
        }
      }

      if (!is_network_) {
        xb::AutoLock lk(vid_lock_);
        while (vid_queue_.size() >= kMaxVideoQueue && !reader_stop_.IsSet() && !g_stop.IsSet()) {
          vid_cv_space_.Wait();
        }
        if (reader_stop_.IsSet() || g_stop.IsSet()) break;
      }

      const double src_step =
          (src_fps_ > target_fps_ * 1.1 && src_fps_ <= 240.0)
              ? (src_fps_ / target_fps_)
              : 1.0;
      int skip_frames = 0;
      if (src_step > 1.05) {
        src_frame_accum += src_step;
        const int advance = std::max(1, static_cast<int>(src_frame_accum));
        src_frame_accum -= advance;
        skip_frames = advance - 1;
      }

      bool stream_error = false;
      bool stream_eof = false;
      auto frame = DecodeNextFrame(skip_frames, &stream_eof, &stream_error);
      if (frame) {
        reconnect_backoff_ms = 200;
        xb::AutoLock lk(vid_lock_);
        if (is_network_ && vid_queue_.size() >= kMaxVideoQueue) {
          vid_queue_.pop_front();
          dropped_frames_.fetch_add(1);
        }
        vid_queue_.push_back(std::move(frame));
        continue;
      }

      if (reader_stop_.IsSet() || g_stop.IsSet()) break;

      if (stream_eof && loop_file_) {
        av_seek_frame(fmt_, -1, 0, AVSEEK_FLAG_BACKWARD);
        avcodec_flush_buffers(dec_);
        if (aud_dec_) avcodec_flush_buffers(aud_dec_);
        aud_conv_.Reset();
        {
          xb::AutoLock alk(aud_lock_);
          if (aud_fifo_) av_audio_fifo_reset(aud_fifo_);
        }
        src_frame_accum = 0.0;
        continue;
      }

      if (is_network_ && (stream_eof || stream_error)) {
        std::fprintf(stderr, "[xmedia-composer] input stream interrupted (%s), closing for reconnect\n",
                     stream_eof ? "EOF" : "I/O error");
        CloseStream();
        continue;
      }

      {
        xb::AutoLock lk(vid_lock_);
        eof_ = true;
      }
      break;
    }
  }

  xb::scoped_refptr<VideoFrame> DecodeNextFrame(int skip_frames,
                                                bool* out_eof,
                                                bool* out_error) {
    *out_eof = false;
    *out_error = false;
    if (!fmt_ || !dec_ || !pkt_ || !raw_) {
      *out_error = true;
      return nullptr;
    }
    int remaining_to_keep = std::max(0, skip_frames) + 1;
    int video_packets = 0;
    for (int reads = 0; reads < 2048; ++reads) {
      if (reader_stop_.IsSet() || g_stop.IsSet()) return nullptr;
      const int recv = avcodec_receive_frame(dec_, raw_);
      if (recv == 0) {
        if (--remaining_to_keep > 0) continue;
        return ConvertToVideoFrame();
      }
      if (recv != AVERROR(EAGAIN) && recv != AVERROR_EOF) {
        std::fprintf(stderr, "xmedia-composer: avcodec_receive_frame failed: %d\n", recv);
        *out_error = true;
        return nullptr;
      }
      const int read_ret = av_read_frame(fmt_, pkt_);
      if (read_ret < 0) {
        if (read_ret == AVERROR(EAGAIN)) {
          std::this_thread::sleep_for(xb::Milliseconds(2).ToChronoMicros());
          continue;
        }
        if (read_ret == AVERROR_EOF) {
          *out_eof = true;
        } else {
          *out_error = true;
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
          *out_error = true;
          return nullptr;
        }
      } else if (aud_dec_ && has_audio() && pkt_->stream_index == audio_stream_) {
        if (avcodec_send_packet(aud_dec_, pkt_) >= 0) {
          while (avcodec_receive_frame(aud_dec_, aud_raw_) == 0) {
            PushAudioFrame(*aud_raw_);
          }
        }
      }
      av_packet_unref(pkt_);
    }
    std::fprintf(stderr, "xmedia-composer: DecodeNextFrame exceeded max reads\n");
    *out_error = true;
    return nullptr;
  }

  void PushAudioFrame(const AVFrame& raw) {
    const int in_ch = raw.ch_layout.nb_channels > 0 ? raw.ch_layout.nb_channels : 2;
    if (raw.sample_rate <= 0 || raw.format < 0) return;
    if (!aud_conv_.Configure(raw.sample_rate, in_ch,
                             static_cast<AVSampleFormat>(raw.format),
                             48000, 2, AV_SAMPLE_FMT_FLTP)) {
      return;
    }
    auto converted = aud_conv_.Push(raw);
    xb::AutoLock lk(aud_lock_);
    if (!aud_fifo_) return;
    for (auto& f : converted) {
      av_audio_fifo_write(aud_fifo_, reinterpret_cast<void**>(f->data), f->nb_samples);
    }
  }

  xb::scoped_refptr<VideoFrame> ConvertToVideoFrame() {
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
        xb::Microseconds(0), xb::Microseconds(0), 0);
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

  static constexpr size_t kMaxVideoQueue = 4;

  std::string input_;
  int target_w_ = 0;
  int target_h_ = 0;
  int target_fps_ = 30;
  bool is_network_ = false;
  bool loop_file_ = false;
  bool enable_audio_ = true;

  AVFormatContext* fmt_ = nullptr;
  AVCodecContext* dec_ = nullptr;
  AVCodecContext* aud_dec_ = nullptr;
  AVPacket* pkt_ = nullptr;
  AVFrame* raw_ = nullptr;
  AVFrame* aud_raw_ = nullptr;
  int video_stream_ = -1;
  int audio_stream_ = -1;
  double src_fps_ = 0.0;
  ff::VideoConverter converter_;
  ff::AudioConverter aud_conv_;

  xb::AtomicFlag abort_io_;
  xb::AtomicFlag reader_stop_;
  std::atomic<bool> has_audio_{false};
  std::atomic<uint64_t> dropped_frames_{0};
  std::thread reader_thread_;

  xb::Lock vid_lock_;
  xb::ConditionVariable vid_cv_space_;
  std::deque<xb::scoped_refptr<VideoFrame>> vid_queue_ GUARDED_BY(vid_lock_);
  bool eof_ GUARDED_BY(vid_lock_) = false;

  xb::Lock aud_lock_;
  AVAudioFifo* aud_fifo_ GUARDED_BY(aud_lock_) = nullptr;
  int64_t audio_pts_samples_ GUARDED_BY(aud_lock_) = 0;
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
  xb::platform_thread::SetName("xmedia-composer");

  const Args args = ParseArgs(argc, argv);
  if (args.input.empty() || args.out.empty()) {
    std::fprintf(stderr,
                 "usage: xmedia-composer --input <src> --out <rtmp://...|path> "
                 "[--overlay <http://...>] [--format flv] [--width 1280] "
                 "[--height 720] [--fps 30] [--gop 60] [--vcodec libx264] "
                 "[--preset veryfast] [--vbitrate 2500] [--data json] "
                 "[--visible 0|1]\n");
    return kExitUsage;
  }

  std::fprintf(stderr,
               "[xmedia-composer] input=%s overlay=%s out=%s format=%s %dx%d@%dfps "
               "gop=%d vcodec=%s preset=%s vbitrate=%dk\n",
               args.input.c_str(), args.overlay_url.c_str(), args.out.c_str(),
               args.format.c_str(), args.width, args.height, args.fps,
               args.gop, args.vcodec.c_str(), args.preset.c_str(), args.vbitrate_kbps);
  EmitStatus("init", 0);

  AsyncBaseReader base_reader;
  if (!base_reader.Open(args.input, args.width, args.height, args.fps,
                        args.loop_file, args.audio)) {
    std::fprintf(stderr, "xmedia-composer: cannot open input %s\n", args.input.c_str());
    return kExitFailure;
  }

  GlfwWindowGuard gl_guard;
#if defined(__APPLE__) && defined(GLFW_COCOA_MENUBAR)
  glfwInitHint(GLFW_COCOA_MENUBAR, GLFW_FALSE);
#endif
  if (glfwInit() != GLFW_TRUE) {
    std::fprintf(stderr, "xmedia-composer: glfwInit failed\n");
    return kExitFailure;
  }
  gl_guard.glfw_inited = true;
  glfwWindowHint(GLFW_VISIBLE, GLFW_FALSE);
#if defined(GLFW_COCOA_RETINA_FRAMEBUFFER)
  glfwWindowHint(GLFW_COCOA_RETINA_FRAMEBUFFER, GLFW_FALSE);
#endif
  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 3);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 3);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
  gl_guard.window = glfwCreateWindow(args.width, args.height,
                                     "xmedia-composer", nullptr, nullptr);
  if (!gl_guard.window) {
    std::fprintf(stderr, "xmedia-composer: glfwCreateWindow failed\n");
    return kExitFailure;
  }
  auto ctx = std::make_unique<GlfwGLContext>(gl_guard.window);
  if (!ctx->MakeCurrent()) {
    std::fprintf(stderr, "xmedia-composer: MakeCurrent failed\n");
    return kExitFailure;
  }
  GlPresenter presenter(std::move(ctx));
  if (!presenter.Init()) {
    std::fprintf(stderr, "xmedia-composer: presenter init failed\n");
    return kExitFailure;
  }
  std::string gl_error;
  auto scene = GlScene::Create(*presenter.api(), &gl_error);
  if (!scene) {
    std::fprintf(stderr, "xmedia-composer: scene create failed: %s\n", gl_error.c_str());
    return kExitFailure;
  }
  int drawable_w = args.width;
  int drawable_h = args.height;
  glfwGetFramebufferSize(gl_guard.window, &drawable_w, &drawable_h);
  drawable_w = (drawable_w / 2) * 2;
  drawable_h = (drawable_h / 2) * 2;

  const GlScene::LayerId video_layer = scene->AddVideoLayer(0);
  scene->SetLayerRect(video_layer, 0.f, 0.f, 1.f, 1.f);
  scene->SetLayerVisible(video_layer, true);

  const GlScene::LayerId overlay_layer = scene->AddVideoLayer(10);
  scene->SetLayerRect(overlay_layer, 0.f, 0.f, 1.f, 1.f);
  bool overlay_visible = args.visible && !args.overlay_url.empty();
  scene->SetLayerVisible(overlay_layer, overlay_visible);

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
    base_reader.Close();
    return kExitFailure;
  }
  if (cef_layer && !args.data_json.empty()) {
    cef_layer->SetHtmlData(args.data_json);
  }

  auto is_nvenc = [](const std::string& c) {
    return c == "h264_nvenc" || c == "hevc_nvenc";
  };
  auto is_qsv = [](const std::string& c) {
    return c == "h264_qsv" || c == "hevc_qsv";
  };
  auto is_hw_codec = [&](const std::string& c) {
    return is_nvenc(c) || is_qsv(c) || c == "h264_videotoolbox" ||
           c == "hevc_videotoolbox" || c == "h264_vaapi" || c == "hevc_vaapi";
  };
  auto map_nvenc_preset = [](const std::string& p) -> std::string {
    if (p.size() == 2 && p[0] == 'p' && p[1] >= '1' && p[1] <= '7') return p;
    if (p == "ultrafast") return "p1";
    if (p == "superfast") return "p2";
    if (p == "veryfast") return "p3";
    if (p == "faster" || p == "fast") return "p4";
    if (p == "medium") return "p5";
    return "p4";
  };

  auto build_encoder_params = [&](const std::string& codec_name) -> FFmpegVideoEncoder::Params {
    FFmpegVideoEncoder::Params p;
    p.codec_name = codec_name;
    p.width = drawable_w;
    p.height = drawable_h;
    p.fps_num = args.fps;
    p.fps_den = 1;
    p.gop = args.gop;
    if (codec_name == "libx264" || codec_name == "libx265") {
      p.preset = args.preset;
    }
    if (args.vbitrate_kbps > 0) {
      const int max_kbps = std::max(args.vbitrate_kbps + 200, args.vbitrate_kbps * 12 / 10);
      const int buf_kbps = args.vbitrate_kbps * 2;
      p.bit_rate = args.vbitrate_kbps * 1000;
      p.crf = -1;
      p.options["b"] = std::to_string(args.vbitrate_kbps) + "k";
      p.options["maxrate"] = std::to_string(max_kbps) + "k";
      p.options["bufsize"] = std::to_string(buf_kbps) + "k";
    }
    const bool is_live = IsNetworkUrl(args.out);
    if (codec_name == "h264_videotoolbox") {
      p.options["profile"] = "baseline";
      p.options["realtime"] = is_live ? "1" : "0";
      p.options["allow_sw"] = "1";
      p.options["bf"] = "0";
    } else if (is_nvenc(codec_name)) {
      p.options["preset"] = map_nvenc_preset(args.preset);
      p.options["rc"] = "vbr";
      p.options["forced-idr"] = "1";
      p.options["spatial-aq"] = "1";
      if (is_live) {
        p.options["tune"] = "ll";
        p.options["zerolatency"] = "1";
        p.options["bf"] = "0";
        if (codec_name == "h264_nvenc") p.options["profile"] = "baseline";
      } else {
        p.options["tune"] = "hq";
      }
    } else if (is_qsv(codec_name)) {
      p.options["preset"] = "veryfast";
      if (is_live) p.options["bf"] = "0";
    } else if (is_live && codec_name == "libx264") {
      p.options["profile"] = "baseline";
      p.options["bf"] = "0";
      p.options["tune"] = "zerolatency";
    }
    return p;
  };

  FFmpegVideoEncoder encoder;
  std::string active_vcodec = args.vcodec;
  bool enc_ok = false;
  const char* force_sw_env = std::getenv("XMEDIA_FORCE_SW_ENCODE");
  const bool force_sw = force_sw_env && std::strcmp(force_sw_env, "1") == 0;
  const bool want_hevc = args.vcodec == "hevc" || args.vcodec == "h265" ||
                         args.vcodec == "libx265" || args.vcodec == "hevc_nvenc" ||
                         args.vcodec == "hevc_qsv" || args.vcodec == "hevc_videotoolbox";
  const bool want_h264 = args.vcodec.empty() || args.vcodec == "libx264" ||
                         args.vcodec == "h264" || args.vcodec == "h264_videotoolbox" ||
                         args.vcodec == "h264_nvenc" || args.vcodec == "h264_qsv";

  if (!force_sw && is_hw_codec(args.vcodec)) {
    if (encoder.Initialize(build_encoder_params(args.vcodec))) {
      active_vcodec = args.vcodec;
      enc_ok = true;
      std::fprintf(stderr, "[xmedia-composer] using requested hardware encoder %s\n", active_vcodec.c_str());
    } else {
      std::fprintf(stderr, "[xmedia-composer] requested hardware encoder %s unavailable, probing fallback\n", args.vcodec.c_str());
    }
  }
#if defined(__APPLE__)
  if (!enc_ok && !force_sw && want_h264) {
    if (encoder.Initialize(build_encoder_params("h264_videotoolbox"))) {
      active_vcodec = "h264_videotoolbox";
      enc_ok = true;
      std::fprintf(stderr, "[xmedia-composer] using hardware encoder h264_videotoolbox\n");
    } else {
      std::fprintf(stderr, "[xmedia-composer] h264_videotoolbox unavailable, falling back to libx264\n");
    }
  }
#elif defined(__linux__)
  if (!enc_ok && !force_sw && (want_h264 || want_hevc)) {
    const char* hw_pref_env = std::getenv("XMEDIA_HW_ENCODER");
    const std::string hw_pref = hw_pref_env ? hw_pref_env : "";
    std::vector<std::string> linux_candidates;
    if (!hw_pref.empty() && hw_pref != "auto" && hw_pref != "none" && hw_pref != "sw") {
      if (hw_pref == "nvenc") linux_candidates.push_back(want_hevc ? "hevc_nvenc" : "h264_nvenc");
      else if (hw_pref == "qsv") linux_candidates.push_back(want_hevc ? "hevc_qsv" : "h264_qsv");
      else linux_candidates.push_back(hw_pref);
    } else if (hw_pref != "none" && hw_pref != "sw") {
      linux_candidates.push_back(want_hevc ? "hevc_nvenc" : "h264_nvenc");
      linux_candidates.push_back(want_hevc ? "hevc_qsv" : "h264_qsv");
    }
    for (const auto& cand : linux_candidates) {
      if (cand == args.vcodec) continue;
      if (encoder.Initialize(build_encoder_params(cand))) {
        active_vcodec = cand;
        enc_ok = true;
        std::fprintf(stderr, "[xmedia-composer] using Linux hardware encoder %s\n", active_vcodec.c_str());
        break;
      }
    }
    if (!enc_ok) {
      std::fprintf(stderr, "[xmedia-composer] Linux hardware encoder unavailable, falling back to software\n");
    }
  }
#endif
  if (!enc_ok) {
    if (want_hevc) {
      active_vcodec = "libx265";
    } else {
      active_vcodec = (args.vcodec.empty() || is_hw_codec(args.vcodec) || args.vcodec == "h264")
                          ? "libx264"
                          : args.vcodec;
    }
    enc_ok = encoder.Initialize(build_encoder_params(active_vcodec));
  }
  if (!enc_ok) {
    std::fprintf(stderr, "xmedia-composer: encoder %s init failed\n", active_vcodec.c_str());
    if (cef_layer) cef_layer->Stop();
    base_reader.Close();
    return kExitFailure;
  }

  ff::VideoConverter bgra_to_i420;
  if (!bgra_to_i420.Configure(drawable_w, drawable_h, AV_PIX_FMT_BGRA,
                              drawable_w, drawable_h, AV_PIX_FMT_YUV420P)) {
    std::fprintf(stderr, "xmedia-composer: BGRA->I420 setup failed\n");
    if (cef_layer) cef_layer->Stop();
    base_reader.Close();
    return kExitFailure;
  }

  FFmpegEncodeMuxer muxer;
  if (!muxer.Open(args.out, args.format)) {
    std::fprintf(stderr, "xmedia-composer: cannot open output %s (format=%s)\n",
                 args.out.c_str(), args.format.c_str());
    if (cef_layer) cef_layer->Stop();
    base_reader.Close();
    return kExitFailure;
  }
  FFmpegEncodeMuxer::VideoStreamParams vsp;
  vsp.codec_name = active_vcodec;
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
    base_reader.Close();
    return kExitFailure;
  }

  // Optional fault-isolated redundant/backup muxer (shares encoded packets with zero extra encode).
  FFmpegEncodeMuxer backup_muxer;
  int backup_video_idx = -1;
  int backup_audio_idx = -1;
  std::atomic<bool> backup_ok{false};
  if (!args.backup_out.empty()) {
    const std::string backup_fmt = !args.backup_format.empty()
                                       ? args.backup_format
                                       : (IsNetworkUrl(args.backup_out) ? "flv" : "mp4");
    if (backup_muxer.Open(args.backup_out, backup_fmt)) {
      backup_video_idx = backup_muxer.AddVideoStream(vsp);
      if (backup_video_idx >= 0) {
        backup_ok.store(true);
        std::fprintf(stderr, "[xmedia-composer] backup output ready: %s (format=%s)\n",
                     args.backup_out.c_str(), backup_fmt.c_str());
      } else {
        std::fprintf(stderr, "xmedia-composer: warning: backup AddVideoStream failed, continuing primary-only\n");
      }
    } else {
      std::fprintf(stderr, "xmedia-composer: warning: cannot open backup output %s (format=%s), continuing primary-only\n",
                   args.backup_out.c_str(), backup_fmt.c_str());
    }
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
      if (backup_ok.load()) {
        backup_audio_idx = backup_muxer.AddAudioStream(asp);
        if (backup_audio_idx < 0) {
          std::fprintf(stderr, "xmedia-composer: warning: backup AddAudioStream failed, backup will be video-only\n");
        }
      }
    } else {
      std::fprintf(stderr, "xmedia-composer: audio encoder %s init failed, continuing video-only\n",
                   args.acodec.c_str());
    }
  }

  ControlQueue control_queue;
  LiveStatusShared live_status;
  live_status.visible.store(overlay_visible);
  StdinControlReader stdin_reader;
  stdin_reader.Start(&control_queue);
  SocketControlServer socket_server;
  if (!args.control_sock.empty()) {
    if (socket_server.Start(args.control_sock, &control_queue, &live_status)) {
      std::fprintf(stderr, "[xmedia-composer] control socket ready: %s\n", args.control_sock.c_str());
    } else {
      std::fprintf(stderr, "[xmedia-composer] warning: failed to bind control socket %s\n", args.control_sock.c_str());
    }
  }

  EmitStatus("live", 0);
  const xb::TimeTicks stream_start = xb::TimeTicks::Now();
  const xb::TimeDelta frame_interval = xb::Microseconds(1000000LL / std::max(1, args.fps));
  const size_t row_bytes = static_cast<size_t>(drawable_w) * 4;
  const size_t bgra_bytes = static_cast<size_t>(drawable_w) * drawable_h * 4;

  struct EncodeJobItem {
    std::vector<uint8_t> bgra;
    int64_t pts_us = 0;
    int64_t dur_us = 0;
    std::vector<xb::scoped_refptr<AudioBuffer>> audio_bufs;
  };

  xb::Lock enc_lock;
  xb::ConditionVariable enc_cv_data(&enc_lock);
  xb::ConditionVariable enc_cv_space(&enc_lock);
  std::deque<EncodeJobItem> enc_queue;
  std::vector<std::vector<uint8_t>> free_bgra;
  for (int i = 0; i < 3; ++i) {
    free_bgra.emplace_back(bgra_bytes);
  }
  bool enc_eof = false;
  std::atomic<bool> mux_ok{true};
  std::atomic<int64_t> perf_enc_us{0};

  std::thread encode_thread([&]() {
    xb::platform_thread::SetName("xmedia-encode");
    xb::platform_thread::SetCurrentThreadPriority(xb::ThreadPriority::kDisplayCritical);
    std::vector<uint8_t> flip_row(row_bytes);
    for (;;) {
      EncodeJobItem item;
      {
        xb::AutoLock lk(enc_lock);
        while (enc_queue.empty() && !enc_eof && mux_ok.load()) {
          enc_cv_data.Wait();
        }
        if (enc_queue.empty() || !mux_ok.load()) break;
        item = std::move(enc_queue.front());
        enc_queue.pop_front();
        enc_cv_space.Signal();
      }

      const xb::TimeTicks te0 = xb::TimeTicks::Now();
      for (int top = 0, bottom = drawable_h - 1; top < bottom; ++top, --bottom) {
        uint8_t* a = item.bgra.data() + static_cast<size_t>(top) * row_bytes;
        uint8_t* b = item.bgra.data() + static_cast<size_t>(bottom) * row_bytes;
        std::memcpy(flip_row.data(), a, row_bytes);
        std::memcpy(a, b, row_bytes);
        std::memcpy(b, flip_row.data(), row_bytes);
      }

      ff::FramePtr src = ff::MakeFrame();
      src->width = drawable_w;
      src->height = drawable_h;
      src->format = AV_PIX_FMT_BGRA;
      src->data[0] = item.bgra.data();
      src->linesize[0] = drawable_w * 4;

      auto out_frame = VideoFrame::CreateBlackFrame(
          VideoFormat::kI420, Size{drawable_w, drawable_h},
          Size{drawable_w, drawable_h}, Rational{1, 1},
          xb::Microseconds(item.pts_us), xb::Microseconds(item.dur_us), 0);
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
        mux_ok.store(false);
        xb::AutoLock lk(enc_lock);
        enc_cv_space.Broadcast();
        break;
      }

      {
        xb::AutoLock lk(enc_lock);
        free_bgra.push_back(std::move(item.bgra));
        enc_cv_space.Signal();
      }

      std::vector<EncodedPacket> packets;
      if (!encoder.Encode(std::move(out_frame), &packets)) {
        std::fprintf(stderr, "xmedia-composer: encode failed\n");
        mux_ok.store(false);
        xb::AutoLock lk(enc_lock);
        enc_cv_space.Broadcast();
        break;
      }
      for (const auto& pkt : packets) {
        if (!muxer.WritePacket(video_stream_idx, pkt)) {
          std::fprintf(stderr, "xmedia-composer: muxer WritePacket failed\n");
          mux_ok.store(false);
          xb::AutoLock lk(enc_lock);
          enc_cv_space.Broadcast();
          break;
        }
        if (backup_ok.load() && backup_video_idx >= 0) {
          if (!backup_muxer.WritePacket(backup_video_idx, pkt)) {
            std::fprintf(stderr, "xmedia-composer: warning: backup WritePacket(video) failed, disabling backup\n");
            backup_ok.store(false);
          }
        }
      }
      if (mux_ok.load() && audio_stream_idx >= 0) {
        for (auto& abuf : item.audio_bufs) {
          std::vector<EncodedPacket> apkts;
          if (!audio_encoder.Encode(std::move(abuf), &apkts)) {
            std::fprintf(stderr, "xmedia-composer: audio encode failed\n");
            mux_ok.store(false);
            xb::AutoLock lk(enc_lock);
            enc_cv_space.Broadcast();
            break;
          }
          for (const auto& pkt : apkts) {
            if (!muxer.WritePacket(audio_stream_idx, pkt)) {
              std::fprintf(stderr, "xmedia-composer: muxer WritePacket(audio) failed\n");
              mux_ok.store(false);
              xb::AutoLock lk(enc_lock);
              enc_cv_space.Broadcast();
              break;
            }
            if (backup_ok.load() && backup_audio_idx >= 0) {
              if (!backup_muxer.WritePacket(backup_audio_idx, pkt)) {
                std::fprintf(stderr, "xmedia-composer: warning: backup WritePacket(audio) failed, disabling backup\n");
                backup_ok.store(false);
              }
            }
          }
          if (!mux_ok.load()) break;
        }
      }
      perf_enc_us.fetch_add((xb::TimeTicks::Now() - te0).InMicroseconds());
    }
  });

  int64_t frame_index = 0;
  int64_t encoded_frames = 0;
  int64_t dropped_ticks = 0;
  xb::scoped_refptr<VideoFrame> last_base_frame;
  xb::scoped_refptr<VideoFrame> last_uploaded_ov;
  xb::TimeTicks perf_window_start = xb::TimeTicks::Now();
  int64_t perf_wait_us = 0;
  int64_t perf_cef_us = 0;
  int64_t perf_gl_us = 0;
  int perf_frames = 0;

  while (!g_stop.IsSet() && mux_ok.load()) {
    for (const auto& cmd : control_queue.Drain()) {
      if (cmd.kind == "OVERLAY_DATA" || cmd.kind == "OVERLAY_ACTION") {
        if (cef_layer) {
          cef_layer->SetHtmlData(cmd.payload);
          cef_layer->Invalidate();
        }
      } else if (cmd.kind == "OVERLAY_VISIBLE") {
        overlay_visible = cmd.payload != "0" && cmd.payload != "false";
        live_status.visible.store(overlay_visible);
        scene->SetLayerVisible(overlay_layer, overlay_visible);
      } else if (cmd.kind == "OVERLAY_URL") {
        if (cmd.payload.empty()) {
          overlay_visible = false;
          live_status.visible.store(false);
          scene->SetLayerVisible(overlay_layer, false);
        } else if (cef_layer) {
          cef_layer->LoadUrl(cmd.payload);
          last_uploaded_ov.reset();
          overlay_visible = true;
          live_status.visible.store(true);
          scene->SetLayerVisible(overlay_layer, true);
        } else if (start_cef(cmd.payload)) {
          last_uploaded_ov.reset();
          overlay_visible = true;
          live_status.visible.store(true);
          scene->SetLayerVisible(overlay_layer, true);
        }
      }
    }

    const int64_t pts_us = (frame_index * 1000000LL) / std::max(1, args.fps);
    const int64_t next_pts_us = ((frame_index + 1) * 1000000LL) / std::max(1, args.fps);
    const int64_t dur_us = std::max<int64_t>(1, next_pts_us - pts_us);

    const xb::TimeTicks t0 = xb::TimeTicks::Now();
    bool reader_eof = false;
    size_t dec_q_depth = 0;
    auto base_frame = base_reader.PopVideoFrame(&reader_eof, &dec_q_depth);
    if (!base_frame && !last_base_frame && !reader_eof) {
      for (int wait_i = 0; wait_i < 250 && !g_stop.IsSet(); ++wait_i) {
        std::this_thread::sleep_for(xb::Milliseconds(10).ToChronoMicros());
        base_frame = base_reader.PopVideoFrame(&reader_eof, &dec_q_depth);
        if (base_frame || reader_eof) break;
      }
    }
    const xb::TimeTicks t1 = xb::TimeTicks::Now();
    perf_wait_us += (t1 - t0).InMicroseconds();

    if (base_frame) {
      scene->Upload(video_layer, *base_frame);
      last_base_frame = std::move(base_frame);
    } else if (!last_base_frame) {
      if (reader_eof) {
        std::fprintf(stderr, "xmedia-composer: failed to decode first video frame from %s\n",
                     args.input.c_str());
        mux_ok.store(false);
      }
      break;
    } else if (reader_eof) {
      break;
    }

    const xb::TimeTicks t2 = xb::TimeTicks::Now();
    if (cef_layer) {
      cef_layer->Pump();
      const auto ov = cef_layer->last_frame();
      if (ov && overlay_visible && ov.get() != last_uploaded_ov.get()) {
        scene->Upload(overlay_layer, *ov);
        last_uploaded_ov = ov;
      }
    }
    const xb::TimeTicks t3 = xb::TimeTicks::Now();
    perf_cef_us += (t3 - t2).InMicroseconds();

    if (!presenter.ComposeScene(*scene)) {
      std::fprintf(stderr, "xmedia-composer: ComposeScene failed at frame %lld\n",
                   static_cast<long long>(frame_index));
      mux_ok.store(false);
      break;
    }
    std::vector<uint8_t> bgra;
    size_t enc_q_depth = 0;
    {
      xb::AutoLock lk(enc_lock);
      while ((free_bgra.empty() || enc_queue.size() >= 2) && !g_stop.IsSet() && mux_ok.load()) {
        enc_cv_space.Wait();
      }
      if (g_stop.IsSet() || !mux_ok.load()) break;
      bgra = std::move(free_bgra.back());
      free_bgra.pop_back();
      enc_q_depth = enc_queue.size();
    }
    presenter.api()->context().ReadPixels(0, 0, drawable_w, drawable_h,
                                          GL_BGRA, GL_UNSIGNED_BYTE, bgra.data());
    const xb::TimeTicks t4 = xb::TimeTicks::Now();
    perf_gl_us += (t4 - t3).InMicroseconds();

    EncodeJobItem item;
    item.bgra = std::move(bgra);
    item.pts_us = pts_us;
    item.dur_us = dur_us;
    if (audio_stream_idx >= 0) {
      const int afs = audio_encoder.frame_size() > 0 ? audio_encoder.frame_size() : 1024;
      item.audio_bufs = base_reader.PopAudioBuffers(afs, pts_us, false);
    }
    {
      xb::AutoLock lk(enc_lock);
      enc_queue.push_back(std::move(item));
      enc_cv_data.Signal();
    }

    ++frame_index;
    ++encoded_frames;
    live_status.frames.store(encoded_frames);
    ++perf_frames;
    if (encoded_frames % std::max(1, args.fps) == 0) {
      EmitStatus("live", encoded_frames);
    }
    if (perf_frames >= std::max(30, args.fps * 4)) {
      const xb::TimeTicks now_perf = xb::TimeTicks::Now();
      const double sec = (now_perf - perf_window_start).InSecondsF();
      const int64_t enc_us_snap = perf_enc_us.exchange(0);
      std::fprintf(stderr,
                   "[xmedia-composer] perf fps=%.1f avg_ms(wait=%.2f cef=%.2f gl_read=%.2f enc=%.2f) "
                   "q(dec=%zu enc=%zu) drops(dec=%llu tick=%lld)\n",
                   sec > 0.0 ? perf_frames / sec : 0.0,
                   perf_wait_us / 1000.0 / perf_frames,
                   perf_cef_us / 1000.0 / perf_frames,
                   perf_gl_us / 1000.0 / perf_frames,
                   enc_us_snap / 1000.0 / perf_frames,
                   dec_q_depth, enc_q_depth,
                   static_cast<unsigned long long>(base_reader.dropped_frames()),
                   static_cast<long long>(dropped_ticks));
      perf_window_start = now_perf;
      perf_wait_us = 0;
      perf_cef_us = 0;
      perf_gl_us = 0;
      perf_frames = 0;
    }

    const xb::TimeTicks target_time = stream_start + xb::Microseconds(next_pts_us);
    const xb::TimeTicks now = xb::TimeTicks::Now();
    if (target_time > now) {
      std::this_thread::sleep_for((target_time - now).ToChronoMicros());
    } else if (now - target_time > frame_interval * 3) {
      const int64_t elapsed_us = (now - stream_start).InMicroseconds();
      const int64_t wall_frame = (elapsed_us * std::max(1, args.fps)) / 1000000LL;
      if (wall_frame > frame_index) {
        dropped_ticks += (wall_frame - frame_index);
        frame_index = wall_frame;
      }
    }
  }

  socket_server.Stop();
  stdin_reader.Stop();
  {
    xb::AutoLock lk(enc_lock);
    enc_eof = true;
    enc_cv_data.Broadcast();
    enc_cv_space.Broadcast();
  }
  if (encode_thread.joinable()) encode_thread.join();

  std::vector<EncodedPacket> flushed;
  encoder.Flush(&flushed);
  for (const auto& pkt : flushed) {
    muxer.WritePacket(video_stream_idx, pkt);
    if (backup_ok.load() && backup_video_idx >= 0 && !backup_muxer.WritePacket(backup_video_idx, pkt)) {
      backup_ok.store(false);
    }
  }
  if (audio_stream_idx >= 0) {
    const int afs = audio_encoder.frame_size() > 0 ? audio_encoder.frame_size() : 1024;
    const int64_t final_pts_us = (frame_index * 1000000LL) / std::max(1, args.fps);
    for (auto& abuf : base_reader.PopAudioBuffers(afs, final_pts_us, true)) {
      std::vector<EncodedPacket> apkts;
      if (audio_encoder.Encode(std::move(abuf), &apkts)) {
        for (const auto& pkt : apkts) {
          muxer.WritePacket(audio_stream_idx, pkt);
          if (backup_ok.load() && backup_audio_idx >= 0 && !backup_muxer.WritePacket(backup_audio_idx, pkt)) {
            backup_ok.store(false);
          }
        }
      }
    }
    std::vector<EncodedPacket> aflushed;
    audio_encoder.Flush(&aflushed);
    for (const auto& pkt : aflushed) {
      muxer.WritePacket(audio_stream_idx, pkt);
      if (backup_ok.load() && backup_audio_idx >= 0 && !backup_muxer.WritePacket(backup_audio_idx, pkt)) {
        backup_ok.store(false);
      }
    }
  }
  muxer.Finish();
  if (backup_ok.load()) backup_muxer.Finish();
  if (cef_layer) cef_layer->Stop();
  base_reader.Close();

  EmitStatus(g_stop.IsSet() ? "stopped" : (mux_ok ? "done" : "failed"), encoded_frames);
  return g_stop.IsSet() ? kExitCancelled : (mux_ok ? kExitOk : kExitFailure);
}

#endif  // XMEDIA_HAS_CEF

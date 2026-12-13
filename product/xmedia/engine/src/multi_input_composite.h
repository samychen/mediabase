// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_ENGINE_MULTI_INPUT_COMPOSITE_H_
#define XMEDIA_ENGINE_MULTI_INPUT_COMPOSITE_H_

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

struct AVFrame;
struct AVPacket;

namespace xmedia_bridge {

struct MultiInputCompositeConfig {
  std::vector<std::string> inputs;
  std::string filter_complex;
  std::string output;
  std::string format = "flv";
  std::string video_codec = "libx264";
  std::string preset = "veryfast";
  std::string tune = "zerolatency";
  std::string profile = "baseline";
  int width = 1280;
  int height = 720;
  int fps = 30;
  int gop = 30;
  int video_bitrate_kbps = 4000;
  bool include_audio = false;
  int audio_bitrate_bps = 128000;
};

// Native C++20 multi-input vision mixer composite runner:
//   * 1..N concurrent reader/decoder threads (RTSP TCP / RTMP / HTTP / file)
//     with automatic reconnect and lock-guarded latest-frame slots.
//   * Single synchronized wall-clock compositor thread ticking at target FPS,
//     pushing each slot's latest frame (or black fallback while connecting)
//     into a libavfilter AVFilterGraph (`[0:v]..[N-1:v]` -> `[vout]`).
//   * Encodes H.264 baseline zerolatency (plus optional AAC audio from input 0)
//     and writes via xmedia::media::FlvRtmpReassembler to MediaMTX RTMP.
//   * Compiled with -fno-exceptions -fno-rtti to match xmedia-kit.
class MultiInputCompositeRunner {
 public:
  MultiInputCompositeRunner(
      MultiInputCompositeConfig cfg,
      std::function<void(int)> on_progress,
      std::function<void(bool ok, std::string error)> on_done,
      std::function<void(std::string diag)> on_diag = nullptr);
  ~MultiInputCompositeRunner();

  MultiInputCompositeRunner(const MultiInputCompositeRunner&) = delete;
  MultiInputCompositeRunner& operator=(const MultiInputCompositeRunner&) = delete;

  bool Start();
  void Cancel();
  void Pause();
  void Resume();

 private:
  struct InputSlot {
    std::mutex mu;
    AVFrame* latest_yuv = nullptr;
    bool has_frame = false;
  };

  struct QueuedAudioPkt {
    AVPacket* pkt = nullptr;
    int64_t pts_ms = 0;
  };

  static int InterruptCallback(void* opaque);
  void ReaderLoop(size_t index);
  void CompositorLoop();
  void SleepInterruptibleMs(int ms);
  AVFrame* AllocBlackYuv420p(int w, int h) const;

  MultiInputCompositeConfig cfg_;
  std::function<void(int)> on_progress_;
  std::function<void(bool, std::string)> on_done_;
  std::function<void(std::string)> on_diag_;

  std::atomic<bool> cancel_{false};
  std::atomic<bool> paused_{false};
  std::atomic<bool> started_{false};

  std::mutex cv_mu_;
  std::condition_variable cv_;

  std::vector<std::unique_ptr<InputSlot>> slots_;
  std::vector<std::thread> reader_threads_;
  std::thread compositor_thread_;

  std::mutex audio_mu_;
  std::deque<QueuedAudioPkt> audio_queue_;
};

}  // namespace xmedia_bridge

#endif  // XMEDIA_ENGINE_MULTI_INPUT_COMPOSITE_H_

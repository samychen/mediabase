// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_BRIDGE_REPLAY_PLAYOUT_H_
#define XMEDIA_BRIDGE_REPLAY_PLAYOUT_H_

#include <atomic>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace xmedia_bridge {

struct ReplayPlayoutConfig {
  // Ordered finite VOD clip URLs (MediaMTX playback /get fMP4 or local files).
  std::vector<std::string> inputs;
  // FFmpeg filter_complex graph referencing [0:v]..[N-1:v] and producing [vout].
  std::string filter_complex;
  // Output URL (e.g. rtmp://127.0.0.1:1935/pgm-replay or local .flv for tests).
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
};

// Native C++20 slow-motion replay playlist playout runner.
// Consumes 1..N finite VOD clips through a demand-driven libavfilter graph
// (setpts slow-motion, trim, xfade/concat, realtime pacing), encodes H.264
// baseline zerolatency, and pushes FLV tags over RTMP via xmedia-kit's
// FlvRtmpReassembler (zero external ffmpeg CLI subprocess).
class ReplayPlayoutRunner {
 public:
  ReplayPlayoutRunner(ReplayPlayoutConfig cfg,
                      std::function<void(int progress)> on_progress,
                      std::function<void(bool ok, std::string error)> on_done,
                      std::function<void(std::string diag)> on_diag = nullptr);
  ~ReplayPlayoutRunner();

  ReplayPlayoutRunner(const ReplayPlayoutRunner&) = delete;
  ReplayPlayoutRunner& operator=(const ReplayPlayoutRunner&) = delete;

  bool Start();
  void Cancel();
  void Pause();
  void Resume();

 private:
  static int InterruptCallback(void* opaque);
  void WorkerLoop();
  void SleepInterruptibleMs(int ms);

  ReplayPlayoutConfig cfg_;
  std::function<void(int)> on_progress_;
  std::function<void(bool, std::string)> on_done_;
  std::function<void(std::string)> on_diag_;

  std::atomic<bool> started_{false};
  std::atomic<bool> cancel_{false};
  std::atomic<bool> paused_{false};
  std::mutex cv_mu_;
  std::condition_variable cv_;
  std::thread worker_thread_;
};

}  // namespace xmedia_bridge

#endif  // XMEDIA_BRIDGE_REPLAY_PLAYOUT_H_

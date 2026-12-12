// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_ENGINE_PROGRAM_DELAY_H_
#define XMEDIA_ENGINE_PROGRAM_DELAY_H_

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

struct AVCodecParameters;
struct AVPacket;

namespace xmedia_bridge {

// Continuous broadcast Program Delay runner:
//   * Single persistent RTMP/network reader with seamless auto-reconnect
//     (absorbs source loops/brief drops inside the delay buffer).
//   * Compressed-packet FIFO ring buffer (zero re-encoding, <1% CPU).
//   * DTS-paced emission on ONE persistent RTMP FLV output connection starting
//     cleanly on an IDR keyframe — zero chunk gaps, zero disconnect flicker.
class ProgramDelayRunner {
 public:
  ProgramDelayRunner(std::string input,
                     std::string output,
                     std::string format,
                     int delay_sec,
                     bool include_audio,
                     std::function<void(int)> on_progress,
                     std::function<void(bool ok, std::string error)> on_done,
                     std::function<void(std::string diag)> on_diag = nullptr);
  ~ProgramDelayRunner();

  ProgramDelayRunner(const ProgramDelayRunner&) = delete;
  ProgramDelayRunner& operator=(const ProgramDelayRunner&) = delete;

  bool Start();
  void Cancel();
  void Pause();
  void Resume();

 private:
  struct QueuedPkt {
    AVPacket* pkt = nullptr;
    int out_stream_idx = 0;
    int64_t dts_ms = 0;
    int64_t pts_ms = 0;
    bool is_video = true;
    bool is_keyframe = false;
    std::chrono::steady_clock::time_point emit_at;
  };

  static int InterruptCallback(void* opaque);
  void ReaderLoop();
  void WriterLoop();
  void SleepInterruptibleMs(int ms);
  void ClearQueueLocked();

  std::string input_;
  std::string output_;
  std::string format_;
  int delay_sec_ = 15;
  bool include_audio_ = false;
  std::function<void(int)> on_progress_;
  std::function<void(bool, std::string)> on_done_;
  std::function<void(std::string)> on_diag_;

  std::atomic<bool> cancel_{false};
  std::atomic<bool> paused_{false};
  std::atomic<bool> started_{false};

  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<QueuedPkt> queue_;
  size_t queued_bytes_ = 0;
  bool has_codecpar_ = false;
  AVCodecParameters* video_par_ = nullptr;
  AVCodecParameters* audio_par_ = nullptr;

  std::thread reader_thread_;
  std::thread writer_thread_;
};

}  // namespace xmedia_bridge

#endif  // XMEDIA_ENGINE_PROGRAM_DELAY_H_

// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef XMEDIA_BRIDGE_AUDIO_EXTRACT_H_
#define XMEDIA_BRIDGE_AUDIO_EXTRACT_H_

#include <atomic>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <string>
#include <thread>

namespace xmedia_bridge {

struct AudioExtractConfig {
  // Input media file path or RTSP/RTMP/HTTP stream URL.
  std::string input;
  // Output destination:
  // - pcm_stream == false: local RIFF/WAVE (.wav) file path (for whisper.cpp).
  // - pcm_stream == true:  Unix domain socket path (AF_UNIX SOCK_STREAM) receiving raw s16le PCM (for FunASR).
  std::string output;
  int sample_rate = 16000;
  int channels = 1;
  bool pcm_stream = false;
};

// Native C++20 ASR audio extraction runner powered by linked libavformat/
// libavcodec/libswresample (zero external ffmpeg CLI subprocess).
// Supports both offline 16 kHz mono WAV extraction and real-time 16 kHz mono
// s16le PCM streaming over an AF_UNIX socket.
class AudioExtractRunner {
 public:
  AudioExtractRunner(AudioExtractConfig cfg,
                     std::function<void(int progress)> on_progress,
                     std::function<void(bool ok, std::string error)> on_done,
                     std::function<void(std::string diag)> on_diag = nullptr);
  ~AudioExtractRunner();

  AudioExtractRunner(const AudioExtractRunner&) = delete;
  AudioExtractRunner& operator=(const AudioExtractRunner&) = delete;

  bool Start();
  void Cancel();
  void Pause();
  void Resume();

 private:
  static int InterruptCallback(void* opaque);
  void WorkerLoop();
  void SleepInterruptibleMs(int ms);

  AudioExtractConfig cfg_;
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

#endif  // XMEDIA_BRIDGE_AUDIO_EXTRACT_H_

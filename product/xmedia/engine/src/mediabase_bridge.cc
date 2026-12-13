// Copyright 2026 The mediabase Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.
//
// xmedia-bridge — the PRODUCT-OWNED sidecar that turns xmedia-kit (C++20
// media SDK) into a mediabase engine subprocess.
//
// WHY a separate process and not a Node addon: mediabase's one layering rule
// says pixels, codecs and rendering belong to a product layer, in a native
// process the product owns. The host only issues COMMANDS; media bytes never
// cross the WS control plane.
//
// WHAT THIS PROCESS ACTUALLY DOES (the product is a transcode/encode service):
//   `publish.*` drives xmedia::media::TranscodeJob: demux a source, encode
//   (or stream-copy) and mux to a LIVE RTMP endpoint with `realtime` pacing,
//   or to a local file for offline jobs. The viewer plays the output straight
//   from MediaMTX via WHEP/HLS — the browser does the rendering, no frame
//   pixels ever travel through mediabase (neither stdout nor scratch).
//
// There is deliberately NO xmedia::Player pipeline here: no compositor, no
// window, no TakeSnapshot, no JPEG/scratch byte exchange, no playback verbs.
// Playback is the browser's job, not the engine's.
//
// WIRE CONTRACT (owned by @mediabase/engine-client, implemented here):
//   * stdin:  one tab-separated command per line.
//   * stdout: exactly ONE tab-separated response line per command, in order
//             (the client matches replies FIFO). stdout is a CLEAN protocol
//             channel — every diagnostic goes to stderr.
//   * hello:  "<verb>\t<protocol>\t<engine>\t<sandboxed>" — protocol MUST equal
//             ENGINE_PROTOCOL_VERSION in @mediabase/engine-client (currently 1).
//   * ok:     "ok\t<col>\t<col>…"; a refusal is "err\t<code>\t<message>",
//             which callOk() turns into a coded ENGINE RpcError.
//   * events: the line protocol is strictly request/response, so the engine
//             CANNOT push notifications to stdout (that would desynchronise the
//             FIFO). It queues them and `events` drains the queue on demand.
//
// The verb/column vocabulary is generated from protocol/contract.json into
// engine/src/xmedia_protocol.h (see scripts/gen-protocol.mjs). Edit the JSON,
// not the header.

#include <algorithm>
#include <cerrno>
#include <climits>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <initializer_list>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include <fcntl.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

#include "audio_extract.h"
#include "base/logging.h"
#include "base/synchronization/lock.h"
#include "base/time/time.h"
#include "media/transcode/ffmpeg_concat_job.h"
#include "media/transcode/ffmpeg_remuxer.h"
#include "media/transcode/ffmpeg_transcode_job.h"
#include "multi_input_composite.h"
#include "player/public/global.h"
#include "program_delay.h"
#include "replay_playout.h"
#include "sandbox.h"
#include "xmedia_protocol.h"

namespace {

namespace xb = xmedia::base;

// Process-level: was --sandbox engaged? Reported in every status so operators
// (and the host's engine-state) can confirm the hardening is active.
bool g_sandboxed = false;

// argv[0] of this bridge: the bake/composer binary is probed as a SIBLING of
// the bridge unless optionsJson names one explicitly.
std::string g_argv0;

volatile sig_atomic_t g_stop_requested = 0;

void HandleStopSignal(int /*sig*/) {
  g_stop_requested = 1;
}

bool ReadStdinLine(std::string* buffer, std::string* line) {
  for (;;) {
    const size_t nl = buffer->find('\n');
    if (nl != std::string::npos) {
      *line = buffer->substr(0, nl);
      buffer->erase(0, nl + 1);
      return true;
    }
    if (g_stop_requested) return false;
    char chunk[4096];
    const ssize_t n = ::read(STDIN_FILENO, chunk, sizeof(chunk));
    if (n > 0) {
      buffer->append(chunk, static_cast<size_t>(n));
      continue;
    }
    if (n == 0) {
      if (!buffer->empty()) {
        *line = std::move(*buffer);
        buffer->clear();
        return true;
      }
      return false;
    }
    if (errno == EINTR) {
      if (g_stop_requested) return false;
      continue;
    }
    return false;
  }
}

constexpr size_t kMaxQueuedEvents = 256;

class EventQueue {
 public:
  void Push(std::string json) {
    xb::AutoLock lock(lock_);
    if (events_.size() >= kMaxQueuedEvents) events_.pop_front();
    events_.push_back(std::move(json));
  }

  std::string DrainJson() {
    xb::AutoLock lock(lock_);
    std::string out = "[";
    for (size_t i = 0; i < events_.size(); ++i) {
      if (i != 0) out += ',';
      out += events_[i];
    }
    out += ']';
    events_.clear();
    return out;
  }

 private:
  xb::Lock lock_;
  std::deque<std::string> events_ GUARDED_BY(lock_);
};

EventQueue& GlobalEvents() {
  static EventQueue* instance = new EventQueue();
  return *instance;
}

void QueueEvent(std::string json) {
  GlobalEvents().Push(std::move(json));
}

bool IsNetworkUrl(std::string_view url) {
  const size_t scheme = url.find("://");
  return scheme != std::string_view::npos && scheme > 0;
}

bool IsSrtUrl(std::string_view url) {
  if (url.size() < 6) return false;
  return (url[0] == 's' || url[0] == 'S') && (url[1] == 'r' || url[1] == 'R') &&
         (url[2] == 't' || url[2] == 'T') && url[3] == ':' && url[4] == '/' &&
         url[5] == '/';
}

// Derive companion `_proxy` network URL for low-bitrate multiview monitoring.
// Examples:
//   rtmp://127.0.0.1:1935/cam1 -> rtmp://127.0.0.1:1935/cam1_proxy
//   srt://127.0.0.1:8890?streamid=publish:cam1&pkt_size=1316
//     -> srt://127.0.0.1:8890?streamid=publish:cam1_proxy&pkt_size=1316
std::string DeriveProxyUrl(std::string_view output) {
  if (!IsNetworkUrl(output)) return "";
  if (IsSrtUrl(output)) {
    const std::string_view marker = "streamid=publish:";
    const size_t pos = output.find(marker);
    if (pos == std::string_view::npos) return "";
    const size_t path_start = pos + marker.size();
    const size_t path_end = output.find('&', path_start);
    const std::string_view path =
        path_end == std::string_view::npos ? output.substr(path_start)
                                           : output.substr(path_start, path_end - path_start);
    if (path.empty() || path.ends_with("_proxy")) return "";
    std::string out(output.substr(0, path_start));
    out.append(path);
    out.append("_proxy");
    if (path_end != std::string_view::npos) out.append(output.substr(path_end));
    return out;
  }
  const size_t cut = output.find_first_of("?#");
  std::string_view base = cut == std::string_view::npos ? output : output.substr(0, cut);
  while (!base.empty() && base.back() == '/') base.remove_suffix(1);
  if (base.empty() || base.ends_with("_proxy")) return "";
  std::string out(base);
  out.append("_proxy");
  if (cut != std::string_view::npos) out.append(output.substr(cut));
  return out;
}

bool IsHevcCodec(std::string_view vcodec) {
  return vcodec == "libx265" || vcodec == "hevc" || vcodec == "h265" ||
         vcodec == "hevc_videotoolbox" || vcodec == "hevc_nvenc" ||
         vcodec == "hevc_vaapi" || vcodec == "hevc_qsv" || vcodec == "hevc_amf";
}

bool IsNvencCodec(std::string_view vcodec) {
  return vcodec == "h264_nvenc" || vcodec == "hevc_nvenc";
}

bool IsExplicitHwCodec(std::string_view vcodec) {
  return vcodec == "h264_videotoolbox" || vcodec == "hevc_videotoolbox" ||
         vcodec == "h264_nvenc" || vcodec == "hevc_nvenc" ||
         vcodec == "h264_vaapi" || vcodec == "hevc_vaapi" ||
         vcodec == "h264_qsv" || vcodec == "hevc_qsv" ||
         vcodec == "h264_amf" || vcodec == "hevc_amf";
}

bool ShouldPreferHardwareVideoEncode(std::string_view vcodec) {
  const char* force_sw = std::getenv("XMEDIA_FORCE_SW_ENCODE");
  if (force_sw && std::string_view(force_sw) == "1") return false;
  return vcodec == "libx264" || vcodec == "h264" || vcodec == "avc" ||
         IsHevcCodec(vcodec) || IsExplicitHwCodec(vcodec);
}

// Bounds concurrent offline ClipExport jobs (default 2 units, override via
// XMEDIA_MAX_CONCURRENT_CLIPS=1..8) with resolution weighting: 4K exports
// consume 2 units (serialized on default 2-unit budget) while 1080p/9:16
// exports consume 1 unit, preventing OOM under burst 4K exports.
class ClipSlotGate {
 public:
  ClipSlotGate() : limit_(ResolveLimit()) {}

  bool Acquire(const xmedia::media::TranscodeCancelToken* cancel, int weight = 1) {
    const int w = std::max(1, std::min(weight, limit_));
    std::unique_lock<std::mutex> lock(mu_);
    cv_.wait(lock, [this, cancel, w]() {
      return (active_ + w <= limit_) || (cancel && cancel->IsCancelled());
    });
    if (cancel && cancel->IsCancelled()) return false;
    active_ += w;
    return true;
  }

  void Release(int weight = 1) {
    const int w = std::max(1, std::min(weight, limit_));
    {
      std::lock_guard<std::mutex> lock(mu_);
      active_ = std::max(0, active_ - w);
    }
    cv_.notify_all();
  }

  void WakeAll() {
    std::lock_guard<std::mutex> lock(mu_);
    cv_.notify_all();
  }

  int limit() const { return limit_; }

 private:
  static int ResolveLimit() {
    constexpr int kDefaultLimit = 2;
    const char* env = std::getenv("XMEDIA_MAX_CONCURRENT_CLIPS");
    if (!env || !*env) return kDefaultLimit;
    const int v = std::atoi(env);
    return std::max(1, std::min(8, v));
  }

  const int limit_;
  std::mutex mu_;
  std::condition_variable cv_;
  int active_ = 0;
};

// A response column must never contain a tab or a newline: either would split
// one reply into two (or misalign the FIFO). Applied to EVERY column we emit.
std::string ColumnSafe(std::string_view in) {
  std::string out;
  out.reserve(in.size());
  for (const char c : in) {
    out.push_back((c == '\t' || c == '\n' || c == '\r') ? ' ' : c);
  }
  return out;
}

std::string JsonEscape(std::string_view in) {
  std::string out;
  out.reserve(in.size() + 8);
  for (const char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\t': out += "\\t"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          char buf[7];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned char>(c));
          out += buf;
        } else {
          out.push_back(c);
        }
    }
  }
  return out;
}

std::vector<std::string> SplitTabs(const std::string& line) {
  std::vector<std::string> parts;
  size_t start = 0;
  for (;;) {
    const size_t tab = line.find('\t', start);
    if (tab == std::string_view::npos) {
      parts.push_back(line.substr(start));
      return parts;
    }
    parts.push_back(line.substr(start, tab - start));
    start = tab + 1;
  }
}

std::string Ok(std::initializer_list<std::string_view> columns = {}) {
  std::string out = "ok";
  for (const std::string_view column : columns) {
    out += '\t';
    out += ColumnSafe(column);
  }
  return out;
}

std::string Err(std::string_view code, std::string_view message) {
  return "err\t" + ColumnSafe(code) + "\t" + ColumnSafe(message);
}

template <typename E>
std::string Col(const std::vector<std::string>& parts, E idx, const std::string& fallback) {
  const size_t i = static_cast<size_t>(idx) + 1;  // +1: skip the leading verb
  return parts.size() > i ? parts[i] : fallback;
}

struct PublishSnapshot {
  bool running = false;
  bool done = false;
  bool ok = false;
  bool paused = false;
  int progress = 0;
  std::string input;
  std::string output;
  std::string format;
  std::string options;  // raw optionsJson echo ("" when the host sent none)
  std::string error;
  xb::TimeTicks started_at;
  xb::TimeTicks finished_at;
  xb::TimeTicks paused_at;
  xb::TimeDelta paused_total;
};

struct Job {
  xb::Lock lock;
  PublishSnapshot snap GUARDED_BY(lock);
  std::unique_ptr<xmedia::media::TranscodeJob> job;
  std::unique_ptr<xmedia::media::TranscodeJob> backup_job;
  std::unique_ptr<xmedia::media::TranscodeJob> proxy_job;
  std::unique_ptr<xmedia_bridge::ProgramDelayRunner> delay_job;
  std::unique_ptr<xmedia_bridge::MultiInputCompositeRunner> composite_job;
  std::unique_ptr<xmedia_bridge::ReplayPlayoutRunner> replay_job;
  std::unique_ptr<xmedia_bridge::AudioExtractRunner> audio_job;
};

struct BakeSnapshot {
  bool running = false;
  bool done = false;
  bool ok = false;
  bool cancelled = false;
  int progress = 0;
  std::string stage = "queued";
  std::string html;
  std::string output;
  std::string error;
  xb::TimeTicks started_at;
  xb::TimeTicks finished_at;
  int exit_code = -1;
};

struct BakeJob {
  xb::Lock lock;
  BakeSnapshot snap GUARDED_BY(lock);
  pid_t pid = -1;
  int stderr_fd = -1;  // owned by the reader thread; closed there
  std::string last_diag GUARDED_BY(lock);
  std::thread reader;
  std::thread waiter;
};

std::string BakeStatusJson(const BakeSnapshot& snap) {
  const xb::TimeTicks end = snap.running ? xb::TimeTicks::Now() : snap.finished_at;
  const int64_t elapsed_ms =
      !snap.started_at.is_null() ? std::max<int64_t>(0, (end - snap.started_at).InMilliseconds()) : 0;
  std::ostringstream os;
  os << "{\"kind\":\"bake\""
     << ",\"running\":" << (snap.running ? "true" : "false")
     << ",\"done\":" << (snap.done ? "true" : "false")
     << ",\"ok\":" << (snap.ok ? "true" : "false")
     << ",\"cancelled\":" << (snap.cancelled ? "true" : "false")
     << ",\"progress\":" << snap.progress
     << ",\"stage\":\"" << JsonEscape(snap.stage) << "\""
     << ",\"html\":\"" << JsonEscape(snap.html) << "\""
     << ",\"output\":\"" << JsonEscape(snap.output) << "\""
     << ",\"error\":\"" << JsonEscape(snap.error) << "\""
     << ",\"exitCode\":" << snap.exit_code
     << ",\"elapsedMs\":" << elapsed_ms
     << "}";
  return os.str();
}

struct ComposeSnapshot {
  bool running = false;
  bool done = false;
  bool ok = false;
  bool cancelled = false;
  bool visible = true;
  int64_t frames = 0;
  std::string stage = "queued";
  std::string input;
  std::string overlay_url;
  std::string output;
  std::string format;
  std::string error;
  xb::TimeTicks started_at;
  xb::TimeTicks finished_at;
  int exit_code = -1;
};

struct ComposeJob {
  xb::Lock lock;
  ComposeSnapshot snap GUARDED_BY(lock);
  pid_t pid = -1;
  int stdin_fd = -1;
  int stderr_fd = -1;
  std::string last_diag GUARDED_BY(lock);
  std::thread reader;
  std::thread waiter;
};

std::string ComposeStatusJson(const ComposeSnapshot& snap, bool sandboxed,
                              const std::string& jobId = "") {
  const xb::TimeTicks end = snap.running ? xb::TimeTicks::Now() : snap.finished_at;
  const int64_t elapsed_ms =
      !snap.started_at.is_null() ? std::max<int64_t>(0, (end - snap.started_at).InMilliseconds()) : 0;
  std::ostringstream os;
  os << "{\"kind\":\"compose\""
     << ",\"running\":" << (snap.running ? "true" : "false")
     << ",\"done\":" << (snap.done ? "true" : "false")
     << ",\"ok\":" << (snap.ok ? "true" : "false")
     << ",\"cancelled\":" << (snap.cancelled ? "true" : "false")
     << ",\"visible\":" << (snap.visible ? "true" : "false")
     << ",\"frames\":" << snap.frames
     << ",\"stage\":\"" << JsonEscape(snap.stage) << "\""
     << ",\"input\":\"" << JsonEscape(snap.input) << "\""
     << ",\"overlayUrl\":\"" << JsonEscape(snap.overlay_url) << "\""
     << ",\"output\":\"" << JsonEscape(snap.output) << "\""
     << ",\"format\":\"" << JsonEscape(snap.format) << "\""
     << ",\"error\":\"" << JsonEscape(snap.error) << "\""
     << ",\"exitCode\":" << snap.exit_code
     << ",\"elapsedMs\":" << elapsed_ms
     << ",\"sandboxed\":" << (sandboxed ? "true" : "false")
     << ",\"jobId\":\"" << JsonEscape(jobId) << "\""
     << "}";
  return os.str();
}

struct ClipSnapshot {
  bool running = false;
  bool done = false;
  bool ok = false;
  bool cancelled = false;
  int progress = 0;
  std::string stage = "queued";
  std::string preset = "lossless";
  std::string output;
  int input_count = 0;
  std::string error;
  xb::TimeTicks started_at;
  xb::TimeTicks finished_at;
};

struct ClipJob {
  xb::Lock lock;
  ClipSnapshot snap GUARDED_BY(lock);
  xmedia::media::TranscodeCancelToken cancel_token;
  std::thread worker;
};

std::string ClipStatusJson(const ClipSnapshot& snap, const std::string& jobId = "") {
  const xb::TimeTicks end = snap.running ? xb::TimeTicks::Now() : snap.finished_at;
  const int64_t elapsed_ms =
      !snap.started_at.is_null() ? std::max<int64_t>(0, (end - snap.started_at).InMilliseconds()) : 0;
  std::ostringstream os;
  os << "{\"kind\":\"clip\""
     << ",\"running\":" << (snap.running ? "true" : "false")
     << ",\"done\":" << (snap.done ? "true" : "false")
     << ",\"ok\":" << (snap.ok ? "true" : "false")
     << ",\"cancelled\":" << (snap.cancelled ? "true" : "false")
     << ",\"progress\":" << snap.progress
     << ",\"stage\":\"" << JsonEscape(snap.stage) << "\""
     << ",\"preset\":\"" << JsonEscape(snap.preset) << "\""
     << ",\"output\":\"" << JsonEscape(snap.output) << "\""
     << ",\"inputCount\":" << snap.input_count
     << ",\"error\":\"" << JsonEscape(snap.error) << "\""
     << ",\"elapsedMs\":" << elapsed_ms
     << ",\"jobId\":\"" << JsonEscape(jobId) << "\""
     << "}";
  return os.str();
}

std::vector<std::string> JsonStringArray(const std::string& json) {
  std::vector<std::string> out;
  size_t cursor = json.find('[');
  if (cursor == std::string::npos) return out;
  ++cursor;
  while (cursor < json.size()) {
    while (cursor < json.size() && (json[cursor] == ' ' || json[cursor] == ',' || json[cursor] == '\t' || json[cursor] == '\n' || json[cursor] == '\r')) {
      ++cursor;
    }
    if (cursor >= json.size() || json[cursor] == ']') break;
    if (json[cursor] != '"') break;
    ++cursor;
    std::string item;
    while (cursor < json.size() && json[cursor] != '"') {
      if (json[cursor] == '\\' && cursor + 1 < json.size()) {
        ++cursor;
        if (cursor < json.size()) item += json[cursor++];
        continue;
      }
      item += json[cursor++];
    }
    if (cursor < json.size() && json[cursor] == '"') ++cursor;
    if (!item.empty()) out.push_back(std::move(item));
  }
  return out;
}

std::vector<std::string> JsonStringArrayField(const std::string& json, const std::string& key) {
  const std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) {
    at = json.find("\"" + key + "\": ");
    if (at == std::string::npos) return {};
  }
  const size_t open = json.find('[', at + needle.size());
  if (open == std::string::npos) return {};
  return JsonStringArray(json.substr(open));
}

std::string JsonStringField(const std::string& json, const std::string& key) {
  const std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) {
    at = json.find("\"" + key + "\": ");
    if (at == std::string::npos) return "";
  }
  size_t cursor = at + needle.size();
  while (cursor < json.size() && json[cursor] == ' ') ++cursor;
  if (cursor >= json.size() || json[cursor] != '"') return "";
  ++cursor;
  std::string out;
  while (cursor < json.size() && json[cursor] != '"') {
    if (json[cursor] == '\\' && cursor + 1 < json.size()) {
      ++cursor;
      if (cursor < json.size()) out += json[cursor++];
      continue;
    }
    out += json[cursor++];
  }
  return out;
}

double JsonNumberField(const std::string& json, const std::string& key,
                       double fallback) {
  const std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) {
    at = json.find("\"" + key + "\": ");
    if (at == std::string::npos) return fallback;
  }
  size_t cursor = at + needle.size();
  while (cursor < json.size() && json[cursor] == ' ') ++cursor;
  const char* begin = json.c_str() + cursor;
  char* end = nullptr;
  const double value = std::strtod(begin, &end);
  return end != begin ? value : fallback;
}

bool JsonBoolField(const std::string& json, const std::string& key,
                   bool fallback) {
  const std::string quoted = JsonStringField(json, key);
  if (quoted == "true") return true;
  if (quoted == "false") return false;
  const std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) {
    at = json.find("\"" + key + "\": ");
    if (at == std::string::npos) return fallback;
  }
  size_t cursor = at + needle.size();
  while (cursor < json.size() && json[cursor] == ' ') ++cursor;
  if (json.compare(cursor, 4, "true") == 0) return true;
  if (json.compare(cursor, 5, "false") == 0) return false;
  return fallback;
}

std::string ToCefUrl(const std::string& html_path) {
  if (html_path.rfind("http://", 0) == 0 || html_path.rfind("https://", 0) == 0 ||
      html_path.rfind("file://", 0) == 0) {
    return html_path;
  }
  std::vector<char> resolved(PATH_MAX + 1, '\0');
  if (realpath(html_path.c_str(), resolved.data()) == nullptr) {
    return html_path;
  }
  return std::string("file://") + resolved.data();
}

std::string DirOf(const std::string& path) {
  const size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? std::string(".") : path.substr(0, slash);
}

std::string StatusJson(const PublishSnapshot& snap, bool sandboxed,
                       const std::string& jobId = "") {
  const xb::TimeTicks end = snap.running ? xb::TimeTicks::Now() : snap.finished_at;
  xb::TimeDelta paused = snap.paused_total;
  if (snap.paused && !snap.paused_at.is_null()) paused += end - snap.paused_at;
  const int64_t elapsed_ms =
      !snap.started_at.is_null()
          ? std::max<int64_t>(0, (end - snap.started_at - paused).InMilliseconds())
          : 0;
  std::ostringstream os;
  os << "{\"running\":" << (snap.running ? "true" : "false")
     << ",\"done\":" << (snap.done ? "true" : "false")
     << ",\"ok\":" << (snap.ok ? "true" : "false")
     << ",\"progress\":" << snap.progress
     << ",\"input\":\"" << JsonEscape(snap.input) << "\""
     << ",\"output\":\"" << JsonEscape(snap.output) << "\""
     << ",\"format\":\"" << JsonEscape(snap.format) << "\""
     << ",\"options\":\"" << JsonEscape(snap.options) << "\""
     << ",\"error\":\"" << JsonEscape(snap.error) << "\""
     << ",\"elapsedMs\":" << elapsed_ms
     << ",\"sandboxed\":" << (sandboxed ? "true" : "false")
     << ",\"paused\":" << (snap.paused ? "true" : "false")
     << ",\"jobId\":\"" << JsonEscape(jobId) << "\""
     << "}";
  return os.str();
}

std::string DrainEvents() {
  return Ok({GlobalEvents().DrainJson()});
}

template <typename JobMap>
void PruneDoneChildJobs(xb::Lock* map_lock, JobMap* jobs) {
  std::vector<typename JobMap::mapped_type> retired;
  {
    xb::AutoLock lk(*map_lock);
    for (auto it = jobs->begin(); it != jobs->end();) {
      bool done = false;
      {
        xb::AutoLock jlk(it->second->lock);
        done = it->second->snap.done;
      }
      if (done) {
        retired.push_back(std::move(it->second));
        it = jobs->erase(it);
      } else {
        ++it;
      }
    }
  }
  for (auto& job : retired) {
    if (job->waiter.joinable()) job->waiter.join();
  }
}

template <typename JobMap>
void TerminateChildJobs(xb::Lock* map_lock, JobMap* jobs, bool send_stop_stdin) {
  std::vector<pid_t> pids;
  {
    xb::AutoLock lk(*map_lock);
    for (const auto& [id, job] : *jobs) {
      xb::AutoLock jlk(job->lock);
      if constexpr (requires { job->stdin_fd; }) {
        if (send_stop_stdin && job->stdin_fd >= 0) {
          const char stop_cmd[] = "STOP\n";
          const ssize_t ignored = ::write(job->stdin_fd, stop_cmd, sizeof(stop_cmd) - 1);
          (void)ignored;
          close(job->stdin_fd);
          job->stdin_fd = -1;
        }
      }
      if (job->snap.running && job->pid > 0) pids.push_back(job->pid);
    }
  }
  for (const pid_t pid : pids) kill(pid, SIGTERM);
  const xb::TimeTicks deadline = xb::TimeTicks::Now() + xb::Milliseconds(800);
  for (;;) {
    bool alive = false;
    {
      xb::AutoLock lk(*map_lock);
      for (const auto& [id, job] : *jobs) {
        xb::AutoLock jlk(job->lock);
        if (job->snap.running) alive = true;
      }
    }
    if (!alive || xb::TimeTicks::Now() > deadline) break;
    std::this_thread::sleep_for(xb::Milliseconds(50).ToChronoMicros());
  }
  std::vector<typename JobMap::mapped_type> all_jobs;
  {
    xb::AutoLock lk(*map_lock);
    for (auto& [id, job] : *jobs) {
      {
        xb::AutoLock jlk(job->lock);
        if (job->snap.running && job->pid > 0) kill(job->pid, SIGKILL);
      }
      all_jobs.push_back(std::move(job));
    }
    jobs->clear();
  }
  for (auto& job : all_jobs) {
    if (job->waiter.joinable()) job->waiter.join();
  }
}

class Bridge {
 public:
  ~Bridge() { TerminateAll(); }

  std::string Dispatch(const std::vector<std::string>& parts) {
    const std::string& verb = parts[0];
    if (verb == xmedia_protocol::kHello.data()) {
      return std::string(xmedia_protocol::kHello) + "\t" +
             std::to_string(xmedia_protocol::kProtocolVersion) + "\txmedia-kit/" +
             xmedia::GetVersion() + "\t" + (g_sandboxed ? '1' : '0');
    }
    if (verb == xmedia_protocol::kPing.data()) return "pong";
    if (verb == xmedia_protocol::kEvents.data()) return DrainEvents();
    if (verb == xmedia_protocol::kQuit.data()) return Ok();
    if (verb == xmedia_protocol::kPublishStart.data()) return PublishStart(parts);
    if (verb == xmedia_protocol::kPublishStop.data()) return PublishStop(parts);
    if (verb == xmedia_protocol::kPublishStatus.data()) return PublishStatus(parts);
    if (verb == xmedia_protocol::kPublishPause.data()) return PublishPause(parts);
    if (verb == xmedia_protocol::kPublishResume.data()) return PublishResume(parts);
    if (verb == xmedia_protocol::kPublishList.data()) return PublishList();
    if (verb == xmedia_protocol::kBakeStart.data()) return BakeStart(parts);
    if (verb == xmedia_protocol::kBakeStatus.data()) return BakeStatus(parts);
    if (verb == xmedia_protocol::kBakeCancel.data()) return BakeCancel(parts);
    if (verb == xmedia_protocol::kComposeStart.data()) return ComposeStart(parts);
    if (verb == xmedia_protocol::kComposeOverlay.data()) return ComposeOverlay(parts);
    if (verb == xmedia_protocol::kComposeStatus.data()) return ComposeStatus(parts);
    if (verb == xmedia_protocol::kComposeStop.data()) return ComposeStop(parts);
    if (verb == xmedia_protocol::kClipExport.data()) return ClipExport(parts);
    if (verb == xmedia_protocol::kClipStatus.data()) return ClipStatus(parts);
    if (verb == xmedia_protocol::kClipCancel.data()) return ClipCancel(parts);
    return Err("UNKNOWN_COMMAND", verb);
  }

  void TerminateAll() {
    // Stop offline one-shot bakes, clip exports and program-delay runners, but
    // detach live composes so host restarts never interrupt an active broadcast.
    TerminateChildJobs(&bakes_lock_, &bakes_, /*send_stop_stdin=*/false);
    TerminateClipJobs();
    DetachComposeJobs();
    std::vector<std::unique_ptr<Job>> finished_jobs;
    {
      xb::AutoLock lk(jobs_lock_);
      for (auto& [id, job] : jobs_) {
        if (job->audio_job) job->audio_job->Cancel();
        if (job->replay_job) job->replay_job->Cancel();
        if (job->composite_job) job->composite_job->Cancel();
        if (job->delay_job) job->delay_job->Cancel();
        if (job->job) job->job->Cancel();
        if (job->backup_job) job->backup_job->Cancel();
        if (job->proxy_job) job->proxy_job->Cancel();
        finished_jobs.push_back(std::move(job));
      }
      jobs_.clear();
    }
    finished_jobs.clear();
  }

  void TerminateClipJobs() {
    std::vector<std::unique_ptr<ClipJob>> all;
    {
      xb::AutoLock lk(clips_lock_);
      for (auto& [id, job] : clips_) {
        job->cancel_token.Cancel();
        all.push_back(std::move(job));
      }
      clips_.clear();
    }
    clip_slots_.WakeAll();
    for (auto& job : all) {
      if (job->worker.joinable()) job->worker.join();
    }
  }

  void DetachComposeJobs() {
    xb::AutoLock lk(composes_lock_);
    for (auto& [id, job] : composes_) {
      {
        xb::AutoLock jlk(job->lock);
        if (job->stdin_fd >= 0) {
          close(job->stdin_fd);
          job->stdin_fd = -1;
        }
      }
      if (job->waiter.joinable()) job->waiter.detach();
      if (job->reader.joinable()) job->reader.detach();
      (void)job.release();
    }
    composes_.clear();
  }

 private:
  std::string PublishStart(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishStartReq::kJobId, "");
    const std::string input = Col(parts, xmedia_protocol::PublishStartReq::kInput, "");
    const std::string output = Col(parts, xmedia_protocol::PublishStartReq::kOutput, "");
    std::string format = Col(parts, xmedia_protocol::PublishStartReq::kFormat, "");
    const std::string vcodec = Col(parts, xmedia_protocol::PublishStartReq::kVcodec, "copy");
    const std::string acodec = Col(parts, xmedia_protocol::PublishStartReq::kAcodec, "copy");
    const bool realtime = Col(parts, xmedia_protocol::PublishStartReq::kRealtime, "1") != "0";
    const std::string options_json = Col(parts, xmedia_protocol::PublishStartReq::kOptionsJson, "{}");

    if (jobId.empty() || input.empty() || output.empty()) {
      return Err("INVALID_PARAMS",
                 "publish.start requires <jobId> <input> <output> [format] [vcodec] [acodec] [realtime] [optionsJson]");
    }
    if (format.empty() && IsSrtUrl(output)) {
      format = "mpegts";
    }
    if (IsNetworkUrl(output) && format.empty()) {
      return Err("INVALID_PARAMS", "a network output needs an explicit format (flv for rtmp, mpegts for srt)");
    }

    Job* raw = nullptr;
    {
      xb::AutoLock lk(jobs_lock_);
      if (jobs_.count(jobId)) return Err("BUSY", "job already exists: " + jobId);
      for (auto it = jobs_.begin(); it != jobs_.end();) {
        bool done = false;
        {
          xb::AutoLock jlk(it->second->lock);
          done = it->second->snap.done;
        }
        if (done) it = jobs_.erase(it);
        else ++it;
      }
      auto job = std::make_unique<Job>();
      {
        xb::AutoLock jlk(job->lock);
        job->snap.running = true;
        job->snap.input = input;
        job->snap.output = output;
        job->snap.format = format;
        job->snap.options = options_json;
        job->snap.started_at = xb::TimeTicks::Now();
      }
      raw = job.get();
      jobs_.emplace(jobId, std::move(job));
    }

    xmedia::media::TranscodeParams params;
    params.output_path = output;
    params.output_format = format;
    if (vcodec == "libx265" || vcodec == "hevc_videotoolbox") {
      params.video_codec.codec = "hevc";
    } else {
      params.video_codec.codec = vcodec;
    }
    params.audio_codec.codec = acodec;
    params.realtime = realtime;
    if (ShouldPreferHardwareVideoEncode(vcodec)) {
      params.video_codec.prefer_hardware = true;
#if defined(__APPLE__)
      params.video_codec.options.emplace_back("allow_sw", "1");
      if (IsNetworkUrl(output)) {
        params.video_codec.options.emplace_back("realtime", "1");
      }
#endif
    }
    if (IsNvencCodec(vcodec)) {
      params.video_codec.options.emplace_back("rc", "vbr");
      params.video_codec.options.emplace_back("forced-idr", "1");
      params.video_codec.options.emplace_back("spatial-aq", "1");
      if (IsNetworkUrl(output)) {
        params.video_codec.options.emplace_back("tune", "ll");
        params.video_codec.options.emplace_back("zerolatency", "1");
      }
    }
    if (IsNetworkUrl(output)) {
      params.video_codec.gop = 25;
      if (vcodec == "libx264" || vcodec == "h264_nvenc" || vcodec == "h264_vaapi" || vcodec == "h264_qsv") {
        params.video_codec.options.emplace_back("profile", "baseline");
        params.video_codec.options.emplace_back("bf", "0");
      } else if (IsHevcCodec(vcodec)) {
        params.video_codec.options.emplace_back("profile", "main");
        params.video_codec.options.emplace_back("bf", "0");
      }
    }
    int opt_width = static_cast<int>(JsonNumberField(options_json, "width", 0));
    int opt_height = static_cast<int>(JsonNumberField(options_json, "height", 0));
    if (opt_width > 0) opt_width = std::max(128, ((opt_width + 64) / 128) * 128);
    if (opt_height > 0) opt_height = std::max(8, ((opt_height + 4) / 8) * 8);
    if (opt_width > 0) params.video_codec.width = opt_width;
    if (opt_height > 0) params.video_codec.height = opt_height;
    const int opt_fps = static_cast<int>(JsonNumberField(options_json, "fps", 0));
    if (opt_fps > 0) {
      params.video_codec.fps_num = opt_fps;
      params.video_codec.fps_den = 1;
    }
    const int opt_gop = static_cast<int>(JsonNumberField(options_json, "gop", 0));
    if (opt_gop > 0) params.video_codec.gop = opt_gop;
    const std::string opt_preset = JsonStringField(options_json, "ffmpegPreset");
    if (!opt_preset.empty()) params.video_codec.preset = opt_preset;
    const std::string opt_profile = JsonStringField(options_json, "profile");
    if (!opt_profile.empty()) {
      const bool allow_net_profile =
          opt_profile == "baseline" || (IsHevcCodec(vcodec) && opt_profile == "main");
      if (!IsNetworkUrl(output) || allow_net_profile) {
        params.video_codec.options.emplace_back("profile", opt_profile);
      }
    }
    const std::string opt_tune = JsonStringField(options_json, "ffmpegTune");
    if (!opt_tune.empty()) params.video_codec.options.emplace_back("tune", opt_tune);
    const int opt_vbitrate = static_cast<int>(JsonNumberField(options_json, "videoBitrate", 0));
    int default_net_kbps = 2500;
    if (opt_width >= 3840 || opt_height >= 2160) {
      default_net_kbps = IsHevcCodec(vcodec) ? 18000 : 25000;
    } else if (opt_width >= 2560 || opt_height >= 1440) {
      default_net_kbps = IsHevcCodec(vcodec) ? 10000 : 14000;
    } else if (opt_width >= 1920 || opt_height >= 1080) {
      default_net_kbps = IsHevcCodec(vcodec) ? 5000 : 6000;
    }
    const int target_kbps = opt_vbitrate > 0
        ? opt_vbitrate
        : ((IsNetworkUrl(output) && vcodec != "copy" && vcodec != "none") ? default_net_kbps : 0);
    if (target_kbps > 0 && vcodec != "copy" && vcodec != "none") {
      const int max_kbps = std::max(target_kbps + 200, target_kbps * 12 / 10);
      const int buf_kbps = target_kbps * 2;
      params.video_codec.bit_rate = target_kbps * 1000;
      params.video_codec.crf = -1;
      params.video_codec.options.emplace_back("b", std::to_string(target_kbps) + "k");
      params.video_codec.options.emplace_back("maxrate", std::to_string(max_kbps) + "k");
      params.video_codec.options.emplace_back("bufsize", std::to_string(buf_kbps) + "k");
    }
    const std::string opt_filter = JsonStringField(options_json, "filterComplex");
    if (!opt_filter.empty()) {
      params.filter_complex = opt_filter;
      const std::string opt_wm = JsonStringField(options_json, "watermarkImage");
      if (!opt_wm.empty()) params.filter_inputs.push_back(opt_wm);
    } else if (vcodec != "copy" && vcodec != "none" &&
               (opt_width > 0 || opt_height > 0 || opt_fps > 0)) {
      std::string chain = "[0:v]";
      if (opt_width > 0 && opt_height > 0) {
        const std::string w = std::to_string(opt_width);
        const std::string h = std::to_string(opt_height);
        chain += "scale=" + w + ":" + h +
                 ":force_original_aspect_ratio=decrease,pad=" + w + ":" + h +
                 ":(ow-iw)/2:(oh-ih)/2,";
      } else if (opt_width > 0) {
        chain += "scale=" + std::to_string(opt_width) + ":-2,";
      } else if (opt_height > 0) {
        chain += "scale=-2:" + std::to_string(opt_height) + ",";
      }
      if (opt_fps > 0) {
        chain += "fps=" + std::to_string(opt_fps) + ",";
      }
      chain += "format=yuv420p";
      params.filter_complex = chain;
    }
    params.finalize_on_cancel = !IsNetworkUrl(output);

    const bool opt_audio_extract = JsonBoolField(options_json, "audioExtract", false);
    if (opt_audio_extract) {
      xmedia_bridge::AudioExtractConfig acfg;
      acfg.input = input;
      acfg.output = output;
      acfg.sample_rate = static_cast<int>(JsonNumberField(options_json, "audioSampleRate", 16000));
      acfg.channels = static_cast<int>(JsonNumberField(options_json, "audioChannels", 1));
      acfg.pcm_stream = JsonBoolField(options_json, "pcmStream", false);
      raw->audio_job = std::make_unique<xmedia_bridge::AudioExtractRunner>(
          std::move(acfg),
          [raw](int percent) {
            xb::AutoLock l(raw->lock);
            raw->snap.progress = percent;
          },
          [raw, jobId](bool ok, std::string reason) {
            {
              xb::AutoLock l(raw->lock);
              raw->snap.running = false;
              raw->snap.done = true;
              raw->snap.ok = ok;
              raw->snap.error = reason;
              raw->snap.finished_at = xb::TimeTicks::Now();
              if (ok) raw->snap.progress = 100;
            }
            QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                       ",\"error\":\"" + JsonEscape(reason) + "\"}");
          },
          [raw](std::string diag) {
            xb::AutoLock l(raw->lock);
            if (raw->snap.running) raw->snap.error = std::move(diag);
          });
      raw->audio_job->Start();
      LOG(INFO) << "[xmedia-bridge] audio-extract " << input << " -> " << output
                << " (pcmStream=" << (JsonBoolField(options_json, "pcmStream", false) ? 1 : 0) << ")";
      xb::AutoLock l(raw->lock);
      return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
    }

    const std::vector<std::string> extra_inputs = JsonStringArrayField(options_json, "extraInputs");
    const bool opt_replay_playout = JsonBoolField(options_json, "replayPlayout", false);
    if (opt_replay_playout && !opt_filter.empty()) {
      xmedia_bridge::ReplayPlayoutConfig rcfg;
      rcfg.inputs.push_back(input);
      for (const auto& extra : extra_inputs) rcfg.inputs.push_back(extra);
      rcfg.filter_complex = opt_filter;
      rcfg.output = output;
      rcfg.format = format.empty() ? "flv" : format;
      rcfg.video_codec = (vcodec.empty() || vcodec == "copy") ? "libx264" : vcodec;
      rcfg.preset = opt_preset.empty() ? "veryfast" : opt_preset;
      rcfg.tune = opt_tune.empty() ? "zerolatency" : opt_tune;
      rcfg.profile = opt_profile.empty() ? "baseline" : opt_profile;
      rcfg.width = opt_width > 0 ? opt_width : 1280;
      rcfg.height = opt_height > 0 ? opt_height : 720;
      rcfg.fps = opt_fps > 0 ? opt_fps : 30;
      rcfg.gop = opt_gop > 0 ? opt_gop : rcfg.fps;
      rcfg.video_bitrate_kbps = target_kbps > 0 ? target_kbps : 4000;
      raw->replay_job = std::make_unique<xmedia_bridge::ReplayPlayoutRunner>(
          std::move(rcfg),
          [raw](int percent) {
            xb::AutoLock l(raw->lock);
            raw->snap.progress = percent;
          },
          [raw, jobId](bool ok, std::string reason) {
            {
              xb::AutoLock l(raw->lock);
              raw->snap.running = false;
              raw->snap.done = true;
              raw->snap.ok = ok;
              raw->snap.error = reason;
              raw->snap.finished_at = xb::TimeTicks::Now();
              if (ok) raw->snap.progress = 100;
            }
            QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                       ",\"error\":\"" + JsonEscape(reason) + "\"}");
          },
          [raw](std::string diag) {
            xb::AutoLock l(raw->lock);
            if (raw->snap.running) raw->snap.error = std::move(diag);
          });
      raw->replay_job->Start();
      LOG(INFO) << "[xmedia-bridge] replay-playout " << (1 + extra_inputs.size())
                << " clips -> " << output;
      xb::AutoLock l(raw->lock);
      return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
    }

    const bool opt_multi_input = JsonBoolField(options_json, "multiInput", false);
    if ((opt_multi_input || !extra_inputs.empty()) && !opt_filter.empty()) {
      xmedia_bridge::MultiInputCompositeConfig mcfg;
      mcfg.inputs.push_back(input);
      for (const auto& extra : extra_inputs) mcfg.inputs.push_back(extra);
      mcfg.filter_complex = opt_filter;
      mcfg.output = output;
      mcfg.format = format.empty() ? "flv" : format;
      mcfg.video_codec = (vcodec.empty() || vcodec == "copy") ? "libx264" : vcodec;
      mcfg.preset = opt_preset.empty() ? "veryfast" : opt_preset;
      mcfg.tune = opt_tune.empty() ? "zerolatency" : opt_tune;
      mcfg.profile = opt_profile.empty() ? "baseline" : opt_profile;
      mcfg.width = opt_width > 0 ? opt_width : 1280;
      mcfg.height = opt_height > 0 ? opt_height : 720;
      mcfg.fps = opt_fps > 0 ? opt_fps : 30;
      mcfg.gop = opt_gop > 0 ? opt_gop : mcfg.fps;
      mcfg.video_bitrate_kbps = target_kbps > 0 ? target_kbps : 4000;
      mcfg.include_audio = !acodec.empty() && acodec != "none";
      raw->composite_job = std::make_unique<xmedia_bridge::MultiInputCompositeRunner>(
          std::move(mcfg),
          [raw](int percent) {
            xb::AutoLock l(raw->lock);
            raw->snap.progress = percent;
          },
          [raw, jobId](bool ok, std::string reason) {
            {
              xb::AutoLock l(raw->lock);
              raw->snap.running = false;
              raw->snap.done = true;
              raw->snap.ok = ok;
              raw->snap.error = reason;
              raw->snap.finished_at = xb::TimeTicks::Now();
              if (ok) raw->snap.progress = 100;
            }
            QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                       ",\"error\":\"" + JsonEscape(reason) + "\"}");
          },
          [raw](std::string diag) {
            xb::AutoLock l(raw->lock);
            if (raw->snap.running) raw->snap.error = std::move(diag);
          });
      raw->composite_job->Start();
      LOG(INFO) << "[xmedia-bridge] multi-composite " << (1 + extra_inputs.size())
                << " inputs -> " << output << " (audio="
                << ((!acodec.empty() && acodec != "none") ? 1 : 0) << ")";
      xb::AutoLock l(raw->lock);
      return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
    }

    const int opt_delay_sec = static_cast<int>(JsonNumberField(options_json, "delaySec", 0));
    if (opt_delay_sec > 0) {
      const bool include_audio = !acodec.empty() && acodec != "none";
      raw->delay_job = std::make_unique<xmedia_bridge::ProgramDelayRunner>(
          input, output, format, opt_delay_sec, include_audio,
          [raw](int percent) {
            xb::AutoLock l(raw->lock);
            raw->snap.progress = percent;
          },
          [raw, jobId](bool ok, std::string reason) {
            {
              xb::AutoLock l(raw->lock);
              raw->snap.running = false;
              raw->snap.done = true;
              raw->snap.ok = ok;
              raw->snap.error = reason;
              raw->snap.finished_at = xb::TimeTicks::Now();
              if (ok) raw->snap.progress = 100;
            }
            QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                       ",\"error\":\"" + JsonEscape(reason) + "\"}");
          },
          [raw](std::string diag) {
            xb::AutoLock l(raw->lock);
            if (raw->snap.running) raw->snap.error = std::move(diag);
          });
      raw->delay_job->Start();
      LOG(INFO) << "[xmedia-bridge] program-delay " << input << " -> " << output
                << " (delaySec=" << opt_delay_sec << ", audio=" << (include_audio ? 1 : 0) << ")";
      xb::AutoLock l(raw->lock);
      return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
    }

    raw->job = std::make_unique<xmedia::media::TranscodeJob>();
    const bool started_ok = raw->job->Start(
        input, params,
        [raw](int percent) {
          xb::AutoLock l(raw->lock);
          raw->snap.progress = percent;
        },
        [raw, jobId](xmedia::media::Status status) {
          const bool ok = static_cast<bool>(status);
          std::string reason;
          if (!ok) reason = status.error().ToString();
          if (raw->backup_job) raw->backup_job->Cancel();
          if (raw->proxy_job) raw->proxy_job->Cancel();
          {
            xb::AutoLock l(raw->lock);
            raw->snap.running = false;
            raw->snap.done = true;
            raw->snap.ok = ok;
            raw->snap.error = reason;
            raw->snap.finished_at = xb::TimeTicks::Now();
            if (ok) raw->snap.progress = 100;
            if (raw->snap.paused) {
              raw->snap.paused_total += raw->snap.finished_at - raw->snap.paused_at;
              raw->snap.paused = false;
            }
          }
          QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                     JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                     ",\"error\":\"" + JsonEscape(reason) + "\"}");
        });
    if (!started_ok) {
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "the previous job has not finished yet";
      return Err("BUSY", raw->snap.error);
    }
    const std::string backup_out = JsonStringField(options_json, "backupOut");
    if (!backup_out.empty()) {
      xmedia::media::TranscodeParams backup_params = params;
      backup_params.output_path = backup_out;
      backup_params.output_format =
          IsSrtUrl(backup_out) ? "mpegts" : (IsNetworkUrl(backup_out) ? "flv" : "mp4");
      backup_params.finalize_on_cancel = !IsNetworkUrl(backup_out);
      raw->backup_job = std::make_unique<xmedia::media::TranscodeJob>();
      const bool backup_started = raw->backup_job->Start(
          input, backup_params,
          [](int) {},
          [jobId, backup_out](xmedia::media::Status status) {
            if (!static_cast<bool>(status)) {
              LOG(WARNING) << "[xmedia-bridge] backup output failed for " << jobId
                           << " (" << backup_out << "): " << status.error().ToString();
            } else {
              LOG(INFO) << "[xmedia-bridge] backup output finished for " << jobId
                        << " (" << backup_out << ")";
            }
          });
      if (!backup_started) {
        LOG(WARNING) << "[xmedia-bridge] failed to start backup output " << backup_out
                     << " for " << jobId << ", continuing primary-only";
        raw->backup_job.reset();
      } else {
        LOG(INFO) << "[xmedia-bridge] backup output started: " << backup_out
                  << " (format=" << backup_params.output_format << ")";
      }
    }
    const bool auto_proxy = JsonBoolField(options_json, "autoProxy", false);
    std::string proxy_out = JsonStringField(options_json, "proxyOut");
    if (proxy_out.empty() && auto_proxy && IsNetworkUrl(output)) {
      proxy_out = DeriveProxyUrl(output);
    }
    if (!proxy_out.empty() && proxy_out != output) {
      xmedia::media::TranscodeParams proxy_params;
      proxy_params.output_path = proxy_out;
      proxy_params.output_format =
          IsSrtUrl(proxy_out) ? "mpegts" : (IsNetworkUrl(proxy_out) ? "flv" : "mp4");
      proxy_params.realtime = realtime;
      proxy_params.finalize_on_cancel = !IsNetworkUrl(proxy_out);
      proxy_params.video_codec.codec = "libx264";
      if (ShouldPreferHardwareVideoEncode("libx264")) {
        proxy_params.video_codec.prefer_hardware = true;
        proxy_params.video_codec.options.emplace_back("allow_sw", "1");
        if (IsNetworkUrl(proxy_out)) {
          proxy_params.video_codec.options.emplace_back("realtime", "1");
        }
      }
      proxy_params.video_codec.width = 640;
      proxy_params.video_codec.height = 360;
      proxy_params.video_codec.fps_num = 30;
      proxy_params.video_codec.fps_den = 1;
      proxy_params.video_codec.gop = 30;
      proxy_params.video_codec.bit_rate = 800000;
      proxy_params.video_codec.crf = -1;
      proxy_params.video_codec.preset = "veryfast";
      proxy_params.video_codec.options.emplace_back("profile", "baseline");
      proxy_params.video_codec.options.emplace_back("bf", "0");
      proxy_params.video_codec.options.emplace_back("b", "800k");
      proxy_params.video_codec.options.emplace_back("maxrate", "1000k");
      proxy_params.video_codec.options.emplace_back("bufsize", "1600k");
      proxy_params.audio_codec.codec = "none";
      proxy_params.filter_complex =
          "[0:v]scale=640:360:force_original_aspect_ratio=decrease,"
          "pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p";
      raw->proxy_job = std::make_unique<xmedia::media::TranscodeJob>();
      const bool proxy_started = raw->proxy_job->Start(
          input, proxy_params,
          [](int) {},
          [jobId, proxy_out](xmedia::media::Status status) {
            if (!static_cast<bool>(status)) {
              LOG(WARNING) << "[xmedia-bridge] proxy stream failed for " << jobId
                           << " (" << proxy_out << "): " << status.error().ToString();
            } else {
              LOG(INFO) << "[xmedia-bridge] proxy stream finished for " << jobId
                        << " (" << proxy_out << ")";
            }
          });
      if (!proxy_started) {
        LOG(WARNING) << "[xmedia-bridge] failed to start proxy stream " << proxy_out
                     << " for " << jobId << ", continuing primary-only";
        raw->proxy_job.reset();
      } else {
        LOG(INFO) << "[xmedia-bridge] companion proxy stream started: " << proxy_out
                  << " (640x360@30fps 800kbps)";
      }
    }
    LOG(INFO) << "[xmedia-bridge] publish " << input << " -> " << output
              << " (format=" << (format.empty() ? "auto" : format)
              << " realtime=" << (realtime ? 1 : 0) << ")";
    xb::AutoLock l(raw->lock);
    return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
  }

  std::string StatusOf(const std::string& jobId) {
    Job* raw = Find(jobId);
    if (raw == nullptr) return Ok({StatusJson(PublishSnapshot{}, g_sandboxed, jobId)});
    xb::AutoLock l(raw->lock);
    return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
  }

  std::string PublishStop(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishStopReq::kJobId, "");
    if (Job* raw = Find(jobId); raw != nullptr) {
      if (raw->audio_job) raw->audio_job->Cancel();
      if (raw->replay_job) raw->replay_job->Cancel();
      if (raw->composite_job) raw->composite_job->Cancel();
      if (raw->job) raw->job->Cancel();
      if (raw->backup_job) raw->backup_job->Cancel();
      if (raw->proxy_job) raw->proxy_job->Cancel();
      if (raw->delay_job) raw->delay_job->Cancel();
    }
    return StatusOf(jobId);
  }

  std::string PublishStatus(const std::vector<std::string>& parts) {
    return StatusOf(Col(parts, xmedia_protocol::PublishStatusReq::kJobId, ""));
  }

  std::string PublishPause(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishPauseReq::kJobId, "");
    if (Job* raw = Find(jobId); raw != nullptr) {
      if (raw->audio_job) raw->audio_job->Pause();
      if (raw->replay_job) raw->replay_job->Pause();
      if (raw->composite_job) raw->composite_job->Pause();
      if (raw->job) raw->job->Pause();
      if (raw->backup_job) raw->backup_job->Pause();
      if (raw->proxy_job) raw->proxy_job->Pause();
      if (raw->delay_job) raw->delay_job->Pause();
      bool first = false;
      {
        xb::AutoLock l(raw->lock);
        if (raw->snap.running && !raw->snap.done && !raw->snap.paused) {
          raw->snap.paused = true;
          raw->snap.paused_at = xb::TimeTicks::Now();
          first = true;
        }
      }
      if (first) {
        QueueEvent(std::string("{\"type\":\"PublishPaused\",\"jobId\":\"") +
                   JsonEscape(jobId) + "\"}");
      }
    }
    return StatusOf(jobId);
  }

  std::string PublishResume(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishResumeReq::kJobId, "");
    if (Job* raw = Find(jobId); raw != nullptr) {
      if (raw->audio_job) raw->audio_job->Resume();
      if (raw->replay_job) raw->replay_job->Resume();
      if (raw->composite_job) raw->composite_job->Resume();
      if (raw->job) raw->job->Resume();
      if (raw->backup_job) raw->backup_job->Resume();
      if (raw->proxy_job) raw->proxy_job->Resume();
      if (raw->delay_job) raw->delay_job->Resume();
      bool first = false;
      {
        xb::AutoLock l(raw->lock);
        if (raw->snap.running && !raw->snap.done && raw->snap.paused) {
          raw->snap.paused_total += xb::TimeTicks::Now() - raw->snap.paused_at;
          raw->snap.paused = false;
          first = true;
        }
      }
      if (first) {
        QueueEvent(std::string("{\"type\":\"PublishResumed\",\"jobId\":\"") +
                   JsonEscape(jobId) + "\"}");
      }
    }
    return StatusOf(jobId);
  }

  std::string PublishList() {
    xb::AutoLock lk(jobs_lock_);
    std::string out = "[";
    bool first = true;
    for (const auto& [id, job] : jobs_) {
      xb::AutoLock jlk(job->lock);
      if (!first) out += ',';
      out += StatusJson(job->snap, g_sandboxed, id);
      first = false;
    }
    out += ']';
    return Ok({out});
  }

  Job* Find(const std::string& jobId) {
    xb::AutoLock lk(jobs_lock_);
    auto it = jobs_.find(jobId);
    return it == jobs_.end() ? nullptr : it->second.get();
  }

  // ------------------------------------------------------------------
  // bake.* — spawn/supervise/cancel the one-shot xmedia-bake child.
  // ------------------------------------------------------------------

  std::string BakeStatusOf(const std::string& jobId) {
    BakeJob* job = FindBake(jobId);
    if (job == nullptr) return Ok({BakeStatusJson(BakeSnapshot{})});
    xb::AutoLock l(job->lock);
    return Ok({BakeStatusJson(job->snap)});
  }

  std::string BakeStatus(const std::vector<std::string>& parts) {
    return BakeStatusOf(Col(parts, xmedia_protocol::BakeStatusReq::kJobId, ""));
  }

  std::string BakeCancel(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::BakeCancelReq::kJobId, "");
    if (BakeJob* job = FindBake(jobId); job != nullptr) {
      pid_t pid = -1;
      {
        xb::AutoLock l(job->lock);
        job->snap.cancelled = true;
        pid = job->pid;
      }
      if (pid > 0) kill(pid, SIGTERM);
    }
    return BakeStatusOf(jobId);
  }

  std::string BakeStart(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::BakeStartReq::kJobId, "");
    const std::string html_path = Col(parts, xmedia_protocol::BakeStartReq::kHtmlPath, "");
    const std::string out_path = Col(parts, xmedia_protocol::BakeStartReq::kOutPath, "");
    const std::string options_json = Col(parts, xmedia_protocol::BakeStartReq::kOptionsJson, "{}");
    if (jobId.empty() || html_path.empty() || out_path.empty()) {
      return Err("INVALID_PARAMS", "bake.start requires <jobId> <htmlPath> <outPath> [optionsJson]");
    }
    if (IsNetworkUrl(out_path)) {
      return Err("INVALID_PARAMS", "bake output must be a local file path");
    }
    {
      xb::AutoLock lk(bakes_lock_);
      if (bakes_.count(jobId)) return Err("BUSY", "bake job already exists: " + jobId);
    }

    std::string bake_bin = JsonStringField(options_json, "bakeBin");
    if (bake_bin.empty()) {
      const std::string dir = DirOf(g_argv0.empty() ? out_path : g_argv0);
      const std::string apple_bundle =
          dir + "/xmedia-bake.app/Contents/MacOS/xmedia-bake";
      if (access(apple_bundle.c_str(), X_OK) == 0) {
        bake_bin = apple_bundle;
      } else {
        const std::string flat = dir + "/xmedia-bake";
        if (access(flat.c_str(), X_OK) == 0) bake_bin = flat;
      }
    }
    if (bake_bin.empty() || access(bake_bin.c_str(), X_OK) != 0) {
      return Err("UNAVAILABLE",
                 "bake binary not found or not executable "
                 "(build the engine with XMEDIA_BUILD_CEF=1)");
    }
    if (!IsNetworkUrl(html_path) && html_path.rfind("file://", 0) != 0 &&
        access(html_path.c_str(), R_OK) != 0) {
      return Err("NOT_FOUND", "html page not found: " + html_path);
    }

    std::vector<std::string> argv;
    argv.push_back(bake_bin);
    argv.push_back("--url");
    argv.push_back(ToCefUrl(html_path));
    argv.push_back("--out");
    argv.push_back(out_path);
    const double seconds = JsonNumberField(options_json, "seconds", 1.0);
    const int fps = static_cast<int>(JsonNumberField(options_json, "fps", 10));
    const int width = static_cast<int>(JsonNumberField(options_json, "width", 320));
    const int height = static_cast<int>(JsonNumberField(options_json, "height", 240));
    const int chunks = static_cast<int>(JsonNumberField(options_json, "chunks", 1));
    const std::string codec = JsonStringField(options_json, "codec");
    const std::string clock = JsonStringField(options_json, "clock");
    auto push_opt = [&argv](const char* name, const std::string& value) {
      if (!value.empty()) {
        argv.push_back(name);
        argv.push_back(value);
      }
    };
    argv.push_back("--seconds");
    argv.push_back(std::to_string(seconds));
    argv.push_back("--fps");
    argv.push_back(std::to_string(std::max(1, fps)));
    argv.push_back("--width");
    argv.push_back(std::to_string(std::max(2, width)));
    argv.push_back("--height");
    argv.push_back(std::to_string(std::max(2, height)));
    push_opt("--codec", codec);
    push_opt("--clock", clock);
    if (chunks > 1) {
      argv.push_back("--chunks");
      argv.push_back(std::to_string(chunks));
    }
    push_opt("--data", JsonStringField(options_json, "data"));
    if (JsonBoolField(options_json, "secondsUnit", false)) argv.push_back("--seconds-unit");
    if (!JsonBoolField(options_json, "audio", true)) {
      argv.push_back("--audio");
      argv.push_back("0");
    }

    PruneDoneChildJobs(&bakes_lock_, &bakes_);

    BakeJob* raw = nullptr;
    {
      xb::AutoLock lk(bakes_lock_);
      if (bakes_.count(jobId)) return Err("BUSY", "bake job already exists: " + jobId);
      auto job = std::make_unique<BakeJob>();
      {
        xb::AutoLock jl(job->lock);
        job->snap.running = true;
        job->snap.html = html_path;
        job->snap.output = out_path;
        job->snap.stage = "spawn";
        job->snap.started_at = xb::TimeTicks::Now();
      }
      raw = job.get();
      bakes_.emplace(jobId, std::move(job));
    }

    int stderr_pipe[2];
    if (pipe(stderr_pipe) != 0) {
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed";
      raw->snap.finished_at = xb::TimeTicks::Now();
      return Err("ENGINE", "pipe() failed for the bake child");
    }
    const pid_t pid = fork();
    if (pid < 0) {
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "fork() failed";
      raw->snap.finished_at = xb::TimeTicks::Now();
      return Err("ENGINE", "fork() failed for the bake child");
    }
    if (pid == 0) {
      dup2(stderr_pipe[1], 2);
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      signal(SIGTERM, SIG_DFL);
      signal(SIGINT, SIG_DFL);
      std::vector<char*> child_argv;
      for (const std::string& a : argv) child_argv.push_back(const_cast<char*>(a.c_str()));
      child_argv.push_back(nullptr);
      execv(bake_bin.c_str(), child_argv.data());
      _exit(127);
    }
    close(stderr_pipe[1]);
    {
      xb::AutoLock l(raw->lock);
      raw->pid = pid;
      raw->stderr_fd = stderr_pipe[0];
    }

    raw->reader = std::thread([raw, jobId, fd = stderr_pipe[0]]() {
      std::string buffer;
      char chunk[4096];
      for (;;) {
        const ssize_t n = ::read(fd, chunk, sizeof(chunk));
        if (n <= 0) break;
        buffer.append(chunk, chunk + n);
        size_t nl;
        while ((nl = buffer.find('\n')) != std::string::npos) {
          const std::string line = buffer.substr(0, nl);
          buffer.erase(0, nl + 1);
          if (line.rfind("PROGRESS\t", 0) == 0) {
            const size_t tab = line.find('\t', 9);
            if (tab == std::string::npos) continue;
            const std::string stage = line.substr(9, tab - 9);
            const int percent = std::atoi(line.c_str() + tab + 1);
            xb::AutoLock l(raw->lock);
            raw->snap.stage = stage;
            raw->snap.progress = std::max(0, std::min(100, percent));
            QueueEvent(std::string("{\"type\":\"BakeProgress\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"stage\":\"" + JsonEscape(stage) +
                       "\",\"progress\":" + std::to_string(raw->snap.progress) + "}");
          } else if (!line.empty()) {
            if (line.rfind("xmedia-bake:", 0) == 0) {
              xb::AutoLock l(raw->lock);
              raw->last_diag = line;
            }
            LOG(INFO) << "[bake " << jobId << "] " << line;
          }
        }
      }
      close(fd);
    });

    raw->waiter = std::thread([raw, jobId]() {
      int status = 0;
      const xb::TimeTicks started = xb::TimeTicks::Now();
      const xb::TimeTicks cancel_deadline = started + xb::Seconds(8);
      const xb::TimeTicks hard_deadline = started + xb::Minutes(360);
      int exit_code = -1;
      for (;;) {
        const pid_t r = waitpid(raw->pid, &status, WNOHANG);
        if (r == raw->pid) {
          exit_code = WIFEXITED(status) ? WEXITSTATUS(status)
                                        : (WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1);
          break;
        }
        if (r < 0) break;
        {
          xb::AutoLock l(raw->lock);
          if (raw->snap.cancelled && xb::TimeTicks::Now() > cancel_deadline) {
            kill(raw->pid, SIGKILL);
          }
        }
        if (xb::TimeTicks::Now() > hard_deadline) {
          kill(raw->pid, SIGKILL);
        }
        std::this_thread::sleep_for(xb::Milliseconds(100).ToChronoMicros());
      }
      if (raw->reader.joinable()) raw->reader.join();
      bool was_cancelled = false;
      std::string output;
      std::string diag;
      {
        xb::AutoLock l(raw->lock);
        was_cancelled = raw->snap.cancelled;
        output = raw->snap.output;
        diag = raw->last_diag;
        raw->snap.running = false;
        raw->snap.done = true;
        raw->snap.ok = exit_code == 0;
        raw->snap.exit_code = exit_code;
        raw->snap.finished_at = xb::TimeTicks::Now();
        if (exit_code == 0) {
          raw->snap.progress = 100;
          raw->snap.stage = "done";
        } else if (exit_code == 3 || was_cancelled) {
          raw->snap.cancelled = true;
          raw->snap.error = diag.empty() ? "cancelled" : "cancelled: " + diag;
          raw->snap.stage = "cancelled";
        } else {
          raw->snap.error = "bake exited with code " + std::to_string(exit_code) +
                            (diag.empty() ? "" : ": " + diag);
          raw->snap.stage = "failed";
        }
      }
      if (was_cancelled && exit_code == 128 + SIGKILL) {
        RemoveFileQuiet(output);
      }
      QueueEvent(std::string("{\"type\":\"BakeDone\",\"jobId\":\"") + JsonEscape(jobId) +
                 "\",\"ok\":" + (exit_code == 0 ? "true" : "false") +
                 ",\"cancelled\":" + (was_cancelled ? "true" : "false") +
                 ",\"exitCode\":" + std::to_string(exit_code) +
                 ",\"output\":\"" + JsonEscape(output) + "\"}");
    });

    xb::AutoLock l(raw->lock);
    LOG(INFO) << "[xmedia-bridge] bake " << jobId << " " << raw->snap.html
              << " -> " << out_path << " (bin=" << bake_bin << ")";
    raw->snap.stage = "init";
    return Ok({BakeStatusJson(raw->snap)});
  }

  BakeJob* FindBake(const std::string& jobId) {
    xb::AutoLock lk(bakes_lock_);
    auto it = bakes_.find(jobId);
    return it == bakes_.end() ? nullptr : it->second.get();
  }

  // ------------------------------------------------------------------
  // compose.* — spawn/control/stop the live xmedia-composer child.
  // ------------------------------------------------------------------

  ComposeJob* FindCompose(const std::string& jobId) {
    xb::AutoLock lk(composes_lock_);
    auto it = composes_.find(jobId);
    return it == composes_.end() ? nullptr : it->second.get();
  }

  std::string ComposeStatusOf(const std::string& jobId) {
    ComposeJob* job = FindCompose(jobId);
    if (job == nullptr) return Ok({ComposeStatusJson(ComposeSnapshot{}, g_sandboxed, jobId)});
    xb::AutoLock l(job->lock);
    return Ok({ComposeStatusJson(job->snap, g_sandboxed, jobId)});
  }

  std::string ComposeStatus(const std::vector<std::string>& parts) {
    return ComposeStatusOf(Col(parts, xmedia_protocol::ComposeStatusReq::kJobId, ""));
  }

  std::string ComposeStop(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::ComposeStopReq::kJobId, "");
    if (ComposeJob* job = FindCompose(jobId); job != nullptr) {
      pid_t pid = -1;
      {
        xb::AutoLock l(job->lock);
        job->snap.cancelled = true;
        pid = job->pid;
        if (job->stdin_fd >= 0) {
          const char stop_cmd[] = "STOP\n";
          const ssize_t ignored = ::write(job->stdin_fd, stop_cmd, sizeof(stop_cmd) - 1);
          (void)ignored;
          close(job->stdin_fd);
          job->stdin_fd = -1;
        }
      }
      if (pid > 0) kill(pid, SIGTERM);
    }
    return ComposeStatusOf(jobId);
  }

  std::string ComposeOverlay(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::ComposeOverlayReq::kJobId, "");
    const std::string command = Col(parts, xmedia_protocol::ComposeOverlayReq::kCommand, "");
    const std::string payload = Col(parts, xmedia_protocol::ComposeOverlayReq::kPayloadJson, "{}");
    if (jobId.empty() || command.empty()) {
      return Err("INVALID_PARAMS", "compose.overlay requires <jobId> <command> [payloadJson]");
    }
    ComposeJob* job = FindCompose(jobId);
    if (job == nullptr) {
      return Err("NOT_FOUND", "compose job not found: " + jobId);
    }
    std::string wire_line;
    if (command == "data") {
      wire_line = "OVERLAY_DATA\t" + ColumnSafe(payload) + "\n";
    } else if (command == "action") {
      wire_line = "OVERLAY_ACTION\t" + ColumnSafe(payload) + "\n";
    } else if (command == "visible") {
      const bool vis = (payload != "0" && payload != "false" && payload != "{\"visible\":false}");
      wire_line = std::string("OVERLAY_VISIBLE\t") + (vis ? "1" : "0") + "\n";
      xb::AutoLock l(job->lock);
      job->snap.visible = vis;
    } else if (command == "url") {
      const std::string next_url = JsonStringField(payload, "url");
      const std::string target = next_url.empty() ? payload : next_url;
      wire_line = "OVERLAY_URL\t" + ColumnSafe(target) + "\n";
      xb::AutoLock l(job->lock);
      job->snap.overlay_url = target;
    } else {
      return Err("INVALID_PARAMS", "unknown compose.overlay command: " + command);
    }
    xb::AutoLock l(job->lock);
    if (!job->snap.running || job->stdin_fd < 0) {
      return Err("INVALID_STATE", "compose job is not running: " + jobId);
    }
    const ssize_t n = ::write(job->stdin_fd, wire_line.data(), wire_line.size());
    if (n < 0) {
      return Err("ENGINE", "failed to write overlay command to composer stdin");
    }
    return Ok({ComposeStatusJson(job->snap, g_sandboxed, jobId)});
  }

  std::string ComposeStart(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::ComposeStartReq::kJobId, "");
    const std::string input = Col(parts, xmedia_protocol::ComposeStartReq::kInput, "");
    const std::string overlay_url = Col(parts, xmedia_protocol::ComposeStartReq::kOverlayUrl, "");
    const std::string output = Col(parts, xmedia_protocol::ComposeStartReq::kOutput, "");
    const std::string format = Col(parts, xmedia_protocol::ComposeStartReq::kFormat, "");
    const std::string options_json = Col(parts, xmedia_protocol::ComposeStartReq::kOptionsJson, "{}");

    if (jobId.empty() || input.empty() || overlay_url.empty() || output.empty()) {
      return Err("INVALID_PARAMS",
                 "compose.start requires <jobId> <input> <overlayUrl> <output> [format] [optionsJson]");
    }
    if (IsNetworkUrl(output) && format.empty()) {
      return Err("INVALID_PARAMS", "a network compose output needs an explicit format (flv for rtmp)");
    }
    {
      xb::AutoLock lk(composes_lock_);
      if (composes_.count(jobId)) return Err("BUSY", "compose job already exists: " + jobId);
    }

    std::string composer_bin = JsonStringField(options_json, "composerBin");
    if (composer_bin.empty()) {
      const std::string dir = DirOf(g_argv0.empty() ? output : g_argv0);
      const std::string apple_bundle =
          dir + "/xmedia-composer.app/Contents/MacOS/xmedia-composer";
      if (access(apple_bundle.c_str(), X_OK) == 0) {
        composer_bin = apple_bundle;
      } else {
        const std::string flat = dir + "/xmedia-composer";
        if (access(flat.c_str(), X_OK) == 0) composer_bin = flat;
      }
    }
    if (composer_bin.empty() || access(composer_bin.c_str(), X_OK) != 0) {
      return Err("UNAVAILABLE",
                 "composer binary not found or not executable "
                 "(build the engine with XMEDIA_BUILD_CEF=1)");
    }

    std::vector<std::string> argv;
    argv.push_back(composer_bin);
    argv.push_back("--input");
    argv.push_back(input);
    argv.push_back("--overlay-url");
    argv.push_back(ToCefUrl(overlay_url));
    argv.push_back("--out");
    argv.push_back(output);
    if (!format.empty()) {
      argv.push_back("--format");
      argv.push_back(format);
    }
    const int width = static_cast<int>(JsonNumberField(options_json, "width", 1280));
    const int height = static_cast<int>(JsonNumberField(options_json, "height", 720));
    const int fps = static_cast<int>(JsonNumberField(options_json, "fps", 30));
    const int gop = static_cast<int>(JsonNumberField(options_json, "gop", 60));
    const int bitrate_kbps = static_cast<int>(JsonNumberField(options_json, "bitrateKbps", 2500));
    std::string codec = JsonStringField(options_json, "videoCodec");
    if (codec.empty()) codec = JsonStringField(options_json, "codec");
    const std::string preset = JsonStringField(options_json, "ffmpegPreset");
    const std::string data_json = JsonStringField(options_json, "data");
    const bool visible = JsonBoolField(options_json, "visible", true);
    argv.push_back("--width");
    argv.push_back(std::to_string(std::max(128, width)));
    argv.push_back("--height");
    argv.push_back(std::to_string(std::max(64, height)));
    argv.push_back("--fps");
    argv.push_back(std::to_string(std::max(1, fps)));
    argv.push_back("--gop");
    argv.push_back(std::to_string(std::max(1, gop)));
    if (bitrate_kbps > 0) {
      argv.push_back("--vbitrate");
      argv.push_back(std::to_string(bitrate_kbps));
    }
    if (!codec.empty()) {
      argv.push_back("--codec");
      argv.push_back(codec);
    }
    if (!preset.empty()) {
      argv.push_back("--preset");
      argv.push_back(preset);
    }
    if (!data_json.empty()) {
      argv.push_back("--data");
      argv.push_back(data_json);
    }
    const std::string control_sock = JsonStringField(options_json, "controlSock");
    if (!control_sock.empty()) {
      argv.push_back("--control-sock");
      argv.push_back(control_sock);
    }
    if (!visible) {
      argv.push_back("--visible");
      argv.push_back("0");
    }
    const std::string backup_out = JsonStringField(options_json, "backupOut");
    if (!backup_out.empty()) {
      argv.push_back("--backup-out");
      argv.push_back(backup_out);
    }

    PruneDoneChildJobs(&composes_lock_, &composes_);

    ComposeJob* raw = nullptr;
    {
      xb::AutoLock lk(composes_lock_);
      if (composes_.count(jobId)) return Err("BUSY", "compose job already exists: " + jobId);
      auto job = std::make_unique<ComposeJob>();
      {
        xb::AutoLock jl(job->lock);
        job->snap.running = true;
        job->snap.visible = visible;
        job->snap.input = input;
        job->snap.overlay_url = overlay_url;
        job->snap.output = output;
        job->snap.format = format;
        job->snap.stage = "spawn";
        job->snap.started_at = xb::TimeTicks::Now();
      }
      raw = job.get();
      composes_.emplace(jobId, std::move(job));
    }

    int stdin_pipe[2];
    int stderr_pipe[2];
    if (pipe(stdin_pipe) != 0) {
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed for composer stdin";
      raw->snap.finished_at = xb::TimeTicks::Now();
      return Err("ENGINE", raw->snap.error);
    }
    if (pipe(stderr_pipe) != 0) {
      close(stdin_pipe[0]);
      close(stdin_pipe[1]);
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed for composer stderr";
      raw->snap.finished_at = xb::TimeTicks::Now();
      return Err("ENGINE", raw->snap.error);
    }

    const pid_t pid = fork();
    if (pid < 0) {
      close(stdin_pipe[0]);
      close(stdin_pipe[1]);
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      xb::AutoLock l(raw->lock);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "fork() failed for composer child";
      raw->snap.finished_at = xb::TimeTicks::Now();
      return Err("ENGINE", raw->snap.error);
    }
    if (pid == 0) {
      setsid();
      dup2(stdin_pipe[0], 0);
      dup2(stderr_pipe[1], 2);
      close(stdin_pipe[0]);
      close(stdin_pipe[1]);
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      signal(SIGTERM, SIG_DFL);
      signal(SIGINT, SIG_DFL);
      std::vector<char*> child_argv;
      for (const std::string& a : argv) child_argv.push_back(const_cast<char*>(a.c_str()));
      child_argv.push_back(nullptr);
      execv(composer_bin.c_str(), child_argv.data());
      _exit(127);
    }
    close(stdin_pipe[0]);
    close(stderr_pipe[1]);
    {
      xb::AutoLock l(raw->lock);
      raw->pid = pid;
      raw->stdin_fd = stdin_pipe[1];
      raw->stderr_fd = stderr_pipe[0];
    }

    raw->reader = std::thread([raw, jobId, fd = stderr_pipe[0]]() {
      std::string buffer;
      char chunk[4096];
      for (;;) {
        const ssize_t n = ::read(fd, chunk, sizeof(chunk));
        if (n <= 0) break;
        buffer.append(chunk, chunk + n);
        size_t nl;
        while ((nl = buffer.find('\n')) != std::string::npos) {
          const std::string line = buffer.substr(0, nl);
          buffer.erase(0, nl + 1);
          if (line.rfind("STATUS\t", 0) == 0) {
            const size_t tab = line.find('\t', 7);
            if (tab == std::string::npos) continue;
            const std::string stage = line.substr(7, tab - 7);
            const int64_t frames = std::atoll(line.c_str() + tab + 1);
            xb::AutoLock l(raw->lock);
            raw->snap.stage = stage;
            raw->snap.frames = std::max<int64_t>(0, frames);
            QueueEvent(std::string("{\"type\":\"ComposeStatus\",\"jobId\":\"") +
                       JsonEscape(jobId) + "\",\"stage\":\"" + JsonEscape(stage) +
                       "\",\"frames\":" + std::to_string(raw->snap.frames) + "}");
          } else if (!line.empty()) {
            if (line.rfind("xmedia-composer:", 0) == 0) {
              xb::AutoLock l(raw->lock);
              raw->last_diag = line;
            }
            LOG(INFO) << "[compose " << jobId << "] " << line;
          }
        }
      }
      close(fd);
    });

    raw->waiter = std::thread([raw, jobId]() {
      int status = 0;
      int exit_code = -1;
      xb::TimeTicks cancel_at;
      for (;;) {
        const pid_t r = waitpid(raw->pid, &status, WNOHANG);
        if (r == raw->pid) {
          exit_code = WIFEXITED(status) ? WEXITSTATUS(status)
                                        : (WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1);
          break;
        }
        if (r < 0) break;
        {
          xb::AutoLock l(raw->lock);
          if (raw->snap.cancelled) {
            if (cancel_at.is_null()) {
              cancel_at = xb::TimeTicks::Now();
            } else if (xb::TimeTicks::Now() - cancel_at > xb::Seconds(5)) {
              kill(raw->pid, SIGKILL);
            }
          }
        }
        std::this_thread::sleep_for(xb::Milliseconds(100).ToChronoMicros());
      }
      if (raw->reader.joinable()) raw->reader.join();
      bool was_cancelled = false;
      std::string diag;
      {
        xb::AutoLock l(raw->lock);
        if (raw->stdin_fd >= 0) {
          close(raw->stdin_fd);
          raw->stdin_fd = -1;
        }
        was_cancelled = raw->snap.cancelled;
        diag = raw->last_diag;
        raw->snap.running = false;
        raw->snap.done = true;
        raw->snap.ok = exit_code == 0;
        raw->snap.exit_code = exit_code;
        raw->snap.finished_at = xb::TimeTicks::Now();
        if (exit_code == 0) {
          raw->snap.stage = "done";
        } else if (exit_code == 3 || was_cancelled) {
          raw->snap.cancelled = true;
          raw->snap.error = diag.empty() ? "cancelled" : "cancelled: " + diag;
          raw->snap.stage = "cancelled";
        } else {
          raw->snap.error = "composer exited with code " + std::to_string(exit_code) +
                            (diag.empty() ? "" : ": " + diag);
          raw->snap.stage = "failed";
        }
      }
      QueueEvent(std::string("{\"type\":\"ComposeDone\",\"jobId\":\"") + JsonEscape(jobId) +
                 "\",\"ok\":" + (exit_code == 0 ? "true" : "false") +
                 ",\"cancelled\":" + (was_cancelled ? "true" : "false") +
                 ",\"exitCode\":" + std::to_string(exit_code) + "}");
    });

    xb::AutoLock l(raw->lock);
    LOG(INFO) << "[xmedia-bridge] compose " << jobId << " " << input << " + "
              << overlay_url << " -> " << output << " (bin=" << composer_bin << ")";
    raw->snap.stage = "init";
    return Ok({ComposeStatusJson(raw->snap, g_sandboxed, jobId)});
  }

  // ------------------------------------------------------------------
  // clip.* — offline clip export, highlight concatenation & presets.
  // ------------------------------------------------------------------

  ClipJob* FindClip(const std::string& jobId) {
    xb::AutoLock lk(clips_lock_);
    auto it = clips_.find(jobId);
    return it == clips_.end() ? nullptr : it->second.get();
  }

  std::string ClipStatusOf(const std::string& jobId) {
    ClipJob* job = FindClip(jobId);
    if (job == nullptr) return Ok({ClipStatusJson(ClipSnapshot{}, jobId)});
    xb::AutoLock l(job->lock);
    return Ok({ClipStatusJson(job->snap, jobId)});
  }

  std::string ClipStatus(const std::vector<std::string>& parts) {
    return ClipStatusOf(Col(parts, xmedia_protocol::ClipStatusReq::kJobId, ""));
  }

  std::string ClipCancel(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::ClipCancelReq::kJobId, "");
    if (ClipJob* job = FindClip(jobId); job != nullptr) {
      {
        xb::AutoLock l(job->lock);
        job->snap.cancelled = true;
      }
      job->cancel_token.Cancel();
      clip_slots_.WakeAll();
    }
    return ClipStatusOf(jobId);
  }

  static void ApplyClipPreset(const std::string& preset,
                              xmedia::media::TranscodeParams* params,
                              bool fallback_h264_4k = false) {
    params->muxer_options.emplace_back("movflags", "+faststart");
    if (preset == "archive_4k") {
      if (fallback_h264_4k) {
        params->video_codec.codec = "libx264";
        params->video_codec.bit_rate = 28000000;
        params->video_codec.preset = "veryfast";
      } else {
        params->video_codec.codec = "hevc";
        params->video_codec.bit_rate = 22000000;
        params->video_codec.preset = "veryfast";
        params->video_codec.options.emplace_back("profile", "main");
      }
      if (ShouldPreferHardwareVideoEncode(params->video_codec.codec)) {
        params->video_codec.prefer_hardware = true;
        params->video_codec.options.emplace_back("allow_sw", "1");
      }
      params->audio_codec.codec = "aac";
      params->audio_codec.bit_rate = 256000;
      params->filter_complex =
          "[0:v]scale=3840:2160:force_original_aspect_ratio=decrease,"
          "pad=3840:2160:(ow-iw)/2:(oh-ih)/2,format=yuv420p";
    } else if (preset == "archive_1080p") {
      params->video_codec.codec = "libx264";
      params->video_codec.bit_rate = 6000000;
      params->video_codec.preset = "veryfast";
      if (ShouldPreferHardwareVideoEncode(params->video_codec.codec)) {
        params->video_codec.prefer_hardware = true;
        params->video_codec.options.emplace_back("allow_sw", "1");
      }
      params->audio_codec.codec = "aac";
      params->audio_codec.bit_rate = 192000;
      params->filter_complex =
          "[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,"
          "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,format=yuv420p";
    } else if (preset == "social_9x16") {
      params->video_codec.codec = "libx264";
      params->video_codec.bit_rate = 4500000;
      params->video_codec.preset = "veryfast";
      if (ShouldPreferHardwareVideoEncode(params->video_codec.codec)) {
        params->video_codec.prefer_hardware = true;
        params->video_codec.options.emplace_back("allow_sw", "1");
      }
      params->audio_codec.codec = "aac";
      params->audio_codec.bit_rate = 128000;
      params->filter_complex =
          "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,"
          "crop=1080:1920,format=yuv420p";
    } else {
      params->video_codec.codec = "copy";
      params->audio_codec.codec = "copy";
    }
  }

  std::string ClipExport(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::ClipExportReq::kJobId, "");
    const std::string inputs_json = Col(parts, xmedia_protocol::ClipExportReq::kInputsJson, "[]");
    const std::string output = Col(parts, xmedia_protocol::ClipExportReq::kOutput, "");
    std::string preset = Col(parts, xmedia_protocol::ClipExportReq::kPreset, "lossless");
    if (preset.empty()) preset = "lossless";
    const std::string options_json = Col(parts, xmedia_protocol::ClipExportReq::kOptionsJson, "{}");

    if (jobId.empty() || output.empty()) {
      return Err("INVALID_PARAMS", "clip.export requires <jobId> <inputsJson> <output> [preset] [optionsJson]");
    }
    if (IsNetworkUrl(output)) {
      return Err("INVALID_PARAMS", "clip.export output must be a local file path");
    }
    const std::vector<std::string> inputs = JsonStringArray(inputs_json);
    if (inputs.empty()) {
      return Err("INVALID_PARAMS", "clip.export requires at least one input URI in inputsJson");
    }
    const double start_sec = JsonNumberField(options_json, "startSec", 0.0);
    const double duration_sec = JsonNumberField(options_json, "durationSec", 0.0);

    // Prune completed clip jobs before inserting a new one.
    std::vector<std::unique_ptr<ClipJob>> retired;
    {
      xb::AutoLock lk(clips_lock_);
      if (clips_.count(jobId)) return Err("BUSY", "clip job already exists: " + jobId);
      for (auto it = clips_.begin(); it != clips_.end();) {
        bool done = false;
        {
          xb::AutoLock jlk(it->second->lock);
          done = it->second->snap.done;
        }
        if (done) {
          retired.push_back(std::move(it->second));
          it = clips_.erase(it);
        } else {
          ++it;
        }
      }
    }
    for (auto& old : retired) {
      if (old->worker.joinable()) old->worker.join();
    }

    const std::string active_stage =
        inputs.size() > 1 ? "concat" : (preset == "lossless" ? "remux" : "transcode");
    ClipJob* raw = nullptr;
    {
      xb::AutoLock lk(clips_lock_);
      if (clips_.count(jobId)) return Err("BUSY", "clip job already exists: " + jobId);
      auto job = std::make_unique<ClipJob>();
      {
        xb::AutoLock jlk(job->lock);
        job->snap.running = true;
        job->snap.stage = "queued";
        job->snap.preset = preset;
        job->snap.output = output;
        job->snap.input_count = static_cast<int>(inputs.size());
        job->snap.started_at = xb::TimeTicks::Now();
      }
      raw = job.get();
      clips_.emplace(jobId, std::move(job));
    }

    ClipSlotGate* slots = &clip_slots_;
    const int slot_weight = (preset == "archive_4k") ? 2 : 1;
    raw->worker = std::thread([raw, slots, slot_weight, jobId, inputs, output, preset, active_stage, start_sec, duration_sec]() {
      struct SlotGuard {
        ClipSlotGate* gate;
        int weight;
        ~SlotGuard() { if (gate) gate->Release(weight); }
      };
      auto run_transcode = [&](const std::string& src, double start_s, double dur_s,
                               auto on_progress) -> xmedia::media::Status {
        xmedia::media::TranscodeParams params;
        params.output_path = output;
        params.start_time_seconds = std::max(0.0, start_s);
        params.duration_seconds = std::max(0.0, dur_s);
        ApplyClipPreset(preset, &params, /*fallback_h264_4k=*/false);
        xmedia::media::Status st =
            xmedia::media::Transcode(src, params, on_progress, &raw->cancel_token);
        if (!st && !raw->cancel_token.IsCancelled() && preset == "archive_4k") {
          LOG(WARNING) << "[xmedia-bridge] archive_4k HEVC encode failed ("
                       << st.error().ToString()
                       << "); falling back to 4K H.264 (28 Mbps)";
          RemoveFileQuiet(output);
          xmedia::media::TranscodeParams fb_params;
          fb_params.output_path = output;
          fb_params.start_time_seconds = std::max(0.0, start_s);
          fb_params.duration_seconds = std::max(0.0, dur_s);
          ApplyClipPreset(preset, &fb_params, /*fallback_h264_4k=*/true);
          st = xmedia::media::Transcode(src, fb_params, on_progress, &raw->cancel_token);
        }
        return st;
      };
      xmedia::media::Status status = xmedia::media::OkStatus();
      if (slots->Acquire(&raw->cancel_token, slot_weight)) {
        SlotGuard slot_guard{slots, slot_weight};
        {
          xb::AutoLock l(raw->lock);
          raw->snap.stage = active_stage;
        }
      if (inputs.size() == 1) {
        if (preset == "lossless" && start_sec <= 0.0 && duration_sec <= 0.0 && !IsNetworkUrl(inputs[0])) {
          status = xmedia::media::RemuxContainer(inputs[0], output);
        } else {
          status = run_transcode(inputs[0], start_sec, duration_sec, [raw](int percent) {
            xb::AutoLock l(raw->lock);
            raw->snap.progress = std::max(0, std::min(100, percent));
          });
        }
      } else {
        if (preset == "lossless") {
          xmedia::media::ConcatParams cparams;
          cparams.inputs = inputs;
          cparams.output_path = output;
          cparams.muxer_options.emplace_back("movflags", "+faststart");
          cparams.force_reencode = false;
          status = xmedia::media::Concat(cparams);
        } else {
          const std::string tmp_concat = output + ".concat.tmp.mp4";
          xmedia::media::ConcatParams cparams;
          cparams.inputs = inputs;
          cparams.output_path = tmp_concat;
          cparams.force_reencode = false;
          status = xmedia::media::Concat(cparams);
          if (status && !raw->cancel_token.IsCancelled()) {
            {
              xb::AutoLock l(raw->lock);
              raw->snap.stage = "transcode";
              raw->snap.progress = 50;
            }
            status = run_transcode(tmp_concat, 0.0, 0.0, [raw](int percent) {
              xb::AutoLock l(raw->lock);
              raw->snap.progress = 50 + std::max(0, std::min(50, percent / 2));
            });
          }
          RemoveFileQuiet(tmp_concat);
        }
      }
      }  // release clip concurrency slot before emitting terminal status

      const bool cancelled = raw->cancel_token.IsCancelled();
      const bool ok = static_cast<bool>(status) && !cancelled;
      std::string reason;
      if (cancelled) reason = "cancelled";
      else if (!status) reason = status.error().ToString();
      if (!ok) RemoveFileQuiet(output);
      {
        xb::AutoLock l(raw->lock);
        raw->snap.running = false;
        raw->snap.done = true;
        raw->snap.ok = ok;
        raw->snap.cancelled = cancelled;
        raw->snap.error = reason;
        raw->snap.finished_at = xb::TimeTicks::Now();
        if (ok) {
          raw->snap.progress = 100;
          raw->snap.stage = "done";
        } else {
          raw->snap.stage = cancelled ? "cancelled" : "failed";
        }
      }
      QueueEvent(std::string("{\"type\":\"ClipDone\",\"jobId\":\"") + JsonEscape(jobId) +
                 "\",\"ok\":" + (ok ? "true" : "false") +
                 ",\"cancelled\":" + (cancelled ? "true" : "false") +
                 ",\"output\":\"" + JsonEscape(output) +
                 "\",\"error\":\"" + JsonEscape(reason) + "\"}");
    });

    LOG(INFO) << "[xmedia-bridge] clip.export " << jobId << " (" << inputs.size()
              << " inputs, preset=" << preset << ") -> " << output;
    xb::AutoLock l(raw->lock);
    return Ok({ClipStatusJson(raw->snap, jobId)});
  }

  static void RemoveFileQuiet(const std::string& path) {
    if (!path.empty()) std::remove(path.c_str());
  }

  xb::Lock jobs_lock_;
  std::map<std::string, std::unique_ptr<Job>> jobs_ GUARDED_BY(jobs_lock_);
  xb::Lock bakes_lock_;
  std::map<std::string, std::unique_ptr<BakeJob>> bakes_ GUARDED_BY(bakes_lock_);
  xb::Lock composes_lock_;
  std::map<std::string, std::unique_ptr<ComposeJob>> composes_ GUARDED_BY(composes_lock_);
  ClipSlotGate clip_slots_;
  xb::Lock clips_lock_;
  std::map<std::string, std::unique_ptr<ClipJob>> clips_ GUARDED_BY(clips_lock_);
};

}  // namespace

int main(int argc, char** argv) {
  if (argc > 0) g_argv0 = argv[0];
  signal(SIGPIPE, SIG_IGN);
  struct sigaction sa {};
  sa.sa_handler = HandleStopSignal;
  sigemptyset(&sa.sa_mask);
  sa.sa_flags = 0;
  sigaction(SIGTERM, &sa, nullptr);
  sigaction(SIGINT, &sa, nullptr);

  bool sandbox = false;
  for (int i = 1; i < argc; ++i) {
    if (std::string_view(argv[i]) == "--sandbox") sandbox = true;
  }
  g_sandboxed = xmedia_sandbox::ApplySandbox(sandbox);

  Bridge bridge;
  std::string buffer;
  std::string line;
  while (ReadStdinLine(&buffer, &line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty()) continue;
    const std::vector<std::string> parts = SplitTabs(line);
    std::cout << bridge.Dispatch(parts) << '\n' << std::flush;
    if (parts[0] == xmedia_protocol::kQuit.data() || g_stop_requested) break;
  }
  bridge.TerminateAll();
  return 0;
}

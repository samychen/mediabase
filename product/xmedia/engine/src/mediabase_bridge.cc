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
#include <chrono>
#include <climits>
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

#include "media/transcode/ffmpeg_transcode_job.h"
#include "player/public/global.h"
#include "sandbox.h"
#include "xmedia_protocol.h"

namespace {

// Process-level: was --sandbox engaged? Reported in every status so operators
// (and the host's engine-state) can confirm the hardening is active.
bool g_sandboxed = false;

// argv[0] of this bridge: the bake binary is probed as a SIBLING of the bridge
// (engine/build/xmedia-bake[.app/...]) unless bake.start's optionsJson names
// one explicitly.
std::string g_argv0;

constexpr size_t kMaxQueuedEvents = 256;

std::mutex g_events_mutex;
std::deque<std::string> g_events;

void QueueEvent(std::string json) {
  std::lock_guard<std::mutex> lock(g_events_mutex);
  if (g_events.size() >= kMaxQueuedEvents) g_events.pop_front();
  g_events.push_back(std::move(json));
}

int64_t NowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

bool IsNetworkUrl(std::string_view url) {
  const size_t scheme = url.find("://");
  return scheme != std::string_view::npos && scheme > 0;
}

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

// Read request column `idx` (from the generated enum), or `fallback` if absent.
//
// The contract's indices count PAYLOAD columns only: on the wire the line is
// `<verb>\t<col0>\t<col1>…`, so `parts[0]` is the verb and col0 lives at
// `parts[1]`. Forgetting that offset silently shifts every argument by one
// (jobId would become the verb token) — see the smoke assertion that pins it.
//
// Returns BY VALUE: `fallback` is a call-site temporary, so returning a
// reference to it would dangle whenever the column is absent.
template <typename E>
std::string Col(const std::vector<std::string>& parts, E idx, const std::string& fallback) {
  const size_t i = static_cast<size_t>(idx) + 1;  // +1: skip the leading verb
  return parts.size() > i ? parts[i] : fallback;
}

// Per-job snapshot of progress/terminal state. Plain value type (no mutex); the
// containing Job owns the lock. Defined before Job because Job embeds it.
// Pause bookkeeping: |paused_at_ms| marks the start of the CURRENT pause window
// and |paused_total_ms| accumulates every finished one, so elapsedMs can freeze
// while a job is parked instead of quietly inflating.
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
  int64_t started_ms = 0;
  int64_t finished_ms = 0;
  int64_t paused_at_ms = 0;
  int64_t paused_total_ms = 0;
};

// Per-job state. Address is stable while held in std::map, so the TranscodeJob
// worker callbacks may capture the `Job*` safely.
struct Job {
  std::mutex mutex;
  PublishSnapshot snap;
  std::unique_ptr<xmedia::media::TranscodeJob> job;
};

// ---------------------------------------------------------------------------
// bake.* — the offline HTML→MP4 pipeline (HyperFrames aligned).
//
// The pipeline itself runs in a ONE-SHOT `xmedia-bake` child process (CEF
// requires a .app bundle and its own multiprocess model, which cannot live
// inside this bridge's seccomp/Seatbelt sandbox). The bridge owns the job
// lifecycle only: spawn, drain the child's stderr for structured
// `PROGRESS\t<stage>\t<percent>` lines, wait, cancel via SIGTERM → SIGKILL.
// The child removes its own partial output on cancel/failure (exit 3 =
// cancelled); the bridge never invents an output file.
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
  int64_t started_ms = 0;
  int64_t finished_ms = 0;
  int exit_code = -1;
};

struct BakeJob {
  std::mutex mutex;
  BakeSnapshot snap;
  pid_t pid = -1;
  int stderr_fd = -1;  // owned by the reader thread; closed there
  // Last `xmedia-bake:` diagnostic the child printed on stderr. The terminal
  // status carries it — "exited with code 1" alone would send the operator to
  // the logs for a reason the process already told us.
  std::string last_diag;
  // The waiter JOINs this before writing the terminal snapshot: waitpid can
  // fire before the reader drained the pipe's tail, and the last diagnostic
  // usually sits in exactly that tail.
  std::thread reader;
};

std::string BakeStatusJson(const BakeSnapshot& snap) {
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
     << ",\"elapsedMs\":" << (snap.started_ms > 0
          ? (snap.running ? NowMs() : snap.finished_ms) - snap.started_ms
          : 0)
     << "}";
  return os.str();
}

// ---------------------------------------------------------------------------
// compose.* — live dual-layer compositor (base video z=0 + transparent CEF
// HTML overlay z=10) running in an `xmedia-composer` child process.
// The bridge keeps the child's stdin pipe open so `compose.overlay` can push
// hot updates (OVERLAY_DATA / OVERLAY_ACTION / OVERLAY_VISIBLE / OVERLAY_URL)
// without restarting the RTMP stream.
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
  int64_t started_ms = 0;
  int64_t finished_ms = 0;
  int exit_code = -1;
};

struct ComposeJob {
  std::mutex mutex;
  ComposeSnapshot snap;
  pid_t pid = -1;
  int stdin_fd = -1;
  int stderr_fd = -1;
  std::string last_diag;
  std::thread reader;
};

std::string ComposeStatusJson(const ComposeSnapshot& snap, bool sandboxed,
                              const std::string& jobId = "") {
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
     << ",\"elapsedMs\":" << (snap.started_ms > 0
          ? (snap.running ? NowMs() : snap.finished_ms) - snap.started_ms
          : 0)
     << ",\"sandboxed\":" << (sandboxed ? "true" : "false")
     << ",\"jobId\":\"" << JsonEscape(jobId) << "\""
     << "}";
  return os.str();
}

// Minimal extraction of one STRING field from a flat JSON object. The host
// validates optionsJson against a zod schema BEFORE it reaches the wire, so
// this only has to understand the JSON the host emits (compact, one level).
// Returns "" when absent — indistinguishable from empty, which is the same
// decision the host's own "optional string" decoding makes.
std::string JsonStringField(const std::string& json, const std::string& key) {
  const std::string needle = "\"" + key + "\":";
  size_t at = json.find(needle);
  if (at == std::string::npos) {
    // Tolerate a space after the colon too.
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
      ++cursor;  // keep escapes verbatim: values are paths/enum names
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
  while (cursor < json.size() && (json[cursor] == ' ')) ++cursor;
  const char* begin = json.c_str() + cursor;
  char* end = nullptr;
  const double value = std::strtod(begin, &end);
  return end != begin ? value : fallback;
}

bool JsonBoolField(const std::string& json, const std::string& key,
                   bool fallback) {
  const std::string value = JsonStringField(json, key);
  if (value == "true") return true;
  if (value == "false") return false;
  return fallback;
}

// file:// URL from a caller-supplied path/URL: network URLs pass through, a
// plain path becomes absolute and gets the scheme. CEF consumes UTF-8 URLs.
std::string ToCefUrl(const std::string& html_path) {
  if (html_path.rfind("http://", 0) == 0 || html_path.rfind("https://", 0) == 0 ||
      html_path.rfind("file://", 0) == 0) {
    return html_path;
  }
  std::vector<char> resolved(PATH_MAX + 1, '\0');
  if (realpath(html_path.c_str(), resolved.data()) == nullptr) {
    return html_path;  // let the child fail with its own clear message
  }
  return std::string("file://") + resolved.data();
}

std::string DirOf(const std::string& path) {
  const size_t slash = path.find_last_of('/');
  return slash == std::string::npos ? std::string(".") : path.substr(0, slash);
}

// Build the status JSON blob for one job. `sandboxed` is process-level and is
// echoed here so the host can read it even before any publish is issued.
// `jobId` is appended too so publish.list rows are self-describing; every other
// reply echoes the requested id ("" for the idle pool). Both new fields are
// APPENDED after the columns pinned by the smoke offset assertion.
std::string StatusJson(const PublishSnapshot& snap, bool sandboxed,
                       const std::string& jobId = "") {
  const int64_t now = snap.running ? NowMs() : snap.finished_ms;
  int64_t paused_ms = snap.paused_total_ms;
  if (snap.paused) paused_ms += now - snap.paused_at_ms;  // mid-pause window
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
     << ",\"elapsedMs\":" << (snap.started_ms > 0 ? now - snap.started_ms - paused_ms : 0)
     << ",\"sandboxed\":" << (sandboxed ? "true" : "false")
     << ",\"paused\":" << (snap.paused ? "true" : "false")
     << ",\"jobId\":\"" << JsonEscape(jobId) << "\""
     << "}";
  return os.str();
}

std::string DrainEvents() {
  std::lock_guard<std::mutex> lock(g_events_mutex);
  std::string out = "[";
  for (size_t i = 0; i < g_events.size(); ++i) {
    if (i != 0) out += ',';
    out += g_events[i];
  }
  out += ']';
  g_events.clear();
  return Ok({out});
}

class Bridge {
 public:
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
    return Err("UNKNOWN_COMMAND", verb);
  }

  // quit: terminate bake children so an exiting bridge does not orphan a
  // Chromium multiprocess tree mid-bake.
  void TerminateBakes() {
    std::vector<pid_t> pids;
    {
      std::lock_guard<std::mutex> lk(bakes_mutex_);
      for (const auto& [id, job] : bakes_) {
        std::lock_guard<std::mutex> jlk(job->mutex);
        if (job->snap.running && job->pid > 0) pids.push_back(job->pid);
      }
    }
    for (const pid_t pid : pids) kill(pid, SIGTERM);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(800);
    for (;;) {
      bool alive = false;
      {
        std::lock_guard<std::mutex> lk(bakes_mutex_);
        for (const auto& [id, job] : bakes_) {
          std::lock_guard<std::mutex> jlk(job->mutex);
          if (job->snap.running) alive = true;
        }
      }
      if (!alive || std::chrono::steady_clock::now() > deadline) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    std::lock_guard<std::mutex> lk(bakes_mutex_);
    for (const auto& [id, job] : bakes_) {
      std::lock_guard<std::mutex> jlk(job->mutex);
      if (job->snap.running && job->pid > 0) kill(job->pid, SIGKILL);
    }
  }

  // quit: terminate live composer children cleanly (STOP -> SIGTERM -> SIGKILL).
  void TerminateComposes() {
    std::vector<pid_t> pids;
    {
      std::lock_guard<std::mutex> lk(composes_mutex_);
      for (const auto& [id, job] : composes_) {
        std::lock_guard<std::mutex> jlk(job->mutex);
        if (job->stdin_fd >= 0) {
          const char stop_cmd[] = "STOP\n";
          const ssize_t ignored = ::write(job->stdin_fd, stop_cmd, sizeof(stop_cmd) - 1);
          (void)ignored;
          close(job->stdin_fd);
          job->stdin_fd = -1;
        }
        if (job->snap.running && job->pid > 0) pids.push_back(job->pid);
      }
    }
    for (const pid_t pid : pids) kill(pid, SIGTERM);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(800);
    for (;;) {
      bool alive = false;
      {
        std::lock_guard<std::mutex> lk(composes_mutex_);
        for (const auto& [id, job] : composes_) {
          std::lock_guard<std::mutex> jlk(job->mutex);
          if (job->snap.running) alive = true;
        }
      }
      if (!alive || std::chrono::steady_clock::now() > deadline) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    std::lock_guard<std::mutex> lk(composes_mutex_);
    for (const auto& [id, job] : composes_) {
      std::lock_guard<std::mutex> jlk(job->mutex);
      if (job->snap.running && job->pid > 0) kill(job->pid, SIGKILL);
    }
  }

 private:
  // `publish.start <jobId> <input> <output> <format> <vcodec> <acodec> <realtime>`
  // starts ONE async TranscodeJob keyed by jobId. Several may run at once — the
  // host assigns a unique jobId per task, which is how the product breaks the
  // old single-BUSY limit. A live RTMP target needs output_format="flv" and
  // realtime pacing; a file target wants the opposite. Media bytes go straight
  // from the SDK's muxer to the peer — they never enter this protocol.
  std::string PublishStart(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishStartReq::kJobId, "");
    const std::string input = Col(parts, xmedia_protocol::PublishStartReq::kInput, "");
    const std::string output = Col(parts, xmedia_protocol::PublishStartReq::kOutput, "");
    const std::string format = Col(parts, xmedia_protocol::PublishStartReq::kFormat, "");
    const std::string vcodec = Col(parts, xmedia_protocol::PublishStartReq::kVcodec, "copy");
    const std::string acodec = Col(parts, xmedia_protocol::PublishStartReq::kAcodec, "copy");
    const bool realtime = Col(parts, xmedia_protocol::PublishStartReq::kRealtime, "1") != "0";
    // 8th column: cloud-vendor options object (same additive pattern as
    // bake.start). Absent/empty = all defaults.
    const std::string options_json = Col(parts, xmedia_protocol::PublishStartReq::kOptionsJson, "{}");

    if (jobId.empty() || input.empty() || output.empty()) {
      return Err("INVALID_PARAMS",
                 "publish.start requires <jobId> <input> <output> [format] [vcodec] [acodec] [realtime] [optionsJson]");
    }
    if (IsNetworkUrl(output) && format.empty()) {
      return Err("INVALID_PARAMS", "a network output needs an explicit format (flv for rtmp)");
    }
    {
      std::lock_guard<std::mutex> lk(jobs_mutex_);
      if (jobs_.count(jobId)) return Err("BUSY", "job already exists: " + jobId);
    }

    // Bound memory: drop finished jobs before queueing a new one.
    {
      std::lock_guard<std::mutex> lk(jobs_mutex_);
      for (auto it = jobs_.begin(); it != jobs_.end();) {
        std::lock_guard<std::mutex> jlk(it->second->mutex);
        if (it->second->snap.done) it = jobs_.erase(it);
        else ++it;
      }
      auto job = std::make_unique<Job>();
      job->snap.running = true;
      job->snap.input = input;
      job->snap.output = output;
      job->snap.format = format;
      job->snap.options = options_json;
      job->snap.started_ms = NowMs();
      jobs_.emplace(jobId, std::move(job));
    }

    Job* raw = nullptr;
    {
      std::lock_guard<std::mutex> lk(jobs_mutex_);
      raw = jobs_.at(jobId).get();
    }

    xmedia::media::TranscodeParams params;
    params.output_path = output;
    params.output_format = format;
    params.video_codec.codec = vcodec;
    params.audio_codec.codec = acodec;
    params.realtime = realtime;
    // Live (network) outputs feed MediaMTX WebRTC/WHEP. Its SDP answer is a
    // FIXED profile-level-id=42e01f (Constrained Baseline) regardless of what
    // we publish. If the encoded stream is High profile with B-frames, the
    // browser configures a Baseline decoder and gets an incompatible bitstream
    // -> DTLS connects, RTP packets arrive, but framesDecoded stays 0 (black
    // video, measured end-to-end). Force libx264 to Baseline/no-B-frames so the
    // stream matches what WHEP negotiated. This is the actual fix for
    // "connected but no picture" after switching macOS from videotoolbox
    // (which emitted a compatible profile) to libx264 defaults.
    // Regular IDR frames matter too: libx264's 250-frame default GOP leaves a
    // late joiner black until the next keyframe. Short GOP keeps WHEP snappy.
    // File jobs keep encoder defaults.
    if (IsNetworkUrl(output)) {
      params.video_codec.gop = 25;
      if (vcodec == "libx264") {
        params.video_codec.options.emplace_back("profile", "baseline");
        params.video_codec.options.emplace_back("bf", "0");
      }
    }
    // Cloud-vendor knobs from the optionsJson column. Fields the SDK transcode
    // path can honour are applied; auth/record are MediaMTX-side, retry lives
    // in the host, and filter_complex drives a real avfilter graph in the SDK.
    // Anything unknown is accepted and ignored so a newer host keeps working
    // against this engine. NOTE: options flow into a std::map downstream, so
    // for a duplicated key the FIRST emplace wins — the pinned network
    // defaults above therefore outrank an explicit option, by design for
    // "profile" (WHEP compat) but also for nothing else today.
    int opt_width = static_cast<int>(JsonNumberField(options_json, "width", 0));
    int opt_height = static_cast<int>(JsonNumberField(options_json, "height", 0));
    // Keep width 128-byte aligned so BOTH luma (w) and YUV420p chroma (w/2) are 64-byte aligned.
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
      // Live RTMP output pins baseline above (WHEP compat). An explicit
      // profile can only apply to offline (file) jobs; honouring it live
      // would reintroduce the "connected but black" WHEP failure.
      if (!IsNetworkUrl(output) || opt_profile == "baseline") {
        params.video_codec.options.emplace_back("profile", opt_profile);
      }
    }
    const std::string opt_tune = JsonStringField(options_json, "ffmpegTune");
    if (!opt_tune.empty()) params.video_codec.options.emplace_back("tune", opt_tune);
    // filter_complex: an FFmpeg filtergraph applied between decode and encode.
    // A multi-input graph ("[0:v][1:v]overlay=...") takes its still-image
    // inputs from |watermarkImage| (a local path the host resolved from any
    // URL before sending — the engine has no network fetch).
    const std::string opt_filter = JsonStringField(options_json, "filterComplex");
    if (!opt_filter.empty()) {
      params.filter_complex = opt_filter;
      const std::string opt_wm = JsonStringField(options_json, "watermarkImage");
      if (!opt_wm.empty()) params.filter_inputs.push_back(opt_wm);
    } else if (vcodec != "copy" && vcodec != "none" && (opt_width > 0 || opt_height > 0)) {
      // Setting encoder width/height without a scale filter crops the top-left
      // region of larger source frames. Auto-insert an aspect-preserving scale
      // (+ letterbox pad when both dimensions are fixed) so callers that only
      // pass width/height (e.g. MCP/agent tools or presets) always get full frames.
      if (opt_width > 0 && opt_height > 0) {
        const std::string w = std::to_string(opt_width);
        const std::string h = std::to_string(opt_height);
        params.filter_complex = "[0:v]scale=" + w + ":" + h +
                                ":force_original_aspect_ratio=decrease,pad=" + w + ":" + h +
                                ":(ow-iw)/2:(oh-ih)/2,format=yuv420p";
      } else if (opt_width > 0) {
        params.filter_complex = "[0:v]scale=" + std::to_string(opt_width) + ":-2,format=yuv420p";
      } else {
        params.filter_complex = "[0:v]scale=-2:" + std::to_string(opt_height) + ",format=yuv420p";
      }
    }
    // A cancelled FILE job should still leave a playable container; a live
    // endpoint has no trailer to write.
    params.finalize_on_cancel = !IsNetworkUrl(output);

    raw->job = std::make_unique<xmedia::media::TranscodeJob>();
    const bool started_ok = raw->job->Start(
        input, params,
        [raw](int percent) {
          std::lock_guard<std::mutex> l(raw->mutex);
          raw->snap.progress = percent;
        },
        [raw, jobId](xmedia::media::Status status) {
          const bool ok = static_cast<bool>(status);
          std::string reason;
          if (!ok) reason = status.error().ToString();
          {
            std::lock_guard<std::mutex> l(raw->mutex);
            raw->snap.running = false;
            raw->snap.done = true;
            raw->snap.ok = ok;
            raw->snap.error = reason;
            raw->snap.finished_ms = NowMs();
            if (ok) raw->snap.progress = 100;
            // A cancel that landed while paused ends the run here: settle the
            // open pause window so elapsedMs no longer subtracts it.
            if (raw->snap.paused) {
              raw->snap.paused_total_ms += raw->snap.finished_ms - raw->snap.paused_at_ms;
              raw->snap.paused = false;
            }
          }
          QueueEvent(std::string("{\"type\":\"PublishDone\",\"jobId\":\"") +
                     JsonEscape(jobId) + "\",\"ok\":" + (ok ? "true" : "false") +
                     ",\"error\":\"" + JsonEscape(reason) + "\"}");
        });
    if (!started_ok) {
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "the previous job has not finished yet";
      return Err("BUSY", raw->snap.error);
    }
    std::fprintf(stderr, "[xmedia-bridge] publish %s -> %s (format=%s realtime=%d)\n",
                 input.c_str(), output.c_str(), format.empty() ? "auto" : format.c_str(),
                 realtime ? 1 : 0);
    std::lock_guard<std::mutex> l(raw->mutex);
    return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
  }

  // Status for one job, or a neutral snapshot when the id is unknown (which is
  // also the idle-pool answer for an empty jobId). Shared so stop/pause/resume/
  // status can never disagree about an unknown job's shape. The requested id is
  // echoed even for the idle snapshot so every reply is self-describing.
  std::string StatusOf(const std::string& jobId) {
    Job* raw = Find(jobId);
    if (raw == nullptr) return Ok({StatusJson(PublishSnapshot{}, g_sandboxed, jobId)});
    std::lock_guard<std::mutex> l(raw->mutex);
    return Ok({StatusJson(raw->snap, g_sandboxed, jobId)});
  }

  std::string PublishStop(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishStopReq::kJobId, "");
    if (Job* raw = Find(jobId); raw != nullptr) {
      raw->job->Cancel();  // returns immediately; the worker stops at a packet boundary
    }
    return StatusOf(jobId);
  }

  std::string PublishStatus(const std::vector<std::string>& parts) {
    return StatusOf(Col(parts, xmedia_protocol::PublishStatusReq::kJobId, ""));
  }

  // `publish.pause <jobId>` / `publish.resume <jobId>` — cooperative per-job
  // pause. The kit token only flips a flag: the worker parks at the NEXT packet
  // boundary (a blocking read still finishes first), so the immediate reply may
  // predate the actual park — same contract as the cooperative stop. Both verbs
  // are idempotent: pausing a paused / finished / unknown job just returns the
  // snapshot. Cancel still wins while paused (the token wakes the worker).
  std::string PublishPause(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::PublishPauseReq::kJobId, "");
    if (Job* raw = Find(jobId); raw != nullptr) {
      raw->job->Pause();
      bool first = false;
      {
        std::lock_guard<std::mutex> l(raw->mutex);
        if (raw->snap.running && !raw->snap.done && !raw->snap.paused) {
          raw->snap.paused = true;
          raw->snap.paused_at_ms = NowMs();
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
      raw->job->Resume();
      bool first = false;
      {
        std::lock_guard<std::mutex> l(raw->mutex);
        if (raw->snap.running && !raw->snap.done && raw->snap.paused) {
          raw->snap.paused_total_ms += NowMs() - raw->snap.paused_at_ms;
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

  // `publish.list` — the whole pool in one snapshot. Done jobs stay in the map
  // until the next publish.start cleans them, so the monitor keeps its history.
  std::string PublishList() {
    std::lock_guard<std::mutex> lk(jobs_mutex_);
    std::string out = "[";
    bool first = true;
    for (const auto& [id, job] : jobs_) {
      std::lock_guard<std::mutex> jlk(job->mutex);
      if (!first) out += ',';
      out += StatusJson(job->snap, g_sandboxed, id);
      first = false;
    }
    out += ']';
    return Ok({out});
  }

  // Locate a job under the map lock; returns nullptr if absent (caller must not
  // hold jobs_mutex_ when calling this).
  Job* Find(const std::string& jobId) {
    std::lock_guard<std::mutex> lk(jobs_mutex_);
    auto it = jobs_.find(jobId);
    return it == jobs_.end() ? nullptr : it->second.get();
  }

  // ------------------------------------------------------------------
  // bake.* — spawn/supervise/cancel the one-shot xmedia-bake child.
  // ------------------------------------------------------------------

  std::string BakeStatusOf(const std::string& jobId) {
    BakeJob* job = FindBake(jobId);
    if (job == nullptr) return Ok({BakeStatusJson(BakeSnapshot{})});
    std::lock_guard<std::mutex> l(job->mutex);
    return Ok({BakeStatusJson(job->snap)});
  }

  std::string BakeStatus(const std::vector<std::string>& parts) {
    return BakeStatusOf(Col(parts, xmedia_protocol::BakeStatusReq::kJobId, ""));
  }

  std::string BakeCancel(const std::vector<std::string>& parts) {
    const std::string jobId = Col(parts, xmedia_protocol::BakeCancelReq::kJobId, "");
    if (BakeJob* job = FindBake(jobId); job != nullptr) {
      // SIGTERM first: the child's handler stops the frame loop, removes its
      // partial output and exits 3. The waiter escalates to SIGKILL (below)
      // when a stuck page swallows the signal.
      kill(job->pid, SIGTERM);
      {
        std::lock_guard<std::mutex> l(job->mutex);
        job->snap.cancelled = true;
      }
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
      std::lock_guard<std::mutex> lk(bakes_mutex_);
      if (bakes_.count(jobId)) return Err("BUSY", "bake job already exists: " + jobId);
    }

    // Resolve the bake binary: optionsJson override first, then a sibling of
    // this bridge (macOS: the assembled .app bundle's MacOS/<bin>). Absence is
    // a CODED rejection — the bridge never pretends the capability exists.
    std::string bake_bin = JsonStringField(options_json, "bakeBin");
    if (bake_bin.empty()) {
      const std::string dir = DirOf(g_argv0.empty() ? out_path : g_argv0);
      // macOS prefers the assembled bundle (CEF resolves its framework and
      // Helper.app relative to it); the flat binary covers Linux/Windows.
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
    // Existence check on the RAW path (a caller-supplied file:// URL is taken
    // on faith; converting it back would need URL decoding). ToCefUrl() below
    // realpaths plain paths into absolute file:// URLs.
    if (!IsNetworkUrl(html_path) && html_path.rfind("file://", 0) != 0 &&
        access(html_path.c_str(), R_OK) != 0) {
      return Err("NOT_FOUND", "html page not found: " + html_path);
    }

    // Build the child argv. Values are single argv elements (no shell), so an
    // inline JSON payload is safe here.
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
    if (JsonBoolField(options_json, "hfSeconds", false)) argv.push_back("--hf-seconds");
    if (!JsonBoolField(options_json, "audio", true)) {
      argv.push_back("--audio");
      argv.push_back("0");
    }

    // Register the job BEFORE forking so a fast-exiting child cannot race the
    // pool. The child removes its own partial output; the bridge only records.
    BakeJob* raw = nullptr;
    {
      std::lock_guard<std::mutex> lk(bakes_mutex_);
      auto job = std::make_unique<BakeJob>();
      job->snap.running = true;
      job->snap.html = html_path;
      job->snap.output = out_path;
      job->snap.stage = "spawn";
      job->snap.started_ms = NowMs();
      raw = job.get();
      bakes_.emplace(jobId, std::move(job));
    }

    int stderr_pipe[2];
    if (pipe(stderr_pipe) != 0) {
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed";
      raw->snap.finished_ms = NowMs();
      return Err("ENGINE", "pipe() failed for the bake child");
    }
    const pid_t pid = fork();
    if (pid < 0) {
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "fork() failed";
      raw->snap.finished_ms = NowMs();
      return Err("ENGINE", "fork() failed for the bake child");
    }
    if (pid == 0) {
      // Child: stderr goes to the pipe (stdout inherited — unused but harmless
      // as long as nothing prints; the child only logs to stderr).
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
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->pid = pid;
      raw->stderr_fd = stderr_pipe[0];
    }

    // Reader thread: PROGRESS lines update the snapshot + the events queue;
    // every other line is forwarded to THIS process's stderr, which the host
    // routes into the scoped logger. Owned by the job (the waiter joins it —
    // see BakeJob::reader).
    {
      std::lock_guard<std::mutex> l(raw->mutex);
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
              const int percent =
                  std::atoi(line.c_str() + tab + 1);
              std::lock_guard<std::mutex> l(raw->mutex);
              raw->snap.stage = stage;
              raw->snap.progress = std::max(0, std::min(100, percent));
              QueueEvent(std::string("{\"type\":\"BakeProgress\",\"jobId\":\"") +
                         JsonEscape(jobId) + "\",\"stage\":\"" + JsonEscape(stage) +
                         "\",\"progress\":" + std::to_string(raw->snap.progress) + "}");
            } else if (!line.empty()) {
              if (line.rfind("xmedia-bake:", 0) == 0) {
                // The child's own reason (encoder init failure, paint timeout,
                // CEF start failure …) — kept for the terminal status.
                std::lock_guard<std::mutex> l(raw->mutex);
                raw->last_diag = line;
              }
              std::fprintf(stderr, "[bake %s] %s\n", jobId.c_str(), line.c_str());
            }
          }
        }
        close(fd);
      });
    }

    // Waiter thread: reap the child, apply the terminal snapshot once, emit
    // the terminal event. Escalation: a cancel that the child ignores for 8 s
    // becomes SIGKILL (the child removes partials itself on SIGTERM; after a
    // SIGKILL the bridge removes the output it knows about).
    std::thread([raw, jobId]() {
      int status = 0;
      const auto started = std::chrono::steady_clock::now();
      const auto cancel_deadline = started + std::chrono::seconds(8);
      const auto hard_deadline = started + std::chrono::hours(6);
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
          std::lock_guard<std::mutex> l(raw->mutex);
          if (raw->snap.cancelled &&
              std::chrono::steady_clock::now() > cancel_deadline) {
            kill(raw->pid, SIGKILL);
          }
        }
        if (std::chrono::steady_clock::now() > hard_deadline) {
          kill(raw->pid, SIGKILL);
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
      // Drain the stderr tail BEFORE the terminal snapshot: waitpid can beat
      // the reader to the last lines, and the child's own diagnostic usually
      // sits in exactly that tail (measured: "no first frame in 30s" was lost
      // to this race once).
      if (raw->reader.joinable()) raw->reader.join();
      bool was_cancelled = false;
      std::string output;
      std::string diag;
      {
        std::lock_guard<std::mutex> l(raw->mutex);
        was_cancelled = raw->snap.cancelled;
        output = raw->snap.output;
        diag = raw->last_diag;
        raw->snap.running = false;
        raw->snap.done = true;
        raw->snap.ok = exit_code == 0;
        raw->snap.exit_code = exit_code;
        raw->snap.finished_ms = NowMs();
        if (exit_code == 0) {
          raw->snap.progress = 100;
          raw->snap.stage = "done";
        } else if (exit_code == 3 || was_cancelled) {
          raw->snap.cancelled = true;
          raw->snap.error = diag.empty() ? "cancelled"
                              : "cancelled: " + diag;
          raw->snap.stage = "cancelled";
        } else {
          raw->snap.error = "bake exited with code " + std::to_string(exit_code) +
                            (diag.empty() ? "" : ": " + diag);
          raw->snap.stage = "failed";
        }
      }
      if (was_cancelled && exit_code == 128 + SIGKILL) {
        // SIGKILLed children get no cleanup chance: remove the partial output
        // the bridge knows about so a cancelled bake never leaves a result.
        RemoveFileQuiet(output);
      }
      QueueEvent(std::string("{\"type\":\"BakeDone\",\"jobId\":\"") + JsonEscape(jobId) +
                 "\",\"ok\":" + (exit_code == 0 ? "true" : "false") +
                 ",\"cancelled\":" + (was_cancelled ? "true" : "false") +
                 ",\"exitCode\":" + std::to_string(exit_code) +
                 ",\"output\":\"" + JsonEscape(output) + "\"}");
    }).detach();

    {
      std::lock_guard<std::mutex> l(raw->mutex);
      std::fprintf(stderr, "[xmedia-bridge] bake %s %s -> %s (bin=%s)\n",
                   jobId.c_str(), raw->snap.html.c_str(), out_path.c_str(),
                   bake_bin.c_str());
      raw->snap.stage = "init";
      return Ok({BakeStatusJson(raw->snap)});
    }
  }

  BakeJob* FindBake(const std::string& jobId) {
    std::lock_guard<std::mutex> lk(bakes_mutex_);
    auto it = bakes_.find(jobId);
    return it == bakes_.end() ? nullptr : it->second.get();
  }

  // ------------------------------------------------------------------
  // compose.* — spawn/control/stop the live xmedia-composer child.
  // ------------------------------------------------------------------

  ComposeJob* FindCompose(const std::string& jobId) {
    std::lock_guard<std::mutex> lk(composes_mutex_);
    auto it = composes_.find(jobId);
    return it == composes_.end() ? nullptr : it->second.get();
  }

  std::string ComposeStatusOf(const std::string& jobId) {
    ComposeJob* job = FindCompose(jobId);
    if (job == nullptr) return Ok({ComposeStatusJson(ComposeSnapshot{}, g_sandboxed, jobId)});
    std::lock_guard<std::mutex> l(job->mutex);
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
        std::lock_guard<std::mutex> l(job->mutex);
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
      std::lock_guard<std::mutex> l(job->mutex);
      job->snap.visible = vis;
    } else if (command == "url") {
      const std::string next_url = JsonStringField(payload, "url");
      const std::string target = next_url.empty() ? payload : next_url;
      wire_line = "OVERLAY_URL\t" + ColumnSafe(target) + "\n";
      std::lock_guard<std::mutex> l(job->mutex);
      job->snap.overlay_url = target;
    } else {
      return Err("INVALID_PARAMS", "unknown compose.overlay command: " + command);
    }
    std::lock_guard<std::mutex> l(job->mutex);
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
      std::lock_guard<std::mutex> lk(composes_mutex_);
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
    const int gop = static_cast<int>(JsonNumberField(options_json, "gop", 25));
    const std::string codec = JsonStringField(options_json, "videoCodec");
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
    if (!codec.empty()) {
      argv.push_back("--codec");
      argv.push_back(codec);
    }
    if (!data_json.empty()) {
      argv.push_back("--data");
      argv.push_back(data_json);
    }
    if (!visible) {
      argv.push_back("--visible");
      argv.push_back("0");
    }

    ComposeJob* raw = nullptr;
    {
      std::lock_guard<std::mutex> lk(composes_mutex_);
      for (auto it = composes_.begin(); it != composes_.end();) {
        std::lock_guard<std::mutex> jlk(it->second->mutex);
        if (it->second->snap.done) it = composes_.erase(it);
        else ++it;
      }
      auto job = std::make_unique<ComposeJob>();
      job->snap.running = true;
      job->snap.visible = visible;
      job->snap.input = input;
      job->snap.overlay_url = overlay_url;
      job->snap.output = output;
      job->snap.format = format;
      job->snap.stage = "spawn";
      job->snap.started_ms = NowMs();
      raw = job.get();
      composes_.emplace(jobId, std::move(job));
    }

    int stdin_pipe[2];
    int stderr_pipe[2];
    if (pipe(stdin_pipe) != 0) {
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed for composer stdin";
      raw->snap.finished_ms = NowMs();
      return Err("ENGINE", raw->snap.error);
    }
    if (pipe(stderr_pipe) != 0) {
      close(stdin_pipe[0]);
      close(stdin_pipe[1]);
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "pipe() failed for composer stderr";
      raw->snap.finished_ms = NowMs();
      return Err("ENGINE", raw->snap.error);
    }

    const pid_t pid = fork();
    if (pid < 0) {
      close(stdin_pipe[0]);
      close(stdin_pipe[1]);
      close(stderr_pipe[0]);
      close(stderr_pipe[1]);
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->snap.running = false;
      raw->snap.done = true;
      raw->snap.error = "fork() failed for composer child";
      raw->snap.finished_ms = NowMs();
      return Err("ENGINE", raw->snap.error);
    }
    if (pid == 0) {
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
      std::lock_guard<std::mutex> l(raw->mutex);
      raw->pid = pid;
      raw->stdin_fd = stdin_pipe[1];
      raw->stderr_fd = stderr_pipe[0];
    }

    {
      std::lock_guard<std::mutex> l(raw->mutex);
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
              std::lock_guard<std::mutex> l(raw->mutex);
              raw->snap.stage = stage;
              raw->snap.frames = std::max<int64_t>(0, frames);
              QueueEvent(std::string("{\"type\":\"ComposeStatus\",\"jobId\":\"") +
                         JsonEscape(jobId) + "\",\"stage\":\"" + JsonEscape(stage) +
                         "\",\"frames\":" + std::to_string(raw->snap.frames) + "}");
            } else if (!line.empty()) {
              if (line.rfind("xmedia-composer:", 0) == 0) {
                std::lock_guard<std::mutex> l(raw->mutex);
                raw->last_diag = line;
              }
              std::fprintf(stderr, "[compose %s] %s\n", jobId.c_str(), line.c_str());
            }
          }
        }
        close(fd);
      });
    }

    std::thread([raw, jobId]() {
      int status = 0;
      int exit_code = -1;
      auto cancel_at = std::chrono::steady_clock::time_point{};
      for (;;) {
        const pid_t r = waitpid(raw->pid, &status, WNOHANG);
        if (r == raw->pid) {
          exit_code = WIFEXITED(status) ? WEXITSTATUS(status)
                                        : (WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1);
          break;
        }
        if (r < 0) break;
        {
          std::lock_guard<std::mutex> l(raw->mutex);
          if (raw->snap.cancelled) {
            if (cancel_at == std::chrono::steady_clock::time_point{}) {
              cancel_at = std::chrono::steady_clock::now();
            } else if (std::chrono::steady_clock::now() - cancel_at > std::chrono::seconds(5)) {
              kill(raw->pid, SIGKILL);
            }
          }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
      if (raw->reader.joinable()) raw->reader.join();
      bool was_cancelled = false;
      std::string diag;
      {
        std::lock_guard<std::mutex> l(raw->mutex);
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
        raw->snap.finished_ms = NowMs();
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
    }).detach();

    {
      std::lock_guard<std::mutex> l(raw->mutex);
      std::fprintf(stderr, "[xmedia-bridge] compose %s %s + %s -> %s (bin=%s)\n",
                   jobId.c_str(), input.c_str(), overlay_url.c_str(), output.c_str(),
                   composer_bin.c_str());
      raw->snap.stage = "init";
      return Ok({ComposeStatusJson(raw->snap, g_sandboxed, jobId)});
    }
  }

  static void RemoveFileQuiet(const std::string& path) {
    if (!path.empty()) std::remove(path.c_str());
  }

  std::mutex jobs_mutex_;
  std::map<std::string, std::unique_ptr<Job>> jobs_;
  std::mutex bakes_mutex_;
  std::map<std::string, std::unique_ptr<BakeJob>> bakes_;
  std::mutex composes_mutex_;
  std::map<std::string, std::unique_ptr<ComposeJob>> composes_;
};

}  // namespace

int main(int argc, char** argv) {
  if (argc > 0) g_argv0 = argv[0];

  // A live RTMP publish writes into a TCP socket. When MediaMTX kicks that
  // publisher (or the peer otherwise drops the connection with RST), the next
  // send()/write() from librtmp raises SIGPIPE. The default action TERMINATES
  // the WHOLE process — one kicked stream would take down every other
  // concurrent publish and force an engine restart. Ignore it process-wide so
  // the write returns EPIPE instead: the single job then fails gracefully via
  // its normal error path while the bridge and all sibling jobs stay alive.
  // (Bake children reset SIGPIPE to default after fork via execv below only for
  // SIGTERM/SIGINT; SIGPIPE stays ignored there too, which is correct.)
  signal(SIGPIPE, SIG_IGN);

  bool sandbox = false;
  for (int i = 1; i < argc; ++i) {
    if (std::string_view(argv[i]) == "--sandbox") sandbox = true;
  }
  g_sandboxed = xmedia_sandbox::ApplySandbox(sandbox);

  Bridge bridge;
  std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty()) continue;
    const std::vector<std::string> parts = SplitTabs(line);
    std::cout << bridge.Dispatch(parts) << '\n' << std::flush;
    if (parts[0] == xmedia_protocol::kQuit.data()) break;
  }
  bridge.TerminateBakes();
  bridge.TerminateComposes();
  return 0;
}

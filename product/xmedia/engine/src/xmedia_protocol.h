// GENERATED from protocol/contract.json — do not edit by hand.
// Re-run: node scripts/gen-protocol.mjs <contract.json> <out.h>
#pragma once
#include <string_view>

namespace xmedia_protocol {

inline constexpr int kProtocolVersion = 1;

// How a verb's reply is framed on the wire.
enum class Framing { kVerb, kOk };

// Verb string literals (single source of truth).
inline constexpr std::string_view kHello = "hello";
inline constexpr std::string_view kPing = "ping";
inline constexpr std::string_view kEvents = "events";
inline constexpr std::string_view kQuit = "quit";
inline constexpr std::string_view kPublishStart = "publish.start";
inline constexpr std::string_view kPublishStop = "publish.stop";
inline constexpr std::string_view kPublishStatus = "publish.status";
inline constexpr std::string_view kPublishPause = "publish.pause";
inline constexpr std::string_view kPublishResume = "publish.resume";
inline constexpr std::string_view kPublishList = "publish.list";
inline constexpr std::string_view kBakeStart = "bake.start";
inline constexpr std::string_view kBakeStatus = "bake.status";
inline constexpr std::string_view kBakeCancel = "bake.cancel";
inline constexpr std::string_view kComposeStart = "compose.start";
inline constexpr std::string_view kComposeOverlay = "compose.overlay";
inline constexpr std::string_view kComposeStatus = "compose.status";
inline constexpr std::string_view kComposeStop = "compose.stop";
inline constexpr std::string_view kClipExport = "clip.export";
inline constexpr std::string_view kClipStatus = "clip.status";
inline constexpr std::string_view kClipCancel = "clip.cancel";

// Framing per verb (kVerb: reply starts with the verb token, e.g. "hello\t1\t..";
// kOk: reply starts with "ok\t", e.g. "ok\t{...}").
inline constexpr Framing kFraming_Hello = Framing::kVerb;
inline constexpr Framing kFraming_Ping = Framing::kVerb;
inline constexpr Framing kFraming_Events = Framing::kOk;
inline constexpr Framing kFraming_Quit = Framing::kOk;
inline constexpr Framing kFraming_PublishStart = Framing::kOk;
inline constexpr Framing kFraming_PublishStop = Framing::kOk;
inline constexpr Framing kFraming_PublishStatus = Framing::kOk;
inline constexpr Framing kFraming_PublishPause = Framing::kOk;
inline constexpr Framing kFraming_PublishResume = Framing::kOk;
inline constexpr Framing kFraming_PublishList = Framing::kOk;
inline constexpr Framing kFraming_BakeStart = Framing::kOk;
inline constexpr Framing kFraming_BakeStatus = Framing::kOk;
inline constexpr Framing kFraming_BakeCancel = Framing::kOk;
inline constexpr Framing kFraming_ComposeStart = Framing::kOk;
inline constexpr Framing kFraming_ComposeOverlay = Framing::kOk;
inline constexpr Framing kFraming_ComposeStatus = Framing::kOk;
inline constexpr Framing kFraming_ComposeStop = Framing::kOk;
inline constexpr Framing kFraming_ClipExport = Framing::kOk;
inline constexpr Framing kFraming_ClipStatus = Framing::kOk;
inline constexpr Framing kFraming_ClipCancel = Framing::kOk;

// Request / response column indices, per verb. Indices are 0-based over the
// PAYLOAD columns only: a wire line is "<verb>\t<col0>\t<col1>…" (request) or
// "ok\t<col0>\t…" (response), so col0 sits at parts[1], NOT parts[0].
// A reader that indexes split parts with these values directly is off by one.
enum class HelloReq : int {

};

enum class HelloRes : int {
  kProtocol = 0,
  kEngine = 1,
  kSandboxed = 2,
};

enum class PingReq : int {

};

enum class PingRes : int {
  kVerdict = 0,
};

enum class EventsReq : int {

};

enum class EventsRes : int {
  kEventsJson = 0,
};

enum class QuitReq : int {

};

enum class QuitRes : int {

};

enum class PublishStartReq : int {
  kJobId = 0,
  kInput = 1,
  kOutput = 2,
  kFormat = 3,
  kVcodec = 4,
  kAcodec = 5,
  kRealtime = 6,
  kOptionsJson = 7,
};

enum class PublishStartRes : int {
  kStatusJson = 0,
};

enum class PublishStopReq : int {
  kJobId = 0,
};

enum class PublishStopRes : int {
  kStatusJson = 0,
};

enum class PublishStatusReq : int {
  kJobId = 0,
};

enum class PublishStatusRes : int {
  kStatusJson = 0,
};

enum class PublishPauseReq : int {
  kJobId = 0,
};

enum class PublishPauseRes : int {
  kStatusJson = 0,
};

enum class PublishResumeReq : int {
  kJobId = 0,
};

enum class PublishResumeRes : int {
  kStatusJson = 0,
};

enum class PublishListReq : int {

};

enum class PublishListRes : int {
  kJobsJson = 0,
};

enum class BakeStartReq : int {
  kJobId = 0,
  kHtmlPath = 1,
  kOutPath = 2,
  kOptionsJson = 3,
};

enum class BakeStartRes : int {
  kStatusJson = 0,
};

enum class BakeStatusReq : int {
  kJobId = 0,
};

enum class BakeStatusRes : int {
  kStatusJson = 0,
};

enum class BakeCancelReq : int {
  kJobId = 0,
};

enum class BakeCancelRes : int {
  kStatusJson = 0,
};

enum class ComposeStartReq : int {
  kJobId = 0,
  kInput = 1,
  kOverlayUrl = 2,
  kOutput = 3,
  kFormat = 4,
  kOptionsJson = 5,
};

enum class ComposeStartRes : int {
  kStatusJson = 0,
};

enum class ComposeOverlayReq : int {
  kJobId = 0,
  kCommand = 1,
  kPayloadJson = 2,
};

enum class ComposeOverlayRes : int {
  kStatusJson = 0,
};

enum class ComposeStatusReq : int {
  kJobId = 0,
};

enum class ComposeStatusRes : int {
  kStatusJson = 0,
};

enum class ComposeStopReq : int {
  kJobId = 0,
};

enum class ComposeStopRes : int {
  kStatusJson = 0,
};

enum class ClipExportReq : int {
  kJobId = 0,
  kInputsJson = 1,
  kOutput = 2,
  kPreset = 3,
  kOptionsJson = 4,
};

enum class ClipExportRes : int {
  kStatusJson = 0,
};

enum class ClipStatusReq : int {
  kJobId = 0,
};

enum class ClipStatusRes : int {
  kStatusJson = 0,
};

enum class ClipCancelReq : int {
  kJobId = 0,
};

enum class ClipCancelRes : int {
  kStatusJson = 0,
};

}  // namespace xmedia_protocol

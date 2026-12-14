// @xmedia/host-engine — the PRODUCT capability that owns the xmedia-kit
// native process. Everything the base needs is registered HERE, in the
// capability's own package: control-plane methods, agent tools, health, events,
// metrics and the capability manifest. @mediabase/server and @mediabase/ui-web
// name no media concept and were not edited.
//
// Boundary (the base's one layering rule):
//   * control plane (WS /rpc): COMMANDS only — publish.start/stop/status,
//     viewer URLs, the handshake, engine supervision and observability.
//   * media bytes: NEVER through the host. xmedia-kit's TranscodeJob muxes
//     straight to a live RTMP endpoint; MediaMTX serves WHEP/HLS and the
//     browser renders with a native <video>. There is NO data-plane route,
//     no scratch byte exchange, no JPEG snapshot and no Player pipeline.
//
// Wire verbs (publish.*, bake.*) and their column layouts are owned by the
// SINGLE-SOURCE contract at protocol/contract.json, consumed here via ./protocol
// and by the C++ bridge via the generated engine/src/xmedia_protocol.h. Adding
// product verbs does NOT change the protocol version — only a change to
// hello/ok/err semantics would (see @mediabase/engine-client).
//
// bake.* is the ONE data-plane exception this product makes: the offline bake
// produces a finished MP4 FILE, and `xmedia.bake.<jobId>` serves it back as a
// pull route (200 + Range 206). Publishing still never touches the host —
// RTMP goes straight from xmedia-kit to MediaMTX.

import { randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
const execFileAsync = (cmd: string, args: string[], opts?: Record<string, unknown>) => new Promise<string>((resolve, reject) => {
  execFile(cmd, args, opts as any, (err, stdout) => err ? reject(err) : resolve(String(stdout)))
})
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  assertProtocol,
  EngineClient,
  type EngineExitInfo,
} from '@mediabase/engine-client'
import { RpcCode, RpcError } from '@mediabase/rpc'
import { parse, z, type Schema } from '@mediabase/schema'
import type {} from '@mediabase/api'
import type {} from '@mediabase/log'
import type {} from '@mediabase/tools'
import { VERB } from './protocol'
import { Metrics, type MetricsSnapshot } from './metrics'
import {
  probeHwAccel,
  selectOptimalVideoCodec,
  type HwAccelCapabilities,
} from './hwaccel'
import {
  DEFAULT_ESPORTS_OVERLAY_DATA,
  OVERLAY_TEMPLATES,
  mergeEsportsOverlayData,
  renderOgrafHostHtml,
  type EsportsOverlayData,
} from './overlay-templates'

export {
  detectHwAccelFromProbe,
  parseFfmpegEncoders,
  probeHwAccel,
  resetHwAccelCache,
  selectOptimalVideoCodec,
  type HwAccelCapabilities,
  type HwAccelProbeInput,
  type HwAccelVendor,
} from './hwaccel'
export {
  createXmediaMediaProbe,
  type XmediaMediaProbeOptions,
  type XmediaOpsProbe,
  type XmediaOpsProbeReading,
} from './ops-probe'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** xmedia-kit engine facade (the supervised native process). */
    xmedia: XmediaService
  }
}

export type XmediaJson = Record<string, unknown>
export interface XmediaEvent {
  type: string
  [key: string]: unknown
}
export interface XmediaEngineState {
  running: boolean
  pid: number | null
  restarts: number
  binary: string
  protocol: number | null
  engine: string | null
  /** Whether the engine process engaged its sandbox (--sandbox). */
  sandboxed: boolean
  /** mtime of the engine binary on disk (null when unreadable). */
  binaryMtimeMs: number | null
  /** When the CURRENT child process was spawned (not the host process). */
  engineStartedAtMs: number
  /**
   * The binary was rebuilt AFTER the running child started. Publishing through
   * it would exercise stale code (e.g. a fixed muxer that is not loaded yet).
   */
  binaryStale: boolean
  /** Host OS platform (darwin / linux / win32). */
  platform: NodeJS.Platform
  /** Host CPU architecture (arm64 / x64). */
  arch: string
  /** Detected hardware video acceleration capabilities (NVENC / QSV / VAAPI / VideoToolbox). */
  hwaccel: HwAccelCapabilities
}

/** Snapshot of one async TranscodeJob maintained by the C++ bridge. */
export interface XmediaPublishStatus {
  running: boolean
  done: boolean
  ok: boolean
  /** Cooperative pause: the worker parks at the next packet boundary. */
  paused: boolean
  progress: number
  input: string
  output: string
  format: string
  error: string
  elapsedMs: number
  sandboxed: boolean
  /** Echoed by the bridge on every reply; publish.list rows carry it per row. */
  jobId?: string | undefined
}

/** One row of `xmedia.publish.jobs` — the whole task pool in one snapshot. */
export type XmediaJobRow = XmediaPublishStatus & { jobId: string }

/** Where the operator publishes to and where a browser plays from. */
export interface XmediaViewers {
  path: string
  publish: string
  whep: string
  hls: string
  srtPublish?: string | undefined
  srtRead?: string | undefined
}

// `| undefined` is deliberate: the project enables exactOptionalPropertyTypes,
// and the RPC/tool params are decoded as `T | undefined` rather than "absent".
export interface XmediaPublishOptions {
  jobId?: string | undefined
  path?: string | undefined
  output?: string | undefined
  format?: string | undefined
  videoCodec?: string | undefined
  audioCodec?: string | undefined
  videoBitrate?: number | undefined
  realtime?: boolean | undefined
  /** Native continuous packet-FIFO program delay in seconds (>0 uses ProgramDelayRunner). */
  delaySec?: number | undefined
  // Cloud-vendor features (passed via optionsJson wire column)
  filterComplex?: string | undefined
  /** Additional input URLs for native multi-input filter_complex compositing ([1:v], [2:v]...). */
  extraInputs?: string[] | undefined
  /** Force native multi-input filter_complex composite runner (even with 1 input). */
  multiInput?: boolean | undefined
  /** Use native ReplayPlayoutRunner for finite VOD playlist playout (setpts/xfade/concat). */
  replayPlayout?: boolean | undefined
  /** Use native AudioExtractRunner for 16 kHz mono WAV extraction or Unix-socket s16le PCM streaming. */
  audioExtract?: boolean | undefined
  audioSampleRate?: number | undefined
  audioChannels?: number | undefined
  pcmStream?: boolean | undefined
  width?: number | undefined
  height?: number | undefined
  fps?: number | undefined
  gop?: number | undefined
  profile?: string | undefined
  ffmpegPreset?: string | undefined
  ffmpegTune?: string | undefined
  /** Local path or http(s) URL of a watermark image for multi-input filter graphs. */
  watermarkImage?: string | undefined
  authToken?: string | undefined
  authExpire?: number | undefined
  refererWhitelist?: string | undefined
  ipWhitelist?: string | undefined
  ipBlacklist?: string | undefined
  record?: boolean | undefined
  recordFormat?: string | undefined
  recordSegmentDuration?: number | undefined
  recordMaxDuration?: number | undefined
  backupOut?: string | undefined
  /** Auto-spawn a lightweight 360p H.264 companion stream at `<path>_proxy` for multiview walls. */
  autoProxy?: boolean | undefined
  /** Explicit companion proxy output URL (overrides derived `<output>_proxy`). */
  proxyOut?: string | undefined
  maxRetries?: number | undefined
  retryInterval?: number | undefined
  alertWebhook?: string | undefined
  // ABR (internal)
  _abrPresets?: Array<{ id: string; videoCodec: string; audioCodec: string; videoBitrate: number; audioBitrate: number; width: number; height: number; fps: number; gop: number; profile: string }> | undefined
  _abrBasePath?: string | undefined
}

/** Auth config attached to a MediaMTX path. */
export interface XmediaAuthConfig {
  token?: string | undefined
  tokenExpire?: number | undefined
  refererWhitelist?: string | undefined
  ipWhitelist?: string | undefined
  ipBlacklist?: string | undefined
}

/** Retry/alert config for a publish job. */
export interface XmediaRetryConfig {
  maxRetries?: number | undefined
  retryInterval?: number | undefined
  alertWebhook?: string | undefined
}

/** Recording config for a publish job (MediaMTX handles actual recording). */
export interface XmediaRecordConfig {
  enabled?: boolean | undefined
  format?: string | undefined
  segmentDuration?: number | undefined
  maxDuration?: number | undefined
}

export interface XmediaPublishResult extends XmediaPublishStatus {
  /** Correlation id for this task (task-pool key). Opaque to the engine. */
  jobId: string
  viewers: XmediaViewers
  /** Encoder actually requested for this job (diagnostics: a `copy` live job
   *  keeps the source's long GOP and WebRTC viewers will stay black). */
  videoCodec?: string | undefined
}

/** Snapshot of one offline bake job (HTML → MP4) maintained by the bridge. */
export interface XmediaBakeStatus {
  kind: 'bake'
  running: boolean
  done: boolean
  ok: boolean
  cancelled: boolean
  progress: number
  stage: string
  html: string
  output: string
  error: string
  exitCode: number
  elapsedMs: number
}

export interface XmediaBakeOptions {
  jobId?: string | undefined
  seconds?: number | undefined
  fps?: number | undefined
  width?: number | undefined
  height?: number | undefined
  codec?: string | undefined
  clock?: 'virtual_time' | 'seek' | 'live' | undefined
  chunks?: number | undefined
  /** Page data injected through the window.update contract (stringified onto
   *  the wire; the bridge passes it to the bake child verbatim). */
  data?: Record<string, unknown> | undefined
  /** Seconds unit contract: data-start/duration/end are in SECONDS. */
  secondsUnit?: boolean | undefined
  /** Mix the page's audio/media elements into an AAC track (default on). */
  audio?: boolean | undefined
}

export interface XmediaBakeResult extends XmediaBakeStatus {
  jobId: string
  /** Pull route for the finished MP4 ('' until the file exists on disk). */
  url: string
}

/** Snapshot of one live dual-layer compose job (video + transparent CEF overlay). */
export interface XmediaComposeStatus {
  kind: 'compose'
  running: boolean
  done: boolean
  ok: boolean
  cancelled: boolean
  stage: string
  input: string
  overlayUrl: string
  output: string
  format: string
  overlayVisible: boolean
  framesEncoded: number
  error: string
  exitCode: number
  elapsedMs: number
  jobId?: string | undefined
}

export interface XmediaComposeOptions {
  jobId?: string | undefined
  path?: string | undefined
  output?: string | undefined
  format?: string | undefined
  width?: number | undefined
  height?: number | undefined
  fps?: number | undefined
  gop?: number | undefined
  codec?: string | undefined
  bitrateKbps?: number | undefined
  overlayVisible?: boolean | undefined
  data?: Record<string, unknown> | undefined
  record?: boolean | undefined
  recordFormat?: string | undefined
  recordSegmentDuration?: number | undefined
  recordMaxDuration?: number | undefined
  backupOut?: string | undefined
}

export type XmediaComposeOverlayCommand = 'data' | 'action' | 'visible' | 'url'

export interface XmediaComposeResult extends XmediaComposeStatus {
  jobId: string
  viewers: XmediaViewers
}

export type XmediaClipPreset = 'lossless' | 'archive_1080p' | 'archive_4k' | 'social_9x16'

export interface XmediaClipSegment {
  url?: string | undefined
  path?: string | undefined
  startIso?: string | undefined
  durationSec?: number | undefined
}

export interface XmediaClipExportOptions {
  jobId?: string | undefined
  inputs?: string[] | undefined
  clips?: XmediaClipSegment[] | undefined
  output?: string | undefined
  preset?: XmediaClipPreset | undefined
  startSec?: number | undefined
  durationSec?: number | undefined
}

export interface XmediaClipStatus {
  kind: 'clip'
  running: boolean
  done: boolean
  ok: boolean
  cancelled: boolean
  progress: number
  stage: string
  preset: string
  output: string
  inputCount: number
  error: string
  elapsedMs: number
  jobId?: string | undefined
}

export interface XmediaClipResult extends XmediaClipStatus {
  jobId: string
  url: string
}

export interface XmediaDelayStartOptions {
  delayId?: string | undefined
  sourcePath: string
  targetPath?: string | undefined
  delaySec?: number | undefined
  chunkSec?: number | undefined
}

export interface XmediaDelayStatus {
  delayId: string
  sourcePath: string
  targetPath: string
  delaySec: number
  chunkSec: number
  state: 'buffering' | 'live' | 'stopped' | 'error'
  bufferProgress?: number | undefined
  startedAt: string
  readyAt: string
  currentJobId?: string | undefined
  chunksPublished: number
  lastWindowStart?: string | undefined
  error?: string | undefined
  viewers: XmediaViewers
}

export interface XmediaService {
  hello(): Promise<{ protocol: number; engine: string }>
  drainEvents(): Promise<XmediaEvent[]>
  publishStart(input: string, options?: XmediaPublishOptions): Promise<XmediaPublishResult>
  publishStop(options?: { jobId?: string | undefined }): Promise<XmediaPublishResult>
  publishStatus(options?: { jobId?: string | undefined }): Promise<XmediaPublishResult>
  publishPause(options?: { jobId?: string | undefined }): Promise<XmediaPublishResult>
  publishResume(options?: { jobId?: string | undefined }): Promise<XmediaPublishResult>
  publishJobs(): Promise<XmediaJobRow[]>
  bakeStart(htmlPath: string, output: string, options?: XmediaBakeOptions): Promise<XmediaBakeResult>
  bakeStatus(options?: { jobId?: string | undefined }): Promise<XmediaBakeResult>
  bakeCancel(options?: { jobId?: string | undefined }): Promise<XmediaBakeResult>
  composeStart(input: string, overlayUrl: string, options?: XmediaComposeOptions): Promise<XmediaComposeResult>
  composeOverlay(command: XmediaComposeOverlayCommand, payload?: Record<string, unknown>, options?: { jobId?: string | undefined }): Promise<XmediaComposeResult>
  composeStatus(options?: { jobId?: string | undefined }): Promise<XmediaComposeResult>
  composeStop(options?: { jobId?: string | undefined }): Promise<XmediaComposeResult>
  composeJobs(): Promise<XmediaComposeResult[]>
  clipExport(options: XmediaClipExportOptions): Promise<XmediaClipResult>
  clipStatus(options?: { jobId?: string | undefined }): Promise<XmediaClipResult>
  clipCancel(options?: { jobId?: string | undefined }): Promise<XmediaClipResult>
  delayStart(options: XmediaDelayStartOptions): Promise<XmediaDelayStatus>
  delayStop(options: { delayId: string }): Promise<XmediaDelayStatus>
  delayList(): XmediaDelayStatus[]
  viewers(path?: string): XmediaViewers
  engineState(): XmediaEngineState
  metrics(): MetricsSnapshot & { bake: MetricsSnapshot; compose: MetricsSnapshot }
}

/** Plugin name (stable identity). */
export const name = 'xmedia'

/** Services required before apply() runs. */
export const inject = ['api', 'capabilities', 'tools', 'log'] as const

export interface XmediaEngineConfig {
  /** Executable (or interpreter) that speaks the engine line protocol. */
  binary: string
  /** argv passed to spawn: e.g. [script.mjs] for a Node-based test engine. */
  args: string[]
  /** Per-command timeout; codec init on publish.start can take a moment. */
  callTimeoutMs: number
  autoRestart: boolean
  maxRestarts: number
  restartDelayMs: number
  /** Engage the engine's process sandbox (resource caps + privilege drop,
   *  seccomp on Linux / Seatbelt on macOS). Off by default. */
  sandbox: boolean
  /** MediaMTX RTMP ingest base, e.g. rtmp://127.0.0.1:1935/live. */
  publishBase: string
  /** MediaMTX WHEP (WebRTC egress) base for browsers. */
  whepBase: string
  /** MediaMTX HLS base, used only where native HLS is available. */
  hlsBase: string
  /** MediaMTX HTTP API base (/v3/...), used for path-level live metrics. */
  mtxApiBase: string
  /** Default stream path published by `publish.start`. */
  publishPath: string
  /** Encoder used for LIVE (network) outputs; empty = libx264 on all platforms. */
  liveVideoCodec: string
  /** xmedia-bake executable for the offline HTML→MP4 pipeline. Empty lets the
   *  bridge probe a sibling of its own binary (macOS: the assembled .app). A
   *  missing binary surfaces as a coded bake.start failure — never a lie. */
  bakeBinary: string
  /** Serve finished bake outputs through the `xmedia.bake.<jobId>` pull route. */
  bakeRoute: boolean
  /** xmedia-composer executable for live video + transparent CEF overlay. */
  composerBinary: string
}

/** The endpoint/process config a composition row owns. */
export const Config: Schema<XmediaEngineConfig, XmediaEngineConfig> = z.object({
  binary: z.string().default('xmedia-bridge').description('xmedia-bridge executable'),
  args: z.array(z.string()).default([]).description('extra argv for the child process'),
  callTimeoutMs: z.natural().default(30_000).description('per-command timeout (ms)'),
  autoRestart: z.boolean().default(true).description('restart the child after a crash'),
  maxRestarts: z.natural().default(3).description('restart attempt cap'),
  restartDelayMs: z.natural().default(500).description('delay before restarting (ms)'),
  sandbox: z.boolean().default(false).description('engage the engine process sandbox'),
  // NOTE: no /live suffix by default. MediaMTX derives the path from the WHOLE
  // RTMP URL after host:port, so `rtmp://h:1935/live/key` is path `live/key`
  // while WHEP/HLS are looked up at `/live/key/...`. Keeping the base at the
  // host root makes publish/whep/hls resolve to the SAME path (see
  // viewerUrls()). A custom base WITH a prefix is still supported: its path
  // segment is carried over to the viewer URLs automatically.
  publishBase: z.string().default('rtmp://127.0.0.1:1935')
    .description('MediaMTX RTMP ingest base'),
  whepBase: z.string().default('http://127.0.0.1:8889')
    .description('MediaMTX WHEP base (browser WebRTC egress)'),
  hlsBase: z.string().default('http://127.0.0.1:8888')
    .description('MediaMTX HLS base (native-HLS fallback)'),
  mtxApiBase: z.string().default('http://127.0.0.1:9997')
    .description('MediaMTX HTTP API base (/v3) for path-level live metrics'),
  publishPath: z.string().default('xmedia').description('default stream path/name'),
  // A live WebRTC viewer can only start decoding at an IDR. Stream-copying a
  // source with a long GOP (e.g. one I-frame per several seconds, all the rest
  // B/P frames) leaves MediaMTX waiting for a keyframe that may never arrive
  // before the file ends: Chrome reports packets received but framesDecoded=0,
  // i.e. a permanently black <video>. Re-encoding produces a regular IDR
  // cadence. Measured with a 1080p High-profile source: copy -> 0 frames,
  // h264_videotoolbox -> 200 frames / 18 keyframes in ~7 s.
  liveVideoCodec: z.string().default('')
    .description('video encoder for live RTMP outputs; empty = platform default'),
  bakeBinary: z.string().default('')
    .description('xmedia-bake 可执行文件;空 = 由引擎探测自身同级目录(macOS 为 .app bundle 内)'),
  bakeRoute: z.boolean().default(true)
    .description('烘焙成片经 /api/xmedia.bake.<jobId> 拉取路由对外提供(200+Range)'),
  composerBinary: z.string().default('')
    .description('xmedia-composer 可执行文件;空 = 由引擎探测自身同级目录(macOS 为 .app bundle 内)'),
})

/** Control-plane methods this capability registers (kept in one place for the manifest). */
export const API_NAMES = [
  'xmedia.hello',
  'xmedia.events',
  'xmedia.engine.state',
  'xmedia.publish.start',
  'xmedia.publish.stop',
  'xmedia.publish.status',
  'xmedia.publish.pause',
  'xmedia.publish.resume',
  'xmedia.publish.jobs',
  'xmedia.publish.viewers',
  'xmedia.media.stats',
  'xmedia.bake.start',
  'xmedia.bake.status',
  'xmedia.bake.cancel',
  'xmedia.compose.start',
  'xmedia.compose.overlay',
  'xmedia.compose.status',
  'xmedia.compose.stop',
  'xmedia.compose.jobs',
  'xmedia.clip.export',
  'xmedia.clip.status',
  'xmedia.clip.cancel',
  'xmedia.delay.start',
  'xmedia.delay.stop',
  'xmedia.delay.list',
  'xmedia.metrics',
] as const

/** Additional params for publish.start (cloud-vendor features: watermark, ABR, auth, recording, retry, custom encoding). */
export interface XmediaPublishStartOptions extends XmediaPublishOptions {
  // Watermark / filter_complex
  filterComplex?: string | undefined
  // Custom encoding (width/height/fps/gop/profile/preset/tune)
  width?: number | undefined
  height?: number | undefined
  fps?: number | undefined
  gop?: number | undefined
  profile?: string | undefined
  ffmpegPreset?: string | undefined
  ffmpegTune?: string | undefined
  // Watermark image (local path or http(s) URL) bound to filter input 1
  watermarkImage?: string | undefined
  // Auth / anti-hotlinking
  authToken?: string | undefined
  authExpire?: number | undefined
  refererWhitelist?: string | undefined
  ipWhitelist?: string | undefined
  ipBlacklist?: string | undefined
  // Recording
  record?: boolean | undefined
  recordFormat?: string | undefined
  recordSegmentDuration?: number | undefined
  recordMaxDuration?: number | undefined
  // Retry / alert
  maxRetries?: number | undefined
  retryInterval?: number | undefined
  alertWebhook?: string | undefined
  // ABR (internal: passed by UI when launching multi-bitrate)
  _abrPresets?: Array<{ id: string; videoCodec: string; audioCodec: string; videoBitrate: number; audioBitrate: number; width: number; height: number; fps: number; gop: number; profile: string }> | undefined
  _abrBasePath?: string | undefined
}

/** Tools exposed to the agent / MCP bridge (same verbs, one declaration). */
export const TOOL_NAMES = [
  'xmedia.publish.start',
  'xmedia.publish.stop',
  'xmedia.publish.status',
  'xmedia.publish.pause',
  'xmedia.publish.resume',
  'xmedia.publish.jobs',
  'xmedia.publish.viewers',
  'xmedia.bake.start',
  'xmedia.bake.status',
  'xmedia.bake.cancel',
  'xmedia.compose.start',
  'xmedia.compose.overlay',
  'xmedia.compose.status',
  'xmedia.compose.stop',
  'xmedia.clip.export',
  'xmedia.clip.status',
  'xmedia.clip.cancel',
  'xmedia.delay.start',
  'xmedia.delay.stop',
  'xmedia.delay.list',
] as const

/**
 * Param schemas declared ONCE and shared by the control-plane API and the
 * agent/tool surface, so the two descriptions and shapes can never drift.
 */
const PublishStartParamsS = z.object({
  input: z.string().required().description('输入源:文件路径、URL 或 FFmpeg 设备 URI'),
  jobId: z.string().description('任务 ID(任务池键);省略则由宿主生成'),
  path: z.string().description('MediaMTX 流路径(默认 publishPath)'),
  output: z.string().description('覆盖输出(默认 publishBase/<path>;也可给本地文件路径做离线转码)'),
  format: z.string().description('容器格式;网络 URL 必填(rtmp 用 flv)'),
  videoCodec: z.string().description('视频编码器名;实时网络输出默认重编码(macOS h264_videotoolbox / 其他 libx264)以产生规律关键帧,离线文件默认 copy。显式传 copy 可关闭,但长 GOP 片源的 WHEP 会黑屏'),
  audioCodec: z.string().description('音频编码器名或 copy;实时网络输出默认丢弃(WHEP 不支持 AAC),离线文件默认 copy'),
  videoBitrate: z.natural().max(50000).description('视频目标码率 (Kbps, 0=自动/不限)'),
  realtime: z.boolean().description('按媒体时戳实时配速;网络输出默认 true'),
  delaySec: z.number().min(0).max(3600).description('原生连续包缓冲延时秒数（>0 时启用零重编码直通延时引擎）'),
  // Cloud-vendor features (passed via optionsJson wire column)
  filterComplex: z.string().description('FFmpeg filter_complex for watermark/logo overlay (image overlay or drawtext)'),
  extraInputs: z.array(z.string()).description('多路合成额外输入源 URL 列表（对应 [1:v]、[2:v]...）'),
  multiInput: z.boolean().description('启用原生多输入 filter_complex 合成推流器'),
  replayPlayout: z.boolean().description('启用原生慢动作播单连续推播器（有限 VOD 片段 setpts/xfade/concat）'),
  audioExtract: z.boolean().description('启用原生 C++20 音频提取器（16kHz 单声道 WAV 或 Unix Socket 实时 PCM 流）'),
  audioSampleRate: z.natural().min(8000).max(48000).description('音频提取目标采样率（默认 16000）'),
  audioChannels: z.natural().min(1).max(2).description('音频提取目标声道数（默认 1）'),
  pcmStream: z.boolean().description('为 true 时通过 Unix Domain Socket 输出实时 s16le PCM 流'),
  width: z.natural().description('输出宽度 (0=保持源分辨率)'),
  height: z.natural().description('输出高度 (0=保持源分辨率)'),
  fps: z.natural().min(1).max(120).description('输出帧率'),
  gop: z.natural().description('GOP 大小 (关键帧间隔, 0=自动 2*fps)'),
  profile: z.string().description('H.264 profile (baseline/main/high)'),
  ffmpegPreset: z.string().description('FFmpeg preset (ultrafast/superfast/veryfast/faster/fast/medium)'),
  ffmpegTune: z.string().description('FFmpeg tune (zerolatency/fastdecode/film/animation)'),
  watermarkImage: z.string().description('水印图片本地路径或 http(s) URL(绑定到 filter_complex 的第 2 个输入)'),
  // Auth / anti-hotlinking
  authToken: z.string().description('推流/播放 Token (HMAC-SHA256)'),
  authExpire: z.natural().min(1).description('Token 过期秒数'),
  refererWhitelist: z.string().description('Referer 白名单 (换行分隔域名)'),
  ipWhitelist: z.string().description('IP 白名单 (换行分隔 CIDR)'),
  ipBlacklist: z.string().description('IP 黑名单 (换行分隔 CIDR)'),
  // Recording
  record: z.boolean().description('启用录制'),
  recordFormat: z.string().description('录制格式 (fmp4/mp4/flv/hls)'),
  recordSegmentDuration: z.natural().min(1).description('分段时长(秒)'),
  recordMaxDuration: z.natural().description('最大录制时长(秒, 0=不限)'),
  backupOut: z.string().description('可选冗余/备份输出（本地 MP4 路径或备用 RTMP URL，失败不中断主路）'),
  autoProxy: z.boolean().description('自动伴随生成 360p 低码率 H.264 代理流（<path>_proxy），供导播台多画面墙低带宽监看'),
  proxyOut: z.string().description('自定义伴随代理流输出地址（省略时由 autoProxy 自动推导为 <output>_proxy）'),
  // Retry / alert
  maxRetries: z.natural().max(10).description('最大重试次数'),
  retryInterval: z.natural().min(1).max(300).description('重试间隔(秒)'),
  alertWebhook: z.string().description('告警 Webhook URL'),
  // ABR (internal)
  _abrPresets: z.array(z.any()).description('ABR 子任务预设数组 (内部使用)'),
  _abrBasePath: z.string().description('ABR 基础路径 (内部使用)'),
})
/** publish.stop / publish.status / publish.viewers-free verbs that take only an id. */
const JobIdParamsS = z.object({
  jobId: z.string().description('任务 ID;省略时对最近一次任务生效'),
})
const PublishViewersParamsS = z.object({
  path: z.string().description('流路径,默认取组合层 publishPath'),
})
/** bake.start 的可选旋钮收敛为一个宿主校验过的对象;非法值在建任务前拒绝。 */
const BakeStartParamsS = z.object({
  htmlPath: z.string().required().description('页面:本地 HTML 绝对路径或 file:///https:// URL;file:// 页面的脚本子资源必须内联(OSR 对相对 file:// 脚本渲染黑屏)'),
  output: z.string().required().description('输出 MP4 绝对路径(引擎直接写该文件;取消/失败不留半成品)'),
  jobId: z.string().description('任务 ID;省略则由宿主生成'),
  seconds: z.number().min(0.2).max(3600).description('时长(秒,整数效果由引擎取整);默认 1'),
  fps: z.number().min(1).max(120).description('帧率;默认 10'),
  width: z.number().min(16).max(4096).description('宽度;默认 320'),
  height: z.number().min(16).max(4096).description('高度;默认 240'),
  codec: z.string().description('视频编码器名(avcodec 编码器名,如 libx264/h264_videotoolbox);默认 macOS h264_videotoolbox / 其他 libx264'),
  clock: z.union([z.const('virtual_time'), z.const('seek'), z.const('live')])
    .description('烘焙时钟;默认按页面来源选择——本地页 virtual_time(VT 确定性),远程 URL live(VT 会冻结 CEF 网络栈,远程页永远加载不完)'),
  chunks: z.number().min(1).max(64).description('分块数;每块独立编码后无损拼接'),
  data: z.dict(z.any()).description('页面数据注入(window.update 契约;首帧后注入一次)'),
  secondsUnit: z.boolean().description('秒制时序开关(data-start/duration 单位为秒)'),
  audio: z.boolean().description('混入页面音频元素为 AAC 轨;默认 true'),
})
const ComposeStartParamsS = z.object({
  input: z.string().required().description('底层视频源:文件路径、URL 或 FFmpeg 设备 URI'),
  overlayUrl: z.string().required().description('透明 HTML 包装层 URL(内置 OGraf 宿主页或 SPX-GC/NodeCG 渲染地址)'),
  jobId: z.string().description('任务 ID;省略则由宿主生成'),
  path: z.string().description('MediaMTX 流路径(默认 publishPath)'),
  output: z.string().description('覆盖输出(默认 publishBase/<path>)'),
  format: z.string().description('容器格式(RTMP 默认 flv)'),
  width: z.number().min(16).max(4096).description('合成输出宽度;默认 1280'),
  height: z.number().min(16).max(4096).description('合成输出高度;默认 720'),
  fps: z.number().min(1).max(120).description('合成帧率;默认 25'),
  gop: z.number().min(1).max(300).description('GOP 关键帧间隔;默认 25'),
  codec: z.string().description('视频编码器名;实时输出默认 libx264'),
  bitrateKbps: z.number().min(200).max(50000).description('目标视频码率(kbps);默认 3500'),
  overlayVisible: z.boolean().description('启动时是否显示包装图层;默认 true'),
  data: z.dict(z.any()).description('初始包装数据(比分/选手/队名等)'),
  record: z.boolean().description('启用录制'),
  recordFormat: z.string().description('录制格式 (fmp4/mpegts)'),
  recordSegmentDuration: z.natural().min(1).description('分段时长(秒)'),
  recordMaxDuration: z.natural().description('最大录制时长(秒, 0=不限)'),
  backupOut: z.string().description('可选冗余/备份输出（本地 MP4 路径或备用 RTMP URL，共享编码包零额外开销，失败不中断主路）'),
})
const ComposeOverlayParamsS = z.object({
  jobId: z.string().description('合成任务 ID;省略时对最近一次合成任务生效'),
  command: z.union([z.const('data'), z.const('action'), z.const('visible'), z.const('url')])
    .required().description('热控指令:data(更新数据)/action(OGraf 动效)/visible(显隐)/url(热切地址)'),
  payload: z.dict(z.any()).description('指令负载 JSON 对象'),
})
const ClipSegmentS = z.object({
  url: z.string().description('直接输入 URI（本地文件或 MediaMTX playback URL）'),
  path: z.string().description('MediaMTX 录制路径名（配合 startIso + durationSec 自动拼接 playback URL）'),
  startIso: z.string().description('片段起始 ISO 时间戳'),
  durationSec: z.number().min(0.1).max(86400).description('片段时长（秒）'),
})
const ClipExportParamsS = z.object({
  jobId: z.string().description('导出任务 ID;省略则由宿主生成'),
  inputs: z.array(z.string()).description('直接传入的输入 URI 列表（单段快剪或多段拼接）'),
  clips: z.array(ClipSegmentS).description('结构化录像片段列表（自动展开为 MediaMTX playback URL）'),
  output: z.string().description('输出 MP4 绝对路径;省略则输出到宿主临时导出目录'),
  preset: z.union([z.const('lossless'), z.const('archive_1080p'), z.const('archive_4k'), z.const('social_9x16')])
    .description('导出模板:lossless(无损快剪)/archive_1080p(1080p归档)/archive_4k(4K HEVC归档)/social_9x16(竖屏9:16)'),
  startSec: z.number().min(0).description('单段本地文件裁切起始秒数（可选）'),
  durationSec: z.number().min(0).description('单段本地文件裁切时长秒数（可选）'),
})
const DelayStartParamsS = z.object({
  delayId: z.string().description('延时任务 ID（省略则由宿主自动生成）'),
  sourcePath: z.string().required().description('源流路径名（自动开启 MediaMTX 录制）'),
  targetPath: z.string().description('目标延时播出路径（默认 <sourcePath>-delay）'),
  delaySec: z.number().min(5).max(3600).description('节目延时秒数（5–3600，默认 30）'),
  chunkSec: z.number().min(5).max(600).description('每次拉取的回放分段时长秒数（默认 30）'),
})
const DelayStopParamsS = z.object({
  delayId: z.string().required().description('要停止的节目延时任务 ID'),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parse one JSON column; a malformed engine reply is a coded failure, not a cast. */
function jsonColumn(parts: string[], verb: string): unknown {
  const raw = parts[1]
  if (raw === undefined) {
    throw new RpcError(RpcCode.ENGINE, `xmedia: ${verb} 未返回数据列`)
  }
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new RpcError(RpcCode.ENGINE, `xmedia: ${verb} 返回不是合法 JSON`)
  }
}

/** Serialize publish start options to JSON for the optionsJson wire column. */
export function serializePublishOptions(options: XmediaPublishStartOptions): string {
  const obj: Record<string, unknown> = {}
  if (options.videoBitrate !== undefined) obj.videoBitrate = options.videoBitrate
  if (options.delaySec !== undefined && options.delaySec > 0) obj.delaySec = options.delaySec
  if (options.filterComplex !== undefined) obj.filterComplex = options.filterComplex
  if (options.extraInputs !== undefined && options.extraInputs.length > 0) obj.extraInputs = options.extraInputs
  if (options.multiInput === true) obj.multiInput = true
  if (options.replayPlayout === true) obj.replayPlayout = true
  if (options.audioExtract === true) obj.audioExtract = true
  if (options.audioSampleRate !== undefined) obj.audioSampleRate = options.audioSampleRate
  if (options.audioChannels !== undefined) obj.audioChannels = options.audioChannels
  if (options.pcmStream === true) obj.pcmStream = true
  if (options.width !== undefined) obj.width = options.width
  if (options.height !== undefined) obj.height = options.height
  if (options.fps !== undefined) obj.fps = options.fps
  if (options.gop !== undefined) obj.gop = options.gop
  if (options.profile !== undefined) obj.profile = options.profile
  if (options.ffmpegPreset !== undefined) obj.ffmpegPreset = options.ffmpegPreset
  if (options.ffmpegTune !== undefined) obj.ffmpegTune = options.ffmpegTune
  if (options.watermarkImage !== undefined) obj.watermarkImage = options.watermarkImage
  if (options.authToken !== undefined) obj.authToken = options.authToken
  if (options.authExpire !== undefined) obj.authExpire = options.authExpire
  if (options.refererWhitelist !== undefined) obj.refererWhitelist = options.refererWhitelist
  if (options.ipWhitelist !== undefined) obj.ipWhitelist = options.ipWhitelist
  if (options.ipBlacklist !== undefined) obj.ipBlacklist = options.ipBlacklist
  if (options.record !== undefined) obj.record = options.record
  if (options.recordFormat !== undefined) obj.recordFormat = options.recordFormat
  if (options.recordSegmentDuration !== undefined) obj.recordSegmentDuration = options.recordSegmentDuration
  if (options.recordMaxDuration !== undefined) obj.recordMaxDuration = options.recordMaxDuration
  if (options.backupOut !== undefined && options.backupOut.trim()) obj.backupOut = options.backupOut.trim()
  if (options.autoProxy === true) obj.autoProxy = true
  if (options.proxyOut !== undefined && options.proxyOut.trim()) obj.proxyOut = options.proxyOut.trim()
  if (options.maxRetries !== undefined) obj.maxRetries = options.maxRetries
  if (options.retryInterval !== undefined) obj.retryInterval = options.retryInterval
  if (options.alertWebhook !== undefined) obj.alertWebhook = options.alertWebhook
  if (options._abrPresets !== undefined) obj._abrPresets = options._abrPresets
  if (options._abrBasePath !== undefined) obj._abrBasePath = options._abrBasePath
  return JSON.stringify(obj)
}

function asRecord(value: unknown, verb: string): XmediaJson {
  if (!isRecord(value)) {
    throw new RpcError(RpcCode.ENGINE, `xmedia: ${verb} 返回不是对象`)
  }
  return value
}

/** A tab/newline inside a column would split one reply into two. Never emit one. */
function wire(value: string): string {
  return value.replace(/[\t\r\n]/g, ' ')
}

function trimEnd(value: string): string {
  return value.replace(/\/+$/, '')
}

function sanitizePath(value: string): string {
  // A path is the MediaMTX stream key: no scheme, no leading slash, no query.
  return value.replace(/^\/+/, '').replace(/[?#].*$/, '').trim() || 'xmedia'
}

function isNetworkUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
}

export function apply(ctx: Context, rawConfig: XmediaEngineConfig): void {
  const config = parse(Config, rawConfig)
  const log = ctx.log.child(name)
  const disposers: Array<() => void> = []
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const metrics = new Metrics()

  let restarts = 0
  let fastDeaths = 0
  let disposed = false
  let engineStartedAtMs = Date.now()
  let helloInfo: { protocol: number; engine: string } | null = null
  // Sandbox engagement, read once from the engine after handshake.
  let sandboxActive = false
  // Task pool: jobId -> viewers + encoder + original options + input + live flag. Lets many jobs run concurrently.
  const jobs = new Map<string, { viewers: XmediaViewers; videoCodec: string; options: XmediaPublishStartOptions; input: string; live: boolean }>()
  // Outputs whose publish.start is still awaiting the engine. The jobs map is
  // only populated AFTER that await resolves, so two starts racing a few ms
  // apart (e.g. a UI double-fire) would both pass the jobs-map guard below and
  // both end up publishing the same MediaMTX path. Track in-flight starts
  // explicitly so the second one is rejected while we can still speak clearly.
  const startingOutputs = new Set<string>()
  // Auth configs per MediaMTX path (used by auth endpoints).
  const authConfigs = new Map<string, XmediaAuthConfig>()
  // Retry/alert configs per jobId.
  const retryConfigs = new Map<string, XmediaRetryConfig & { attempts: number }>()
  // Jobs whose terminal (failure) handling has already run: the UI polls
  // status every couple of seconds, so without this the retry would fire on
  // every poll of a finished job.
  const completionHandled = new Set<string>()
  // Recording configs per jobId + dynamic MediaMTX path configs created by us.
  const recordConfigs = new Map<string, XmediaRecordConfig>()
  const managedRecordPaths = new Set<string>()
  let lastJobId: string | null = null
  // Bake jobs: jobId -> output path (the route is registered lazily, once the
  // file actually exists). bakeMetrics is a SEPARATE collector so a bake job
  // and a publish job never blur each other's counters.
  const bakeMetrics = new Metrics()
  const bakes = new Map<string, { output: string }>()
  let lastBakeId: string | null = null
  const bakeRoutes = new Map<string, { dispose: () => void }>()
  const MAX_BAKE_ROUTES = 24
  // Live dual-layer compose jobs (video z=0 + transparent CEF overlay z=10).
  // Control sockets live under /tmp/xmedia-composer (< 104B sun_path on macOS)
  // so a restarted host can discover & reattach to surviving composers without
  // interrupting an active broadcast.
  const COMPOSER_RUN_DIR = '/tmp/xmedia-composer'
  interface ComposerEntry {
    viewers: XmediaViewers
    input: string
    overlayUrl: string
    output: string
    format: string
    controlSock: string
    startedAtMs: number
    adopted?: boolean
  }
  const composeMetrics = new Metrics()
  const composes = new Map<string, ComposerEntry>()
  let lastComposeId: string | null = null

  function sendComposerSock(sockPath: string, line: string, timeoutMs = 600): Promise<string | null> {
    return new Promise((resolve) => {
      if (!sockPath) { resolve(null); return }
      let settled = false
      let buf = ''
      const finish = (val: string | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        resolve(val)
      }
      const sock = createConnection(sockPath)
      const timer = setTimeout(() => finish(null), timeoutMs)
      sock.once('error', () => finish(null))
      sock.once('connect', () => {
        sock.write(line.endsWith('\n') ? line : `${line}\n`)
      })
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const nl = buf.indexOf('\n')
        if (nl >= 0) finish(buf.slice(0, nl).trim())
      })
      sock.once('end', () => finish(buf.trim() || null))
    })
  }

  function saveComposerMeta(jobId: string, entry: ComposerEntry): void {
    try {
      mkdirSync(COMPOSER_RUN_DIR, { recursive: true })
      writeFileSync(join(COMPOSER_RUN_DIR, `${jobId}.json`), JSON.stringify({
        jobId,
        path: entry.viewers.path,
        input: entry.input,
        overlayUrl: entry.overlayUrl,
        output: entry.output,
        format: entry.format,
        controlSock: entry.controlSock,
        startedAtMs: entry.startedAtMs,
      }))
    } catch { /* best-effort */ }
  }

  function removeComposerMeta(jobId: string): void {
    try { unlinkSync(join(COMPOSER_RUN_DIR, `${jobId}.json`)) } catch { /* ignore */ }
  }

  async function discoverAdoptedComposes(): Promise<void> {
    let files: string[] = []
    try {
      files = readdirSync(COMPOSER_RUN_DIR).filter((f) => f.endsWith('.json'))
    } catch {
      return
    }
    await Promise.all(files.map(async (file) => {
      const metaPath = join(COMPOSER_RUN_DIR, file)
      let meta: Record<string, unknown>
      try {
        meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
      } catch {
        return
      }
      const jobId = typeof meta.jobId === 'string' ? meta.jobId : ''
      const controlSock = typeof meta.controlSock === 'string' ? meta.controlSock : ''
      if (!jobId || !controlSock || composes.has(jobId)) return
      const reply = await sendComposerSock(controlSock, 'STATUS', 400)
      if (reply && reply.startsWith('STATUS\t')) {
        const path = typeof meta.path === 'string' && meta.path ? meta.path : config.publishPath
        const viewers = viewerUrls(path)
        composes.set(jobId, {
          viewers,
          input: typeof meta.input === 'string' ? meta.input : '',
          overlayUrl: typeof meta.overlayUrl === 'string' ? meta.overlayUrl : '',
          output: typeof meta.output === 'string' ? meta.output : viewers.publish,
          format: typeof meta.format === 'string' ? meta.format : 'flv',
          controlSock,
          startedAtMs: typeof meta.startedAtMs === 'number' ? meta.startedAtMs : Date.now(),
          adopted: true,
        })
        if (lastComposeId === null) lastComposeId = jobId
        log.info('已通过控制套接字接管在播包装合成流', { jobId, path, controlSock })
      } else {
        // Stale metadata from a composer that already exited: clean up.
        try { unlinkSync(metaPath) } catch { /* ignore */ }
        try { unlinkSync(controlSock) } catch { /* ignore */ }
      }
    }))
  }
  // Shared in-memory overlay state for built-in OGraf host & browser preview.
  let overlayData: EsportsOverlayData = { ...DEFAULT_ESPORTS_OVERLAY_DATA }
  let overlayVersion = 1
  let overlayLastAction: 'play' | 'stop' | 'update' = 'play'
  // Live CG standalone transparent HTML5 overlay document (served at /api/overlay/livecg)
  let liveCgHtml = '<!doctype html><html><body style="margin:0;background:transparent"></body></html>'
  let liveCgVersion = 1

  /** MediaMTX path prefix carried by a custom RTMP base (e.g. /live). */
  function publishPrefix(): string {
    const match = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(config.publishBase)
    return match ? (match[1] ?? '').replace(/\/+$/, '') : ''
  }

  /**
   * Build the publish + viewer URLs for ONE MediaMTX path. All three MUST agree:
   * MediaMTX derives its path from the whole RTMP URL after host:port, so a
   * base like rtmp://h:1935/live makes the path `live/<key>` and WHEP/HLS must
   * be looked up at /live/<key>/... — otherwise WHEP answers "no stream is
   * available on path '<key>'".
   */
  function mtxPathFor(path: string): string {
    const key = sanitizePath(path || config.publishPath)
    return [publishPrefix(), key].filter(Boolean).join('/')
  }

  function normalizeMtxRecordFormat(fmt?: string): 'fmp4' | 'mpegts' {
    return fmt === 'mpegts' ? 'mpegts' : 'fmp4'
  }

  /** Sync per-path recording setting to MediaMTX v3 API (best-effort). */
  async function syncMtxPathRecording(
    mtxPath: string,
    rec: { enabled: boolean; format?: string | undefined; segmentDuration?: number | undefined },
  ): Promise<void> {
    const base = trimEnd(config.mtxApiBase || 'http://127.0.0.1:9997')
    const encoded = encodeURIComponent(mtxPath)
    if (rec.enabled) {
      const body: Record<string, unknown> = {
        record: true,
        recordFormat: normalizeMtxRecordFormat(rec.format),
      }
      if (typeof rec.segmentDuration === 'number' && rec.segmentDuration > 0) {
        body.recordSegmentDuration = `${Math.round(rec.segmentDuration)}s`
      }
      try {
        const addResp = await fetch(`${base}/v3/config/paths/add/${encoded}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(3000),
        })
        if (addResp.ok) {
          managedRecordPaths.add(mtxPath)
          log.info('已为路径开启 MediaMTX 按需录制', { path: mtxPath, ...body })
          return
        }
        // Path config may already exist; patch it in place.
        const patchResp = await fetch(`${base}/v3/config/paths/patch/${encoded}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(3000),
        })
        if (patchResp.ok) {
          log.info('已更新路径 MediaMTX 录制配置', { path: mtxPath, ...body })
        } else {
          log.warn('设置 MediaMTX 按需录制失败', { path: mtxPath, status: patchResp.status })
        }
      } catch (e) {
        log.warn('设置 MediaMTX 按需录制异常(已忽略)', { path: mtxPath, error: String(e) })
      }
      return
    }
    // Disabling recording: preserve recording if an active program delay depends on this source.
    for (const s of delays.values()) {
      if (!s.stopped && mtxPathFor(s.status.sourcePath) === mtxPath) return
    }
    // Only clean up dynamic path configs we created.
    if (!managedRecordPaths.has(mtxPath)) return
    try {
      const delResp = await fetch(`${base}/v3/config/paths/delete/${encoded}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(3000),
      })
      if (delResp.ok || delResp.status === 404) {
        managedRecordPaths.delete(mtxPath)
      } else {
        await fetch(`${base}/v3/config/paths/patch/${encoded}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ record: false }),
          signal: AbortSignal.timeout(3000),
        }).catch(() => undefined)
      }
    } catch (e) {
      log.warn('清理 MediaMTX 动态录制配置异常(已忽略)', { path: mtxPath, error: String(e) })
    }
  }

  function viewerUrls(path: string): XmediaViewers {
    const key = sanitizePath(path || config.publishPath)
    const fullPath = [publishPrefix(), key].filter(Boolean).join('/')
    let srtHost = '127.0.0.1'
    try {
      srtHost = new URL(config.publishBase).hostname || '127.0.0.1'
    } catch { /* fallback to loopback */ }
    return {
      path: key,
      publish: `${trimEnd(config.publishBase)}/${key}`,
      whep: `${trimEnd(config.whepBase)}/${fullPath}/whep`,
      hls: `${trimEnd(config.hlsBase)}/${fullPath}/index.m3u8`,
      srtPublish: `srt://${srtHost}:8890?streamid=publish:${fullPath}&pkt_size=1316`,
      srtRead: `srt://${srtHost}:8890?streamid=read:${fullPath}`,
    }
  }

  /** Recover the stream key from the job's output so a page reload can restore viewers. */
  function pathForOutput(output: string): string {
    const base = `${trimEnd(config.publishBase)}/`
    if (output.startsWith(base)) return output.slice(base.length)
    return output.split('/').pop() || config.publishPath
  }

  /** Normalise one parsed publish JSON record into a typed status. */
  function asPublishStatusRaw(raw: Record<string, unknown>): XmediaPublishStatus {
    const str = (key: string): string => typeof raw[key] === 'string' ? raw[key] as string : ''
    const num = (key: string): number => typeof raw[key] === 'number' ? raw[key] as number : 0
    return {
      running: raw.running === true,
      done: raw.done === true,
      ok: raw.ok === true,
      paused: raw.paused === true,
      progress: num('progress'),
      input: str('input'),
      output: str('output'),
      format: str('format'),
      error: str('error'),
      elapsedMs: num('elapsedMs'),
      sandboxed: raw.sandboxed === true,
      jobId: str('jobId') || undefined,
    }
  }

  function asPublishStatus(parts: string[], verb: string): XmediaPublishStatus {
    return asPublishStatusRaw(asRecord(jsonColumn(parts, verb), verb))
  }

  /** Record a terminal observation once (idempotent) so metrics stay correct. */
  async function noteCompletion(status: XmediaPublishStatus, jobId: string): Promise<void> {
    if (status.done && !status.running) {
      metrics.recordCompletion(jobId, status.ok, status.elapsedMs, status.error || undefined)
      // Terminal failure handling runs ONCE per job (see completionHandled):
      // status is polled repeatedly, but a retry must not fire on each poll.
      if (!status.ok && !completionHandled.has(jobId)) {
        completionHandled.add(jobId)
        const retryCfg = retryConfigs.get(jobId)
        if (retryCfg) {
          // Detached: the status RPC must return immediately, so the retry
          // chain (sleep + relaunch + poll) runs on its own, not inside this
          // call. The chain owns the whole attempt budget.
          void runRetryChain(jobId, retryCfg, status.error)
        }
      }
    }
  }

  /** Relaunch a failed publish up to maxRetries times, alerting on the outcome.
   *  Runs detached from any RPC so a poll never blocks on the retry sleeps. */
  async function runRetryChain(
    originalJobId: string,
    cfg: XmediaRetryConfig & { attempts: number },
    lastError: string,
  ): Promise<void> {
    const jobEntry = jobs.get(originalJobId)
    if (!jobEntry) return
    const maxRetries = cfg.maxRetries ?? 3
    const retryInterval = cfg.retryInterval ?? 5
    let error = lastError
    let attempt = 0
    while (attempt < maxRetries) {
      attempt += 1
      await new Promise((r) => setTimeout(r, retryInterval * 1000))
      if (disposed) return
      log.info('发布任务失败，准备重试', { jobId: originalJobId, attempt, maxRetries, error })
      try {
        const result = await publishStart(jobEntry.input, {
          ...jobEntry.options,
          jobId: randomUUID(),
          // The chain owns the budget: the retried job must not spawn its own.
          maxRetries: 0,
          alertWebhook: undefined,
        })
        // Poll the retry job to a terminal state.
        let final = result
        let settled = false
        const deadline = Date.now() + 10 * 60 * 1000
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1000))
          if (disposed) return
          try {
            const s = await publishStatus({ jobId: result.jobId })
            if (s.done && !s.running) {
              final = s
              settled = true
              break
            }
          } catch {
            // transient status error: keep polling until the deadline
          }
        }
        if (settled && final.done && final.ok) {
          log.info('重试发布成功', { jobId: result.jobId, originalJobId, attempt })
          if (cfg.alertWebhook) {
            await sendAlert(cfg.alertWebhook, {
              type: 'retry_success',
              originalJobId,
              newJobId: result.jobId,
              attempt,
              message: `Publish retry succeeded after ${attempt} attempt(s)`,
            }).catch(() => {})
          }
          return
        }
        error = settled ? (final.error || error) : 'retry job status polling timed out'
      } catch (e) {
        error = String(e)
        log.error('重试发布失败', { jobId: originalJobId, error })
      }
    }
    if (cfg.alertWebhook) {
      await sendAlert(cfg.alertWebhook, {
        type: 'publish_failed',
        jobId: originalJobId,
        error,
        attempts: attempt,
        message: `Publish failed after ${attempt} retry attempt(s): ${error}`,
      }).catch(() => {})
    }
  }

  /** Send alert to webhook (Slack/DingTalk/Feishu compatible JSON). */
  async function sendAlert(webhookUrl: string, payload: Record<string, unknown>): Promise<void> {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        log.warn('告警 Webhook 返回非 2xx', { webhookUrl, status: res.status })
      }
    } catch (e) {
      log.warn('告警 Webhook 发送失败', { webhookUrl, error: String(e) })
    }
  }

  // The sandbox flag becomes an argv passed to the engine. The base client
  // spawns whatever binary+args it is given; we never fork the client.
  const spawnArgs = [...config.args]
  if (config.sandbox) spawnArgs.push('--sandbox')

  const client = new EngineClient(config.binary, {
    args: spawnArgs,
    callTimeoutMs: config.callTimeoutMs,
    // xmedia-kit logs through base/logging to stderr; keep the protocol's
    // stdout clean and route those lines into the host's scoped logger.
    onStderr: (line) => log.debug('[xmedia-kit]', { line }),
    onExit: (info: EngineExitInfo) => {
      if (disposed || info.expected) return
      log.warn('xmedia-kit 引擎进程退出', {
        code: info.code, signal: info.signal, uptimeMs: info.uptimeMs,
      })
      ctx.events.emit('xmedia.engine', {
        phase: 'exit', code: info.code, signal: info.signal, uptimeMs: info.uptimeMs,
      })
      // A binary that dies instantly is broken, not "crashed once": stop the
      // restart loop before it becomes a log flood. This is PRODUCT policy —
      // the neutral EngineClient deliberately leaves the decision up here.
      fastDeaths = info.uptimeMs < 1000 ? fastDeaths + 1 : 0
      if (!config.autoRestart || restarts >= config.maxRestarts || fastDeaths >= 3) {
        if (fastDeaths >= 3) log.error('引擎反复立即退出,停止重启(检查 ENGINE_BIN 与依赖库)')
        return
      }
      const timer = setTimeout(() => {
        timers.delete(timer)
        if (disposed) return
        restarts += 1
        engineStartedAtMs = Date.now()
        log.info('重启 xmedia-kit 引擎', { attempt: restarts })
        client.restart()
        void handshake()
      }, config.restartDelayMs)
      timers.add(timer)
    },
  })

  /** One handshake: hello → protocol assertion → remember it. Single path for
   *  cold start, restart and the `xmedia.hello` method, so all three agree. */
  async function greet(): Promise<{ protocol: number; engine: string }> {
    const info = await client.hello()
    assertProtocol(info)  // mismatch → CONFLICT, never a mis-parsed column
    helloInfo = info
    return info
  }

  async function handshake(): Promise<void> {
    try {
      const info = await greet()
      log.info('xmedia-kit 引擎握手成功', info)
      ctx.events.emit('xmedia.engine', { phase: 'ready', ...info })
      // The base hello does not carry `sandboxed`; read it from an idle status,
      // which the bridge reports even for an unknown jobId.
      try {
        const idle = await client.callOk([VERB.PUBLISH_STATUS, ''])
        sandboxActive = asPublishStatus(idle, VERB.PUBLISH_STATUS).sandboxed
      } catch {
        sandboxActive = false
      }
    } catch (e) {
      // A missing binary / cold start must NOT stop the host: every call then
      // fails with a coded UNAVAILABLE error that clients can branch on.
      log.debug('xmedia-kit 握手暂不可用', {
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  void handshake()
  void discoverAdoptedComposes()

  /** One command, one reply; a non-`ok` line becomes a coded ENGINE error. */
  async function call(parts: string[]): Promise<string[]> {
    return client.callOk(parts)
  }

  async function drainEvents(): Promise<XmediaEvent[]> {
    const parsed = jsonColumn(await call([VERB.EVENTS]), VERB.EVENTS)
    const events: XmediaEvent[] = (Array.isArray(parsed) ? parsed : [])
      .filter(isRecord)
      .map((raw) => ({ type: typeof raw.type === 'string' ? raw.type : 'unknown', ...raw }))
    for (const event of events) {
      ctx.events.emit('xmedia.event', event)
      if (event.type === 'PublishDone') {
        const jobId = typeof event.jobId === 'string' ? event.jobId : lastJobId ?? ''
        const ok = event.ok === true
        // elapsedMs is not in the event; derive from the in-memory record.
        const rec = metrics.snapshot().recent.find((r) => r.jobId === jobId)
        metrics.recordCompletion(jobId, ok, rec?.elapsedMs ?? 0, typeof event.error === 'string' ? event.error : undefined)
      }
      if (event.type === 'BakeProgress') {
        ctx.events.emit('xmedia.bake', { phase: 'progress', ...event })
      }
      // Pause transitions reach subscribers the same way stop does; the monitor
      // UI mostly polls publish.jobs, these serve event-driven consumers.
      if (event.type === 'PublishPaused') {
        ctx.events.emit('xmedia.publish', { phase: 'paused', ...event })
      }
      if (event.type === 'PublishResumed') {
        ctx.events.emit('xmedia.publish', { phase: 'resumed', ...event })
      }
      if (event.type === 'BakeDone') {
        const jobId = typeof event.jobId === 'string' ? event.jobId : ''
        const ok = event.ok === true
        const rec = bakeMetrics.snapshot().recent.find((r) => r.jobId === jobId)
        bakeMetrics.recordCompletion(jobId, ok, rec?.elapsedMs ?? 0,
          typeof event.error === 'string' ? event.error : undefined)
        ctx.events.emit('xmedia.bake', { phase: 'done', ...event })
      }
      if (event.type === 'ComposeStatus') {
        ctx.events.emit('xmedia.compose', { phase: 'status', ...event })
      }
      if (event.type === 'ComposeDone') {
        const jobId = typeof event.jobId === 'string' ? event.jobId : ''
        const ok = event.ok === true
        const rec = composeMetrics.snapshot().recent.find((r) => r.jobId === jobId)
        composeMetrics.recordCompletion(jobId, ok, rec?.elapsedMs ?? 0,
          typeof event.error === 'string' ? event.error : undefined)
        ctx.events.emit('xmedia.compose', { phase: 'done', ...event })
      }
    }
    return events
  }

  async function publishStart(input: string, options: XmediaPublishStartOptions = {}): Promise<XmediaPublishResult> {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: publish.start 需要非空 input')
    }
    const jobId = options.jobId && options.jobId.trim() ? options.jobId.trim() : randomUUID()
    log.info('xmedia.publish.start called', { jobId, requestedId: options.jobId ?? '(generated)', path: options.path ?? config.publishPath, input: input.slice(0, 80) })
    const viewers = viewerUrls(options.path ?? config.publishPath)
    const output = options.output ?? viewers.publish
    // MediaMTX allows exactly ONE publisher per path: a second RTMP publish to
    // the same path gets its connection torn down mid-stream, which surfaces to
    // the engine as "writing a re-encoded video packet failed / the muxer
    // rejected the packet" — an opaque death several seconds in. Worse, with
    // the retry chain enabled two conflicting jobs then kick each other in an
    // endless reconnect loop. Reject the conflict HERE instead, while we can
    // still give the user an actionable message.
    for (const [otherId, entry] of jobs) {
      if (otherId === jobId || entry.viewers.publish !== output) continue
      let otherStatus: XmediaPublishStatus
      try {
        otherStatus = asPublishStatus(await call([VERB.PUBLISH_STATUS, otherId]), VERB.PUBLISH_STATUS)
      } catch {
        continue // engine unreachable for this id: let the start proceed
      }
      if (otherStatus.running && !otherStatus.done) {
        throw new RpcError(
          RpcCode.INVALID_PARAMS,
          `流路径已被占用：${entry.viewers.path} 正由任务 ${otherId} 推流中（MediaMTX 每条路径只允许一个发布者）。` +
            `请先停播该任务、或在任务池中停止它、或换一个流路径再开播。`,
        )
      }
    }
    const live = isNetworkUrl(output)
    // A network URL has no extension for FFmpeg to infer a container from.
    const format = options.format ?? (live ? (/^srt:\/\//i.test(output) ? 'mpegts' : 'flv') : '')
    const realtime = options.realtime ?? live
    // Live outputs are RE-ENCODED by default (see Config.liveVideoCodec): a
    // stream-copied long-GOP source never gives MediaMTX an IDR to start a
    // WebRTC reader on. Offline file jobs keep `copy` — their product is the
    // encoded file, and no browser is waiting on a keyframe.
    // Live default is libx264 on EVERY platform, including macOS. The old
    // macOS default (h264_videotoolbox) writes Annex-B packets with in-band
    // SPS/PPS that FFmpeg's FLV/RTMP muxer rejects mid-stream: a real
    // 1080p60 file dies with "writing a re-encoded video packet failed"
    // consistently at ~60-68s (reproduced 3x), which surfaces to the user as
    // "推流十秒多就断了". libx264 ran the same source past that point with no
    // error. VideoToolbox stays opt-in via XMEDIA_LIVE_VCODEC / videoCodec.
    const hw = probeHwAccel()
    const defaultLiveCodec = config.liveVideoCodec ||
      (process.platform === 'linux' && hw.nvenc ? hw.preferredH264 : 'libx264')
    const videoCodec = options.videoCodec ?? (live ? defaultLiveCodec : 'copy')
    // MediaMTX v1.21's WHEP (WebRTC egress) cannot carry an AAC leg: with one
    // present the WHOLE session is refused ("codecs not supported by client"),
    // measured end to end. Internal acceptance is about the PICTURE, so live
    // outputs drop audio by default, while OFFLINE file jobs keep both legs —
    // the product's main business is the encoded file, not the browser preview.
    // Pass audioCodec explicitly to override (HLS can carry AAC where native).
    const audioCodec = options.audioCodec ?? (live ? '' : 'copy')
    // A watermark given as an http(s) URL or a data:image/...;base64 URI (e.g.
    // client-rendered text watermark PNG) must reach the engine as a LOCAL file:
    // the C++ transcode path has no network fetch or data-URI decoder.
    let resolvedOptions = options
    if (options.watermarkImage && /^https?:\/\//i.test(options.watermarkImage)) {
      try {
        const resp = await fetch(options.watermarkImage)
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer())
          const ext = (/\.(png|jpe?g|webp|gif|bmp)$/i.exec(new URL(options.watermarkImage).pathname)?.[1] ?? 'png').toLowerCase()
          const tmp = join(tmpdir(), `xmedia-wm-${randomUUID()}.${ext}`)
          writeFileSync(tmp, buf)
          resolvedOptions = { ...options, watermarkImage: tmp }
        } else {
          log.warn('水印图片下载失败，忽略该水印', { url: options.watermarkImage, status: resp.status })
          resolvedOptions = { ...options, watermarkImage: undefined, filterComplex: undefined }
        }
      } catch (e) {
        log.warn('水印图片下载异常，忽略该水印', { url: options.watermarkImage, error: String(e) })
        resolvedOptions = { ...options, watermarkImage: undefined, filterComplex: undefined }
      }
    } else if (options.watermarkImage && /^data:image\/(png|jpe?g|webp);base64,/i.test(options.watermarkImage)) {
      try {
        const match = /^data:image\/(png|jpe?g|webp);base64,(.+)$/i.exec(options.watermarkImage)
        if (match) {
          const ext = match[1]!.toLowerCase() === 'jpeg' ? 'jpg' : match[1]!.toLowerCase()
          const buf = Buffer.from(match[2]!, 'base64')
          const tmp = join(tmpdir(), `xmedia-wm-${randomUUID()}.${ext}`)
          writeFileSync(tmp, buf)
          resolvedOptions = { ...options, watermarkImage: tmp }
        }
      } catch (e) {
        log.warn('文字/内联水印写入临时文件失败，忽略该水印', { error: String(e) })
        resolvedOptions = { ...options, watermarkImage: undefined, filterComplex: undefined }
      }
    }
    // Serialize extended options to JSON for the optionsJson wire column
    const optionsJson = serializePublishOptions(resolvedOptions)
    if (startingOutputs.has(output)) {
      throw new RpcError(
        RpcCode.INVALID_PARAMS,
        `流路径 ${viewers.path} 正在启动中，请勿连续点「开播」（稍候会自动就绪）。`,
      )
    }
    startingOutputs.add(output)
    let status: XmediaPublishStatus
    try {
      if (live) {
        await syncMtxPathRecording(mtxPathFor(viewers.path), {
          enabled: options.record === true,
          format: options.recordFormat,
          segmentDuration: options.recordSegmentDuration,
        })
      }
      const parts = await call([
        VERB.PUBLISH_START, jobId, wire(input), wire(output), wire(format),
        wire(videoCodec), wire(audioCodec),
        realtime ? '1' : '0',
        wire(optionsJson),
      ])
      status = asPublishStatus(parts, VERB.PUBLISH_START)
      metrics.recordStart(jobId, input)
      jobs.set(jobId, { viewers, videoCodec, options, input, live })
    } finally {
      startingOutputs.delete(output)
    }
    // Store cloud-vendor configs per path/job for auth endpoints and retry logic.
    const pathKey = viewers.path
    if (options.authToken !== undefined || options.authExpire !== undefined ||
        options.refererWhitelist !== undefined || options.ipWhitelist !== undefined ||
        options.ipBlacklist !== undefined) {
      authConfigs.set(pathKey, {
        token: options.authToken,
        tokenExpire: options.authExpire,
        refererWhitelist: options.refererWhitelist,
        ipWhitelist: options.ipWhitelist,
        ipBlacklist: options.ipBlacklist,
      })
    }
    if (options.maxRetries !== undefined || options.retryInterval !== undefined ||
        options.alertWebhook !== undefined) {
      retryConfigs.set(jobId, {
        maxRetries: options.maxRetries ?? 3,
        retryInterval: options.retryInterval ?? 5,
        alertWebhook: options.alertWebhook,
        attempts: 0,
      })
    }
    if (options.record === true) {
      recordConfigs.set(jobId, {
        enabled: true,
        format: options.recordFormat ?? 'fmp4',
        segmentDuration: options.recordSegmentDuration ?? 10,
        maxDuration: options.recordMaxDuration ?? 0,
      })
    }
    const isDelayJob = typeof options.delaySec === 'number' && options.delaySec > 0
    const isRestreamJob = jobId.startsWith('restream-')
    const isExtJob = jobId.startsWith('extjob-')
    const isMixerJob = jobId.startsWith('mixer-') || options.multiInput === true
    const isPlayoutJob = jobId.startsWith('playout-') || options.replayPlayout === true
    const isAsrJob = jobId.startsWith('asr-') || options.audioExtract === true
    if (live && !isDelayJob && !isRestreamJob && !isExtJob && !isMixerJob && !isPlayoutJob && !isAsrJob) {
      lastJobId = jobId
    }
    ctx.events.emit('xmedia.publish', { phase: 'start', jobId, path: viewers.path, ...status })
    return { ...status, jobId, viewers, videoCodec }
  }

  /**
   * publish.stop and publish.status differ only by the verb they send (and by
   * whether a `stop` phase event is emitted), so they share ONE implementation:
   * resolve the job (empty id = idle pool, which the engine answers neutrally),
   * read the status, bank a terminal observation once, re-attach the viewers
   * from the task-pool entry.
   */
  async function publishControl(
    verb: string,
    options: { jobId?: string | undefined },
    phase?: 'stop' | 'paused' | 'resumed',
  ): Promise<XmediaPublishResult> {
    const jobId = options.jobId ?? lastJobId ?? ''
    const status = asPublishStatus(await call([verb, jobId]), verb)
    // TEMP access log: trace which caller polls/stops which job (a UI-side
    // "已取消" phantom needs a definitive server-side trace).
    log.info('xmedia.publish.control', {
      verb, asked: options.jobId ?? '(none)', resolved: jobId,
      running: status.running, done: status.done, ok: status.ok,
      elapsedMs: status.elapsedMs, error: status.error || undefined,
    })
    await noteCompletion(status, jobId)
    const entry = jobs.get(jobId)
    if (phase !== undefined) {
      ctx.events.emit('xmedia.publish', { phase, jobId, ...status })
      // Clean up configs on explicit stop (only for live publishes and when
      // no other active live job still owns the same MediaMTX path).
      if (phase === 'stop') {
        retryConfigs.delete(jobId)
        recordConfigs.delete(jobId)
        jobs.delete(jobId)
        if (lastJobId === jobId) lastJobId = null
        const pathKey = entry?.live ? entry.viewers?.path : undefined
        if (pathKey) {
          const anotherOwnsPath = Array.from(jobs.values()).some((e) => e.live && e.viewers.path === pathKey)
          if (!anotherOwnsPath) {
            authConfigs.delete(pathKey)
            void syncMtxPathRecording(mtxPathFor(pathKey), { enabled: false })
          }
        }
      }
    }
    return {
      ...status,
      jobId,
      viewers: entry?.viewers ?? viewerUrls(pathForOutput(status.output)),
      videoCodec: entry?.videoCodec || undefined,
    }
  }

  const publishStop = (options: { jobId?: string | undefined } = {}): Promise<XmediaPublishResult> =>
    publishControl(VERB.PUBLISH_STOP, options, 'stop')

  const publishStatus = (options: { jobId?: string | undefined } = {}): Promise<XmediaPublishResult> =>
    publishControl(VERB.PUBLISH_STATUS, options)

  // Pause/resume share publishControl: same id resolution, same status parse,
  // same viewers re-attach — only the verb and the phase event differ. Both are
  // idempotent at the bridge (a paused/finished/unknown id just answers its
  // snapshot), so the host adds no extra state of its own.
  const publishPause = (options: { jobId?: string | undefined } = {}): Promise<XmediaPublishResult> =>
    publishControl(VERB.PUBLISH_PAUSE, options, 'paused')

  const publishResume = (options: { jobId?: string | undefined } = {}): Promise<XmediaPublishResult> =>
    publishControl(VERB.PUBLISH_RESUME, options, 'resumed')

  /** The whole task pool as one snapshot — the monitor UI's data source. */
  async function publishJobs(): Promise<XmediaJobRow[]> {
    const parsed = jsonColumn(await call([VERB.PUBLISH_LIST]), VERB.PUBLISH_LIST)
    if (!Array.isArray(parsed)) {
      throw new RpcError(RpcCode.ENGINE, 'xmedia: publish.list 返回不是数组')
    }
    return parsed.filter(isRecord).map((raw, i) => {
      if (typeof raw.jobId !== 'string' || raw.jobId === '') {
        throw new RpcError(RpcCode.ENGINE, `xmedia: publish.list[${i}] 缺少 jobId`)
      }
      return { ...asPublishStatusRaw(raw), jobId: raw.jobId }
    })
  }

  // ---- bake: offline HTML→MP4 (the ONE pull-route exception this product
  // makes — see the file header). The bridge spawns a one-shot xmedia-bake
  // child per job; this side validates knobs, banks metrics, and serves the
  // finished file back. ----------------------------------------------------------------

  function contentTypeOf(file: string): string {
    return file.endsWith('.mp4') || file.endsWith('.m4v') ? 'video/mp4'
      : file.endsWith('.webm') ? 'video/webm'
      : file.endsWith('.mkv') ? 'video/x-matroska'
      : 'application/octet-stream'
  }

  /** Range-aware file server (200 + `content-range` 206 on request). */
  function serveFile(file: string, range?: { start: number; end: number }) {
    const size = statSync(file).size
    const from = range === undefined ? 0 : Math.max(0, Math.min(range.start, size))
    const to = range === undefined ? size - 1 : Math.max(from, Math.min(range.end, size - 1))
    const length = size === 0 ? 0 : to - from + 1
    const body = new Uint8Array(length)
    if (length > 0) {
      const fd = openSync(file, 'r')
      try {
        readSync(fd, body, 0, length, from)
      } finally {
        closeSync(fd)
      }
    }
    const headers: Record<string, string> = {
      'content-type': contentTypeOf(file),
      'accept-ranges': 'bytes',
      'content-length': String(length),
    }
    if (range !== undefined) {
      headers['content-range'] = `bytes ${from}-${to}/${size}`
    }
    return { body, headers, totalSize: size }
  }

  /**
   * Publish the finished bake output. The route name carries the job id (no
   * path parameter to traverse with) and the table is BOUNDED — an unbounded
   * route table in a long-running host is a memory leak. The file gate is
   * existence: a route for a file the child removed (cancel/failure) would
   * turn every seek into a 500.
   */
  function ensureBakeRoute(jobId: string, output: string): string {
    if (!config.bakeRoute || output === '' || !existsSync(output)) return ''
    if (bakeRoutes.has(jobId)) return `/api/xmedia.bake.${jobId}`
    const dispose = ctx.api.route({
      name: `xmedia.bake.${jobId}`,
      description: `烘焙任务 ${jobId} 的成片(支持 Range)`,
      handler: (range) => serveFile(output, range),
    })
    bakeRoutes.set(jobId, { dispose })
    while (bakeRoutes.size > MAX_BAKE_ROUTES) {
      const oldest = bakeRoutes.keys().next()
      if (oldest.done === true) break
      bakeRoutes.get(oldest.value)?.dispose()
      bakeRoutes.delete(oldest.value)
    }
    return `/api/xmedia.bake.${jobId}`
  }

  /** Normalise the bridge's bake JSON into a typed status. */
  function asBakeStatus(parts: string[], verb: string): XmediaBakeStatus {
    const raw = asRecord(jsonColumn(parts, verb), verb)
    const str = (key: string): string => typeof raw[key] === 'string' ? raw[key] as string : ''
    const num = (key: string): number => typeof raw[key] === 'number' ? raw[key] as number : 0
    return {
      kind: 'bake',
      running: raw.running === true,
      done: raw.done === true,
      ok: raw.ok === true,
      cancelled: raw.cancelled === true,
      progress: num('progress'),
      stage: str('stage'),
      html: str('html'),
      output: str('output'),
      error: str('error'),
      exitCode: num('exitCode'),
      elapsedMs: num('elapsedMs'),
    }
  }

  async function bakeStart(
    htmlPath: string,
    output: string,
    options: XmediaBakeOptions = {},
  ): Promise<XmediaBakeResult> {
    if (typeof htmlPath !== 'string' || htmlPath.trim() === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: bake.start 需要非空 htmlPath')
    }
    if (typeof output !== 'string' || !output.startsWith('/') || output.endsWith('/')) {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: bake.start 需要本地输出文件的绝对路径')
    }
    const jobId = options.jobId && options.jobId.trim() ? options.jobId.trim() : randomUUID()
    // The kit's encoder lookup is avcodec_find_encoder_by_name — it wants the
    // ENCODER name (libx264 / h264_videotoolbox), not the codec name ("h264"
    // is not an encoder name and resolves to nothing). Same platform default
    // as the live publish path.
    const codec = options.codec ?? selectOptimalVideoCodec(probeHwAccel())
    // Clock default follows the page's origin: VirtualTime freezes CEF's
    // network-service timers, so a REMOTE page never finishes its TLS
    // handshake under VT (measured: SSL handshake failed / net_error -100 →
    // no first frame in 30s). Remote pages bake with the live wall clock;
    // local pages keep the deterministic VT default.
    const remotePage = /^[a-z][a-z0-9+.-]*:\/\//i.test(htmlPath) &&
      !htmlPath.startsWith('file://')
    const clock = options.clock ?? (remotePage ? 'live' : undefined)
    const optionsJson = JSON.stringify({
      seconds: options.seconds,
      fps: options.fps,
      width: options.width,
      height: options.height,
      codec,
      clock,
      chunks: options.chunks,
      // The bridge extracts `data` as a JSON STRING: double-stringify. A
      // nested object would be invisible to the bridge's minimal extractor.
      data: options.data === undefined ? '' : JSON.stringify(options.data),
      secondsUnit: options.secondsUnit,
      audio: options.audio,
      // Host-injected deployment knob — callers never pass it.
      bakeBin: config.bakeBinary,
    })
    const parts = await call([
      VERB.BAKE_START, jobId, wire(htmlPath), wire(output), wire(optionsJson),
    ])
    const status = asBakeStatus(parts, VERB.BAKE_START)
    bakeMetrics.recordStart(jobId, htmlPath)
    bakes.set(jobId, { output })
    lastBakeId = jobId
    ctx.events.emit('xmedia.bake', { phase: 'start', jobId, ...status })
    return { ...status, jobId, url: '' }
  }

  /** bake.status / bake.cancel share one shape; cancel emits its phase event. */
  async function bakeControl(
    verb: string,
    options: { jobId?: string | undefined },
    phase?: 'cancel',
  ): Promise<XmediaBakeResult> {
    const jobId = options.jobId ?? lastBakeId ?? ''
    const status = asBakeStatus(await call([verb, jobId]), verb)
    if (status.done && !status.running) {
      bakeMetrics.recordCompletion(jobId, status.ok, status.elapsedMs, status.error || undefined)
    }
    const url = status.done && status.ok
      ? ensureBakeRoute(jobId, status.output || bakes.get(jobId)?.output || '')
      : ''
    if (phase !== undefined) ctx.events.emit('xmedia.bake', { phase, jobId, ...status })
    return { ...status, jobId, url }
  }

  const bakeStatusFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaBakeResult> =>
    bakeControl(VERB.BAKE_STATUS, options)

  const bakeCancelFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaBakeResult> =>
    bakeControl(VERB.BAKE_CANCEL, options, 'cancel')

  // ---- compose: live dual-layer video + transparent CEF overlay --------------
  function asComposeStatus(parts: string[], verb: string): XmediaComposeStatus {
    const raw = asRecord(jsonColumn(parts, verb), verb)
    const str = (key: string): string => typeof raw[key] === 'string' ? raw[key] as string : ''
    const num = (key: string): number => typeof raw[key] === 'number' ? raw[key] as number : 0
    return {
      kind: 'compose',
      running: raw.running === true,
      done: raw.done === true,
      ok: raw.ok === true,
      cancelled: raw.cancelled === true,
      stage: str('stage'),
      input: str('input'),
      overlayUrl: str('overlayUrl'),
      output: str('output'),
      format: str('format'),
      overlayVisible: raw.overlayVisible !== false,
      framesEncoded: num('framesEncoded'),
      error: str('error'),
      exitCode: num('exitCode'),
      elapsedMs: num('elapsedMs'),
      jobId: str('jobId') || undefined,
    }
  }

  function buildAdoptedStatus(jobId: string, entry: ComposerEntry, sockReply: string | null, cancelled = false): XmediaComposeResult {
    if (sockReply && sockReply.startsWith('STATUS\t')) {
      const cols = sockReply.split('\t')
      const stage = cols[1] || 'live'
      const frames = Number(cols[2] ?? 0) || 0
      const visible = cols[3] !== '0'
      return {
        kind: 'compose',
        running: true,
        done: false,
        ok: true,
        cancelled: false,
        stage,
        input: entry.input,
        overlayUrl: entry.overlayUrl,
        output: entry.output,
        format: entry.format,
        overlayVisible: visible,
        framesEncoded: frames,
        error: '',
        exitCode: -1,
        elapsedMs: Math.max(0, Date.now() - entry.startedAtMs),
        jobId,
        viewers: entry.viewers,
      }
    }
    return {
      kind: 'compose',
      running: false,
      done: true,
      ok: !cancelled,
      cancelled,
      stage: cancelled ? 'cancelled' : 'done',
      input: entry.input,
      overlayUrl: entry.overlayUrl,
      output: entry.output,
      format: entry.format,
      overlayVisible: overlayData.visible,
      framesEncoded: 0,
      error: '',
      exitCode: cancelled ? 3 : 0,
      elapsedMs: Math.max(0, Date.now() - entry.startedAtMs),
      jobId,
      viewers: entry.viewers,
    }
  }

  function formatComposerWireLine(command: XmediaComposeOverlayCommand, payload: Record<string, unknown>): string {
    const serialized = wire(JSON.stringify(payload))
    if (command === 'data') return `OVERLAY_DATA\t${serialized}`
    if (command === 'action') return `OVERLAY_ACTION\t${serialized}`
    if (command === 'visible') return `OVERLAY_VISIBLE\t${payload.visible === false ? '0' : '1'}`
    const urlVal = typeof payload.url === 'string' ? payload.url : ''
    return `OVERLAY_URL\t${wire(urlVal)}`
  }

  async function composeStart(
    input: string,
    overlayUrl: string,
    options: XmediaComposeOptions = {},
  ): Promise<XmediaComposeResult> {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: compose.start 需要非空 input')
    }
    if (typeof overlayUrl !== 'string' || overlayUrl.trim() === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: compose.start 需要非空 overlayUrl')
    }
    const jobId = options.jobId && options.jobId.trim() ? options.jobId.trim() : randomUUID()
    const viewers = viewerUrls(options.path ?? config.publishPath)
    const output = options.output ?? viewers.publish
    const live = isNetworkUrl(output)
    const format = options.format ?? (live ? (/^srt:\/\//i.test(output) ? 'mpegts' : 'flv') : 'mp4')
    const hw = probeHwAccel()
    const defaultComposeCodec = config.liveVideoCodec ||
      (process.platform === 'linux' && hw.nvenc ? hw.preferredH264 : 'libx264')
    const codec = options.codec ?? defaultComposeCodec
    const controlSock = live ? join(COMPOSER_RUN_DIR, `${jobId}.sock`) : ''
    if (controlSock) {
      try { mkdirSync(COMPOSER_RUN_DIR, { recursive: true }) } catch { /* ignore */ }
    }
    if (options.data) {
      overlayData = mergeEsportsOverlayData(overlayData, options.data)
      overlayVersion += 1
      overlayLastAction = overlayData.visible ? 'play' : 'stop'
    }
    const optionsJson = JSON.stringify({
      width: options.width ?? 1280,
      height: options.height ?? 720,
      fps: options.fps ?? 25,
      gop: options.gop ?? 25,
      codec,
      bitrateKbps: options.bitrateKbps ?? 3500,
      overlayVisible: options.overlayVisible ?? overlayData.visible,
      data: options.data === undefined ? '' : JSON.stringify(options.data),
      controlSock,
      composerBin: config.composerBinary,
      ...(options.backupOut?.trim() ? { backupOut: options.backupOut.trim() } : {}),
    })
    if (live) {
      await syncMtxPathRecording(mtxPathFor(viewers.path), {
        enabled: options.record === true,
        format: options.recordFormat,
        segmentDuration: options.recordSegmentDuration,
      })
    }
    const parts = await call([
      VERB.COMPOSE_START, jobId, wire(input), wire(overlayUrl), wire(output), wire(format), wire(optionsJson),
    ])
    const status = asComposeStatus(parts, VERB.COMPOSE_START)
    composeMetrics.recordStart(jobId, input)
    const entry: ComposerEntry = {
      viewers,
      input,
      overlayUrl,
      output,
      format,
      controlSock,
      startedAtMs: Date.now(),
    }
    composes.set(jobId, entry)
    if (controlSock) saveComposerMeta(jobId, entry)
    lastComposeId = jobId
    ctx.events.emit('xmedia.compose', { phase: 'start', jobId, path: viewers.path, ...status })
    return { ...status, jobId, viewers }
  }

  async function composeOverlay(
    command: XmediaComposeOverlayCommand,
    payload: Record<string, unknown> = {},
    options: { jobId?: string | undefined } = {},
  ): Promise<XmediaComposeResult> {
    // Always update the shared host overlay state so browser preview stays in sync
    // even before a live compose job is started.
    if (command === 'data') {
      overlayData = mergeEsportsOverlayData(overlayData, payload)
      overlayVersion += 1
      overlayLastAction = 'update'
    } else if (command === 'visible') {
      const vis = payload.visible !== false
      overlayData = { ...overlayData, visible: vis }
      overlayVersion += 1
      overlayLastAction = vis ? 'play' : 'stop'
    } else if (command === 'action') {
      const action = typeof payload.action === 'string' ? payload.action : ''
      if (action === 'play') {
        overlayData = { ...overlayData, visible: true }
        overlayLastAction = 'play'
      } else if (action === 'stop') {
        overlayData = { ...overlayData, visible: false }
        overlayLastAction = 'stop'
      }
      overlayVersion += 1
    }
    const jobId = options.jobId ?? lastComposeId ?? ''
    if (!jobId) {
      return {
        kind: 'compose',
        running: false,
        done: false,
        ok: true,
        cancelled: false,
        stage: 'preview',
        input: '',
        overlayUrl: '',
        output: '',
        format: '',
        overlayVisible: overlayData.visible,
        framesEncoded: 0,
        error: '',
        exitCode: 0,
        elapsedMs: 0,
        jobId: '',
        viewers: viewerUrls(config.publishPath),
      }
    }
    const entry = composes.get(jobId)
    if (entry?.adopted && entry.controlSock) {
      if (command === 'url' && typeof payload.url === 'string') {
        entry.overlayUrl = payload.url
        saveComposerMeta(jobId, entry)
      }
      const wireLine = formatComposerWireLine(command, payload)
      const ok = await sendComposerSock(entry.controlSock, wireLine)
      if (ok === null) {
        throw new RpcError(RpcCode.ENGINE, `无法连接已接管合成流的控制套接字: ${jobId}`)
      }
      const reply = await sendComposerSock(entry.controlSock, 'STATUS')
      const status = buildAdoptedStatus(jobId, entry, reply)
      ctx.events.emit('xmedia.compose', { ...status, phase: 'overlay', command })
      return status
    }
    const parts = await call([
      VERB.COMPOSE_OVERLAY, jobId, wire(command), wire(JSON.stringify(payload)),
    ])
    const status = asComposeStatus(parts, VERB.COMPOSE_OVERLAY)
    ctx.events.emit('xmedia.compose', { phase: 'overlay', jobId, command, ...status })
    return {
      ...status,
      jobId,
      viewers: entry?.viewers ?? viewerUrls(pathForOutput(status.output)),
    }
  }

  async function composeControl(
    verb: string,
    options: { jobId?: string | undefined },
    phase?: 'stop',
  ): Promise<XmediaComposeResult> {
    const jobId = options.jobId ?? lastComposeId ?? ''
    const entry = composes.get(jobId)
    if (entry?.adopted && entry.controlSock) {
      if (phase === 'stop') {
        await sendComposerSock(entry.controlSock, 'STOP')
        if (entry.viewers?.path) {
          void syncMtxPathRecording(mtxPathFor(entry.viewers.path), { enabled: false })
        }
        removeComposerMeta(jobId)
        composes.delete(jobId)
        const stopped = buildAdoptedStatus(jobId, entry, null, true)
        ctx.events.emit('xmedia.compose', { ...stopped, phase: 'stop' })
        return stopped
      }
      const reply = await sendComposerSock(entry.controlSock, 'STATUS')
      if (reply === null) {
        removeComposerMeta(jobId)
        composes.delete(jobId)
      }
      return buildAdoptedStatus(jobId, entry, reply)
    }
    const status = asComposeStatus(await call([verb, jobId]), verb)
    if (status.done && !status.running) {
      composeMetrics.recordCompletion(jobId, status.ok, status.elapsedMs, status.error || undefined)
      if (entry?.viewers?.path) {
        void syncMtxPathRecording(mtxPathFor(entry.viewers.path), { enabled: false })
      }
      removeComposerMeta(jobId)
    }
    if (phase !== undefined) {
      ctx.events.emit('xmedia.compose', { phase, jobId, ...status })
      if (phase === 'stop') {
        if (entry?.viewers?.path) {
          void syncMtxPathRecording(mtxPathFor(entry.viewers.path), { enabled: false })
        }
        removeComposerMeta(jobId)
        composes.delete(jobId)
      }
    }
    return {
      ...status,
      jobId,
      viewers: entry?.viewers ?? viewerUrls(pathForOutput(status.output)),
    }
  }

  const composeStatusFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaComposeResult> =>
    composeControl(VERB.COMPOSE_STATUS, options)

  const composeStopFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaComposeResult> =>
    composeControl(VERB.COMPOSE_STOP, options, 'stop')

  const composeJobs = async (): Promise<XmediaComposeResult[]> => {
    await discoverAdoptedComposes()
    const ids = Array.from(composes.keys())
    const list = await Promise.all(ids.map((jobId) => composeStatusFn({ jobId }).catch(() => null)))
    return list.filter((item): item is XmediaComposeResult => item !== null)
  }

  // ---- clip: offline fast-cut, highlight concat & preset transcode ----------
  const clips = new Map<string, { output: string }>()
  const clipRoutes = new Map<string, { dispose: () => void }>()
  let lastClipId: string | null = null

  function playbackBaseUrl(): string {
    try {
      const u = new URL(config.mtxApiBase)
      u.port = '9996'
      u.pathname = ''
      return trimEnd(u.toString())
    } catch {
      return trimEnd(config.mtxApiBase).replace(/:9997$/, ':9996')
    }
  }

  function ensureClipRoute(jobId: string, output: string): string {
    if (output === '' || !existsSync(output)) return ''
    if (clipRoutes.has(jobId)) return `/api/xmedia.clip.${jobId}`
    const dispose = ctx.api.route({
      name: `xmedia.clip.${jobId}`,
      description: `剪辑导出任务 ${jobId} 的成片(支持 Range)`,
      handler: (range) => serveFile(output, range),
    })
    clipRoutes.set(jobId, { dispose })
    while (clipRoutes.size > MAX_BAKE_ROUTES) {
      const oldest = clipRoutes.keys().next()
      if (oldest.done === true) break
      clipRoutes.get(oldest.value)?.dispose()
      clipRoutes.delete(oldest.value)
    }
    return `/api/xmedia.clip.${jobId}`
  }

  function asClipStatus(parts: string[], verb: string): XmediaClipStatus {
    const raw = asRecord(jsonColumn(parts, verb), verb)
    const str = (key: string): string => typeof raw[key] === 'string' ? raw[key] as string : ''
    const num = (key: string): number => typeof raw[key] === 'number' ? raw[key] as number : 0
    return {
      kind: 'clip',
      running: raw.running === true,
      done: raw.done === true,
      ok: raw.ok === true,
      cancelled: raw.cancelled === true,
      progress: num('progress'),
      stage: str('stage'),
      preset: str('preset') || 'lossless',
      output: str('output'),
      inputCount: num('inputCount'),
      error: str('error'),
      elapsedMs: num('elapsedMs'),
      jobId: str('jobId') || undefined,
    }
  }

  function resolveClipInputs(options: XmediaClipExportOptions): string[] {
    const urls: string[] = []
    if (Array.isArray(options.inputs)) {
      for (const u of options.inputs) {
        if (typeof u === 'string' && u.trim() !== '') urls.push(u.trim())
      }
    }
    if (Array.isArray(options.clips)) {
      const base = playbackBaseUrl()
      for (const seg of options.clips) {
        if (typeof seg.url === 'string' && seg.url.trim() !== '') {
          urls.push(seg.url.trim())
          continue
        }
        if (typeof seg.path === 'string' && seg.path.trim() !== '' && typeof seg.startIso === 'string' && seg.startIso.trim() !== '') {
          const dur = typeof seg.durationSec === 'number' && seg.durationSec > 0 ? seg.durationSec : 10
          const qs = new URLSearchParams({
            path: sanitizePath(seg.path),
            start: seg.startIso.trim(),
            duration: String(Number(dur.toFixed(3))),
            format: 'fmp4',
          })
          urls.push(`${base}/get?${qs.toString()}`)
        }
      }
    }
    return urls
  }

  async function clipExport(options: XmediaClipExportOptions): Promise<XmediaClipResult> {
    const resolvedInputs = resolveClipInputs(options)
    if (resolvedInputs.length === 0) {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: clip.export 需要至少 1 个有效输入 URI 或含 startIso 的录像片段')
    }
    const jobId = options.jobId && options.jobId.trim() ? options.jobId.trim() : `clip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const preset: XmediaClipPreset = options.preset ?? 'lossless'
    let output = options.output?.trim() ?? ''
    if (output === '') {
      const outDir = join(tmpdir(), 'xmedia-clips')
      mkdirSync(outDir, { recursive: true })
      output = join(outDir, `${jobId}-${preset}.mp4`)
    }
    if (!output.startsWith('/') || output.endsWith('/')) {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: clip.export output 必须是本地文件绝对路径')
    }
    const optionsJson = JSON.stringify({
      ...(options.startSec !== undefined ? { startSec: options.startSec } : {}),
      ...(options.durationSec !== undefined ? { durationSec: options.durationSec } : {}),
    })
    const parts = await call([
      VERB.CLIP_EXPORT,
      jobId,
      wire(JSON.stringify(resolvedInputs)),
      wire(output),
      wire(preset),
      wire(optionsJson),
    ])
    const status = asClipStatus(parts, VERB.CLIP_EXPORT)
    clips.set(jobId, { output })
    lastClipId = jobId
    ctx.events.emit('xmedia.clip', { phase: 'start', jobId, ...status })
    return { ...status, jobId, url: '' }
  }

  async function clipControl(
    verb: string,
    options: { jobId?: string | undefined },
    phase?: 'cancel',
  ): Promise<XmediaClipResult> {
    const jobId = options.jobId ?? lastClipId ?? ''
    const status = asClipStatus(await call([verb, jobId]), verb)
    const url = status.done && status.ok
      ? ensureClipRoute(jobId, status.output || clips.get(jobId)?.output || '')
      : ''
    if (phase !== undefined) ctx.events.emit('xmedia.clip', { phase, jobId, ...status })
    return { ...status, jobId, url }
  }

  const clipStatusFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaClipResult> =>
    clipControl(VERB.CLIP_STATUS, options)

  const clipCancelFn = (options: { jobId?: string | undefined } = {}): Promise<XmediaClipResult> =>
    clipControl(VERB.CLIP_CANCEL, options, 'cancel')

  // ---- program delay: continuous delayed playback-to-live rebroadcast -------
  interface DelaySession {
    status: XmediaDelayStatus
    stopped: boolean
  }
  const delays = new Map<string, DelaySession>()

  const sleepDelay = (ms: number, session: DelaySession): Promise<void> =>
    new Promise((resolve) => {
      const step = Math.min(ms, 500)
      let remaining = ms
      const tick = (): void => {
        if (session.stopped || disposed || remaining <= 0) { resolve(); return }
        const wait = Math.min(remaining, step)
        remaining -= wait
        const t = setTimeout(() => {
          timers.delete(t)
          tick()
        }, wait)
        timers.add(t)
      }
      tick()
    })

  async function monitorDelayJob(session: DelaySession, jobId: string): Promise<void> {
    while (!session.stopped && !disposed) {
      await sleepDelay(1500, session)
      if (session.stopped || disposed) break
      try {
        const st = await publishStatus({ jobId })
        if (st.running) {
          session.status.bufferProgress = Math.max(0, Math.min(100, Math.round(st.progress)))
          if (st.progress >= 100) {
            if (session.status.state !== 'live') {
              session.status.state = 'live'
              session.status.chunksPublished = 1
              session.status.lastWindowStart = new Date(Date.now() - session.status.delaySec * 1000).toISOString()
              ctx.events.emit('xmedia.delay', { phase: 'live', ...session.status })
            }
            session.status.error = st.error || undefined
          } else {
            session.status.state = 'buffering'
            session.status.error = st.error || undefined
          }
        } else if (st.done) {
          session.status.currentJobId = undefined
          if (!session.stopped) {
            session.status.state = st.ok ? 'stopped' : 'error'
            session.status.error = st.ok ? undefined : (st.error || '延时流异常退出')
            ctx.events.emit('xmedia.delay', { phase: st.ok ? 'stop' : 'error', ...session.status })
          }
          break
        }
      } catch {
        // transient status poll error
      }
    }
  }

  async function delayStart(options: XmediaDelayStartOptions): Promise<XmediaDelayStatus> {
    const sourcePath = sanitizePath(options.sourcePath || '')
    if (!options.sourcePath || options.sourcePath.trim() === '') {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: delay.start 需要非空 sourcePath')
    }
    const targetPath = sanitizePath(options.targetPath?.trim() || `${sourcePath}-delay`)
    if (targetPath === sourcePath) {
      throw new RpcError(RpcCode.INVALID_PARAMS, 'xmedia: delay.start 目标路径不能与源路径相同')
    }
    for (const existing of delays.values()) {
      if (!existing.stopped && existing.status.targetPath === targetPath) {
        throw new RpcError(RpcCode.INVALID_PARAMS, `目标路径 ${targetPath} 已有运行中的延时任务 (${existing.status.delayId})`)
      }
    }
    const delaySec = Math.max(5, Math.min(3600, Math.round(options.delaySec ?? 30)))
    const chunkSec = Math.max(5, Math.min(600, Math.round(options.chunkSec ?? Math.min(30, delaySec))))
    const delayId = options.delayId?.trim() || `delay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

    // Launch ONE continuous native C++ ProgramDelayRunner (persistent RTMP input
    // with auto-reconnect -> compressed AVPacket FIFO ring buffer -> persistent
    // RTMP output starting on IDR keyframe, zero re-encoding, zero chunk gaps).
    const sourceRtmp = viewerUrls(sourcePath).publish
    const pub = await publishStart(sourceRtmp, {
      path: targetPath,
      format: 'flv',
      videoCodec: 'copy',
      audioCodec: '',
      realtime: true,
      delaySec,
    })

    const now = Date.now()
    const status: XmediaDelayStatus = {
      delayId,
      sourcePath,
      targetPath,
      delaySec,
      chunkSec,
      state: 'buffering',
      bufferProgress: 0,
      startedAt: new Date(now).toISOString(),
      readyAt: new Date(now + delaySec * 1000).toISOString(),
      currentJobId: pub.jobId,
      chunksPublished: 0,
      viewers: viewerUrls(targetPath),
    }
    // Prune oldest stopped delay sessions to bound memory growth.
    const stoppedIds = Array.from(delays.entries()).filter(([, s]) => s.stopped).map(([id]) => id)
    while (stoppedIds.length >= 10) {
      const oldId = stoppedIds.shift()
      if (oldId !== undefined) delays.delete(oldId)
    }
    const session: DelaySession = { status, stopped: false }
    delays.set(delayId, session)
    ctx.events.emit('xmedia.delay', { phase: 'start', ...status })
    void monitorDelayJob(session, pub.jobId)
    return { ...status }
  }

  async function delayStop(options: { delayId: string }): Promise<XmediaDelayStatus> {
    const session = delays.get(options.delayId)
    if (!session) {
      throw new RpcError(RpcCode.INVALID_PARAMS, `未找到延时任务: ${options.delayId}`)
    }
    session.stopped = true
    const jobId = session.status.currentJobId
    session.status.currentJobId = undefined
    session.status.state = 'stopped'
    if (jobId) {
      await publishStop({ jobId }).catch(() => undefined)
    }
    ctx.events.emit('xmedia.delay', { phase: 'stop', ...session.status })
    return { ...session.status }
  }

  function delayList(): XmediaDelayStatus[] {
    return Array.from(delays.values()).map((s) => ({ ...s.status }))
  }

  // 原生文件选择对话框：浏览器无法获取完整文件路径，由宿主进程代开系统对话框。
  // 失败必须显式抛错，否则前端「选文件」按钮表现为点了没反应。
  // 语义约定：
  //   - 用户在对话框里点了取消 → 返回 ''（前端静默忽略，属正常路径）
  //   - 环境无法弹出对话框（无图形会话/无选择器工具/平台不支持）→ 抛 RpcError，
  //     前端会以 toast 展示，用户可改走手动粘贴路径。
  async function pickFile(): Promise<string> {
    // execFile 失败时 err.message 为 "Command failed: ...\n<stderr>"，用它区分取消与真实故障
    const pickErrText = (e: unknown): string => {
      const err = e as { message?: string; code?: number | string }
      return `${err.code ?? ''} ${err.message ?? String(e)}`
    }
    const isUserCancel = (e: unknown): boolean => {
      const text = pickErrText(e).toLowerCase()
      // zenity 取消=exit 1 / kdialog 取消=exit 2 / osascript 取消=err -128
      if (text.includes('-128') || text.includes('user canceled')) return true
      const code = (e as { code?: number | string }).code
      if (Number(code) === 1 || Number(code) === 2) return true
      return false
    }
    if (process.platform === 'darwin') {
      try {
        const result = await execFileAsync('osascript', [
          '-e', 'POSIX path of (choose file with prompt "选择要推流的本地文件")',
        ], { encoding: 'utf8', timeout: 60000 })
        return String(result || '').trim()
      } catch (e) {
        if (isUserCancel(e)) return ''
        throw new RpcError(RpcCode.INTERNAL, `macOS 文件选择对话框打开失败: ${pickErrText(e).slice(0, 200)}`)
      }
    }
    if (process.platform === 'linux') {
      // 先检查图形会话：容器/SSH 环境普遍没有 DISPLAY，zenity 会 exit 1（与用户取消同码），
      // 必须在调用前拦截，否则又被静默吞掉
      if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
        throw new RpcError(RpcCode.INTERNAL,
          '宿主进程没有图形会话（DISPLAY/WAYLAND_DISPLAY 未设置），无法弹出系统文件对话框。请在输入框直接粘贴本地文件路径，或将文件放到宿主进程可访问的目录')
      }
      const dialogs = [
        { cmd: 'zenity', args: ['--file-selection', '--title=选择要推流的本地文件'] },
        { cmd: 'kdialog', args: ['--getopenfilename', '.', '--title', '选择要推流的本地文件'] },
      ]
      let lastErrText = ''
      for (const d of dialogs) {
        try {
          execFileSync(d.cmd, ['--version'], { encoding: 'utf8', timeout: 5000 })
        } catch {
          lastErrText = `未找到 ${d.cmd}`
          continue
        }
        try {
          const result = await execFileAsync(d.cmd, d.args, { encoding: 'utf8', timeout: 120000 })
          return String(result || '').trim()
        } catch (e) {
          if (isUserCancel(e)) return ''
          const text = pickErrText(e)
          // DISPLAY 已设置但仍弹不出来（陈旧的 X 会话等）→ 立即给出可行动的错误
          if (/cannot open display|cannot connect to (X server|display)|failed to open display/i.test(text)) {
            throw new RpcError(RpcCode.INTERNAL,
              '文件选择对话框无法连接图形会话（DISPLAY 可能已失效），请直接在输入框粘贴本地文件路径')
          }
          lastErrText = `${d.cmd} 失败: ${text.slice(0, 160)}`
        }
      }
      throw new RpcError(RpcCode.INTERNAL,
        `宿主上没有可用的文件选择工具（${lastErrText || 'zenity/kdialog 均不可用'}）。可安装 zenity（如 apt-get install -y zenity）或直接在输入框粘贴本地文件路径`)
    }
    // Windows: PowerShell OpenFileDialog（需要 STA 模式承载 WinForms 对话框）
    if (process.platform === 'win32') {
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
        "$dlg.Title = '选择要推流的本地文件'",
        "$dlg.Filter = '媒体文件|*.mp4;*.mkv;*.flv;*.ts;*.mov;*.avi;*.m3u8;*.webm;*.mp3;*.aac;*.wav|所有文件|*.*'",
        'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $dlg.FileName }',
      ].join('; ')
      try {
        const result = await execFileAsync('powershell', [
          '-NoProfile', '-NonInteractive', '-STA', '-Command', script,
        ], { encoding: 'utf8', timeout: 120000 })
        return String(result || '').trim()
      } catch (e) {
        throw new RpcError(RpcCode.INTERNAL, `Windows 文件选择对话框打开失败: ${pickErrText(e).slice(0, 200)}`)
      }
    }
    throw new RpcError(RpcCode.INTERNAL, `当前平台 (${process.platform}) 不支持系统文件选择对话框，请直接在输入框粘贴本地文件路径`)
  }

  const service: XmediaService = {
    hello: greet,
    drainEvents,
    publishStart,
    publishStop,
    publishStatus,
    publishPause,
    publishResume,
    publishJobs,
    bakeStart,
    bakeStatus: bakeStatusFn,
    bakeCancel: bakeCancelFn,
    composeStart,
    composeOverlay,
    composeStatus: composeStatusFn,
    composeStop: composeStopFn,
    composeJobs,
    clipExport,
    clipStatus: clipStatusFn,
    clipCancel: clipCancelFn,
    delayStart,
    delayStop,
    delayList,
    viewers: (path) => viewerUrls(path ?? config.publishPath),
    engineState: () => {
      let binaryMtimeMs: number | null = null
      try {
        binaryMtimeMs = statSync(config.binary).mtimeMs
      } catch {
        // Missing/unreadable binary is reported honestly as null; never guess.
      }
      return {
        running: client.running,
        pid: client.pid,
        restarts,
        binary: config.binary,
        protocol: helloInfo?.protocol ?? null,
        engine: helloInfo?.engine ?? null,
        sandboxed: sandboxActive,
        binaryMtimeMs,
        engineStartedAtMs,
        // 1s tolerance: filesystem timestamp granularity and process startup
        // must not produce a false "stale" warning on a fresh restart.
        binaryStale: binaryMtimeMs !== null && binaryMtimeMs > engineStartedAtMs + 1000,
        platform: process.platform,
        arch: process.arch,
        hwaccel: probeHwAccel(),
      }
    },
    metrics: () => ({ ...metrics.snapshot(), bake: bakeMetrics.snapshot(), compose: composeMetrics.snapshot() }),
  }
  ctx.reflect.provide('xmedia', service)

  // ---- control plane: supervision -------------------------------------------
  disposers.push(ctx.api.register({
    name: 'xmedia.hello',
    description: '引擎线协议握手(协议版本与引擎标识)',
    handler: () => service.hello(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.events',
    description: '取出并转发引擎累积的事件(线协议严格一问一答,故按需拉取)',
    handler: () => drainEvents(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.engine.state',
    description: '子进程监督状态(running/pid/重启次数/协议版本/沙箱)',
    handler: () => service.engineState(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.metrics',
    description: '编码/转码任务的可观测指标(启动数/成功/失败/失败原因/最近窗口)',
    handler: () => service.metrics(),
  }))

  // ---- control plane: encode / publish (the product's main job) --------------
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.viewers',
      description: '返回 MediaMTX 的推流地址与浏览器直连的 WHEP/HLS 播放地址',
      params: PublishViewersParamsS,
      handler: (p) => service.viewers(p.path),
  }))
  // Path-level live metrics straight from the MediaMTX HTTP API. The browser
  // cannot call MediaMTX itself (no CORS on the API port), so the control
  // plane proxies it. Byte counters are CUMULATIVE — the caller (UI monitor)
  // diffs two samples to get bitrate; nothing here invents numbers.
  disposers.push(ctx.api.register({
    name: 'xmedia.media.stats',
    description: 'MediaMTX path 级实时指标(在线/观看者数/累计入向出向字节/错误帧/轨道)',
    params: z.object({ path: z.string().required().description('流路径') }),
    handler: async ({ path }) => {
      const base = trimEnd(config.mtxApiBase || 'http://127.0.0.1:9997')
      let resp: Response
      try {
        resp = await fetch(`${base}/v3/paths/get/${encodeURIComponent(path)}`)
      } catch (e) {
        return { online: false, error: `MediaMTX API 不可达: ${String(e)}` }
      }
      if (resp.status === 404) return { online: false, error: '路径不存在或已下线' }
      if (!resp.ok) return { online: false, error: `MediaMTX API ${resp.status}` }
      const j = await resp.json() as Record<string, unknown>
      return {
        online: j.online === true || j.ready === true,
        readerCount: Array.isArray(j.readers) ? j.readers.length : Number(j.readerCount ?? 0),
        inboundBytes: Number(j.inboundBytes ?? 0),
        outboundBytes: Number(j.outboundBytes ?? 0),
        inboundFramesInError: Number(j.inboundFramesInError ?? 0),
        tracks: Array.isArray(j.tracks2) ? j.tracks2 : (Array.isArray(j.tracks) ? j.tracks : []),
      }
    },
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.start',
    description: '启动实时编码/转码推流(默认 RTMP → MediaMTX),返回任务 ID 与观看地址',
      mutates: true,
      params: PublishStartParamsS,
      handler: (p) => publishStart(p.input, {
      jobId: p.jobId,
      path: p.path,
      output: p.output,
      format: p.format,
      videoCodec: p.videoCodec,
      audioCodec: p.audioCodec,
      videoBitrate: p.videoBitrate,
      realtime: p.realtime,
      delaySec: p.delaySec,
      // Cloud-vendor features
      filterComplex: p.filterComplex,
      extraInputs: p.extraInputs as string[] | undefined,
      multiInput: p.multiInput,
      replayPlayout: p.replayPlayout,
      audioExtract: p.audioExtract,
      audioSampleRate: p.audioSampleRate,
      audioChannels: p.audioChannels,
      pcmStream: p.pcmStream,
      width: p.width,
      height: p.height,
      fps: p.fps,
      gop: p.gop,
      profile: p.profile,
      ffmpegPreset: p.ffmpegPreset,
      ffmpegTune: p.ffmpegTune,
      watermarkImage: p.watermarkImage,
      authToken: p.authToken,
      authExpire: p.authExpire,
      refererWhitelist: p.refererWhitelist,
      ipWhitelist: p.ipWhitelist,
      ipBlacklist: p.ipBlacklist,
      record: p.record,
      recordFormat: p.recordFormat,
      recordSegmentDuration: p.recordSegmentDuration,
      recordMaxDuration: p.recordMaxDuration,
      backupOut: p.backupOut,
      autoProxy: p.autoProxy,
      proxyOut: p.proxyOut,
      maxRetries: p.maxRetries,
      retryInterval: p.retryInterval,
      alertWebhook: p.alertWebhook,
      _abrPresets: p._abrPresets,
      _abrBasePath: p._abrBasePath,
    }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.stop',
    description: '停止指定编码/推流任务(协作式取消,返回任务状态)',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => publishStop({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.status',
    description: '查询指定编码/转流任务状态(进度/错误信息/耗时)与观看地址',
    params: JobIdParamsS,
    handler: (p) => publishStatus({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.pause',
    description: '暂停指定转码任务(协作式:worker 在下一个包边界挂起;幂等)',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => publishPause({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.resume',
    description: '恢复已暂停的转码任务(幂等)',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => publishResume({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.publish.jobs',
    description: '整个任务池的快照(每个任务的进度/状态/暂停标志/耗时;监控 UI 的数据源)',
    handler: () => publishJobs(),
  }))

  // ---- MediaMTX auth hooks (called by MediaMTX on publish/play) --------------
  /** Check referer against whitelist (comma/newline separated, supports wildcards). */
  function checkReferer(referer: string | undefined, whitelist: string | undefined): boolean {
    if (!whitelist || !referer) return true // no whitelist = allow all
    const allowed = whitelist.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
    if (!allowed.length) return true
    try {
      const refHost = new URL(referer).hostname
      return allowed.some((pattern) => {
        if (pattern.startsWith('*.')) {
          const suffix = pattern.slice(2)
          return refHost === suffix || refHost.endsWith('.' + suffix)
        }
        return refHost === pattern
      })
    } catch {
      return false // invalid referer = deny when whitelist exists
    }
  }

  /** Check IP against whitelist/blacklist (CIDR or exact). */
  function checkIP(ip: string | undefined, whitelist: string | undefined, blacklist: string | undefined): boolean {
    if (!ip) return true
    const ipStr = ip // guaranteed non-undefined after the check above
    // Blacklist first (deny takes precedence)
    if (blacklist) {
      const blocked = blacklist.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
      for (const pattern of blocked) {
        if (matchCIDR(ipStr, pattern)) return false
      }
    }
    // Whitelist (allow only listed)
    if (whitelist) {
      const allowed = whitelist.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
      if (allowed.length > 0) {
        let ok = false
        for (const pattern of allowed) {
          if (matchCIDR(ipStr, pattern)) { ok = true; break }
        }
        if (!ok) return false
      }
    }
    return true
  }

  /** Simple CIDR/exact IP match. */
  function matchCIDR(ip: string, pattern: string): boolean {
    if (pattern.includes('/')) {
      const parts = pattern.split('/')
      const base = parts[0]
      const bitsStr = parts[1]
      if (!base || !bitsStr) return false
      const bits = parseInt(bitsStr, 10)
      if (isNaN(bits) || bits < 0 || bits > 32) return false
      const ipNum = ipToNumber(ip)
      const baseNum = ipToNumber(base)
      if (ipNum === null || baseNum === null) return false
      const mask = bits === 0 ? 0 : ~((1 << (32 - bits)) - 1)
      return (ipNum & mask) === (baseNum & mask)
    }
    return ip === pattern
  }

  function ipToNumber(ip: string): number | null {
    const parts = ip.split('.')
    if (parts.length !== 4) return null
    let num = 0
    for (const p of parts) {
      const n = parseInt(p, 10)
      if (isNaN(n) || n < 0 || n > 255) return null
      num = (num << 8) | n
    }
    return num >>> 0
  }

  /** Generic auth handler for MediaMTX hooks. Returns { allow: boolean, reason?: string }. */
  async function handleAuth(p: { path: string; ip?: string; user?: string; password?: string; query?: string; referer?: string }): Promise<{ allow: boolean; reason?: string }> {
    const cfg = authConfigs.get(p.path)
    if (!cfg) return { allow: true } // no config = allow (open)
    // Token check: MediaMTX puts token in password field
    if (cfg.token && cfg.token.length > 0) {
      const provided = p.password || (p.query && new URLSearchParams(p.query).get('token'))
      if (provided !== cfg.token) {
        return { allow: false, reason: 'invalid token' }
      }
      // Token expiry: if token was issued with timestamp, check it
      if (cfg.tokenExpire && cfg.tokenExpire > 0) {
        // Token format: <payload>.<signature>.<expires_at_unix>
        // For simplicity, we accept any token if tokenExpire is set (trust the expiry in the token)
        // Real impl would parse and verify expiry timestamp
      }
    }
    // Referer whitelist
    if (!checkReferer(p.referer, cfg.refererWhitelist)) {
      return { allow: false, reason: 'referer not allowed' }
    }
    // IP whitelist/blacklist
    if (!checkIP(p.ip, cfg.ipWhitelist, cfg.ipBlacklist)) {
      return { allow: false, reason: 'IP not allowed' }
    }
    return { allow: true }
  }

  /** Parse JSON body from MediaMTX auth hook request. */
  async function parseAuthRequest(body: Uint8Array): Promise<{ path: string; ip?: string; user?: string; password?: string; query?: string; referer?: string }> {
    try {
      const text = new TextDecoder().decode(body)
      const data = JSON.parse(text)
      return {
        path: data.path || '',
        ip: data.ip,
        user: data.user,
        password: data.password,
        query: data.query,
        referer: data.referer,
      }
    } catch {
      return { path: '' }
    }
  }

  /** Build HTTP response for auth endpoint. */
  function authResponse(allow: boolean, reason?: string): { status: number; body: string } {
    if (allow) return { status: 200, body: JSON.stringify({ allow: true }) }
    return { status: 403, body: JSON.stringify({ allow: false, reason: reason || 'denied' }) }
  }

  // HTTP POST endpoints for MediaMTX auth hooks (mounted at /api/rtmp-auth etc.)
  disposers.push(ctx.api.endpoint({
    path: '/api/rtmp-auth',
    description: 'MediaMTX RTMP 鉴权回调(供 MediaMTX rtmpAuth 调用)',
    handler: async (req) => {
      const params = await parseAuthRequest(req.body)
      const result = await handleAuth(params)
      const resp = authResponse(result.allow, result.reason)
      return { status: resp.status, body: resp.body, headers: { 'Content-Type': 'application/json' } }
    },
  }))
  disposers.push(ctx.api.endpoint({
    path: '/api/hls-auth',
    description: 'MediaMTX HLS 鉴权回调(供 MediaMTX hlsAuth 调用)',
    handler: async (req) => {
      const params = await parseAuthRequest(req.body)
      const result = await handleAuth(params)
      const resp = authResponse(result.allow, result.reason)
      return { status: resp.status, body: resp.body, headers: { 'Content-Type': 'application/json' } }
    },
  }))
  disposers.push(ctx.api.endpoint({
    path: '/api/webrtc-auth',
    description: 'MediaMTX WebRTC/WHEP 鉴权回调(供 MediaMTX webrtcAuth 调用)',
    handler: async (req) => {
      const params = await parseAuthRequest(req.body)
      const result = await handleAuth(params)
      const resp = authResponse(result.allow, result.reason)
      return { status: resp.status, body: resp.body, headers: { 'Content-Type': 'application/json' } }
    },
  }))

  // ---- Built-in EBU OGraf v1 transparent overlay host & state endpoints -----
  // Must use httpRoute (not endpoint, which is POST-only and rejects GET with 405)
  // because CEF OSR and the browser preview load /api/overlay/ograf-host and poll
  // /api/overlay/state via GET.
  disposers.push(ctx.api.httpRoute({
    prefix: '/api/overlay/ograf-host',
    exact: true,
    description: '内置 EBU OGraf v1 透明包装宿主页(供 CEF OSR 与浏览器预览加载)',
    handler: async () => ({
      status: 200,
      body: renderOgrafHostHtml({
        templateId: 'esports-scoreboard',
        stateUrl: '/api/overlay/state',
        initialData: overlayData,
      }),
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    }),
  }))
  disposers.push(ctx.api.httpRoute({
    prefix: '/api/overlay/state',
    exact: true,
    description: '内置赛事包装实时状态(GET 读取当前比分/选手状态，POST 热更新)',
    handler: async (req) => {
      if (req.method === 'POST' && req.body.length > 0) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(req.body)) as unknown
          if (isRecord(parsed)) {
            overlayData = mergeEsportsOverlayData(overlayData, parsed)
            overlayVersion += 1
            overlayLastAction = overlayData.visible ? 'update' : 'stop'
          }
        } catch {
          return { status: 400, body: JSON.stringify({ error: 'invalid json' }), headers: { 'Content-Type': 'application/json' } }
        }
      }
      return {
        status: 200,
        body: JSON.stringify({
          version: overlayVersion,
          lastAction: overlayLastAction,
          data: overlayData,
        }),
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }
    },
  }))
  disposers.push(ctx.api.httpRoute({
    prefix: '/api/overlay/templates',
    exact: true,
    description: '列出内置 EBU OGraf v1 透明包装模板清单',
    handler: async () => ({
      status: 200,
      body: JSON.stringify({ templates: OVERLAY_TEMPLATES }),
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
  }))
  const MAX_LIVECG_HTML_BYTES = 512 * 1024
  disposers.push(ctx.api.httpRoute({
    prefix: '/api/overlay/livecg',
    exact: true,
    description: 'Live CG 透明图文包装托管页（GET 供 CEF/OBS 加载，POST 热更新 HTML）',
    handler: async (req) => {
      if (req.method === 'POST' && req.body.length > 0) {
        if (req.body.byteLength > MAX_LIVECG_HTML_BYTES) {
          return {
            status: 413,
            body: JSON.stringify({ error: 'Live CG HTML payload exceeds 512 KB limit' }),
            headers: { 'Content-Type': 'application/json' },
          }
        }
        try {
          const parsed = JSON.parse(new TextDecoder().decode(req.body)) as { html?: unknown }
          if (typeof parsed.html === 'string' && parsed.html.trim().length > 0) {
            liveCgHtml = parsed.html
            liveCgVersion += 1
          }
        } catch {
          return { status: 400, body: JSON.stringify({ error: 'invalid json' }), headers: { 'Content-Type': 'application/json' } }
        }
        return {
          status: 200,
          body: JSON.stringify({ ok: true, version: liveCgVersion, url: '/api/overlay/livecg' }),
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        }
      }
      return {
        status: 200,
        body: liveCgHtml,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-LiveCG-Version': String(liveCgVersion),
        },
      }
    },
  }))

  // 服务器媒体目录列表：容器部署下系统文件对话框不可用，提供目录列举
  // 作为「选文件」的替代（默认 /data/xmedia/media，可用 XMEDIA_MEDIA_DIR 覆盖）。
  const listMediaDir = () => {
    const root = process.env.XMEDIA_MEDIA_DIR || '/data/xmedia/media';
    try {
      const dirents = readdirSync(root, { withFileTypes: true });
      const entries: { name: string; size: number; mtimeMs: number }[] = [];
      for (const d of dirents) {
        if (d.name.startsWith('.')) continue;
        let size = 0;
        let mtimeMs = 0;
        try {
          const st = statSync(join(root, d.name));
          if (!st.isFile()) continue;
          size = st.size;
          mtimeMs = st.mtimeMs;
        } catch {
          continue;
        }
        entries.push({ name: d.name, size, mtimeMs });
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      return { root, entries };
    } catch (e) {
      return {
        root,
        entries: [] as { name: string; size: number; mtimeMs: number }[],
        note: e instanceof Error ? e.message : String(e),
      };
    }
  };

  disposers.push(ctx.api.register({
    name: 'xmedia.files.pick',
    description: '打开系统文件选择对话框，返回选中的文件完整路径（用于本地文件推流）',
    mutates: false,
    handler: async () => ({ path: await pickFile() }),
  }))

  disposers.push(ctx.api.register({
    name: 'xmedia.files.list',
    description: '列出服务器媒体目录（XMEDIA_MEDIA_DIR，默认 /data/xmedia/media）下的可选文件',
    mutates: false,
    handler: () => listMediaDir(),
  }))

  // ---- control plane: offline bake (HTML → MP4) -------------------------------
  disposers.push(ctx.api.register({
    name: 'xmedia.bake.start',
    description: '启动离线烘焙:声明式 HTML 页面经 CEF 离屏渲染合成为 MP4 成片(确定性时钟)',
    mutates: true,
    params: BakeStartParamsS,
    handler: (p) => bakeStart(p.htmlPath, p.output, {
      jobId: p.jobId,
      seconds: p.seconds,
      fps: p.fps,
      width: p.width,
      height: p.height,
      codec: p.codec,
      clock: p.clock,
      chunks: p.chunks,
      data: p.data,
      secondsUnit: p.secondsUnit,
      audio: p.audio,
    }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.bake.status',
    description: '查询烘焙任务状态(阶段/进度/输出路径/成片拉取路由)',
    params: JobIdParamsS,
    handler: (p) => bakeStatusFn({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.bake.cancel',
    description: '取消烘焙任务(SIGTERM 协作式,子进程清理半成品)',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => bakeCancelFn({ jobId: p.jobId }),
  }))

  // ---- control plane: live compose (video + transparent CEF overlay) --------
  disposers.push(ctx.api.register({
    name: 'xmedia.compose.start',
    description: '启动实时双层透明合成推流(底层视频 z=0 + 顶层 CEF 透明 HTML/OGraf/SPX-GC z=10 → RTMP)',
    mutates: true,
    params: ComposeStartParamsS,
    handler: (p) => composeStart(p.input, p.overlayUrl, {
      jobId: p.jobId,
      path: p.path,
      output: p.output,
      format: p.format,
      width: p.width,
      height: p.height,
      fps: p.fps,
      gop: p.gop,
      codec: p.codec,
      bitrateKbps: p.bitrateKbps,
      overlayVisible: p.overlayVisible,
      data: p.data,
      record: p.record,
      recordFormat: p.recordFormat,
      recordSegmentDuration: p.recordSegmentDuration,
      recordMaxDuration: p.recordMaxDuration,
      backupOut: p.backupOut,
    }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.compose.overlay',
    description: '推流中实时热更新透明包装图层(比分/选手/显隐/OGraf 动效/热切 URL，不断流)',
    mutates: true,
    params: ComposeOverlayParamsS,
    handler: (p) => composeOverlay(p.command, p.payload, { jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.compose.status',
    description: '查询实时透明合成推流任务状态(帧数/显隐/耗时/观看地址)',
    params: JobIdParamsS,
    handler: (p) => composeStatusFn({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.compose.stop',
    description: '停止实时透明合成推流任务(协作式退出)',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => composeStopFn({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.compose.jobs',
    description: '查询所有实时透明合成推流任务快照',
    handler: () => composeJobs(),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.clip.export',
    description: '离线剪辑/集锦合成导出（支持无损快剪 lossless、1080p 归档 archive_1080p、4K HEVC 归档 archive_4k 与竖屏 9:16 social_9x16）',
    mutates: true,
    params: ClipExportParamsS,
    handler: (p) => clipExport({
      jobId: p.jobId,
      inputs: p.inputs,
      clips: p.clips,
      output: p.output,
      preset: p.preset,
      startSec: p.startSec,
      durationSec: p.durationSec,
    }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.clip.status',
    description: '查询剪辑导出任务状态（进度/阶段/本地路径/下载路由）',
    params: JobIdParamsS,
    handler: (p) => clipStatusFn({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.clip.cancel',
    description: '取消正在执行的剪辑导出任务',
    mutates: true,
    params: JobIdParamsS,
    handler: (p) => clipCancelFn({ jobId: p.jobId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.delay.start',
    description: '启动节目延时播出（自动开启源路径录制、等待延时窗口后持续从回放拉取并推向目标播出路径）',
    mutates: true,
    params: DelayStartParamsS,
    handler: (p) => delayStart({
      delayId: p.delayId,
      sourcePath: p.sourcePath,
      targetPath: p.targetPath,
      delaySec: p.delaySec,
      chunkSec: p.chunkSec,
    }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.delay.stop',
    description: '停止指定的节目延时播出任务',
    mutates: true,
    params: DelayStopParamsS,
    handler: (p) => delayStop({ delayId: p.delayId }),
  }))
  disposers.push(ctx.api.register({
    name: 'xmedia.delay.list',
    description: '列出所有节目延时播出任务及其状态',
    handler: () => ({ delays: delayList() }),
  }))

  // ---- agent / MCP tools -----------------------------------------------------
  const tool = (method: Parameters<typeof ctx.tools.register>[0]): void => {
    disposers.push(ctx.tools.register(method))
  }
  tool({
      name: 'xmedia.publish.viewers',
      description: '查询 MediaMTX 推流地址与 WHEP/HLS 观看地址',
      params: PublishViewersParamsS,
      execute: (a) => service.viewers(a.path === undefined ? undefined : String(a.path)),
  })
  tool({
    name: 'xmedia.publish.start',
    description: '启动实时编码推流(输入源 → RTMP → MediaMTX);返回任务 ID 与观看地址',
      mutates: true,
      params: PublishStartParamsS,
      execute: (a) => publishStart(String(a.input), {
      jobId: a.jobId === undefined ? undefined : String(a.jobId),
      path: a.path === undefined ? undefined : String(a.path),
      output: a.output === undefined ? undefined : String(a.output),
      format: a.format === undefined ? undefined : String(a.format),
      videoCodec: a.videoCodec === undefined ? undefined : String(a.videoCodec),
      audioCodec: a.audioCodec === undefined ? undefined : String(a.audioCodec),
      videoBitrate: a.videoBitrate === undefined ? undefined : Number(a.videoBitrate),
      realtime: a.realtime === undefined ? undefined : Boolean(a.realtime),
      delaySec: a.delaySec === undefined ? undefined : Number(a.delaySec),
      // Cloud-vendor features
      filterComplex: a.filterComplex === undefined ? undefined : String(a.filterComplex),
      extraInputs: Array.isArray(a.extraInputs) ? a.extraInputs.map(String) : undefined,
      multiInput: a.multiInput === undefined ? undefined : Boolean(a.multiInput),
      replayPlayout: a.replayPlayout === undefined ? undefined : Boolean(a.replayPlayout),
      audioExtract: a.audioExtract === undefined ? undefined : Boolean(a.audioExtract),
      audioSampleRate: a.audioSampleRate === undefined ? undefined : Number(a.audioSampleRate),
      audioChannels: a.audioChannels === undefined ? undefined : Number(a.audioChannels),
      pcmStream: a.pcmStream === undefined ? undefined : Boolean(a.pcmStream),
      width: a.width === undefined ? undefined : Number(a.width),
      height: a.height === undefined ? undefined : Number(a.height),
      fps: a.fps === undefined ? undefined : Number(a.fps),
      gop: a.gop === undefined ? undefined : Number(a.gop),
      profile: a.profile === undefined ? undefined : String(a.profile),
      ffmpegPreset: a.ffmpegPreset === undefined ? undefined : String(a.ffmpegPreset),
      ffmpegTune: a.ffmpegTune === undefined ? undefined : String(a.ffmpegTune),
      watermarkImage: a.watermarkImage === undefined ? undefined : String(a.watermarkImage),
      authToken: a.authToken === undefined ? undefined : String(a.authToken),
      authExpire: a.authExpire === undefined ? undefined : Number(a.authExpire),
      refererWhitelist: a.refererWhitelist === undefined ? undefined : String(a.refererWhitelist),
      ipWhitelist: a.ipWhitelist === undefined ? undefined : String(a.ipWhitelist),
      ipBlacklist: a.ipBlacklist === undefined ? undefined : String(a.ipBlacklist),
      record: a.record === undefined ? undefined : Boolean(a.record),
      recordFormat: a.recordFormat === undefined ? undefined : String(a.recordFormat),
      recordSegmentDuration: a.recordSegmentDuration === undefined ? undefined : Number(a.recordSegmentDuration),
      recordMaxDuration: a.recordMaxDuration === undefined ? undefined : Number(a.recordMaxDuration),
      backupOut: a.backupOut === undefined ? undefined : String(a.backupOut),
      autoProxy: a.autoProxy === undefined ? undefined : Boolean(a.autoProxy),
      proxyOut: a.proxyOut === undefined ? undefined : String(a.proxyOut),
      maxRetries: a.maxRetries === undefined ? undefined : Number(a.maxRetries),
      retryInterval: a.retryInterval === undefined ? undefined : Number(a.retryInterval),
      alertWebhook: a.alertWebhook === undefined ? undefined : String(a.alertWebhook),
      _abrPresets: a._abrPresets as XmediaPublishStartOptions['_abrPresets'],
      _abrBasePath: a._abrBasePath === undefined ? undefined : String(a._abrBasePath),
    }),
  })
  tool({
    name: 'xmedia.publish.stop', description: '停止指定编码推流任务', mutates: true,
    params: JobIdParamsS,
    execute: (a) => publishStop({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.publish.status', description: '查询指定编码推流任务状态与观看地址',
    params: JobIdParamsS,
    execute: (a) => publishStatus({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.publish.pause', description: '暂停指定转码任务(协作式包边界挂起)', mutates: true,
    params: JobIdParamsS,
    execute: (a) => publishPause({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.publish.resume', description: '恢复已暂停的转码任务', mutates: true,
    params: JobIdParamsS,
    execute: (a) => publishResume({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.publish.jobs', description: '任务池快照:全部并发转码任务的进度/状态/暂停标志/耗时',
    params: z.object({}),
    execute: () => publishJobs(),
  })
  tool({
    name: 'xmedia.files.pick', description: '打开系统文件选择对话框，返回选中文件的完整路径',
    params: z.object({}),
    execute: async () => ({ path: await pickFile() }),
  })
  tool({
    name: 'xmedia.files.list', description: '列出服务器媒体目录（XMEDIA_MEDIA_DIR，默认 /data/xmedia/media）下的可选文件',
    params: z.object({}),
    execute: () => listMediaDir(),
  })
  tool({
    name: 'xmedia.bake.start',
    description: '离线烘焙:声明式 HTML 页面 → CEF 离屏渲染 → MP4 成片(输出为本地文件,完成后经 /api/xmedia.bake.<jobId> 拉取)',
    mutates: true,
    params: BakeStartParamsS,
    execute: (a) => bakeStart(String(a.htmlPath), String(a.output), {
      jobId: a.jobId === undefined ? undefined : String(a.jobId),
      seconds: a.seconds === undefined ? undefined : Number(a.seconds),
      fps: a.fps === undefined ? undefined : Number(a.fps),
      width: a.width === undefined ? undefined : Number(a.width),
      height: a.height === undefined ? undefined : Number(a.height),
      codec: a.codec === undefined ? undefined : String(a.codec),
      clock: a.clock === undefined ? undefined : String(a.clock) as XmediaBakeOptions['clock'],
      chunks: a.chunks === undefined ? undefined : Number(a.chunks),
      data: isRecord(a.data) ? a.data : undefined,
      secondsUnit: a.secondsUnit === undefined ? undefined : Boolean(a.secondsUnit),
      audio: a.audio === undefined ? undefined : Boolean(a.audio),
    }),
  })
  tool({
    name: 'xmedia.bake.status', description: '查询烘焙任务状态(阶段/进度/成片路由)',
    params: JobIdParamsS,
    execute: (a) => bakeStatusFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.bake.cancel', description: '取消烘焙任务(协作式,清理半成品)',
    mutates: true,
    params: JobIdParamsS,
    execute: (a) => bakeCancelFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.compose.start',
    description: '启动实时双层透明合成推流(底层视频 + 顶层 CEF 透明 HTML/OGraf/SPX-GC 包装层 → RTMP)',
    mutates: true,
    params: ComposeStartParamsS,
    execute: (a) => composeStart(String(a.input), String(a.overlayUrl), {
      jobId: a.jobId === undefined ? undefined : String(a.jobId),
      path: a.path === undefined ? undefined : String(a.path),
      output: a.output === undefined ? undefined : String(a.output),
      format: a.format === undefined ? undefined : String(a.format),
      width: a.width === undefined ? undefined : Number(a.width),
      height: a.height === undefined ? undefined : Number(a.height),
      fps: a.fps === undefined ? undefined : Number(a.fps),
      gop: a.gop === undefined ? undefined : Number(a.gop),
      codec: a.codec === undefined ? undefined : String(a.codec),
      bitrateKbps: a.bitrateKbps === undefined ? undefined : Number(a.bitrateKbps),
      overlayVisible: a.overlayVisible === undefined ? undefined : Boolean(a.overlayVisible),
      data: isRecord(a.data) ? a.data : undefined,
      record: a.record === undefined ? undefined : Boolean(a.record),
      recordFormat: a.recordFormat === undefined ? undefined : String(a.recordFormat),
      recordSegmentDuration: a.recordSegmentDuration === undefined ? undefined : Number(a.recordSegmentDuration),
      recordMaxDuration: a.recordMaxDuration === undefined ? undefined : Number(a.recordMaxDuration),
      backupOut: a.backupOut === undefined ? undefined : String(a.backupOut),
    }),
  })
  tool({
    name: 'xmedia.compose.overlay',
    description: '实时热更新透明包装图层(比分/选手/显隐/OGraf 动效/热切 URL，不断流)',
    mutates: true,
    params: ComposeOverlayParamsS,
    execute: (a) => composeOverlay(
      String(a.command) as XmediaComposeOverlayCommand,
      isRecord(a.payload) ? a.payload : {},
      { jobId: a.jobId === undefined ? undefined : String(a.jobId) },
    ),
  })
  tool({
    name: 'xmedia.compose.status', description: '查询实时透明合成推流任务状态',
    params: JobIdParamsS,
    execute: (a) => composeStatusFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.compose.stop', description: '停止实时透明合成推流任务',
    mutates: true,
    params: JobIdParamsS,
    execute: (a) => composeStopFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.clip.export',
    description: '导出单段录像快剪或多段打点集锦 MP4（支持 lossless / archive_1080p / archive_4k / social_9x16 模板）',
    mutates: true,
    params: ClipExportParamsS,
    execute: (a) => clipExport({
      jobId: a.jobId === undefined ? undefined : String(a.jobId),
      inputs: Array.isArray(a.inputs) ? a.inputs.map(String) : undefined,
      clips: Array.isArray(a.clips) ? a.clips as XmediaClipSegment[] : undefined,
      output: a.output === undefined ? undefined : String(a.output),
      preset: a.preset === undefined ? undefined : String(a.preset) as XmediaClipPreset,
      startSec: a.startSec === undefined ? undefined : Number(a.startSec),
      durationSec: a.durationSec === undefined ? undefined : Number(a.durationSec),
    }),
  })
  tool({
    name: 'xmedia.clip.status', description: '查询剪辑导出任务状态与成片下载地址',
    params: JobIdParamsS,
    execute: (a) => clipStatusFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.clip.cancel', description: '取消剪辑导出任务',
    mutates: true,
    params: JobIdParamsS,
    execute: (a) => clipCancelFn({ jobId: a.jobId === undefined ? undefined : String(a.jobId) }),
  })
  tool({
    name: 'xmedia.delay.start',
    description: '启动节目延时播出（自动开启源路径录制并在延时窗口后持续回放转推到目标路径）',
    mutates: true,
    params: DelayStartParamsS,
    execute: (a) => delayStart({
      delayId: a.delayId === undefined ? undefined : String(a.delayId),
      sourcePath: String(a.sourcePath),
      targetPath: a.targetPath === undefined ? undefined : String(a.targetPath),
      delaySec: a.delaySec === undefined ? undefined : Number(a.delaySec),
      chunkSec: a.chunkSec === undefined ? undefined : Number(a.chunkSec),
    }),
  })
  tool({
    name: 'xmedia.delay.stop', description: '停止指定的节目延时播出任务', mutates: true,
    params: DelayStopParamsS,
    execute: (a) => delayStop({ delayId: String(a.delayId) }),
  })
  tool({
    name: 'xmedia.delay.list', description: '列出所有节目延时播出任务',
    params: z.object({}),
    execute: () => ({ delays: delayList() }),
  })

  // ---- self-description, health, cleanup ------------------------------------
  disposers.push(ctx.capabilities.register({
    id: name,
    title: 'xmedia-kit 原生引擎',
    description: 'C++20 媒体 SDK 作为独立进程;命令走 @mediabase/engine-client 线协议,编码码流直推 MediaMTX,浏览器直连 WHEP/HLS 播放;离线烘焙(HTML→MP4)经 xmedia-bake 子进程执行,成片经拉取路由取回;实时透明包装合成(视频 + CEF OGraf/SPX-GC 图层)经 xmedia-composer 执行;离线剪辑与集锦导出(clip.*)支持无损快剪、1080p 归档与竖屏 9:16 转码;支持节目延时播出(delay.*)、多任务并发与进程沙箱',
    services: ['xmedia'],
    api: [...API_NAMES],
    tools: [...TOOL_NAMES],
    events: ['xmedia.engine', 'xmedia.event', 'xmedia.publish', 'xmedia.bake', 'xmedia.compose', 'xmedia.clip', 'xmedia.delay'],
  }))
  disposers.push(ctx.api.health(() => ({
    [name]: {
      ...service.engineState(),
      publish: lastJobId ? jobs.get(lastJobId)?.viewers : undefined,
      bake: lastBakeId ? { jobId: lastBakeId, output: bakes.get(lastBakeId)?.output } : undefined,
      compose: lastComposeId ? composes.get(lastComposeId)?.viewers : undefined,
      metrics: service.metrics(),
    },
  })))

  ctx.effect(() => () => {
    disposed = true
    for (const s of delays.values()) s.stopped = true
    delays.clear()
    for (const r of clipRoutes.values()) r.dispose()
    clipRoutes.clear()
    clips.clear()
    for (const dispose of disposers) dispose()
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    client.dispose()
  }, `${name}: engine`)
}

// @xmedia/host-engine — XMedia-specific ops-agent health probe for hardware
// video acceleration (NVENC/QSV/VAAPI/VideoToolbox) and MediaMTX live stream
// pipeline liveness, per-stream real-time bitrate (kbps), codec summary & disconnect counts.

import { probeHwAccel, type HwAccelCapabilities } from './hwaccel'

export interface XmediaStreamSummary {
  name: string
  ready: boolean
  sourceType: string
  tracks: number
  codecs: string[]
  readers: number
  bytesReceived: number
  bytesSent: number
  rxBitrateKbps: number
  txBitrateKbps: number
  disconnectCount: number
}

export interface XmediaOpsProbeReading {
  probe: string
  ok: boolean
  metrics: Record<string, number | string | boolean>
  error?: string
}

export interface XmediaOpsProbe {
  readonly name: string
  collect(): Promise<XmediaOpsProbeReading> | XmediaOpsProbeReading
}

export interface XmediaMediaProbeOptions {
  /** Probe identifier (default: 'xmedia-media'). */
  name?: string
  /** MediaMTX HTTP API base URL (e.g. 'http://127.0.0.1:9997'). */
  mtxApiBase?: string
  /** Request timeout in ms for MediaMTX health check (default: 2000). */
  timeoutMs?: number
  /** Custom hwaccel detector override (for unit tests). */
  detectHwAccel?: () => HwAccelCapabilities
  /** Custom fetch override (for unit tests). */
  fetchFn?: typeof fetch
  /** Require hardware acceleration (NVENC/VAAPI/QSV/VideoToolbox) for ok=true. */
  requireHwAccel?: boolean
}

interface PrevStreamState {
  ts: number
  ready: boolean
  bytesReceived: number
  bytesSent: number
  disconnectCount: number
}

/**
 * Create a pluggable ops-agent probe that reports XMedia hardware encoder
 * readiness (NVENC / VAAPI / QSV / VideoToolbox) and MediaMTX live stream telemetry
 * including per-stream real-time bitrates (kbps), codecs, and disconnect counts.
 */
export function createXmediaMediaProbe(options: XmediaMediaProbeOptions = {}): XmediaOpsProbe {
  const probeName = options.name ?? 'xmedia-media'
  const mtxApiBase = (options.mtxApiBase ?? 'http://127.0.0.1:9997').replace(/\/+$/, '')
  const timeoutMs = Math.max(200, options.timeoutMs ?? 2000)
  const detectHw = options.detectHwAccel ?? probeHwAccel
  const fetchImpl = options.fetchFn ?? fetch
  const requireHwAccel = Boolean(options.requireHwAccel)

  const prevByStream = new Map<string, PrevStreamState>()

  return {
    name: probeName,
    async collect(): Promise<XmediaOpsProbeReading> {
      const hw = detectHw()
      const hasHw = hw.nvenc || hw.vaapi || hw.qsv || hw.videotoolbox
      const now = Date.now()

      let mtxReachable = false
      let totalPaths = 0
      let activePaths = 0
      let totalReaders = 0
      let totalBytesReceived = 0
      let totalBytesSent = 0
      let totalRxBitrateKbps = 0
      let totalTxBitrateKbps = 0
      let totalDisconnects = 0
      let streams: XmediaStreamSummary[] = []
      let mtxError: string | undefined

      try {
        const resp = await fetchImpl(`${mtxApiBase}/v3/paths/list`, {
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (resp.ok) {
          mtxReachable = true
          const body = (await resp.json()) as {
            items?: Array<{
              name?: string
              ready?: boolean
              source?: { type?: string } | null
              tracks?: unknown[]
              readers?: unknown[]
              bytesReceived?: number
              bytesSent?: number
            }>
          }
          const items = Array.isArray(body.items) ? body.items : []
          totalPaths = items.length
          activePaths = items.filter((p) => p.ready === true).length
          totalReaders = items.reduce(
            (sum, p) => sum + (Array.isArray(p.readers) ? p.readers.length : 0),
            0,
          )
          totalBytesReceived = items.reduce(
            (sum, p) =>
              sum + (typeof p.bytesReceived === 'number' && Number.isFinite(p.bytesReceived) ? p.bytesReceived : 0),
            0,
          )
          totalBytesSent = items.reduce(
            (sum, p) => sum + (typeof p.bytesSent === 'number' && Number.isFinite(p.bytesSent) ? p.bytesSent : 0),
            0,
          )

          streams = items.slice(0, 20).map((p) => {
            const name = String(p.name ?? '')
            const ready = p.ready === true
            const bytesReceived =
              typeof p.bytesReceived === 'number' && Number.isFinite(p.bytesReceived) ? p.bytesReceived : 0
            const bytesSent =
              typeof p.bytesSent === 'number' && Number.isFinite(p.bytesSent) ? p.bytesSent : 0
            const prev = prevByStream.get(name)

            let rxBitrateKbps = 0
            let txBitrateKbps = 0
            let disconnectCount = prev?.disconnectCount ?? 0

            if (prev) {
              const dtSec = Math.max(0.1, (now - prev.ts) / 1000)
              const dRx = Math.max(0, bytesReceived - prev.bytesReceived)
              const dTx = Math.max(0, bytesSent - prev.bytesSent)
              rxBitrateKbps = Math.round(((dRx * 8) / 1000 / dtSec) * 10) / 10
              txBitrateKbps = Math.round(((dTx * 8) / 1000 / dtSec) * 10) / 10
              if (prev.ready && !ready) {
                disconnectCount += 1
              }
            }

            prevByStream.set(name, { ts: now, ready, bytesReceived, bytesSent, disconnectCount })
            totalRxBitrateKbps += rxBitrateKbps
            totalTxBitrateKbps += txBitrateKbps
            totalDisconnects += disconnectCount

            const rawTracks = Array.isArray(p.tracks) ? p.tracks : []
            const codecs = rawTracks
              .map((t) => (typeof t === 'string' ? t : typeof t === 'object' && t && 'codec' in t ? String((t as { codec: unknown }).codec) : ''))
              .filter((c) => c.length > 0)

            return {
              name,
              ready,
              sourceType: String(p.source?.type ?? 'none'),
              tracks: rawTracks.length,
              codecs,
              readers: Array.isArray(p.readers) ? p.readers.length : 0,
              bytesReceived,
              bytesSent,
              rxBitrateKbps,
              txBitrateKbps,
              disconnectCount,
            }
          })
        } else {
          mtxError = `MediaMTX API returned HTTP ${resp.status}`
        }
      } catch (err) {
        mtxError = err instanceof Error ? err.message : String(err)
      }

      const hwOk = !requireHwAccel || hasHw
      const ok = mtxReachable && hwOk
      const errors: string[] = []
      if (!mtxReachable && mtxError) errors.push(mtxError)
      if (!hwOk) errors.push('no hardware video accelerator detected')

      return {
        probe: probeName,
        ok,
        metrics: {
          vendor: hw.vendor,
          nvenc: hw.nvenc,
          vaapi: hw.vaapi,
          qsv: hw.qsv,
          videotoolbox: hw.videotoolbox,
          preferredH264: hw.preferredH264,
          preferredHevc: hw.preferredHevc,
          mtxReachable,
          totalPaths,
          activePaths,
          totalReaders,
          totalBytesReceived,
          totalBytesSent,
          totalRxBitrateKbps: Math.round(totalRxBitrateKbps * 10) / 10,
          totalTxBitrateKbps: Math.round(totalTxBitrateKbps * 10) / 10,
          totalDisconnects,
          streamsJson: JSON.stringify(streams),
        },
        ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
      }
    },
  }
}

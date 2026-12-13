// @xmedia/host-engine — XMedia-specific ops-agent health probe for hardware
// video acceleration (NVENC/QSV/VAAPI/VideoToolbox) and MediaMTX live stream
// pipeline liveness. Compatible with @mediabase/ops-agent's OpsMetricProbe.

import { probeHwAccel, type HwAccelCapabilities } from './hwaccel'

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

/**
 * Create a pluggable ops-agent probe that reports XMedia hardware encoder
 * readiness (NVENC / VAAPI / QSV / VideoToolbox) and MediaMTX live stream count.
 */
export function createXmediaMediaProbe(options: XmediaMediaProbeOptions = {}): XmediaOpsProbe {
  const probeName = options.name ?? 'xmedia-media'
  const mtxApiBase = (options.mtxApiBase ?? 'http://127.0.0.1:9997').replace(/\/+$/, '')
  const timeoutMs = Math.max(200, options.timeoutMs ?? 2000)
  const detectHw = options.detectHwAccel ?? probeHwAccel
  const fetchImpl = options.fetchFn ?? fetch
  const requireHwAccel = Boolean(options.requireHwAccel)

  return {
    name: probeName,
    async collect(): Promise<XmediaOpsProbeReading> {
      const hw = detectHw()
      const hasHw = hw.nvenc || hw.vaapi || hw.qsv || hw.videotoolbox

      let mtxReachable = false
      let activePaths = 0
      let totalReaders = 0
      let mtxError: string | undefined

      try {
        const resp = await fetchImpl(`${mtxApiBase}/v3/paths/list`, {
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (resp.ok) {
          mtxReachable = true
          const body = (await resp.json()) as {
            items?: Array<{ ready?: boolean; readers?: unknown[] }>
          }
          const items = Array.isArray(body.items) ? body.items : []
          activePaths = items.filter((p) => p.ready === true).length
          totalReaders = items.reduce(
            (sum, p) => sum + (Array.isArray(p.readers) ? p.readers.length : 0),
            0,
          )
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
          activePaths,
          totalReaders,
        },
        ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
      }
    },
  }
}

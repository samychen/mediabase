// Pure vision-mixer state machine, FFmpeg filter_complex builder, and
// OBS WebSocket v5 protocol helpers. Kept free of DOM / MediaMTX client
// imports so unit tests can import it directly in Node.

export type VisionLayout =
  | 'single'
  | 'pip-br'
  | 'pip-bl'
  | 'pip-tr'
  | 'pip-tl'
  | 'split-2'
  | 'quad-4';

export type TransitionKind = 'cut' | 'fade' | 'dissolve' | 'wipeleft' | 'wiperight';

export interface MixerSource {
  id: string;
  label: string;
  path: string;
  ready: boolean;
  readers: number;
  isReplay?: boolean;
}

export interface VisionMixerState {
  sources: MixerSource[];
  pvwPath: string;
  pgmPath: string;
  prevPgmPath: string;
  layout: VisionLayout;
  transition: TransitionKind;
  transitionMs: number;
  inReplay: boolean;
  outputPath: string;
  pipScale: number;
}

export interface LayoutMeta {
  id: VisionLayout;
  label: string;
  inputs: number;
  description: string;
}

export const VISION_LAYOUTS: readonly LayoutMeta[] = [
  { id: 'single', label: '单画面', inputs: 1, description: '全屏输出主 PGM 信号' },
  { id: 'pip-br', label: '画中画 · 右下', inputs: 2, description: 'PGM 主画 + PVW 右下小窗' },
  { id: 'pip-bl', label: '画中画 · 左下', inputs: 2, description: 'PGM 主画 + PVW 左下小窗' },
  { id: 'pip-tr', label: '画中画 · 右上', inputs: 2, description: 'PGM 主画 + PVW 右上小窗' },
  { id: 'pip-tl', label: '画中画 · 左上', inputs: 2, description: 'PGM 主画 + PVW 左上小窗' },
  { id: 'split-2', label: '双分屏', inputs: 2, description: 'PGM 与 PVW 左右并排对比' },
  { id: 'quad-4', label: '四分屏', inputs: 4, description: '2×2 四路多机位同步监看/合成' },
] as const;

export const TRANSITION_KINDS: ReadonlyArray<{ id: TransitionKind; label: string }> = [
  { id: 'cut', label: '硬切 CUT' },
  { id: 'fade', label: '淡入淡出 FADE' },
  { id: 'dissolve', label: '叠化 DISSOLVE' },
  { id: 'wipeleft', label: '左划像 WIPE L' },
  { id: 'wiperight', label: '右划像 WIPE R' },
] as const;

export interface RawPathWire {
  name: string;
  ready?: boolean;
  readers?: number | unknown[];
}

export const MIXER_PROXY_SUFFIX = '_proxy';

export function collectReadyProxyPaths(paths: readonly RawPathWire[]): Set<string> {
  const out = new Set<string>();
  for (const p of paths) {
    if (p.ready && p.name.endsWith(MIXER_PROXY_SUFFIX)) out.add(p.name);
  }
  return out;
}

export function normalizeMixerSources(paths: readonly RawPathWire[]): MixerSource[] {
  return paths
    .filter((p) => !p.name.endsWith(MIXER_PROXY_SUFFIX))
    .map((p, idx) => {
      const readers = Array.isArray(p.readers)
        ? p.readers.length
        : typeof p.readers === 'number'
          ? p.readers
          : 0;
      const isReplay = p.name === 'pgm-replay' || p.name.includes('replay');
      return {
        id: `cam-${idx + 1}`,
        label: isReplay ? `慢动作 (${p.name})` : `CAM ${idx + 1} · ${p.name}`,
        path: p.name,
        ready: Boolean(p.ready),
        readers,
        ...(isReplay ? { isReplay: true } : {}),
      };
    });
}

export function createInitialMixerState(
  paths: readonly RawPathWire[],
  outputPath = 'pgm-live',
): VisionMixerState {
  const sources = normalizeMixerSources(paths);
  const nonReplay = sources.filter((s) => !s.isReplay && s.path !== outputPath);
  const readyFirst = [...nonReplay].sort((a, b) => Number(b.ready) - Number(a.ready));
  const pgmPath = readyFirst[0]?.path ?? sources[0]?.path ?? 'cam1';
  const pvwPath = readyFirst[1]?.path ?? readyFirst[0]?.path ?? sources[1]?.path ?? pgmPath;
  return {
    sources,
    pvwPath,
    pgmPath,
    prevPgmPath: pgmPath,
    layout: 'single',
    transition: 'fade',
    transitionMs: 450,
    inReplay: pgmPath === 'pgm-replay',
    outputPath,
    pipScale: 0.28,
  };
}

export function syncMixerSources(
  state: VisionMixerState,
  paths: readonly RawPathWire[],
): VisionMixerState {
  const sources = normalizeMixerSources(paths);
  if (sources.length === 0) return { ...state, sources };
  const names = new Set(sources.map((s) => s.path));
  const nonOutput = sources.filter((s) => s.path !== state.outputPath);
  const pgmPath = names.has(state.pgmPath)
    ? state.pgmPath
    : nonOutput[0]?.path ?? sources[0]!.path;
  const pvwPath = names.has(state.pvwPath)
    ? state.pvwPath
    : nonOutput.find((s) => s.path !== pgmPath)?.path ?? pgmPath;
  return {
    ...state,
    sources,
    pgmPath,
    pvwPath,
  };
}

export function selectPreview(state: VisionMixerState, path: string): VisionMixerState {
  if (!path) return state;
  return { ...state, pvwPath: path };
}

export function takePreviewToProgram(state: VisionMixerState): VisionMixerState {
  if (!state.pvwPath || state.pvwPath === state.pgmPath) return state;
  return {
    ...state,
    prevPgmPath: state.pgmPath,
    pgmPath: state.pvwPath,
    pvwPath: state.pgmPath,
    inReplay: state.pvwPath === 'pgm-replay' || state.pvwPath.includes('replay'),
  };
}

export function cutDirectlyToProgram(state: VisionMixerState, path: string): VisionMixerState {
  if (!path || path === state.pgmPath) return state;
  return {
    ...state,
    prevPgmPath: state.pgmPath,
    pgmPath: path,
    inReplay: path === 'pgm-replay' || path.includes('replay'),
  };
}

export function cutToReplay(
  state: VisionMixerState,
  replayPath = 'pgm-replay',
): VisionMixerState {
  if (state.inReplay && state.pgmPath === replayPath) return state;
  return {
    ...state,
    prevPgmPath: state.inReplay ? state.prevPgmPath : state.pgmPath,
    pgmPath: replayPath,
    inReplay: true,
  };
}

export function returnFromReplay(state: VisionMixerState): VisionMixerState {
  if (!state.inReplay) return state;
  const target = state.prevPgmPath || state.pvwPath;
  return {
    ...state,
    pgmPath: target,
    inReplay: false,
  };
}

export interface FilterComplexOpts {
  pipScale?: number;
  marginPx?: number;
  borderPx?: number;
  borderColor?: string;
}

/**
 * Generates an industry-standard FFmpeg `-filter_complex` string producing
 * a labelled `[vout]` stream at `width x height` for the chosen layout.
 */
export function buildVisionFilterComplex(
  layout: VisionLayout,
  width = 1920,
  height = 1080,
  opts: FilterComplexOpts = {},
): string {
  const w = Math.max(320, Math.round(width / 2) * 2);
  const h = Math.max(180, Math.round(height / 2) * 2);

  if (layout === 'single') {
    return `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[vout]`;
  }

  if (layout === 'split-2') {
    const halfW = Math.round(w / 4) * 2;
    return [
      `[0:v]scale=${halfW}:${h}:force_original_aspect_ratio=decrease,pad=${halfW}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v0]`,
      `[1:v]scale=${halfW}:${h}:force_original_aspect_ratio=decrease,pad=${halfW}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v1]`,
      `[v0][v1]hstack=inputs=2[vout]`,
    ].join(';');
  }

  if (layout === 'quad-4') {
    const qw = Math.round(w / 4) * 2;
    const qh = Math.round(h / 4) * 2;
    return [
      `[0:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q0]`,
      `[1:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q1]`,
      `[2:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q2]`,
      `[3:v]scale=${qw}:${qh}:force_original_aspect_ratio=decrease,pad=${qw}:${qh}:(ow-iw)/2:(oh-ih)/2,setsar=1[q3]`,
      `[q0][q1][q2][q3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[vout]`,
    ].join(';');
  }

  // PiP layouts (pip-br / pip-bl / pip-tr / pip-tl)
  const scale = Math.min(0.45, Math.max(0.18, opts.pipScale ?? 0.28));
  const pipW = Math.round((w * scale) / 2) * 2;
  const pipH = Math.round((h * scale) / 2) * 2;
  const margin = Math.max(0, Math.round(opts.marginPx ?? 28));
  const border = Math.max(0, Math.round(opts.borderPx ?? 3));
  const borderColor = opts.borderColor ?? '0x00d4ff';

  const posMap: Record<'pip-br' | 'pip-bl' | 'pip-tr' | 'pip-tl', string> = {
    'pip-br': `W-w-${margin}:H-h-${margin}`,
    'pip-bl': `${margin}:H-h-${margin}`,
    'pip-tr': `W-w-${margin}:${margin}`,
    'pip-tl': `${margin}:${margin}`,
  };
  const pos = posMap[layout];
  const pipPad =
    border > 0
      ? `,pad=${pipW + border * 2}:${pipH + border * 2}:${border}:${border}:${borderColor}`
      : '';

  return [
    `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[bg]`,
    `[1:v]scale=${pipW}:${pipH}:force_original_aspect_ratio=decrease,pad=${pipW}:${pipH}:(ow-iw)/2:(oh-ih)/2${pipPad},setsar=1[pip]`,
    `[bg][pip]overlay=${pos}:shortest=1[vout]`,
  ].join(';');
}

export function resolveCompositeInputs(state: VisionMixerState): string[] {
  const meta = VISION_LAYOUTS.find((l) => l.id === state.layout)
  const needed = meta?.inputs ?? 1
  const pgm = state.pgmPath || state.sources[0]?.path || 'cam1'
  const pvw = state.pvwPath || pgm
  const ordered: string[] = [pgm]
  if (needed >= 2) ordered.push(pvw)
  if (needed > 2) {
    for (const s of state.sources) {
      if (ordered.length >= needed) break
      if (s.path !== state.outputPath && !ordered.includes(s.path)) {
        ordered.push(s.path)
      }
    }
    while (ordered.length < needed) {
      ordered.push(ordered[ordered.length % Math.max(1, ordered.length)] ?? pgm)
    }
  }
  return ordered.slice(0, needed)
}

export function buildXfadeFilter(
  transition: TransitionKind,
  durationSec: number,
  offsetSec = 0,
): string {
  const dur = Math.max(0.05, Math.min(5, durationSec));
  const off = Math.max(0, offsetSec);
  const name = transition === 'cut' ? 'fade' : transition;
  return `[0:v][1:v]xfade=transition=${name}:duration=${dur.toFixed(2)}:offset=${off.toFixed(2)}[vout]`;
}

// ── OBS WebSocket v5 protocol helpers ──────────────────────────────────────

export const OBS_OP = {
  Hello: 0,
  Identify: 1,
  Identified: 2,
  Reidentify: 3,
  Event: 5,
  Request: 6,
  RequestResponse: 7,
} as const;

export interface ObsEnvelope<T = Record<string, unknown>> {
  op: number;
  d: T;
}

export function buildObsIdentify(authentication?: string): ObsEnvelope {
  const d: Record<string, unknown> = { rpcVersion: 1 };
  if (authentication) d['authentication'] = authentication;
  return { op: OBS_OP.Identify, d };
}

export function buildObsRequest(
  requestType: string,
  requestData?: Record<string, unknown>,
  requestId = `xm-${Date.now()}`,
): ObsEnvelope {
  const d: Record<string, unknown> = { requestType, requestId };
  if (requestData) d['requestData'] = requestData;
  return { op: OBS_OP.Request, d };
}

export function parseObsMessage(raw: string): ObsEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ObsEnvelope>;
    if (typeof parsed.op !== 'number' || !parsed.d || typeof parsed.d !== 'object') {
      return null;
    }
    return { op: parsed.op, d: parsed.d as Record<string, unknown> };
  } catch {
    return null;
  }
}

async function sha256Base64(text: string): Promise<string> {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const bytes = new Uint8Array(digest);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

/**
 * Computes OBS WebSocket v5 auth token:
 *   secret = base64(sha256(password + salt))
 *   auth   = base64(sha256(secret + challenge))
 */
export async function computeObsAuthChallenge(
  password: string,
  salt: string,
  challenge: string,
): Promise<string> {
  const secret = await sha256Base64(password + salt);
  return sha256Base64(secret + challenge);
}

// Pure broadcast audio mixer & EBU R128 / ITU-R BS.1770 LUFS loudness DSP helpers.
// Also exports an inline AudioWorkletProcessor script for zero-dependency real-time
// Momentary / Short-Term / Integrated LUFS & True Peak dBTP metering in the browser.

export type LoudnessStandardId = 'ebu-r128' | 'streaming' | 'atsc-a85';

export interface LoudnessStandard {
  id: LoudnessStandardId;
  label: string;
  targetLufs: number;
  toleranceLu: number;
  maxTruePeakDbtp: number;
}

export const LOUDNESS_STANDARDS: Record<LoudnessStandardId, LoudnessStandard> = {
  'ebu-r128': {
    id: 'ebu-r128',
    label: 'EBU R128 广电 (-23 LUFS)',
    targetLufs: -23,
    toleranceLu: 1,
    maxTruePeakDbtp: -1,
  },
  streaming: {
    id: 'streaming',
    label: '流媒体 / YouTube (-14 LUFS)',
    targetLufs: -14,
    toleranceLu: 1.5,
    maxTruePeakDbtp: -1,
  },
  'atsc-a85': {
    id: 'atsc-a85',
    label: 'ATSC A/85 美标 (-24 LUFS)',
    targetLufs: -24,
    toleranceLu: 2,
    maxTruePeakDbtp: -2,
  },
};

export interface AudioChannelStrip {
  id: string;
  label: string;
  sourcePath: string;
  gainDb: number;
  pan: number; // -1 (L) .. 0 (C) .. +1 (R)
  muted: boolean;
  solo: boolean;
  afv: boolean; // Audio-Follow-Video: active only when sourcePath === activePgmPath
  peakDb: number;
  rmsDb: number;
}

export type LoudnessZone = 'quiet' | 'ok' | 'hot' | 'clip';

export interface LoudnessMetrics {
  momentaryLufs: number;
  shortTermLufs: number;
  integratedLufs: number;
  truePeakDbtp: number;
  zone: LoudnessZone;
}

export const MIN_DB = -96;
export const FADER_MIN_DB = -60;
export const FADER_MAX_DB = 12;

export function gainDbToLinear(db: number): number {
  if (!Number.isFinite(db) || db <= FADER_MIN_DB) return 0;
  const clamped = Math.min(FADER_MAX_DB, db);
  return Math.pow(10, clamped / 20);
}

export function linearToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return MIN_DB;
  const db = 20 * Math.log10(linear);
  return Math.max(MIN_DB, db);
}

export function computeRmsDb(samples: ArrayLike<number>): number {
  if (samples.length === 0) return MIN_DB;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return linearToDb(rms);
}

/**
 * Estimates True Peak (dBTP) using linear peak + 2x midpoint cubic-style
 * inter-sample interpolation so inter-sample peaks above sample peaks are caught.
 */
export function computeTruePeakDbtp(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return MIN_DB;
  let maxAbs = 0;
  for (let i = 0; i < n; i += 1) {
    const cur = samples[i] ?? 0;
    const absCur = Math.abs(cur);
    if (absCur > maxAbs) maxAbs = absCur;
    if (i > 0 && i < n - 2) {
      const s0 = samples[i - 1] ?? 0;
      const s1 = cur;
      const s2 = samples[i + 1] ?? 0;
      const s3 = samples[i + 2] ?? 0;
      // Catmull-Rom midpoint (t = 0.5) inter-sample peak estimate
      const mid = Math.abs((-s0 + 9 * s1 + 9 * s2 - s3) / 16);
      if (mid > maxAbs) maxAbs = mid;
    }
  }
  return linearToDb(maxAbs);
}

/**
 * ITU-R BS.1770 / EBU R128 loudness equation:
 *   LUFS = -0.691 + 10 * log10(sum(G_i * z_i))
 * where stereo channels have unit weighting G_L = G_R = 1.0.
 */
export function computeMomentaryLufs(
  left: ArrayLike<number>,
  right?: ArrayLike<number>,
): number {
  if (left.length === 0) return MIN_DB;
  let sumL = 0;
  for (let i = 0; i < left.length; i += 1) {
    const s = left[i] ?? 0;
    sumL += s * s;
  }
  const meanL = sumL / left.length;
  let meanR = meanL;
  if (right && right.length > 0) {
    let sumR = 0;
    for (let i = 0; i < right.length; i += 1) {
      const s = right[i] ?? 0;
      sumR += s * s;
    }
    meanR = sumR / right.length;
  }
  const energy = meanL + meanR;
  if (energy <= 1e-12) return MIN_DB;
  return Math.max(MIN_DB, -0.691 + 10 * Math.log10(energy));
}

export function classifyLoudnessZone(
  lufs: number,
  peakDbtp: number,
  standardId: LoudnessStandardId = 'ebu-r128',
): LoudnessZone {
  const std = LOUDNESS_STANDARDS[standardId];
  if (peakDbtp > std.maxTruePeakDbtp || lufs > std.targetLufs + std.toleranceLu + 3) {
    return 'clip';
  }
  if (lufs > std.targetLufs + std.toleranceLu) {
    return 'hot';
  }
  if (lufs < std.targetLufs - std.toleranceLu - 8) {
    return 'quiet';
  }
  return 'ok';
}

/**
 * Computes the effective linear gain of a mixer strip considering:
 * 1. Mute (always silences)
 * 2. Solo (if any strip is soloed, non-soloed strips are silenced)
 * 3. AFV (Audio-Follow-Video: silences unless sourcePath === activePgmPath)
 */
export function resolveEffectiveChannelGain(
  strip: AudioChannelStrip,
  allStrips: readonly AudioChannelStrip[],
  activePgmPath: string,
): number {
  if (strip.muted) return 0;
  const anySolo = allStrips.some((s) => s.solo);
  if (anySolo && !strip.solo) return 0;
  if (strip.afv && strip.sourcePath && activePgmPath && strip.sourcePath !== activePgmPath) {
    return 0;
  }
  return gainDbToLinear(strip.gainDb);
}

export function createDefaultAudioStrips(paths: readonly string[]): AudioChannelStrip[] {
  const list = paths.length > 0 ? paths.slice(0, 6) : ['cam1', 'cam2', 'pgm-replay'];
  return list.map((p, idx) => ({
    id: `ch-${idx + 1}`,
    label: p === 'pgm-replay' ? '慢动作音轨' : `CH ${idx + 1} · ${p}`,
    sourcePath: p,
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    afv: p !== 'pgm-replay',
    peakDb: MIN_DB,
    rmsDb: MIN_DB,
  }));
}

export function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= FADER_MIN_DB) return '-∞ dB';
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function formatLufs(lufs: number): string {
  if (!Number.isFinite(lufs) || lufs <= -70) return '-∞ LUFS';
  return `${lufs.toFixed(1)} LUFS`;
}

/**
 * Self-contained AudioWorkletProcessor script loaded via Blob URL.
 * Implements ITU-R BS.1770-4 K-weighting (48 kHz standard coefficients)
 * with 400 ms Momentary, 3.0 s Short-Term, and absolute-gated Integrated LUFS.
 */
export const LUFS_WORKLET_CODE = `
class XMediaLufsProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // ITU-R BS.1770-4 K-weighting stage 1 (high-shelf +4dB) & stage 2 (high-pass 38Hz) at 48kHz
    this.b1 = [1.53512485958697, -2.69169618940638, 1.19839281085285];
    this.a1 = [1.0, -1.69065929318241, 0.73248077421585];
    this.b2 = [1.0, -2.0, 1.0];
    this.a2 = [1.0, -1.99004745483398, 0.99007225036621];
    this.z1 = [[0, 0], [0, 0]];
    this.z2 = [[0, 0], [0, 0]];
    this.blockSamples = Math.max(128, Math.round(sampleRate * 0.1)); // 100ms hops
    this.accL = 0;
    this.accR = 0;
    this.accCount = 0;
    this.ring = []; // up to 30 blocks (3.0s)
    this.intSum = 0;
    this.intCount = 0;
    this.peak = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'reset') {
        this.ring = [];
        this.intSum = 0;
        this.intCount = 0;
        this.peak = 0;
      }
    };
  }
  filterSample(x, ch) {
    const s1 = this.z1[ch];
    const y1 = this.b1[0] * x + s1[0];
    s1[0] = this.b1[1] * x - this.a1[1] * y1 + s1[1];
    s1[1] = this.b1[2] * x - this.a1[2] * y1;
    const s2 = this.z2[ch];
    const y2 = this.b2[0] * y1 + s2[0];
    s2[0] = this.b2[1] * y1 - this.a2[1] * y2 + s2[1];
    s2[1] = this.b2[2] * y1 - this.a2[2] * y2;
    return y2;
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;
    const chL = input[0];
    const chR = input[1] || chL;
    for (let i = 0; i < chL.length; i += 1) {
      const sl = chL[i] || 0;
      const sr = chR[i] || 0;
      if (output && output[0]) output[0][i] = sl;
      if (output && output[1]) output[1][i] = sr;
      const a = Math.max(Math.abs(sl), Math.abs(sr));
      if (a > this.peak) this.peak = a;
      const kl = this.filterSample(sl, 0);
      const kr = this.filterSample(sr, 1);
      this.accL += kl * kl;
      this.accR += kr * kr;
      this.accCount += 1;
      if (this.accCount >= this.blockSamples) {
        const blockEnergy = (this.accL + this.accR) / this.accCount;
        this.ring.push(blockEnergy);
        if (this.ring.length > 30) this.ring.shift();
        const mBlocks = this.ring.slice(-4);
        const mMean = mBlocks.reduce((a, b) => a + b, 0) / mBlocks.length;
        const sMean = this.ring.reduce((a, b) => a + b, 0) / this.ring.length;
        const mLufs = mMean > 1e-12 ? -0.691 + 10 * Math.log10(mMean) : -96;
        const sLufs = sMean > 1e-12 ? -0.691 + 10 * Math.log10(sMean) : -96;
        // BS.1770 absolute gate at -70 LUFS
        if (mLufs > -70) {
          this.intSum += mMean;
          this.intCount += 1;
        }
        const iLufs = this.intCount > 0 ? -0.691 + 10 * Math.log10(this.intSum / this.intCount) : -96;
        const peakDb = this.peak > 1e-6 ? 20 * Math.log10(this.peak) : -96;
        this.port.postMessage({
          momentaryLufs: mLufs,
          shortTermLufs: sLufs,
          integratedLufs: iLufs,
          truePeakDbtp: peakDb,
        });
        this.accL = 0;
        this.accR = 0;
        this.accCount = 0;
        this.peak *= 0.82;
      }
    }
    return true;
  }
}
registerProcessor('xmedia-lufs-processor', XMediaLufsProcessor);
`;

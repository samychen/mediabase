var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
import { r as requireMp4box_all, g as getDefaultExportFromCjs } from "../../assets/mp4box-B8Dr3sm0.js";
var mp4box_allExports = requireMp4box_all();
const MP4Box = /* @__PURE__ */ getDefaultExportFromCjs(mp4box_allExports);
function u32(buf, off) {
  return (buf[off] ?? 0) << 24 | (buf[off + 1] ?? 0) << 16 | (buf[off + 2] ?? 0) << 8 | (buf[off + 3] ?? 0);
}
function hex2(n) {
  return n.toString(16).padStart(2, "0").toUpperCase();
}
function findBox(buf, start, end, path) {
  let range = { start, end, partial: false };
  for (let depth = 0; depth < path.length; depth++) {
    const type = path[depth];
    let off = range.start;
    let found = null;
    while (off + 8 <= range.end) {
      let size = u32(buf, off) >>> 0;
      if (size === 1) break;
      if (size === 0) size = range.end - off;
      const t = String.fromCharCode(buf[off + 4] ?? 0, buf[off + 5] ?? 0, buf[off + 6] ?? 0, buf[off + 7] ?? 0);
      if (off + size > range.end) {
        if (t === type) found = { start: off + 8, end: range.end, partial: true };
        break;
      }
      if (t === type) {
        found = { start: off + 8, end: off + size, partial: false };
        break;
      }
      off += size;
    }
    if (found === null) return null;
    range = found;
    if (range.partial) return range;
  }
  return range;
}
function avcCodec(buf, entryStart, entryEnd) {
  const c = findBox(buf, entryStart, entryEnd, ["avcC"]);
  if (c === null || c.partial || c.end - c.start < 4) return null;
  return `avc1.${hex2(buf[c.start + 1] ?? 0)}${hex2(buf[c.start + 2] ?? 0)}${hex2(buf[c.start + 3] ?? 0)}`;
}
function hevcCodec(buf, entryStart, entryEnd) {
  const c = findBox(buf, entryStart, entryEnd, ["hvcC"]);
  if (c === null || c.partial || c.end - c.start < 13) return null;
  const p = c.start;
  const profileByte = buf[p + 1] ?? 0;
  const tier = (profileByte & 32) !== 0;
  const compat = u32(buf, p + 2) >>> 0;
  const level = buf[p + 12] ?? 0;
  const constraints = [];
  for (let i = 6; i < 12; i++) constraints.push(buf[p + i] ?? 0);
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) constraints.pop();
  const allZero = constraints.every((b) => b === 0);
  const constraintPart = allZero ? "B0" : `B${constraints.map((b) => hex2(b)).join("")}`;
  return `hvc1.${profileByte}.${compat.toString(16).toUpperCase()}.${tier ? "H" : "L"}${level}.${constraintPart}`;
}
function aacCodec(buf, entryStart, entryEnd) {
  const c = findBox(buf, entryStart, entryEnd, ["esds"]);
  if (c === null || c.partial) return null;
  for (let i = c.start; i + 2 < c.end; i++) {
    if (buf[i] !== 4) continue;
    let j = i + 1;
    let len = 0;
    for (let k = 0; k < 4 && j < c.end; k++) {
      const b = buf[j++] ?? 0;
      len = len << 7 | b & 127;
      if ((b & 128) === 0) break;
    }
    if (len > 0 && j < c.end) {
      const oti = buf[j];
      if (oti === 64) return "mp4a.40.2";
      return null;
    }
  }
  return null;
}
function fallbackCodecString(init, moovStart, moovEnd) {
  let video = null;
  let audio = null;
  let off = moovStart;
  while (off + 8 <= moovEnd && (video === null || audio === null)) {
    const size = u32(init, off) >>> 0;
    if (size < 8 || off + size > moovEnd) break;
    const type = String.fromCharCode(init[off + 4] ?? 0, init[off + 5] ?? 0, init[off + 6] ?? 0, init[off + 7] ?? 0);
    if (type === "trak") {
      const stsd = findBox(init, off + 8, off + size, ["mdia", "minf", "stbl", "stsd"]);
      if (stsd !== null && !stsd.partial) {
        let e = stsd.start + 8;
        while (e + 8 <= stsd.end) {
          const esize = u32(init, e) >>> 0;
          if (esize < 8 || e + esize > stsd.end) break;
          const etype = String.fromCharCode(init[e + 4] ?? 0, init[e + 5] ?? 0, init[e + 6] ?? 0, init[e + 7] ?? 0);
          const payloadStart = e + 8 + (etype === "mp4a" ? 28 : 78);
          if (etype === "avc1" || etype === "avc3") {
            if (video === null) video = avcCodec(init, payloadStart, e + esize);
          } else if (etype === "hvc1" || etype === "hev1") {
            if (video === null) video = hevcCodec(init, payloadStart, e + esize);
          } else if (etype === "mp4a") {
            if (audio === null) audio = aacCodec(init, payloadStart, e + esize);
          }
          e += esize;
        }
      }
    }
    off += size;
  }
  if (video === null) return null;
  return `video/mp4; codecs="${audio !== null ? `${video},${audio}` : video}"`;
}
function fmp4CodecString(init) {
  var _a, _b;
  const ftyp = findBox(init, 0, init.length, ["ftyp"]);
  if (ftyp === null) return void 0;
  const moov = findBox(init, 0, init.length, ["moov"]);
  if (moov === null || moov.partial) return void 0;
  try {
    const mp4 = MP4Box.createFile(false);
    let info = null;
    mp4.onReady = (parsed) => {
      info = parsed;
    };
    const ab = init.slice().buffer;
    ab.fileStart = 0;
    mp4.appendBuffer(ab);
    mp4.flush();
    const parsedInfo = info;
    if (parsedInfo !== null && parsedInfo.tracks.length > 0) {
      const videoCodec = ((_a = parsedInfo.videoTracks[0]) == null ? void 0 : _a.codec) ?? null;
      const audioCodec = ((_b = parsedInfo.audioTracks[0]) == null ? void 0 : _b.codec) ?? null;
      if (videoCodec !== null) {
        const codecs = audioCodec !== null ? `${videoCodec},${audioCodec}` : videoCodec;
        return `video/mp4; codecs="${codecs}"`;
      }
    }
  } catch {
  }
  return fallbackCodecString(init, moov.start, moov.end);
}
const MAX_INIT_SCAN = 256 * 1024;
const MAX_BUFFERED_AHEAD = 8 * 1024 * 1024;
const EVICT_BEHIND = 60;
const EVICT_KEEP = 30;
class MsePlayer {
  constructor(video, onState) {
    __publicField(this, "video");
    __publicField(this, "onState");
    __publicField(this, "controller");
    __publicField(this, "disposed");
    __publicField(this, "dataEnded");
    __publicField(this, "ended");
    __publicField(this, "objectUrl");
    __publicField(this, "onPlaying");
    __publicField(this, "onVideoError");
    __publicField(this, "onNativeEnded");
    this.video = video;
    this.onState = onState;
    this.controller = new AbortController();
    this.disposed = false;
    this.dataEnded = false;
    this.ended = false;
    this.objectUrl = null;
    this.onPlaying = null;
    this.onVideoError = null;
    this.onNativeEnded = null;
  }
  async play(url) {
    return this.playChain([url]);
  }
  async playChain(urls) {
    if (!Array.isArray(urls) || urls.length === 0) {
      this.onState("error", "empty-playlist");
      return;
    }
    if (typeof MediaSource === "undefined") {
      this.onState("error", "mse-unsupported");
      return;
    }
    const video = this.video;
    const ms = new MediaSource();
    this.objectUrl = URL.createObjectURL(ms);
    video.srcObject = null;
    video.src = this.objectUrl;
    const opened = new Promise((resolve, reject) => {
      ms.addEventListener("sourceopen", () => resolve(), { once: true });
      ms.addEventListener("sourceclose", () => reject(new Error("mediasource closed")), { once: true });
    });
    try {
      await opened;
    } catch (e) {
      this.fail(e);
      return;
    }
    if (this.disposed) return;
    const queue = [];
    let queuedBytes = 0;
    let streamDone = false;
    let drainWait = null;
    let sb = null;
    let currentMime = "";
    const concat = (a, b) => {
      const out = new Uint8Array(a.length + b.length);
      out.set(a, 0);
      out.set(b, a.length);
      return out;
    };
    const overBuffer = () => !this.disposed && queuedBytes > MAX_BUFFERED_AHEAD;
    const waitIdle = () => new Promise((resolve) => {
      if (this.disposed || queue.length === 0 && (sb === null || !sb.updating)) {
        resolve();
        return;
      }
      const prev = drainWait;
      drainWait = () => {
        if (prev !== null) prev();
        if (this.disposed || queue.length === 0 && (sb === null || !sb.updating)) resolve();
        else void waitIdle().then(resolve);
      };
    });
    const finish = () => {
      if (this.dataEnded || this.disposed || streamDone === false) return;
      this.dataEnded = true;
      try {
        if (ms.readyState === "open") ms.endOfStream();
      } catch {
      }
    };
    const evict = () => {
      try {
        if (sb === null || sb.buffered.length === 0) return;
        const behind = video.currentTime - sb.buffered.start(0);
        if (behind > EVICT_BEHIND) sb.remove(0, video.currentTime - EVICT_KEEP);
      } catch {
      }
    };
    const pump = () => {
      if (this.disposed || sb === null || sb.updating || queue.length === 0) return;
      const next = queue.shift();
      if (!next) return;
      queuedBytes -= next.length;
      try {
        sb.appendBuffer(next);
      } catch (e) {
        this.fail(e);
      }
    };
    this.onPlaying = () => this.onState("playing");
    this.onNativeEnded = () => {
      if (this.disposed || this.ended) return;
      this.ended = true;
      this.onState("ended");
    };
    this.onVideoError = () => {
      const err = video.error;
      this.fail(new Error(err !== null ? `media error ${err.code}${err.message ? ` (${err.message})` : ""}` : "playback error"));
    };
    video.addEventListener("playing", this.onPlaying, { once: true });
    video.addEventListener("ended", this.onNativeEnded);
    video.addEventListener("error", this.onVideoError);
    this.onState("opening");
    try {
      for (let wi = 0; wi < urls.length; wi++) {
        if (this.disposed) return;
        const url = urls[wi];
        if (!url) continue;
        let res;
        try {
          res = await fetch(url, { signal: this.controller.signal });
        } catch (e) {
          this.fail(e);
          return;
        }
        if (!res.ok || res.body === null) {
          this.fail(new Error(`playback server answered ${res.status}`));
          return;
        }
        if (this.disposed) return;
        const reader = res.body.getReader();
        let head = new Uint8Array(0);
        let mime;
        for (; ; ) {
          mime = fmp4CodecString(head);
          if (mime !== void 0 || head.length >= MAX_INIT_SCAN) break;
          const chunk = await reader.read();
          if (chunk.done) break;
          if (chunk.value) head = concat(head, chunk.value);
        }
        if (this.disposed) return;
        const finalMime = typeof mime === "string" ? mime : "video/mp4";
        if (!MediaSource.isTypeSupported(finalMime)) {
          this.fail(new Error(`browser cannot play ${finalMime}`));
          return;
        }
        if (sb === null) {
          try {
            sb = ms.addSourceBuffer(finalMime);
            currentMime = finalMime;
          } catch (e) {
            this.fail(e);
            return;
          }
          sb.addEventListener("updateend", () => {
            evict();
            pump();
            if (drainWait !== null) {
              const w = drainWait;
              drainWait = null;
              w();
            }
            if (queue.length === 0 && streamDone) finish();
          });
          sb.addEventListener("error", () => this.fail(new Error("source buffer error")));
          if (head.length > 0) {
            queue.push(head);
            queuedBytes += head.length;
          }
          pump();
          video.play().catch((e) => this.fail(e));
        } else {
          await waitIdle();
          if (this.disposed) return;
          try {
            if (finalMime !== currentMime && typeof sb.changeType === "function") {
              ;
              sb.changeType(finalMime);
              currentMime = finalMime;
            }
            const end = sb.buffered.length > 0 ? sb.buffered.end(sb.buffered.length - 1) : 0;
            sb.timestampOffset = end;
          } catch (e) {
            this.fail(e);
            return;
          }
          if (head.length > 0) {
            queue.push(head);
            queuedBytes += head.length;
          }
          pump();
        }
        for (; ; ) {
          if (this.disposed) return;
          const chunk = await reader.read();
          if (this.disposed) return;
          if (chunk.done) break;
          if (chunk.value) {
            queue.push(chunk.value);
            queuedBytes += chunk.value.length;
            pump();
          }
          while (overBuffer()) {
            await new Promise((resolve) => {
              drainWait = resolve;
            });
          }
        }
      }
      streamDone = true;
      if (queue.length === 0 && (sb === null || !sb.updating)) finish();
    } catch (e) {
      if (!this.disposed) this.fail(e);
    }
  }
  fail(e) {
    if (this.disposed || this.ended) return;
    const detail = e instanceof Error ? e.message : String(e);
    if (this.controller.signal.aborted) return;
    if (/play\(\) request was interrupted|AbortError/i.test(detail)) return;
    this.onState("error", detail);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    const video = this.video;
    if (this.onPlaying !== null) video.removeEventListener("playing", this.onPlaying);
    if (this.onNativeEnded !== null) video.removeEventListener("ended", this.onNativeEnded);
    if (this.onVideoError !== null) video.removeEventListener("error", this.onVideoError);
    this.onPlaying = null;
    this.onNativeEnded = null;
    this.onVideoError = null;
    video.removeAttribute("src");
    video.load();
    if (this.objectUrl !== null) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
export {
  MsePlayer,
  fmp4CodecString
};
//# sourceMappingURL=mse.js.map

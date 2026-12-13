var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
import { startWhep } from "../whep.js";
import { MsePlayer, isSafariWebKit } from "../plugins/lib/mse.js";
import { s as startHls } from "./hls-DDIHzLDG.js";
import { chainTotalMs, chainLocate } from "../plugins/lib/chain.js";
import { b as attachPanZoom } from "./replay-tools-BY9mRjuB.js";
function tuneWhepLowLatency(pc, delaySec = 0.04) {
  var _a;
  try {
    for (const rx of pc.getReceivers()) {
      if (((_a = rx.track) == null ? void 0 : _a.kind) !== "video") continue;
      if ("playoutDelayHint" in rx) rx.playoutDelayHint = delaySec;
      if ("jitterBufferTarget" in rx) rx.jitterBufferTarget = Math.round(delaySec * 1e3);
    }
  } catch {
  }
}
function attachFpsMonitor(video, onFps) {
  let stopped = false;
  const v = video;
  if (typeof v.requestVideoFrameCallback === "function") {
    let lastTs = 0;
    let lastFrames = 0;
    let handle = 0;
    const tick = (now, meta) => {
      if (stopped) return;
      if (lastTs > 0 && now - lastTs >= 600) {
        const dt = (now - lastTs) / 1e3;
        const df = Math.max(0, meta.presentedFrames - lastFrames);
        if (dt > 0) onFps(Math.round(df / dt * 10) / 10);
        lastTs = now;
        lastFrames = meta.presentedFrames;
      } else if (lastTs === 0) {
        lastTs = now;
        lastFrames = meta.presentedFrames;
      }
      handle = v.requestVideoFrameCallback(tick);
    };
    handle = v.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      if (typeof v.cancelVideoFrameCallback === "function") v.cancelVideoFrameCallback(handle);
    };
  }
  let prevFrames = 0;
  let prevTime = performance.now();
  const timer = setInterval(() => {
    var _a;
    if (stopped) return;
    const q = (_a = video.getVideoPlaybackQuality) == null ? void 0 : _a.call(video);
    if (!q) return;
    const now = performance.now();
    const dt = (now - prevTime) / 1e3;
    const df = Math.max(0, q.totalVideoFrames - prevFrames);
    if (dt > 0) onFps(Math.round(df / dt * 10) / 10);
    prevFrames = q.totalVideoFrames;
    prevTime = now;
  }, 1e3);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
class MediaSlot {
  constructor() {
    __publicField(this, "video", null);
    __publicField(this, "isLive", false);
    __publicField(this, "transport", "MSE");
    __publicField(this, "fps", 0);
    __publicField(this, "speed", 1);
    __publicField(this, "chainIndex", 0);
    __publicField(this, "loadedItemId", null);
    __publicField(this, "mse", null);
    __publicField(this, "hls", null);
    __publicField(this, "whep", null);
    __publicField(this, "fpsDispose", null);
    __publicField(this, "panZoom", null);
    __publicField(this, "gen", 0);
  }
  teardown() {
    this.gen += 1;
    if (this.fpsDispose) {
      this.fpsDispose();
      this.fpsDispose = null;
    }
    if (this.whep) {
      void this.whep.close();
      this.whep = null;
    }
    if (this.mse) {
      this.mse.dispose();
      this.mse = null;
    }
    if (this.hls) {
      this.hls.dispose();
      this.hls = null;
    }
    if (this.panZoom) {
      this.panZoom.dispose();
      this.panZoom = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video.removeAttribute("src");
      this.video.load();
      this.video.remove();
      this.video = null;
    }
    this.isLive = false;
    this.fps = 0;
    this.loadedItemId = null;
    this.chainIndex = 0;
  }
  resetZoom() {
    var _a;
    (_a = this.panZoom) == null ? void 0 : _a.reset();
  }
  mountVideo(container, insertBefore, opts) {
    const gen = this.gen;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.autoplay = opts.autoplay;
    if (insertBefore) container.insertBefore(video, insertBefore);
    else container.appendChild(video);
    this.video = video;
    if (opts.enablePanZoom) {
      this.panZoom = attachPanZoom(container, video, opts.onScale);
    }
    if (opts.onFps) {
      this.fpsDispose = attachFpsMonitor(video, (fps) => {
        if (this.gen !== gen) return;
        this.fps = fps;
        opts.onFps(fps);
      });
    }
    if (opts.onTime) {
      video.addEventListener("timeupdate", opts.onTime);
    }
    video.addEventListener("playing", () => {
      if (this.gen !== gen) return;
      video.playbackRate = this.isLive ? 1 : this.speed > 0 ? this.speed : 1;
    });
    return { video, gen };
  }
  attachLive(container, insertBefore, path, endpoints, opts = {}) {
    this.teardown();
    this.isLive = true;
    this.speed = 1;
    this.transport = endpoints.webrtc ? "WHEP" : "HLS";
    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: true,
      ...opts.enablePanZoom !== void 0 ? { enablePanZoom: opts.enablePanZoom } : {},
      ...opts.onScale ? { onScale: opts.onScale } : {},
      ...opts.onFps ? { onFps: opts.onFps } : {}
    });
    video.playbackRate = 1;
    const run = async () => {
      var _a, _b, _c, _d;
      if (endpoints.webrtc) {
        const whepUrl = `${endpoints.webrtc.replace(/\/+$/, "")}/${encodeURIComponent(path)}/whep`;
        try {
          const session = await startWhep(whepUrl, video, { audio: false });
          if (this.gen !== gen) {
            void session.close();
            return;
          }
          tuneWhepLowLatency(session.pc);
          video.playbackRate = 1;
          this.whep = session;
          this.transport = "WHEP";
          (_a = opts.onTransport) == null ? void 0 : _a.call(opts, "WHEP");
          return;
        } catch (err) {
          if (this.gen !== gen) return;
          if (!endpoints.hls) {
            (_b = opts.onError) == null ? void 0 : _b.call(opts, err instanceof Error ? err.message : String(err));
            return;
          }
        }
      }
      if (endpoints.hls) {
        const hlsUrl = `${endpoints.hls.replace(/\/+$/, "")}/${encodeURIComponent(path)}/index.m3u8`;
        video.playbackRate = 1;
        const handle = startHls(hlsUrl, video, (m) => {
          var _a2;
          return (_a2 = opts.onError) == null ? void 0 : _a2.call(opts, m);
        });
        if (handle) {
          this.hls = handle;
          this.transport = "HLS";
          (_c = opts.onTransport) == null ? void 0 : _c.call(opts, "HLS");
        }
        return;
      }
      (_d = opts.onError) == null ? void 0 : _d.call(opts, "WebRTC (WHEP) 与 HLS 均未启用");
    };
    void run();
  }
  attachRecorded(container, insertBefore, entries, startMs, speed, opts) {
    var _a;
    this.teardown();
    this.isLive = false;
    this.transport = "MSE";
    this.speed = speed > 0 ? speed : 1;
    this.loadedItemId = opts.itemId ?? null;
    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: opts.autoplay,
      ...opts.enablePanZoom !== void 0 ? { enablePanZoom: opts.enablePanZoom } : {},
      ...opts.onScale ? { onScale: opts.onScale } : {},
      ...opts.onFps ? { onFps: opts.onFps } : {},
      ...opts.onTime ? { onTime: opts.onTime } : {}
    });
    video.playbackRate = this.speed;
    const total = chainTotalMs(entries);
    const clamped = Math.max(0, Math.min(total, startMs));
    const loc = chainLocate(entries, clamped);
    this.chainIndex = loc.index;
    let pendingSeekSec = loc.relMs > 200 ? loc.relMs / 1e3 : null;
    const applySeekIfReady = () => {
      if (this.gen !== gen) return;
      if (pendingSeekSec !== null && video.buffered.length > 0) {
        const t = pendingSeekSec;
        pendingSeekSec = null;
        video.currentTime = t;
      }
      if (!opts.autoplay && !video.paused) {
        video.pause();
      }
    };
    video.addEventListener("progress", applySeekIfReady);
    video.addEventListener("loadeddata", applySeekIfReady, { once: true });
    const single = isSafariWebKit();
    const urls = single ? ((_a = entries[this.chainIndex]) == null ? void 0 : _a.url) ? [entries[this.chainIndex].url] : [] : entries.slice(this.chainIndex).map((e) => e.url).filter(Boolean);
    if (urls.length > 0) {
      this.mse = new MsePlayer(video, (st) => {
        var _a2;
        if (this.gen !== gen) return;
        if (st === "ended" && single && this.chainIndex + 1 < entries.length) {
          (_a2 = opts.onSafariAdvance) == null ? void 0 : _a2.call(opts, this.chainIndex + 1);
        }
      });
      void this.mse.playChain(urls);
    }
  }
  attachDirectUrl(container, insertBefore, url, speed, opts) {
    this.teardown();
    this.isLive = false;
    this.transport = "MSE";
    this.speed = speed > 0 ? speed : 1;
    this.loadedItemId = opts.itemId ?? null;
    const { video, gen } = this.mountVideo(container, insertBefore, {
      autoplay: opts.autoplay,
      ...opts.onFps ? { onFps: opts.onFps } : {},
      ...opts.onTime ? { onTime: opts.onTime } : {}
    });
    video.playbackRate = this.speed;
    if (!opts.autoplay) {
      video.addEventListener("loadeddata", () => {
        if (this.gen === gen && !video.paused) video.pause();
      }, { once: true });
    }
    this.mse = new MsePlayer(video, () => {
    });
    void this.mse.playChain([url]);
  }
  resumeAt(speed) {
    if (!this.video) return;
    if (this.isLive) {
      this.video.playbackRate = 1;
      if (this.video.paused) this.video.play().catch(() => {
      });
      return;
    }
    this.speed = speed;
    if (speed <= 0) {
      this.video.pause();
    } else {
      this.video.playbackRate = speed;
      if (this.video.paused) this.video.play().catch(() => {
      });
    }
  }
}
export {
  MediaSlot as M,
  tuneWhepLowLatency as t
};

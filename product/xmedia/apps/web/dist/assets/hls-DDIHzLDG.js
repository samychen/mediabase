import { _ as __vitePreload } from "./preload-helper-BbOs9S9B.js";
let hlsCtorPromise = null;
function loadHlsCtor() {
  if (!hlsCtorPromise) {
    hlsCtorPromise = __vitePreload(() => import("./hls-DWlz8qU1.js"), true ? [] : void 0, import.meta.url).then((m) => m.default);
  }
  return hlsCtorPromise;
}
function canPlayNativeHls() {
  if (typeof document === "undefined") return false;
  const v = document.createElement("video");
  return v.canPlayType("application/vnd.apple.mpegurl") !== "" || v.canPlayType("audio/mpegurl") !== "";
}
function canUseMseHls() {
  return typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function";
}
function isHlsSupported() {
  return canPlayNativeHls() || canUseMseHls();
}
function attachHlsJs(url, video, onError, lowLatencyMode) {
  let disposed = false;
  let hls = null;
  video.srcObject = null;
  video.removeAttribute("src");
  void loadHlsCtor().then((Hls) => {
    if (disposed) return;
    if (!Hls.isSupported()) {
      onError == null ? void 0 : onError("当前浏览器不支持 hls.js 播放");
      return;
    }
    const inst = new Hls({
      lowLatencyMode,
      enableWorker: true,
      backBufferLength: 30
    });
    hls = inst;
    let mediaRecoveryAttempts = 0;
    let resetAttempts = 0;
    inst.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.details === "mediaSourceRequiresReset" && resetAttempts < 2) {
        resetAttempts += 1;
        inst.detachMedia();
        inst.attachMedia(video);
        inst.startLoad();
        return;
      }
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        inst.startLoad();
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
        mediaRecoveryAttempts += 1;
        inst.recoverMediaError();
        return;
      }
      onError == null ? void 0 : onError(data.details ?? "HLS 播放失败");
    });
    inst.loadSource(url);
    inst.attachMedia(video);
    video.play().catch(() => {
    });
  }).catch((err) => {
    if (!disposed) {
      onError == null ? void 0 : onError(`加载 hls.js 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return {
    kind: "hls.js",
    getLatencyMs() {
      if (hls && typeof hls.latency === "number" && Number.isFinite(hls.latency) && hls.latency >= 0) {
        return Math.round(hls.latency * 1e3);
      }
      if (video.buffered.length > 0) {
        const end = video.buffered.end(video.buffered.length - 1);
        if (Number.isFinite(end)) return Math.max(0, Math.round((end - video.currentTime) * 1e3));
      }
      return null;
    },
    dispose() {
      disposed = true;
      if (hls) {
        hls.destroy();
        hls = null;
      }
    }
  };
}
function startHls(url, video, onError) {
  if (canPlayNativeHls()) {
    let disposed = false;
    let retries = 0;
    let retryTimer = null;
    let fallbackHandle = null;
    const clearTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };
    const loadNative = () => {
      if (disposed) return;
      video.srcObject = null;
      video.src = url;
      video.play().catch(() => {
      });
    };
    const handleNativeError = () => {
      if (disposed) return;
      if (retries < 2) {
        retries += 1;
        clearTimer();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (disposed) return;
          video.removeAttribute("src");
          video.load();
          loadNative();
        }, 1e3);
        return;
      }
      video.removeEventListener("error", handleNativeError);
      if (canUseMseHls()) {
        fallbackHandle = attachHlsJs(url, video, onError, false);
        return;
      }
      const err = video.error;
      const detail = (err == null ? void 0 : err.message) || (err ? `media error ${err.code}` : "原生 HLS 播放失败");
      onError == null ? void 0 : onError(detail);
    };
    video.addEventListener("error", handleNativeError);
    loadNative();
    return {
      kind: "native",
      getLatencyMs() {
        if (fallbackHandle == null ? void 0 : fallbackHandle.getLatencyMs) return fallbackHandle.getLatencyMs();
        if (video.buffered.length > 0) {
          const end = video.buffered.end(video.buffered.length - 1);
          if (Number.isFinite(end)) return Math.max(0, Math.round((end - video.currentTime) * 1e3));
        }
        return null;
      },
      dispose() {
        disposed = true;
        clearTimer();
        video.removeEventListener("error", handleNativeError);
        if (fallbackHandle) {
          fallbackHandle.dispose();
          fallbackHandle = null;
        } else {
          video.removeAttribute("src");
          video.load();
        }
      }
    };
  }
  if (canUseMseHls()) {
    return attachHlsJs(url, video, onError, true);
  }
  onError == null ? void 0 : onError("当前浏览器不支持 HLS 播放");
  return null;
}
export {
  isHlsSupported as i,
  startHls as s
};

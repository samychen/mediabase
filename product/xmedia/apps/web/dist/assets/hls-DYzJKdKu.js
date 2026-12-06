import { H as Hls } from "./hls-DEoHuuT4.js";
function canPlayNativeHls() {
  if (typeof document === "undefined") return false;
  const v = document.createElement("video");
  return v.canPlayType("application/vnd.apple.mpegurl") !== "" || v.canPlayType("audio/mpegurl") !== "";
}
function isHlsSupported() {
  return Hls.isSupported() || canPlayNativeHls();
}
function startHls(url, video, onError) {
  if (Hls.isSupported()) {
    const hls = new Hls({
      lowLatencyMode: true,
      enableWorker: true,
      backBufferLength: 30
    });
    let mediaRecoveryAttempts = 0;
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
        mediaRecoveryAttempts += 1;
        hls.recoverMediaError();
        return;
      }
      onError == null ? void 0 : onError(data.details ?? "HLS 播放失败");
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    video.play().catch(() => {
    });
    return {
      kind: "hls.js",
      dispose() {
        hls.destroy();
      }
    };
  }
  if (canPlayNativeHls()) {
    video.srcObject = null;
    video.src = url;
    video.play().catch(() => {
    });
    return {
      kind: "native",
      dispose() {
        video.removeAttribute("src");
        video.load();
      }
    };
  }
  onError == null ? void 0 : onError("当前浏览器不支持 HLS 播放");
  return null;
}
export {
  isHlsSupported as i,
  startHls as s
};
//# sourceMappingURL=hls-DYzJKdKu.js.map

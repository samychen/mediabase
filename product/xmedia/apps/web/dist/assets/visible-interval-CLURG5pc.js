function setVisibleInterval(fn, intervalMs, options) {
  let disposed = false;
  const catchUp = (options == null ? void 0 : options.catchUpOnVisible) ?? true;
  const tick = () => {
    if (disposed) return;
    if (typeof document !== "undefined" && document.hidden) return;
    fn();
  };
  const timer = setInterval(tick, intervalMs);
  const onVis = () => {
    if (disposed || !catchUp) return;
    if (typeof document !== "undefined" && !document.hidden) {
      fn();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVis);
  }
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
    }
  };
}
export {
  setVisibleInterval as s
};

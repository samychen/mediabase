// visible-interval.ts — visibility-gated interval timer for plugin polling.
// Automatically skips ticks while the browser tab is hidden (`document.hidden`)
// and optionally fires an immediate catch-up tick when the tab becomes visible again.

export interface VisibleIntervalHandle {
  dispose: () => void
}

export function setVisibleInterval(
  fn: () => void,
  intervalMs: number,
  options?: { catchUpOnVisible?: boolean },
): VisibleIntervalHandle {
  let disposed = false
  const catchUp = options?.catchUpOnVisible ?? true

  const tick = (): void => {
    if (disposed) return
    if (typeof document !== 'undefined' && document.hidden) return
    fn()
  }

  const timer = setInterval(tick, intervalMs)

  const onVis = (): void => {
    if (disposed || !catchUp) return
    if (typeof document !== 'undefined' && !document.hidden) {
      fn()
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVis)
  }

  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis)
      }
    },
  }
}

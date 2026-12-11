export interface ClipMarker {
  id: string
  path: string
  startMs: number
  endMs: number
  startIso?: string
  durationSec: number
  tag: string
  note: string
  createdAt: string
}

const STORAGE_MARKERS = 'xmedia:replay:markers'

export function loadClipMarkers(): ClipMarker[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_MARKERS) || '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is ClipMarker =>
      item !== null && typeof item === 'object' &&
      typeof (item as ClipMarker).id === 'string' &&
      typeof (item as ClipMarker).path === 'string' &&
      typeof (item as ClipMarker).startMs === 'number' &&
      typeof (item as ClipMarker).endMs === 'number')
  } catch {
    return []
  }
}

export function saveClipMarkers(markers: ClipMarker[]): void {
  try {
    localStorage.setItem(STORAGE_MARKERS, JSON.stringify(markers))
  } catch { /* ignore quota errors */ }
}

export function addClipMarker(input: Omit<ClipMarker, 'id' | 'createdAt'>): ClipMarker[] {
  const markers = loadClipMarkers()
  const marker: ClipMarker = {
    ...input,
    id: `mk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
  }
  const next = [marker, ...markers].slice(0, 200)
  saveClipMarkers(next)
  return next
}

export function removeClipMarker(id: string): ClipMarker[] {
  const next = loadClipMarkers().filter((m) => m.id !== id)
  saveClipMarkers(next)
  return next
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export interface PanZoomHandle {
  reset: () => void
  dispose: () => void
}

/**
 * Lightweight wheel-zoom + drag-pan + double-click-reset controller for a
 * video element inside a clipped stage container.
 */
export function attachPanZoom(
  container: HTMLElement,
  target: HTMLElement,
  onScaleChange?: (scale: number) => void,
): PanZoomHandle {
  let scale = 1
  let tx = 0
  let ty = 0
  let dragging = false
  let startX = 0
  let startY = 0
  let baseTx = 0
  let baseTy = 0

  container.style.overflow = 'hidden'
  target.style.transformOrigin = 'center center'
  target.style.willChange = 'transform'

  const clampPan = (): void => {
    if (scale <= 1) {
      tx = 0
      ty = 0
      return
    }
    const maxX = (container.clientWidth * (scale - 1)) / 2
    const maxY = (container.clientHeight * (scale - 1)) / 2
    tx = Math.max(-maxX, Math.min(maxX, tx))
    ty = Math.max(-maxY, Math.min(maxY, ty))
  }

  const apply = (): void => {
    clampPan()
    target.style.transform = scale <= 1.001 ? '' : `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${scale.toFixed(3)})`
    target.style.cursor = scale > 1.001 ? (dragging ? 'grabbing' : 'grab') : ''
    onScaleChange?.(scale)
  }

  const reset = (): void => {
    scale = 1
    tx = 0
    ty = 0
    dragging = false
    apply()
  }

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    scale = Math.max(1, Math.min(4, scale * factor))
    if (scale < 1.02) scale = 1
    apply()
  }

  const onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0 || scale <= 1.001) return
    dragging = true
    startX = e.clientX
    startY = e.clientY
    baseTx = tx
    baseTy = ty
    apply()
    e.preventDefault()
  }

  const onMouseMove = (e: MouseEvent): void => {
    if (!dragging) return
    tx = baseTx + (e.clientX - startX)
    ty = baseTy + (e.clientY - startY)
    apply()
  }

  const onMouseUp = (): void => {
    if (!dragging) return
    dragging = false
    apply()
  }

  const onDblClick = (): void => {
    reset()
  }

  container.addEventListener('wheel', onWheel, { passive: false })
  container.addEventListener('mousedown', onMouseDown)
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)
  container.addEventListener('dblclick', onDblClick)

  return {
    reset,
    dispose: () => {
      container.removeEventListener('wheel', onWheel)
      container.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      container.removeEventListener('dblclick', onDblClick)
      target.style.transform = ''
      target.style.cursor = ''
    },
  }
}

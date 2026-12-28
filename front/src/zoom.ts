export const minZoom = 0.25
export const maxZoom = 3

export const clampZoom = (zoom: number): number => Math.min(maxZoom, Math.max(minZoom, zoom))

export const stepZoom = (zoom: number, direction: 1 | -1): number => clampZoom(direction > 0 ? zoom * 1.25 : zoom / 1.25)

export const wheelFactor = (deltaY: number, deltaMode: number, ctrlKey: boolean): number => {
  const unit = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002
  const amount = -deltaY * unit * (ctrlKey ? 5 : 1)
  return Math.exp(Math.min(0.25, Math.max(-0.25, amount)))
}

export type Camera = { x: number; y: number }

export const zoomAt = (camera: Camera, zoom: number, next: number, cx: number, cy: number): Camera => ({
  x: cx - ((cx - camera.x) / zoom) * next,
  y: cy - ((cy - camera.y) / zoom) * next,
})

export const wheelPan = (deltaX: number, deltaY: number, deltaMode: number, shift: boolean): Camera => {
  const unit = deltaMode === 1 ? 16 : deltaMode ? 400 : 1
  return shift && deltaX === 0 ? { x: -deltaY * unit, y: 0 } : { x: -deltaX * unit, y: -deltaY * unit }
}

export type Rect = { x: number; y: number; w: number; h: number }

const clamp = (value: number, low: number, high: number): number => (low > high ? (low + high) / 2 : Math.min(high, Math.max(low, value)))

export const keepRoot = (camera: Camera, zoom: number, root: Rect, width: number, height: number): Camera => {
  const w = root.w * zoom
  const h = root.h * zoom
  const left = camera.x + root.x * zoom
  const middle = camera.y + (root.y + root.h / 2) * zoom
  const margin = 40
  return {
    x: camera.x + clamp(left, margin, width - margin - w) - left,
    y: camera.y + clamp(middle, Math.max(height * 0.4, margin + h / 2), Math.min(height * 0.6, height - margin - h / 2)) - middle,
  }
}

export const crispFloor = 0.6

export const farScale = (zoom: number): number => Math.round(Math.min(1.4, Math.max(1, 0.75 / zoom)) * 100) / 100

export const stageScale = (zoom: number): { zoom: number; scale: number } =>
  zoom >= crispFloor ? { zoom, scale: 1 } : { zoom: crispFloor, scale: zoom / crispFloor }

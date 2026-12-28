import { clampZoom, type Camera } from "./zoom"

export type Point = { x: number; y: number }

export const touchSlop = 8

export const holdDelay = 450

export type PinchStart = { zoom: number; camera: Camera; a: Point; b: Point }

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

export const pinchView = (start: PinchStart, a: Point, b: Point): { zoom: number; camera: Camera } => {
  const before = Math.hypot(start.b.x - start.a.x, start.b.y - start.a.y)
  const now = Math.hypot(b.x - a.x, b.y - a.y)
  const zoom = clampZoom(before > 0 ? (start.zoom * now) / before : start.zoom)
  const from = middle(start.a, start.b)
  const to = middle(a, b)
  const world = { x: (from.x - start.camera.x) / start.zoom, y: (from.y - start.camera.y) / start.zoom }
  return { zoom, camera: { x: to.x - world.x * zoom, y: to.y - world.y * zoom } }
}

export const touchMode = (moved: number, held: boolean, onNode: boolean): "wait" | "pan" | "drag" =>
  held && onNode ? "drag" : moved >= touchSlop ? "pan" : "wait"

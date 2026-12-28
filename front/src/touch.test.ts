import { expect, test } from "bun:test"
import { pinchView, touchMode, touchSlop } from "./touch"

test("dragging one finger moves the canvas, even when starting on top of a node", () => {
  expect(touchMode(touchSlop - 1, false, true)).toBe("wait")
  expect(touchMode(touchSlop, false, true)).toBe("pan")
  expect(touchMode(touchSlop + 40, false, false)).toBe("pan")
})

test("holding still on a node starts dragging the node; on the background, holding changes nothing", () => {
  expect(touchMode(2, true, true)).toBe("drag")
  expect(touchMode(2, true, false)).toBe("wait")
})

test("pinch keeps the point that was between the fingers under them and scales by distance", () => {
  const start = { zoom: 1, camera: { x: 0, y: 0 }, a: { x: 100, y: 100 }, b: { x: 200, y: 100 } }
  const view = pinchView(start, { x: 50, y: 100 }, { x: 250, y: 100 })
  expect(view.zoom).toBe(2)
  expect(view.camera).toEqual({ x: -150, y: -100 })
  const moved = pinchView(start, { x: 130, y: 140 }, { x: 230, y: 140 })
  expect(moved).toEqual({ zoom: 1, camera: { x: 30, y: 40 } })
})

test("pinch respects the zoom limits", () => {
  const start = { zoom: 1, camera: { x: 0, y: 0 }, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }
  expect(pinchView(start, { x: 0, y: 0 }, { x: 1000, y: 0 }).zoom).toBe(3)
  expect(pinchView(start, { x: 0, y: 0 }, { x: 1, y: 0 }).zoom).toBe(0.25)
})

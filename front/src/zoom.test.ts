import { expect, test } from "bun:test"
import { clampZoom, farScale, keepRoot, stageScale, maxZoom, minZoom, stepZoom, wheelFactor, wheelPan, zoomAt } from "./zoom"

test("zoom respects the limits and the steps are symmetric", () => {
  expect(clampZoom(0.01)).toBe(minZoom)
  expect(clampZoom(50)).toBe(maxZoom)
  expect(stepZoom(1, 1) * stepZoom(1, -1)).toBeCloseTo(1)
  expect(stepZoom(maxZoom, 1)).toBe(maxZoom)
  expect(stepZoom(minZoom, -1)).toBe(minZoom)
})

test("scrolling up zooms in and down zooms out; pinch weighs more than scrolling", () => {
  expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1)
  expect(wheelFactor(100, 0, false)).toBeLessThan(1)
  expect(wheelFactor(-5, 0, true)).toBeGreaterThan(wheelFactor(-5, 0, false))
})

test("a wheel spin with Ctrl or Cmd changes zoom in a moderate step, never explosive", () => {
  expect(wheelFactor(-100, 0, true)).toBeLessThan(1.3)
  expect(wheelFactor(100, 0, true)).toBeGreaterThan(0.77)
  expect(wheelFactor(-100, 0, false)).toBeLessThan(1.3)
  expect(wheelFactor(-3, 0, true)).toBeCloseTo(Math.exp(0.03))
})

test("the map point under the cursor stays under the cursor after zooming", () => {
  const camera = { x: -340, y: 120 }
  const cursor = { x: 220, y: 310 }
  const point = { x: (cursor.x - camera.x) / 1, y: (cursor.y - camera.y) / 1 }
  for (const after of [0.25, 0.5, 1.7, 3]) {
    const next = zoomAt(camera, 1, after, cursor.x, cursor.y)
    expect((cursor.x - next.x) / after).toBeCloseTo(point.x)
    expect((cursor.y - next.y) / after).toBeCloseTo(point.y)
  }
})

test("scrolling without a modifier pans the canvas in the scroll direction; Shift turns horizontal; lines become pixels", () => {
  expect(wheelPan(0, 40, 0, false)).toEqual({ x: -0, y: -40 })
  expect(wheelPan(25, -10, 0, false)).toEqual({ x: -25, y: 10 })
  expect(wheelPan(0, 3, 1, true)).toEqual({ x: -48, y: 0 })
})

test("opening: the root stays whole and near the vertical center in any window, even if the rest does not fit", () => {
  const root = { x: 0, y: -22, w: 114, h: 44 }
  for (const [width, height] of [[1280, 692], [1440, 872], [1600, 872], [2000, 1222]]) {
    for (const start of [{ x: 300, y: height + 400 }, { x: -900, y: -700 }, { x: width / 2, y: height / 2 }]) {
      for (const zoom of [0.6, 1]) {
        const camera = keepRoot(start, zoom, root, width, height)
        const top = camera.y + root.y * zoom
        const bottom = top + root.h * zoom
        const left = camera.x + root.x * zoom
        expect(top).toBeGreaterThanOrEqual(height * 0.4 - (root.h * zoom) / 2 - 0.01)
        expect(bottom).toBeLessThanOrEqual(height * 0.6 + (root.h * zoom) / 2 + 0.01)
        expect(left).toBeGreaterThanOrEqual(40)
        expect(left + root.w * zoom).toBeLessThanOrEqual(width - 40)
      }
    }
  }
  expect(keepRoot({ x: 500, y: 400 }, 1, root, 1440, 872)).toEqual({ x: 500, y: 400 })
})

test("from 60% up the canvas is redrawn at final size; below, the rest becomes scale; the total is always the zoom", () => {
  expect(stageScale(2)).toEqual({ zoom: 2, scale: 1 })
  expect(stageScale(0.75)).toEqual({ zoom: 0.75, scale: 1 })
  expect(stageScale(0.3)).toEqual({ zoom: 0.6, scale: 0.5 })
  for (const value of [0.25, 0.6, 1, 1.5, 3]) expect(stageScale(value).zoom * stageScale(value).scale).toBeCloseTo(value)
})

test("from far away the node signals grow up to 1.4 times to stay legible; up close they stay at normal size", () => {
  expect(farScale(1)).toBe(1)
  expect(farScale(0.75)).toBe(1)
  expect(farScale(0.6)).toBe(1.25)
  expect(farScale(0.25)).toBe(1.4)
  expect(farScale(3)).toBe(1)
})

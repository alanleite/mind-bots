import { expect, test } from "bun:test"
import { preferredPanel, shownPanel, centeredOn, clampPanel, easeInOut, fullPanel, keyboardInset, minMap, minPanel, narrowScreen, storedPanel } from "./panel"

test("panel width starts at half and stays between its minimum and the map minimum", () => {
  expect(storedPanel(null, 1600)).toBe(800)
  expect(storedPanel("", 1600)).toBe(800)
  expect(storedPanel("abc", 1600)).toBe(800)
  expect(storedPanel("960", 1600)).toBe(960)
  expect(clampPanel(100, 1600)).toBe(minPanel)
  expect(clampPanel(1500, 1600)).toBe(1600 - minMap)
  expect(storedPanel(null, 870)).toBe(435)
})

test("narrow screen: the panel takes the whole screen", () => {
  expect(fullPanel(narrowScreen)).toBe(true)
  expect(fullPanel(narrowScreen + 1)).toBe(false)
  expect(clampPanel(500, 390)).toBe(390)
})

test("window just above the cutoff: panel and map share it without overflowing", () => {
  const width = clampPanel(800, 740)
  expect(width).toBeLessThanOrEqual(740 - minMap)
  expect(width).toBeGreaterThan(0)
})

test("the camera puts the node center at the center of the map area", () => {
  const camera = centeredOn({ x: 100, y: 40, w: 200, h: 40 }, 2, { w: 800, h: 900 })
  expect(camera).toEqual({ x: 400 - 400, y: 450 - 120 })
  expect(centeredOn({ x: 0, y: 0, w: 10, h: 10 }, 1, { w: 100, h: 100 })).toEqual({ x: 45, y: 45 })
})

test("easing is smooth at the ends and in the middle", () => {
  expect(easeInOut(0)).toBe(0)
  expect(easeInOut(1)).toBe(1)
  expect(easeInOut(0.5)).toBe(0.5)
  expect(easeInOut(0.25)).toBeLessThan(0.25)
})

test("the preferred width is kept whole and only the shown width respects the window", () => {
  const preferred = preferredPanel("960")
  expect(shownPanel(preferred, 1000)).toBe(1000 - minMap)
  expect(shownPanel(preferred, 1600)).toBe(960)
  expect(preferredPanel(null)).toBeNull()
})

test("the on-screen keyboard inset is what the visible viewport leaves uncovered at the bottom, never negative", () => {
  expect(keyboardInset(1024, 1024, 0)).toBe(0)
  expect(keyboardInset(1024, 640, 0)).toBe(384)
  expect(keyboardInset(1024, 640, 100)).toBe(284)
  expect(keyboardInset(1024, 1030, 0)).toBe(0)
})

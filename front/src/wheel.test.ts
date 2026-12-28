import { expect, test } from "bun:test"
import { notchFactor, wheelKind, type WheelKind, type WheelMemory, type WheelSample } from "./wheel"

const sample = (part: Partial<WheelSample>): WheelSample => ({ t: 0, mode: 0, dx: 0, dy: 0, legacy: 0, ctrl: false, meta: false, shift: false, ...part })

const run = (events: Partial<WheelSample>[], start: WheelMemory = null): WheelKind[] => {
  let memory = start
  return events.map((part) => {
    const result = wheelKind(sample(part), memory)
    memory = result.memory
    return result.kind
  })
}

const stream = (values: [number, number][], every = 16, from = 0): Partial<WheelSample>[] =>
  values.map(([dx, dy], index) => ({ t: from + index * every, dx, dy, legacy: -3 * dy }))

test("mouse wheel in Chrome on Mac: 100 px per notch, legacy 120, notch by notch and spinning fast", () => {
  expect(run([{ t: 0, dy: 100, legacy: -120 }, { t: 400, dy: -100, legacy: 120 }, { t: 900, dy: 100, legacy: -120 }])).toEqual(["zoom", "zoom", "zoom"])
  expect(run([{ t: 0, dy: 100, legacy: -120 }, { t: 20, dy: 200, legacy: -240 }, { t: 36, dy: 300, legacy: -360 }])).toEqual(["zoom", "zoom", "zoom"])
})

test("mouse wheel in Safari: steps of 4.000244140625 px", () => {
  expect(run([{ t: 0, dy: 4.000244140625, legacy: -12 }, { t: 300, dy: -8.00048828125, legacy: 24 }])).toEqual(["zoom", "zoom"])
})

test("mouse wheel in Firefox: lines", () => {
  expect(run([{ t: 0, mode: 1, dy: 3 }, { t: 30, mode: 1, dy: 6 }, { t: 600, mode: 1, dy: -3 }])).toEqual(["zoom", "zoom", "zoom"])
})

test("trackpad starts slowly and keeps moving even when the momentum passes 50 px with no horizontal delta", () => {
  const gesture = stream([[0, 1], [0, 3], [1, 6], [0, 10], [0, 18], [1, 30], [0, 45], [0, 62], [0, 80], [0, 74], [0, 60], [0, 41], [0, 22], [0, 9], [0, 3], [0, 1]])
  expect(run(gesture).every((kind) => kind === "pan")).toBe(true)
})

test("trackpad in Safari: fractions and legacy that is triple the delta", () => {
  expect(run(stream([[0, 0.5], [0, 2], [0, 4], [0, 12], [0, 40], [0, 21]]))).toEqual(["pan", "pan", "pan", "pan", "pan", "pan"])
  expect(run([{ t: 0, dy: 40, legacy: -120 }])).toEqual(["pan"])
})

test("diagonal trackpad moves from the first event", () => {
  expect(run(stream([[6, 50], [8, 70]]))).toEqual(["pan", "pan"])
})

test("a pause on the trackpad and a slow return keeps moving", () => {
  expect(run([...stream([[0, 4], [0, 9], [0, 3]]), ...stream([[0, 2], [0, 7]], 16, 600)])).toEqual(["pan", "pan", "pan", "pan", "pan"])
})

test("horizontal delta in the middle of a wheel spin starts moving: it was a trackpad", () => {
  expect(run([{ t: 0, dy: 100, legacy: -120 }, { t: 16, dx: 3, dy: 20, legacy: -60 }, { t: 32, dy: 30, legacy: -90 }])).toEqual(["zoom", "pan", "pan"])
})

test("Ctrl or Cmd is always pinch, Shift is always pan", () => {
  expect(run([{ t: 0, dy: 3, ctrl: true }, { t: 10, dy: 100, legacy: -120, meta: true }])).toEqual(["pinch", "pinch"])
  expect(run([{ t: 0, dy: 100, legacy: -120, shift: true }])).toEqual(["pan"])
})

test("releasing Shift in the middle of a spin goes back to deciding by the event", () => {
  expect(run([{ t: 0, dy: 100, legacy: -120, shift: true }, { t: 30, dy: 100, legacy: -120, shift: true }, { t: 60, dy: 100, legacy: -120 }])).toEqual(["pan", "pan", "zoom"])
})

test("when in doubt, pan: small event, no notch pattern", () => {
  expect(run([{ t: 0, dy: 7 }])).toEqual(["pan"])
})

test("where the rule fails: a smooth-scroll mouse looks like a trackpad and pans the canvas", () => {
  expect(run(stream([[0, 2], [0, 6], [0, 12], [0, 8], [0, 3]], 8))).toEqual(["pan", "pan", "pan", "pan", "pan"])
})

test("where the rule fails: a trackpad that starts at 50 px or more, straight, becomes zoom for the whole gesture", () => {
  expect(run([{ t: 0, dy: 56, legacy: -168 }, { t: 16, dy: 25, legacy: -75 }, { t: 32, dy: 12, legacy: -36 }])).toEqual(["zoom", "zoom", "zoom"])
})

test("one wheel notch zooms in or out 1.2 times; a fast spin is capped at two notches", () => {
  expect(notchFactor(sample({ dy: 100 }))).toBeCloseTo(1 / 1.2)
  expect(notchFactor(sample({ dy: -100 }))).toBeCloseTo(1.2)
  expect(notchFactor(sample({ mode: 1, dy: -3 }))).toBeCloseTo(1.2)
  expect(notchFactor(sample({ dy: -4.000244140625 }))).toBeCloseTo(1.2)
  expect(notchFactor(sample({ dy: -900 }))).toBeCloseTo(1.44)
})

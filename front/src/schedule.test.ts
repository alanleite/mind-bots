import { expect, test } from "bun:test"
import { atFromTime, cadenceLabel, clockState, clockTime, dayLabel, formOf, nextLabel, pausable, runLabel, shortLabel, spanLabel, taskLabel, untilLabel, whenOf } from "./schedule"

const now = new Date(2026, 11, 27, 14, 0, 0).getTime()
const min = 60_000

test("clock state", () => {
  expect(clockState({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now })).toBe("active")
  expect(clockState({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now, paused: true })).toBe("paused")
  expect(clockState({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now, waiting: now - 5 })).toBe("waiting")
  expect(clockState({ when: { kind: "after", ms: min }, task: { text: "a" } })).toBe("finished")
})

test("time left and cadence in words", () => {
  expect(spanLabel(45_000)).toBe("45 s")
  expect(spanLabel(12 * min)).toBe("12 min")
  expect(spanLabel(125 * min)).toBe("2 h 5 min")
  expect(spanLabel(24 * 60 * min)).toBe("1 day")
  expect(untilLabel(now + 12 * min - 30_000, now)).toBe("in 12 min")
  expect(untilLabel(now + 500, now)).toBe("now")
  expect(cadenceLabel({ when: { kind: "every", ms: 30 * min }, task: { text: "a" } }, now)).toBe("every 30 min")
  expect(cadenceLabel({ when: { kind: "at", at: new Date(2026, 11, 27, 14, 30).getTime() }, task: { text: "a" } }, now)).toBe("once, at 14:30")
  expect(cadenceLabel({ when: { kind: "after", ms: min }, task: { text: "a" }, next: new Date(2026, 11, 28, 9, 5).getTime() }, now)).toBe("once, tomorrow at 9:05")
  expect(clockTime(new Date(2027, 0, 3, 8, 0).getTime(), now)).toBe("on 01/03 at 8:00")
})

test("task, last run and next run", () => {
  expect(taskLabel({ skill: "command:review", text: "branch" }, null)).toBe("/review branch")
  expect(taskLabel({ skill: "summarize" }, [{ ref: "summarize", title: "Summarize", kind: "skill" }])).toBe("/Summarize")
  expect(taskLabel({ text: "run the tests" }, null)).toBe("run the tests")
  expect(runLabel({ at: now - 3 * min, outcome: "sent" }, now)).toBe("Sent 3 min ago")
  expect(runLabel({ at: now - 10_000, outcome: "refused", reason: "Skill not found: echo" }, now)).toBe("Refused just now: Skill not found: echo")
  expect(nextLabel({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now + 90_000 }, now)).toBe("in 2 min")
  expect(nextLabel({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now, waiting: now - 5 }, now)).toContain("waiting for the session to be free")
})

test("building the when from the form", () => {
  expect(whenOf({ kind: "after", amount: 2, unit: "h", time: "" }, now)).toEqual({ ok: true, when: { kind: "after", ms: 2 * 60 * min } })
  expect(whenOf({ kind: "every", amount: 1, unit: "min", time: "" }, now)).toEqual({ ok: true, when: { kind: "every", ms: min } })
  expect(whenOf({ kind: "every", amount: 0.5, unit: "min", time: "" }, now).ok).toBe(false)
  expect(whenOf({ kind: "after", amount: 0, unit: "min", time: "" }, now).ok).toBe(false)
  expect(whenOf({ kind: "at", amount: 0, unit: "min", time: "14:30" }, now)).toEqual({ ok: true, when: { kind: "at", at: new Date(2026, 11, 27, 14, 30).getTime() } })
  expect(atFromTime("13:00", now)).toBe(new Date(2026, 11, 28, 13, 0).getTime())
  expect(atFromTime("25:00", now)).toBeNull()
  expect(formOf({ kind: "every", ms: 2 * 24 * 60 * min }, now)).toMatchObject({ kind: "every", amount: 2, unit: "d" })
  expect(formOf({ kind: "after", ms: 90 * min }, now)).toMatchObject({ kind: "after", amount: 90, unit: "min" })
  expect(formOf(undefined, now)).toMatchObject({ kind: "every", amount: 30, unit: "min" })
})

test("short label for the badge and the summary", () => {
  const base = { when: { kind: "every" as const, ms: min }, task: { text: "a" } }
  expect(shortLabel({ ...base, next: now + 5 * min }, now)).toBe("in 5 min")
  expect(shortLabel({ ...base, next: now, waiting: now - 1 }, now)).toBe("waiting for the session")
  expect(shortLabel({ ...base, next: now, paused: true }, now)).toBe("paused")
  expect(shortLabel(base, now)).toBe("already ran")
})

test("pausing only when it does not discard a pending single run", () => {
  expect(pausable({ when: { kind: "after", ms: min }, task: { text: "a" }, next: now, waiting: now - 1 })).toBe(false)
  expect(pausable({ when: { kind: "every", ms: min }, task: { text: "a" }, next: now, waiting: now - 1 })).toBe(true)
  expect(pausable({ when: { kind: "after", ms: min }, task: { text: "a" }, next: now + min })).toBe(true)
  expect(pausable({ when: { kind: "after", ms: min }, task: { text: "a" } })).toBe(false)
})

const sp = "Etc/GMT+3"
const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour + 3, minute)
const sunday = at(27, 11, 0)

test("daily: cadence in words, zone only when it differs", () => {
  const plan = (days?: number[], zone = sp) => ({ when: { kind: "daily" as const, time: "09:00", zone, ...(days ? { days } : {}) }, task: { text: "a" } })
  expect(cadenceLabel(plan(), sunday, sp)).toBe("every day at 09:00")
  expect(cadenceLabel(plan([1, 2, 3, 4, 5]), sunday, sp)).toBe("weekdays at 09:00")
  expect(cadenceLabel(plan([1, 3, 5]), sunday, sp)).toBe("Mon, Wed and Fri at 09:00")
  expect(cadenceLabel(plan([6]), sunday, sp)).toBe("Sat at 09:00")
  expect(cadenceLabel(plan(), sunday, "UTC")).toBe("every day at 09:00 (Etc/GMT+3)")
})

test("daily: next run spelled out", () => {
  expect(dayLabel(at(27, 17), sunday, sp)).toBe("today at 17:00")
  expect(dayLabel(at(28, 9), sunday, sp)).toBe("tomorrow at 09:00")
  expect(dayLabel(at(30, 9), sunday, sp)).toBe("Wed 09:00")
  expect(dayLabel(Date.UTC(2027, 0, 3, 12), sunday, sp)).toBe("01/03 at 09:00")
  const plan = { when: { kind: "daily" as const, time: "09:00", zone: sp }, task: { text: "a" }, next: at(28, 9) }
  expect(nextLabel(plan, sunday)).toBe("in 22 h (tomorrow at 09:00)")
  expect(shortLabel(plan, sunday)).toBe("in 22 h")
})

test("daily: the form becomes a when and back", () => {
  expect(whenOf({ kind: "daily", amount: 0, unit: "min", time: "09:00" }, now, sp)).toEqual({ ok: true, when: { kind: "daily", time: "09:00", zone: sp } })
  expect(whenOf({ kind: "daily", amount: 0, unit: "min", time: "09:00", days: [5, 1] }, now, sp)).toEqual({ ok: true, when: { kind: "daily", time: "09:00", days: [1, 5], zone: sp } })
  expect(whenOf({ kind: "daily", amount: 0, unit: "min", time: "09:00", days: [] }, now, sp).ok).toBe(false)
  expect(whenOf({ kind: "daily", amount: 0, unit: "min", time: "25:00" }, now, sp).ok).toBe(false)
  expect(formOf({ kind: "daily", time: "07:30", days: [1, 2], zone: sp }, now)).toMatchObject({ kind: "daily", time: "07:30", days: [1, 2] })
  expect(formOf({ kind: "daily", time: "07:30", zone: sp }, now)).toMatchObject({ kind: "daily", days: [0, 1, 2, 3, 4, 5, 6] })
})

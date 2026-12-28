import { expect, test } from "bun:test"
import { applyAction, dailyNext, tickSchedules, validateMap, wallOf } from "./index"
import type { Applied, MindMap, ScheduleWhen } from "./index"

type Daily = Extract<ScheduleWhen, { kind: "daily" }>

const sp = "Etc/GMT+3"
const ny = "America/New_York"
const utc = (y: number, m: number, d: number, h = 0, mi = 0) => Date.UTC(y, m - 1, d, h, mi)
const daily = (time: string, zone = sp, days?: number[]): Daily => ({ kind: "daily", time, zone, ...(days ? { days } : {}) })

const base = (state: "idle" | "working" = "idle"): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ref: "s1", provider: "p", model: "p/a", state, contextUsed: 0 } },
  },
})

const mapOf = (result: Applied) => {
  if (!result.ok) throw new Error(result.error)
  return result.map
}

const commandsOf = (result: Applied) => (result.ok ? result.commands : [])

const set = (map: MindMap, when: unknown, now: number) => applyAction(map, { type: "setSchedule", id: "n1", when: when as ScheduleWhen, task: { text: "good morning" } }, now)

test("next run: today has not passed yet, has already passed, and exactly on time", () => {
  expect(dailyNext(daily("09:00"), utc(2026, 12, 27, 11, 0))).toBe(utc(2026, 12, 27, 12, 0))
  expect(dailyNext(daily("09:00"), utc(2026, 12, 27, 13, 0))).toBe(utc(2026, 12, 28, 12, 0))
  expect(dailyNext(daily("09:00"), utc(2026, 12, 27, 12, 0))).toBe(utc(2026, 12, 28, 12, 0))
  expect(wallOf(utc(2026, 12, 27, 12, 0), sp)).toMatchObject({ day: 27, hour: 9, minute: 0, weekday: 0 })
})

test("chosen days: skips the unchosen day and wraps the week", () => {
  const weekdays = daily("09:00", sp, [1, 2, 3, 4, 5])
  expect(dailyNext(weekdays, utc(2026, 12, 25, 13, 0))).toBe(utc(2026, 12, 28, 12, 0))
  expect(dailyNext(weekdays, utc(2026, 12, 27, 13, 0))).toBe(utc(2026, 12, 28, 12, 0))
  expect(dailyNext(weekdays, utc(2026, 12, 28, 13, 0))).toBe(utc(2026, 12, 29, 12, 0))
  expect(dailyNext(daily("09:00", sp, [3]), utc(2026, 12, 23, 13, 0))).toBe(utc(2026, 12, 30, 12, 0))
  expect(dailyNext(daily("09:00", sp, [0]), utc(2026, 12, 27, 13, 0))).toBe(utc(2027, 1, 3, 12, 0))
})

test("daylight saving time: the wall clock rules, without skipping or duplicating", () => {
  const eight = daily("08:00", ny)
  expect(dailyNext(eight, utc(2026, 3, 7, 14, 0))).toBe(utc(2026, 3, 8, 12, 0))
  expect(dailyNext(eight, utc(2026, 3, 8, 12, 0))).toBe(utc(2026, 3, 9, 12, 0))
  expect(dailyNext(eight, utc(2026, 10, 31, 13, 0))).toBe(utc(2026, 11, 1, 13, 0))
  expect(dailyNext(eight, utc(2026, 11, 1, 13, 0))).toBe(utc(2026, 11, 2, 13, 0))
})

test("daylight saving time: a time that does not exist runs right after the jump, a repeated time runs only the first time", () => {
  const gap = daily("02:30", ny)
  expect(dailyNext(gap, utc(2026, 3, 8, 0, 0))).toBe(utc(2026, 3, 8, 7, 30))
  expect(wallOf(utc(2026, 3, 8, 7, 30), ny)).toMatchObject({ hour: 3, minute: 30 })
  expect(dailyNext(gap, utc(2026, 3, 8, 7, 30))).toBe(utc(2026, 3, 9, 6, 30))
  const twice = daily("01:30", ny)
  expect(dailyNext(twice, utc(2026, 11, 1, 0, 0))).toBe(utc(2026, 11, 1, 5, 30))
  expect(dailyNext(twice, utc(2026, 11, 1, 5, 30))).toBe(utc(2026, 11, 2, 6, 30))
  expect(dailyNext(twice, utc(2026, 11, 1, 6, 0))).toBe(utc(2026, 11, 2, 6, 30))
  expect(dailyNext(daily("00:30", "America/Santiago"), utc(2026, 9, 6, 3, 0))).toBeGreaterThan(utc(2026, 9, 6, 3, 0))
})

test("validation: time, days and zone", () => {
  const map = base()
  expect(set(map, { kind: "daily", time: "9:00", zone: sp }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "24:00", zone: sp }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "09:00", zone: "Mars/Olympus" }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "09:00" }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "09:00", zone: sp, days: [] }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "09:00", zone: sp, days: [7] }, 0)).toMatchObject({ ok: false })
  expect(set(map, { kind: "daily", time: "09:00", zone: sp, days: [1, 1] }, 0)).toMatchObject({ ok: false })
})

test("setSchedule stores the days sorted and every day becomes no days", () => {
  const now = utc(2026, 12, 27, 11, 0)
  const some = mapOf(set(base(), { kind: "daily", time: "09:00", zone: sp, days: [5, 1, 3] }, now))
  expect(some.nodes.n1!.schedule).toEqual({ when: { kind: "daily", time: "09:00", days: [1, 3, 5], zone: sp }, task: { text: "good morning" }, next: utc(2026, 12, 28, 12, 0) })
  const all = mapOf(set(base(), { kind: "daily", time: "09:00", zone: sp, days: [0, 1, 2, 3, 4, 5, 6] }, now))
  expect(all.nodes.n1!.schedule!.when).toEqual({ kind: "daily", time: "09:00", zone: sp })
  expect(all.nodes.n1!.schedule!.next).toBe(utc(2026, 12, 27, 12, 0))
  expect(validateMap(JSON.parse(JSON.stringify(all))).ok).toBe(true)
})

test("fires at the time and moves to the next day, without repeating", () => {
  const map = mapOf(set(base(), daily("09:00"), utc(2026, 12, 27, 11, 0)))
  expect(commandsOf(tickSchedules(map, utc(2026, 12, 27, 11, 59)))).toEqual([])
  const fired = tickSchedules(map, utc(2026, 12, 27, 12, 0))
  expect(commandsOf(fired)).toHaveLength(1)
  const after = mapOf(fired)
  expect(after.nodes.n1!.schedule!.next).toBe(utc(2026, 12, 28, 12, 0))
  expect(after.nodes.n1!.schedule!.runs).toEqual([{ at: utc(2026, 12, 27, 12, 0), outcome: "sent" }])
  expect(commandsOf(tickSchedules(after, utc(2026, 12, 27, 12, 1)))).toEqual([])
})

test("server off for three days: a single run on startup, and the next is the following time", () => {
  const map = mapOf(set(base(), daily("09:00"), utc(2026, 12, 27, 11, 0)))
  const back = utc(2026, 12, 30, 15, 0)
  const fired = tickSchedules(map, back)
  expect(commandsOf(fired)).toHaveLength(1)
  const after = mapOf(fired)
  expect(after.nodes.n1!.schedule!.runs).toEqual([{ at: back, outcome: "sent" }])
  expect(after.nodes.n1!.schedule!.next).toBe(utc(2026, 12, 31, 12, 0))
  expect(commandsOf(tickSchedules(after, back + 60_000))).toEqual([])
})

test("session busy at the time: waits and fires once when it becomes free", () => {
  const map = mapOf(set(base("working"), daily("09:00"), utc(2026, 12, 27, 11, 0)))
  const busy = mapOf(tickSchedules(map, utc(2026, 12, 27, 12, 0)))
  expect(busy.nodes.n1!.schedule).toMatchObject({ waiting: utc(2026, 12, 27, 12, 0), next: utc(2026, 12, 28, 12, 0) })
  expect(commandsOf(tickSchedules(busy, utc(2026, 12, 27, 13, 0)))).toEqual([])
  const idle = { ...busy, nodes: { ...busy.nodes, n1: { ...busy.nodes.n1!, agent: { ...busy.nodes.n1!.agent!, state: "idle" as const } } } }
  const fired = tickSchedules(idle, utc(2026, 12, 27, 13, 0))
  expect(commandsOf(fired)).toHaveLength(1)
  const after = mapOf(fired)
  expect(after.nodes.n1!.schedule!.waiting).toBeUndefined()
  expect(after.nodes.n1!.schedule!.next).toBe(utc(2026, 12, 28, 12, 0))
})

test("pause: expiring during the pause stays pending and fires once on resume; what expires while paused is skipped", () => {
  const map = mapOf(set(base(), daily("09:00"), utc(2026, 12, 27, 11, 0)))
  const paused = mapOf(applyAction(map, { type: "pauseSchedule", id: "n1" }, utc(2026, 12, 27, 12, 0)))
  expect(paused.nodes.n1!.schedule).toMatchObject({ paused: true, waiting: utc(2026, 12, 27, 12, 0), next: utc(2026, 12, 28, 12, 0) })
  const early = mapOf(applyAction(map, { type: "pauseSchedule", id: "n1" }, utc(2026, 12, 27, 11, 30)))
  expect(early.nodes.n1!.schedule).toMatchObject({ paused: true, next: utc(2026, 12, 27, 12, 0) })
  expect(commandsOf(tickSchedules(early, utc(2026, 12, 29, 20, 0)))).toEqual([])
  const resumed = mapOf(applyAction(early, { type: "resumeSchedule", id: "n1" }, utc(2026, 12, 29, 20, 0)))
  expect(resumed.nodes.n1!.schedule!.next).toBe(utc(2026, 12, 30, 12, 0))
  expect(resumed.nodes.n1!.schedule!.paused).toBeUndefined()
  const back = mapOf(applyAction(paused, { type: "resumeSchedule", id: "n1" }, utc(2026, 12, 27, 14, 0)))
  const fired = tickSchedules(back, utc(2026, 12, 27, 14, 1))
  expect(commandsOf(fired)).toHaveLength(1)
  expect(mapOf(fired).nodes.n1!.schedule!.next).toBe(utc(2026, 12, 28, 12, 0))
})

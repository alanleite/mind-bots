import { applyMapEvents } from "./events"
import { getNode } from "./map"
import { nextSelection } from "./issues"
import type { Action, Applied, Command, MapEvent, MindMap, Schedule, ScheduleRun, ScheduleTask, ScheduleWhen } from "./types"

export const minCadenceMs = 60_000
export const scheduleRunLimit = 10

export type ScheduleAction = Extract<Action, { type: "setSchedule" | "pauseSchedule" | "resumeSchedule" | "removeSchedule" }>

const scheduleActions = new Set(["setSchedule", "pauseSchedule", "resumeSchedule", "removeSchedule"])

export const isScheduleAction = (action: Action): action is ScheduleAction => scheduleActions.has(action?.type)

export const noClock = "scheduling needs the server clock, which only runs in control mode (--control)"

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const isInstant = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

const allDays = [0, 1, 2, 3, 4, 5, 6]
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/

const zoneFormat = (zone: string, instant: number) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(instant)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>

export const wallOf = (instant: number, zone: string): { year: number; month: number; day: number; hour: number; minute: number; weekday: number } => {
  const parts = zoneFormat(zone, instant)
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, weekday: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() }
}

const offsetOf = (instant: number, zone: string): number => {
  const parts = zoneFormat(zone, instant)
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(instant / 1000) * 1000
}

const instantOf = (year: number, month: number, day: number, hour: number, minute: number, zone: string): number => {
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  const before = offsetOf(guess - 86_400_000, zone)
  const after = offsetOf(guess + 86_400_000, zone)
  const fits = [guess - before, guess - after].filter((instant) => {
    const wall = wallOf(instant, zone)
    return wall.day === day && wall.hour === hour && wall.minute === minute
  })
  return fits.length > 0 ? Math.min(...fits) : guess - before
}

export const dailyNext = (when: Extract<ScheduleWhen, { kind: "daily" }>, after: number): number => {
  const [hour, minute] = when.time.split(":").map(Number) as [number, number]
  const start = wallOf(after, when.zone)
  for (let ahead = 0; ahead < 9; ahead++) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + ahead))
    if (when.days && !when.days.includes(date.getUTCDay())) continue
    const instant = instantOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, when.zone)
    if (instant > after) return instant
  }
  throw new Error("no daily run found")
}

const zoneValid = (zone: unknown): boolean => {
  if (!isText(zone)) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export const whenError = (when: unknown): string | undefined => {
  if (!isObject(when)) return 'when must be { kind: "after", ms }, { kind: "at", at }, { kind: "every", ms, from? } or { kind: "daily", time, days?, zone }'
  if (when.kind === "daily") {
    if (typeof when.time !== "string" || !timePattern.test(when.time)) return "when.time must be a time HH:MM (00:00 to 23:59)"
    if (when.days !== undefined && (!Array.isArray(when.days) || when.days.length === 0 || when.days.some((day) => !allDays.includes(day as number)) || new Set(when.days).size !== when.days.length))
      return "when.days must be a non-empty list of weekdays without repeats (0 = Sunday to 6 = Saturday)"
    return zoneValid(when.zone) ? undefined : "when.zone must be an IANA time zone, such as Europe/Berlin"
  }
  if (when.kind === "after") return Number.isInteger(when.ms) && (when.ms as number) > 0 ? undefined : "when.ms must be a positive integer of milliseconds"
  if (when.kind === "at") return isInstant(when.at) ? undefined : "when.at must be an instant in milliseconds since 1970 (UTC)"
  if (when.kind === "every") {
    if (!Number.isInteger(when.ms) || (when.ms as number) < minCadenceMs) return `the minimum cadence is 1 minute: when.ms must be an integer of at least ${minCadenceMs}`
    return when.from === undefined || isInstant(when.from) ? undefined : "when.from must be an instant in milliseconds since 1970 (UTC)"
  }
  return 'when.kind must be "after", "at", "every" or "daily"'
}

export const taskError = (task: unknown): string | undefined => {
  if (!isObject(task)) return "task must be { skill?, text? }"
  if (task.skill !== undefined && !isText(task.skill)) return "task.skill must be the ref of a skill (non-empty text)"
  if (task.text !== undefined && !isText(task.text)) return "task.text must be non-empty text"
  if (task.skill === undefined && task.text === undefined) return "say what to run: a skill, a text or both"
  return undefined
}

export const scheduleError = (schedule: unknown): string[] => {
  if (!isObject(schedule)) return ["schedule must be an object"]
  const errors = [whenError(schedule.when), taskError(schedule.task)].filter((error): error is string => error !== undefined)
  if (schedule.next !== undefined && !isInstant(schedule.next)) errors.push("schedule.next must be an instant in milliseconds")
  if (schedule.waiting !== undefined && !isInstant(schedule.waiting)) errors.push("schedule.waiting must be an instant in milliseconds")
  if (schedule.paused !== undefined && schedule.paused !== true) errors.push("schedule.paused can only be true")
  if (schedule.runs !== undefined) {
    if (!Array.isArray(schedule.runs)) errors.push("schedule.runs must be a list")
    else
      schedule.runs.forEach((run, index) => {
        if (!isObject(run) || !isInstant(run.at) || (run.outcome !== "sent" && run.outcome !== "refused") || (run.reason !== undefined && typeof run.reason !== "string"))
          errors.push(`schedule.runs[${index}] must be { at, outcome: "sent" | "refused", reason? }`)
      })
  }
  return errors
}

export const following = (next: number, ms: number, now: number): number => (next > now ? next : next + ms * (Math.floor((now - next) / ms) + 1))

const advance = (when: ScheduleWhen, next: number, now: number): number | undefined =>
  when.kind === "every" ? following(next, when.ms, now) : when.kind === "daily" ? (next > now ? next : dailyNext(when, now)) : undefined

export const firstRun = (when: ScheduleWhen, now: number): number => {
  if (when.kind === "after") return now + when.ms
  if (when.kind === "at") return when.at
  if (when.kind === "daily") return dailyNext(when, now)
  if (when.from === undefined) return now + when.ms
  return when.from >= now ? when.from : following(when.from, when.ms, now)
}

export const scheduledText = (task: ScheduleTask): string => (task.skill === undefined ? task.text! : `/${task.skill}${task.text === undefined ? "" : ` ${task.text}`}`)

const tidy = (schedule: Schedule): Schedule => ({
  when: schedule.when,
  task: { ...(schedule.task.skill !== undefined ? { skill: schedule.task.skill } : {}), ...(schedule.task.text !== undefined ? { text: schedule.task.text } : {}) },
  ...(schedule.next !== undefined ? { next: schedule.next } : {}),
  ...(schedule.paused ? { paused: true } : {}),
  ...(schedule.waiting !== undefined ? { waiting: schedule.waiting } : {}),
  ...(schedule.runs !== undefined && schedule.runs.length > 0 ? { runs: schedule.runs } : {}),
})

const withRun = (schedule: Schedule, run: ScheduleRun): ScheduleRun[] => [...(schedule.runs ?? []), run].slice(-scheduleRunLimit)

export const finished = (schedule: Schedule) => schedule.next === undefined && schedule.waiting === undefined

const changed = (id: string, before: Schedule, after: Schedule): MapEvent[] =>
  JSON.stringify(before) === JSON.stringify(after) ? [] : [{ type: "nodeChanged", id, changes: { schedule: after } }]

const fail = (error: string): Applied => ({ ok: false, error })

const done = (map: MindMap, events: MapEvent[], commands: Command[] = []): Applied => ({ ok: true, map: applyMapEvents(map, events), events, commands })

export const applyScheduleAction = (map: MindMap, action: ScheduleAction, now: number | undefined): Applied => {
  if (now === undefined) return fail(noClock)
  const node = getNode(map.nodes, action.id)
  if (!node) return fail(`node "${action.id}" does not exist`)
  if (action.type === "setSchedule") {
    if (!node.agent) return fail(`node "${node.title}" has no session; in this version only a node with a session can be scheduled`)
    const invalid = whenError(action.when) ?? taskError(action.task)
    if (invalid) return fail(invalid)
    if (action.when.kind === "at" && action.when.at <= now) return fail("the set time has already passed")
    const when: ScheduleWhen =
      action.when.kind === "every"
        ? { kind: "every", ms: action.when.ms, ...(action.when.from !== undefined ? { from: action.when.from } : {}) }
        : action.when.kind === "at"
          ? { kind: "at", at: action.when.at }
          : action.when.kind === "daily"
            ? { kind: "daily", time: action.when.time, ...(action.when.days && action.when.days.length < allDays.length ? { days: [...action.when.days].sort() } : {}), zone: action.when.zone }
            : { kind: "after", ms: action.when.ms }
    const schedule = tidy({ when, task: action.task, next: firstRun(when, now), ...(node.schedule?.paused ? { paused: true } : {}), ...(node.schedule?.runs ? { runs: node.schedule.runs } : {}) })
    return done(map, [{ type: "nodeChanged", id: node.id, changes: { schedule } }])
  }
  const schedule = node.schedule
  if (!schedule) return fail(`node "${node.title}" has no schedule`)
  if (action.type === "removeSchedule") return done(map, [{ type: "nodeChanged", id: node.id, changes: { schedule: null } }])
  if (finished(schedule)) return fail("the schedule has already run its one time; to run again, edit it")
  if (action.type === "pauseSchedule") {
    const reached = schedule.next !== undefined && schedule.next <= now
    const next = reached ? advance(schedule.when, schedule.next!, now) : schedule.next
    return done(map, changed(node.id, schedule, tidy({ ...schedule, paused: true, next, waiting: schedule.waiting ?? (reached ? schedule.next : undefined) })))
  }
  const next = schedule.next !== undefined ? (advance(schedule.when, schedule.next, now) ?? schedule.next) : undefined
  return done(map, changed(node.id, schedule, tidy({ ...schedule, paused: false, next })))
}

export const tickSchedules = (map: MindMap, now: number): Applied => {
  const events: MapEvent[] = []
  const commands: Command[] = []
  for (const node of Object.values(map.nodes)) {
    const schedule = node.schedule
    const agent = node.agent
    if (!schedule || schedule.paused || !agent) continue
    const reached = schedule.next !== undefined && schedule.next <= now
    if (!reached && schedule.waiting === undefined) continue
    const next = reached ? advance(schedule.when, schedule.next!, now) : schedule.next
    if (agent.state === "working" || agent.state === "waiting_user") {
      events.push(...changed(node.id, schedule, tidy({ ...schedule, next, waiting: schedule.waiting ?? schedule.next })))
      continue
    }
    if (agent.state === "done" || agent.state === "failed") {
      events.push(...changed(node.id, schedule, tidy({ ...schedule, next, waiting: undefined, runs: withRun(schedule, { at: now, outcome: "refused", reason: "the node's session has finished" }) })))
      continue
    }
    events.push(...changed(node.id, schedule, tidy({ ...schedule, next, waiting: undefined, runs: withRun(schedule, { at: now, outcome: "sent" }) })))
    commands.push({
      type: "runSchedule",
      provider: agent.provider,
      agentRef: agent.ref,
      at: now,
      ...tidy(schedule).task,
      ...(agent.selection ? { selection: nextSelection(agent) } : {}),
      ...(agent.modeChoice ? { mode: agent.modeChoice } : {}),
    })
  }
  return done(map, events, commands)
}

export const scheduleRefused = (map: MindMap, nodeId: string, at: number, reason: string): MapEvent[] => {
  const schedule = getNode(map.nodes, nodeId)?.schedule
  if (!schedule?.runs?.some((run) => run.at === at)) return []
  return changed(nodeId, schedule, { ...schedule, runs: schedule.runs.map((run) => (run.at === at ? { at, outcome: "refused", reason } : run)) })
}

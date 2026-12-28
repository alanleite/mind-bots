import type { Schedule, ScheduleRun, ScheduleTask, ScheduleWhen } from "./core"
import { firstRun, minCadenceMs, wallOf } from "./core"
import { t, type Key } from "./i18n"

export type SkillOption = { ref: string; title: string; description?: string; kind: "skill" | "command" }

export type SkillsResult = { ok: true; provider: string; skills: SkillOption[] } | { ok: false; error: string; code?: string }

export const findSkills = (list: SkillOption[], search: string): SkillOption[] => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return list.filter((option) => {
    const text = `${option.title} ${option.ref} ${option.description ?? ""}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

export type ClockState = "active" | "paused" | "waiting" | "finished"

export type Unit = "min" | "h" | "d"

export type WhenForm = { kind: "after" | "at" | "every" | "daily"; amount: number; unit: Unit; time: string; days?: number[] }

export const everyDay = [0, 1, 2, 3, 4, 5, 6]
export const weekdays = [1, 2, 3, 4, 5]
export const dayNames = (): string[] => everyDay.map((index) => t(`schedule.day${index}` as Key))

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const unitMs: Record<Unit, number> = { min: minute, h: hour, d: day }

export const pausable = (schedule: Schedule): boolean => !(schedule.waiting !== undefined && schedule.when.kind !== "every") && clockState(schedule) !== "finished"

export const clockState = (schedule: Schedule): ClockState =>
  schedule.paused ? "paused" : schedule.waiting !== undefined ? "waiting" : schedule.next !== undefined ? "active" : "finished"

const daysText = (count: number) => (count === 1 ? t("schedule.dayOne", { n: count }) : t("schedule.dayMany", { n: count }))

export const spanLabel = (ms: number): string => {
  if (Math.ceil(ms / 1000) < 60) return t("schedule.seconds", { n: Math.max(1, Math.ceil(ms / 1000)) })
  if (ms < hour) return t("schedule.minutes", { n: Math.ceil(ms / minute) })
  if (ms < day) {
    const hours = Math.floor(ms / hour)
    const minutes = Math.round((ms - hours * hour) / minute)
    return minutes === 0 || minutes === 60 ? t("schedule.hours", { n: hours + (minutes === 60 ? 1 : 0) }) : t("schedule.hoursMinutes", { h: hours, m: minutes })
  }
  const days = Math.floor(ms / day)
  const hours = Math.round((ms - days * day) / hour)
  return hours === 0 || hours === 24 ? daysText(days + (hours === 24 ? 1 : 0)) : t("schedule.daysHours", { days: daysText(days), h: hours })
}

export const untilLabel = (next: number, now: number): string => (next - now <= 1000 ? t("schedule.now") : t("schedule.in", { span: spanLabel(next - now) }))

export const agoLabel = (at: number, now: number): string => (now - at < minute ? t("schedule.justNow") : t("schedule.ago", { span: spanLabel(now - at) }))

const pad = (value: number) => String(value).padStart(2, "0")

export const clockTime = (at: number, now: number): string => {
  const date = new Date(at)
  const today = new Date(now)
  const time = t("schedule.hourMinute", { h: date.getHours(), m: pad(date.getMinutes()) })
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((start(date) - start(today)) / day)
  return days === 0
    ? t("schedule.atTime", { time })
    : days === 1
      ? t("schedule.tomorrowAt", { time })
      : days === -1
        ? t("schedule.yesterdayAt", { time })
        : t("schedule.onDateAt", { date: t("schedule.shortDate", { day: pad(date.getDate()), month: pad(date.getMonth() + 1) }), time })
}

const daysLabel = (days: number[] | undefined): string => {
  const list = days ?? everyDay
  if (list.length === everyDay.length) return t("schedule.everyDay")
  if (list.length === weekdays.length && weekdays.every((day) => list.includes(day))) return t("schedule.weekdays")
  const all = dayNames()
  const names = [...list].sort().map((day) => all[day]!)
  return names.length === 1 ? names[0]! : t("schedule.listJoin", { head: names.slice(0, -1).join(", "), last: names.at(-1)! })
}

const dateOf = (wall: { year: number; month: number; day: number }) => Date.UTC(wall.year, wall.month - 1, wall.day)

export const dayLabel = (at: number, now: number, zone: string): string => {
  const wall = wallOf(at, zone)
  const time = `${pad(wall.hour)}:${pad(wall.minute)}`
  const ahead = Math.round((dateOf(wall) - dateOf(wallOf(now, zone))) / day)
  if (ahead === 0) return t("schedule.todayAt", { time })
  if (ahead === 1) return t("schedule.tomorrowAt", { time })
  if (ahead > 1 && ahead < 7) return t("schedule.weekdayTime", { day: dayNames()[wall.weekday]!, time })
  return t("schedule.dateAt", { date: t("schedule.shortDate", { day: pad(wall.day), month: pad(wall.month) }), time })
}

export const cadenceLabel = (schedule: Schedule, now: number, viewer: string = browserZone()): string => {
  const when = schedule.when
  if (when.kind === "daily") return t("schedule.cadenceDaily", { days: daysLabel(when.days), time: when.time, zone: when.zone === viewer ? "" : ` (${when.zone})` })
  if (when.kind === "every") return t("schedule.cadenceEvery", { span: spanLabel(when.ms) })
  if (when.kind === "at") return t("schedule.cadenceOnceAt", { when: clockTime(when.at, now) })
  return schedule.next !== undefined ? t("schedule.cadenceOnceAt", { when: clockTime(schedule.next, now) }) : t("schedule.cadenceOnce")
}

export const taskLabel = (task: ScheduleTask, skills: SkillOption[] | null): string => {
  const skill = task.skill ? skills?.find((option) => option.ref === task.skill)?.title ?? task.skill.replace(/^command:/, "") : ""
  return [skill ? `/${skill}` : "", task.text?.trim() ?? ""].filter(Boolean).join(" ")
}

export const runLabel = (run: ScheduleRun, now: number): string =>
  `${t(run.outcome === "sent" ? "schedule.runSent" : "schedule.runRefused", { ago: agoLabel(run.at, now) })}${run.outcome === "refused" && run.reason ? `: ${run.reason}` : ""}`

export const nextLabel = (schedule: Schedule, now: number): string => {
  const state = clockState(schedule)
  if (state === "paused") return t("schedule.paused")
  if (state === "waiting") return t("schedule.dueWaiting", { when: clockTime(schedule.waiting!, now) })
  if (state === "finished") return t("schedule.alreadyRan")
  return schedule.when.kind === "daily" ? `${untilLabel(schedule.next!, now)} (${dayLabel(schedule.next!, now, schedule.when.zone)})` : untilLabel(schedule.next!, now)
}

export const atFromTime = (time: string, now: number): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  const base = new Date(now)
  const matches = (at: number) => new Date(at).getHours() === hours && new Date(at).getMinutes() === minutes
  const on = (offset: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hours, minutes).getTime()
  const occurrences = (offset: number) => {
    const first = on(offset)
    return Array.from({ length: 25 }, (_, index) => first + (index - 12) * 15 * minute).filter((at) => matches(at) && new Date(at).getDate() === new Date(first).getDate())
  }
  const today = occurrences(0)
  const later = hours * 60 + minutes > base.getHours() * 60 + base.getMinutes()
  if (today.length === 0 && later) return null
  return [...today, ...occurrences(1)].find((at) => at > now) ?? null
}

export const whenOf = (form: WhenForm, now: number, zone: string = browserZone()): { ok: true; when: ScheduleWhen } | { ok: false; error: string } => {
  if (form.kind === "daily") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time.trim())) return { ok: false, error: t("schedule.errorDailyTime") }
    const days = [...new Set(form.days ?? everyDay)].sort()
    if (days.length === 0) return { ok: false, error: t("schedule.errorNoDays") }
    return { ok: true, when: { kind: "daily", time: form.time.trim(), ...(days.length < everyDay.length ? { days } : {}), zone } }
  }
  if (form.kind === "at") {
    const at = atFromTime(form.time, now)
    return at === null ? { ok: false, error: t("schedule.errorAtTime") } : { ok: true, when: { kind: "at", at } }
  }
  if (!Number.isFinite(form.amount) || form.amount <= 0) return { ok: false, error: t("schedule.errorAmount") }
  const ms = Math.round(form.amount * unitMs[form.unit])
  if (form.kind === "every" && ms < minCadenceMs) return { ok: false, error: t("schedule.errorMinCadence") }
  return { ok: true, when: form.kind === "every" ? { kind: "every", ms } : { kind: "after", ms } }
}

export const formOf = (when: ScheduleWhen | undefined, now: number): WhenForm => {
  const time = (at: number) => {
    const date = new Date(at)
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
  const split = (ms: number): { amount: number; unit: Unit } =>
    ms % day === 0 ? { amount: ms / day, unit: "d" } : ms % hour === 0 ? { amount: ms / hour, unit: "h" } : { amount: Math.max(1, Math.round(ms / minute)), unit: "min" }
  if (!when) return { kind: "every", amount: 30, unit: "min", time: time(now + hour) }
  if (when.kind === "daily") return { kind: "daily", amount: 30, unit: "min", time: when.time, days: when.days ?? everyDay }
  if (when.kind === "at") return { kind: "at", amount: 30, unit: "min", time: time(when.at) }
  return { kind: when.kind, ...split(when.ms), time: time(now + hour) }
}

export const clockSvg = (state: ClockState, last?: ScheduleRun): string => {
  const face =
    state === "paused"
      ? '<path class="c-mark" d="M6.6 6.6v4M9.4 6.6v4"/>'
      : state === "finished"
        ? last?.outcome === "refused"
          ? '<path class="c-mark" d="M6.3 6.9l3.4 3.4M9.7 6.9l-3.4 3.4"/>'
          : '<path class="c-mark" d="M5.9 8.7l1.5 1.5 2.8-3"/>'
        : '<path class="c-mark" d="M8 8.6V5.8M8 8.6l2.1 1.3"/>'
  return `<svg class="clock-svg c-${state}" viewBox="0 0 16 16" aria-hidden="true"><path class="c-knob" d="M6.6 1.6h2.8M8 1.6v1.4"/><circle class="c-face" cx="8" cy="8.6" r="5.9"/>${face}</svg>`
}

export const shortLabel = (schedule: Schedule, now: number): string => {
  const state = clockState(schedule)
  return state === "paused" ? t("schedule.paused") : state === "waiting" ? t("schedule.waitingSession") : state === "finished" ? t("schedule.alreadyRan") : untilLabel(schedule.next!, now)
}

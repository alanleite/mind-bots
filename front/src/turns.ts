import type { ActivityKind, Agent, Message, ToolCall } from "./core"
import { t } from "./i18n"

export type Anchor = { text: string; nth: number; id?: string }
export type Turn = { id: number; after: Anchor | null; pending?: true; model?: string; started?: number; ended?: number }
export type Said = Pick<Message, "from" | "text" | "attachments" | "harnessId" | "request" | "answerTo">
export type Seen = Pick<Agent, "state" | "activity" | "activityKind" | "model">
export type Place = { turn: Turn; footer: number | null }

export const maxTurns = 100

const busy = (seen: Seen | undefined) => seen?.state === "working" || seen?.state === "waiting_user"

const textKey = (message: Said) => JSON.stringify([message.from, message.text, message.attachments ?? []])

export const anchorOf = (messages: Said[]): Anchor | null => {
  const last = messages.at(-1)
  if (!last) return null
  const text = textKey(last)
  const nth = messages.filter((message) => textKey(message) === text).length
  return { text, nth, ...(last.harnessId ? { id: last.harnessId } : {}) }
}

type Index = { ids: Map<string, number>; texts: Map<string, number[]> }

const indexOf = (messages: Said[]): Index => {
  const ids = new Map<string, number>()
  const texts = new Map<string, number[]>()
  messages.forEach((message, k) => {
    if (message.harnessId && !ids.has(message.harnessId)) ids.set(message.harnessId, k)
    const key = textKey(message)
    const list = texts.get(key)
    if (list) list.push(k)
    else texts.set(key, [k])
  })
  return { ids, texts }
}

const find = (index: Index, anchor: Anchor): number => (anchor.id !== undefined ? index.ids.get(anchor.id) : undefined) ?? index.texts.get(anchor.text)?.[anchor.nth - 1] ?? -1

export const anchorIndex = (messages: Said[], anchor: Anchor): number => find(indexOf(messages), anchor)

export const shiftAnchors = (turns: Turn[], prepended: Said[]): Turn[] => {
  if (prepended.length === 0) return turns
  const counts = new Map<string, number>()
  for (const message of prepended) counts.set(textKey(message), (counts.get(textKey(message)) ?? 0) + 1)
  return turns.map((turn) => {
    const extra = turn.after ? counts.get(turn.after.text) ?? 0 : 0
    return extra === 0 || !turn.after ? turn : { ...turn, after: { ...turn.after, nth: turn.after.nth + extra } }
  })
}

export const sameMessage = (a: Said, b: Said): boolean => (a.harnessId && b.harnessId ? a.harnessId === b.harnessId : textKey(a) === textKey(b))

export const prependedCount = (old: Said[], now: Said[]): number | undefined => {
  if (old.length === 0) return undefined
  for (let p = 1; p + old.length <= now.length; p += 1) if (old.every((message, k) => sameMessage(message, now[p + k]!))) return p
  return undefined
}

export const resolvePending = (turns: Turn[], messages: Said[]): Turn[] => {
  if (!turns.some((turn) => turn.pending)) return turns
  let asked = -1
  for (let k = messages.length - 1; k >= 0; k -= 1)
    if (messages[k]!.from === "user" && messages[k]!.answerTo === undefined) {
      asked = k
      break
    }
  const after = asked < 0 ? null : anchorOf(messages.slice(0, asked + 1))
  return turns.map(({ pending, ...turn }) => (pending ? { ...turn, after } : turn))
}

export const observeTurn = (turns: Turn[], before: Seen | undefined, now: Seen | undefined, after: Anchor | null | undefined, at: number): Turn[] => {
  const last = turns.at(-1)
  const open = last !== undefined && last.ended === undefined
  if (!now || !busy(now)) return open ? [...turns.slice(0, -1), { ...last, ended: at }] : turns
  const base: Turn = open ? last : { id: at, after: after ?? null, ...(after === undefined ? { pending: true as const } : {}), ...(before !== undefined ? { started: at } : {}) }
  if (open && base.model === now.model) return turns
  const turn: Turn = { ...base, ...(now.model ? { model: now.model } : {}) }
  return open ? [...turns.slice(0, -1), turn] : [...turns, turn].slice(-maxTurns)
}

type Group = "command" | "file" | "web" | "delegating" | "other"

const groupOf = (kind: ActivityKind): Group => (kind === "command" || kind === "file" || kind === "web" || kind === "delegating" ? kind : "other")

const phrase = (group: Group, count: number): string =>
  ({
    command: () => (count === 1 ? t("turns.commandOne") : t("turns.commandMany", { n: count })),
    file: () => (count === 1 ? t("turns.fileOne") : t("turns.fileMany", { n: count })),
    web: () => (count === 1 ? t("turns.webOne") : t("turns.webMany", { n: count })),
    delegating: () => (count === 1 ? t("turns.delegatingOne") : t("turns.delegatingMany", { n: count })),
    other: () => (count === 1 ? t("turns.otherOne") : t("turns.otherMany", { n: count })),
  })[group]()

const groups: Group[] = ["command", "file", "web", "delegating", "other"]

export const toolSummary = (tools: Pick<ToolCall, "kind" | "summary">[]): string =>
  groups
    .map((group) => {
      const labels = tools.filter((tool) => groupOf(tool.kind) === group).map((tool) => tool.summary)
      const count = group === "file" || group === "web" ? new Set(labels).size : labels.length
      return count === 0 ? "" : phrase(group, count)
    })
    .filter((part) => part !== "")
    .join(" · ")

export const outputPreview = (output: string, lines: number): { shown: string; hidden: number } => {
  const all = output.replace(/\s+$/, "").split("\n")
  return all.length <= lines ? { shown: all.join("\n"), hidden: 0 } : { shown: all.slice(0, lines).join("\n"), hidden: all.length - lines }
}

export const durationLabel = (ms: number): string => {
  if (ms < 1000) return "<1s"
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`
  return minutes % 60 === 0 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export const turnPlaces = (turns: Turn[], messages: Said[]): Place[] => {
  const index = indexOf(messages)
  const starts = turns.map((turn) => (turn.pending ? -1 : turn.after === null ? 0 : find(index, turn.after) + 1))
  return turns.flatMap((turn, index): Place[] => {
    const start = starts[index]!
    if (start < 0 || (start === 0 && turn.after !== null)) return []
    const next = starts.slice(index + 1).find((value, offset) => value > 0 || turns[index + 1 + offset]!.after === null)
    const limit = Math.max(start, next ?? messages.length)
    const agents: number[] = []
    for (let k = start; k < limit; k += 1) {
      const message = messages[k]!
      if (message.from === "user" && message.answerTo === undefined && agents.length > 0) break
      if (message.from === "agent" && message.request === undefined) agents.push(k)
    }
    return [{ turn, footer: turn.ended !== undefined && agents.length > 0 ? agents.at(-1)! : null }]
  })
}

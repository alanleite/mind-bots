import type { AgentState, MindMap } from "./core"
import { t } from "./i18n"

export type CatalogRequest = { search?: string; limit?: number; all?: boolean; group?: string }

export type CatalogSession = {
  ref: string
  title: string
  group?: { key: string; title: string }
  state: AgentState
  lastActivity?: number
  subagents: number
  interaction?: { human: boolean }
  via?: string
}

export type CatalogGroup = { key: string; title: string; sessions: number; hidden?: number; lastActivity?: number }

export type CatalogPage = { sessions: CatalogSession[]; groups?: CatalogGroup[]; next?: string; hidden?: number }

export type CatalogResult = { ok: true; provider: string; page: CatalogPage } | { ok: false; error: string }

export type Unowned = { provider: string; ref: string; title: string; group?: { key: string; title: string }; createdAt?: number }

export type CatalogItem = { kind: "group"; group: CatalogGroup } | { kind: "session"; session: CatalogSession } | { kind: "unowned"; session: Unowned }

const text = (value: unknown): value is string => typeof value === "string" && value !== ""

export const unownedOf = (report: unknown): Unowned[] => {
  const list = report && typeof report === "object" ? (report as { unowned?: unknown }).unowned : undefined
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  return list.flatMap((item): Unowned[] => {
    if (!item || typeof item !== "object") return []
    const { provider, ref, title, group, createdAt } = item as Record<string, unknown>
    if (!text(provider) || !text(ref) || seen.has(ref)) return []
    seen.add(ref)
    const known = group && typeof group === "object" && text((group as Record<string, unknown>).key) ? (group as { key: string; title?: unknown }) : undefined
    return [
      {
        provider,
        ref,
        title: typeof title === "string" ? title : "",
        ...(known ? { group: { key: known.key, title: typeof known.title === "string" && known.title ? known.title : known.key } } : {}),
        ...(typeof createdAt === "number" && Number.isFinite(createdAt) ? { createdAt } : {}),
      },
    ]
  })
}

export const unownedItems = (unowned: Unowned[], search: string, skip: ReadonlySet<string>): CatalogItem[] => {
  const needle = search.trim().toLowerCase()
  return unowned
    .filter((session) => !skip.has(`session:${session.ref}`))
    .filter((session) => needle === "" || session.title.toLowerCase().includes(needle) || (session.group?.title.toLowerCase().includes(needle) ?? false))
    .map((session): CatalogItem => ({ kind: "unowned", session }))
}

export const unownedLabel = (count: number): string => (count === 1 ? t("catalog.unownedOne") : t("catalog.unownedMany", { count }))

export const catalogLimit = 8

export const itemsOf = (page: CatalogPage, search: string, skip: ReadonlySet<string>): CatalogItem[] => {
  const groups = search.trim() === "" ? [] : (page.groups ?? []).filter((group) => !skip.has(`group:${group.key}`))
  const sessions = page.sessions.filter((session) => !skip.has(`session:${session.ref}`))
  return [
    ...groups.map((group): CatalogItem => ({ kind: "group", group })),
    ...sessions.map((session): CatalogItem => ({ kind: "session", session })),
  ].slice(0, catalogLimit)
}

export const itemKey = (item: CatalogItem): string => (item.kind === "group" ? `group:${item.group.key}` : `session:${item.session.ref}`)

export const agoLabel = (then: number | undefined, now: number): string => {
  if (then === undefined) return ""
  const minutes = Math.max(0, Math.floor((now - then) / 60_000))
  if (minutes < 1) return t("catalog.agoNow")
  if (minutes < 60) return t("catalog.agoMinutes", { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t("catalog.agoHours", { n: hours })
  const days = Math.floor(hours / 24)
  if (days < 30) return days === 1 ? t("catalog.agoDay") : t("catalog.agoDays", { n: days })
  const months = Math.floor(days / 30)
  return months === 1 ? t("catalog.agoMonth") : t("catalog.agoMonths", { n: months })
}

export const recentGroups = (groups: CatalogGroup[], limit: number): { shown: CatalogGroup[]; more: number } => {
  const sorted = [...groups].sort((a, b) => (b.lastActivity ?? -1) - (a.lastActivity ?? -1) || a.title.localeCompare(b.title))
  return { shown: sorted.slice(0, limit), more: Math.max(0, sorted.length - limit) }
}

export const importTarget = (map: MindMap, selected: string | null): string => {
  const node = selected === null ? undefined : map.nodes[selected]
  return node && !node.agent ? node.id : map.rootId
}

export const hiddenLabel = (count: number): string => (count === 1 ? t("catalog.hiddenOne") : t("catalog.hiddenMany", { count }))

const harnessNames = (): Record<string, string> => ({ opencode: "OpenCode", "claude-code": "Claude Code", codex: "Codex", simulated: t("catalog.harnessSimulated") })

export const harnessLabel = (name: string): string => harnessNames()[name] ?? name

const viaNames = (): Record<string, string> => ({
  cli: t("catalog.viaCli"),
  opencode: "OpenCode",
  "sdk-cli": t("catalog.viaSdkCli"),
  "sdk-ts": "SDK TypeScript",
  "sdk-py": "SDK Python",
})

export const viaLabel = (via: string): string => viaNames()[via] ?? via

export const distinctVias = (sessions: CatalogSession[]): boolean => new Set(sessions.flatMap((session) => (session.via ? [session.via] : []))).size > 1

export type Capabilities = Readonly<Record<string, readonly string[]>> | null

export const offers = (capabilities: Capabilities, provider: string, name: string): boolean => {
  const list = capabilities === null || !Object.hasOwn(capabilities, provider) ? undefined : capabilities[provider]
  return list === undefined || list.includes(name)
}

export const capabilitiesOf = (raw: unknown): Capabilities => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const entries = Object.entries(raw as Record<string, unknown>).flatMap(([name, list]): [string, string[]][] =>
    Array.isArray(list) ? [[name, list.filter((item): item is string => typeof item === "string")]] : [],
  )
  return Object.assign(Object.create(null), Object.fromEntries(entries))
}

export const pickHarness = (providers: string[], saved: string | null): string | undefined =>
  providers.length > 1 ? (saved !== null && providers.includes(saved) ? saved : providers[0]) : undefined

export const providerMissing = (error: string): boolean => /does not offer a catalog|unknown provider/i.test(error)

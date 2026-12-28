import type { UnownedSession } from "./sessions"
import type { Action, AgentState, CreatedBy, Interaction, MindMap, ModelSelection } from "../../core/index"
import type { AgentRef, FileData, HarnessMessage, ProviderEvent, RequestKind } from "./contract"

export type Host = { act: (action: Action) => Promise<unknown>; map: () => MindMap }

export type Imported = { groups: number; sessions: number; running: number; calls: string[] }

export type CatalogRequest = { search?: string; group?: string; cursor?: string; limit?: number; exclude?: string[]; all?: boolean }

export type CatalogGroup = { key: string; title: string; sessions: number; hidden: number; lastActivity?: number }

export type CatalogSession = {
  ref: string
  title: string
  group?: { key: string; title: string }
  state: AgentState
  lastActivity?: number
  subagents: number
  createdBy?: CreatedBy
  interaction?: Interaction
  via?: string
}

export type CatalogItem = {
  ref: string
  title: string
  group?: { key: string; title: string }
  parent?: string
  state: AgentState
  lastActivity?: number
  createdBy?: CreatedBy
  interaction?: Interaction
  via?: string
  hidden?: boolean
}

export const catalogPage = (items: CatalogItem[], request: CatalogRequest, listed: { key: string; title: string }[] = []): CatalogPage => {
  const known = new Set(items.map((item) => item.ref))
  const children = new Map<string, number>()
  items.forEach((item) => item.parent && children.set(item.parent, (children.get(item.parent) ?? 0) + 1))
  const excluded = new Set(request.exclude ?? [])
  const needle = (request.search ?? "").trim().toLowerCase()
  const matches = (text: string | undefined) => needle === "" || (text ?? "").toLowerCase().includes(needle)
  const groupOf = new Map(items.map((item) => [item.ref, item.group?.key]))
  const roots = items
    .filter((item) => item.parent === undefined || !known.has(item.parent) || groupOf.get(item.parent) !== item.group?.key)
    .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
  const position = (item: CatalogItem) => `${item.lastActivity ?? 0}:${item.ref}`
  const after = (item: CatalogItem, cursor: string) => {
    const [at, ...ref] = cursor.split(":")
    const time = Number(at)
    const key = ref.join(":")
    return (item.lastActivity ?? 0) < time || ((item.lastActivity ?? 0) === time && item.ref > key)
  }
  const shown = (item: CatalogItem) => request.all === true || (item.hidden !== true && item.interaction?.human !== false)
  const groups = new Map<string, CatalogGroup>()
  for (const item of roots) {
    if (!item.group) continue
    const group = groups.get(item.group.key) ?? { key: item.group.key, title: item.group.title, sessions: 0, hidden: 0, lastActivity: 0 }
    const visible = shown(item)
    groups.set(item.group.key, {
      ...group,
      sessions: group.sessions + (visible ? 1 : 0),
      hidden: group.hidden + (visible ? 0 : 1),
      lastActivity: visible ? Math.max(group.lastActivity ?? 0, item.lastActivity ?? 0) : group.lastActivity,
    })
  }
  for (const group of listed) if (!groups.has(group.key)) groups.set(group.key, { key: group.key, title: group.title, sessions: 0, hidden: 0 })
  const candidates = roots.filter(
    (item) => !excluded.has(item.ref) && (request.group === undefined || item.group?.key === request.group) && (matches(item.title) || matches(item.group?.title)),
  )
  const chosen = candidates.filter(shown)
  const hidden = candidates.length - chosen.length
  const limit = Math.min(Math.max(1, request.limit ?? 50), 200)
  const remaining = request.cursor === undefined ? chosen : chosen.filter((item) => after(item, request.cursor!))
  const picked = remaining.slice(0, limit)
  const sessions = picked.map(
    (item): CatalogSession => ({
      ref: item.ref,
      title: item.title,
      ...(item.group ? { group: item.group } : {}),
      state: item.state,
      ...(item.lastActivity !== undefined ? { lastActivity: item.lastActivity } : {}),
      subagents: children.get(item.ref) ?? 0,
      ...(item.createdBy ? { createdBy: item.createdBy } : {}),
      ...(item.interaction ? { interaction: item.interaction } : {}),
      ...(item.via !== undefined ? { via: item.via } : {}),
    }),
  )
  const page: CatalogPage = { sessions, hidden, ...(remaining.length > limit ? { next: position(picked.at(-1)!) } : {}) }
  if (request.group !== undefined) return page
  return { ...page, groups: [...groups.values()].filter((group) => matches(group.title)).sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)) }
}

export type CatalogPage = { groups?: CatalogGroup[]; sessions: CatalogSession[]; hidden: number; next?: string }

export type Check = { fixed: string[]; issues: string[]; unowned?: UnownedSession[] }

export type Adoption = { session: string; under: string } | { group: string; under: string }

export type ModelInfo = { ref: string; title: string; reasoning: string[] }

export type SkillInfo = { ref: string; title: string; description?: string; kind: "skill" | "command" }

export const mcpStates = ["connected", "pending", "failed", "needs_auth", "disabled"] as const

export type McpState = (typeof mcpStates)[number]

export type McpServer = { name: string; title?: string; kind?: "local" | "remote"; state: McpState; error?: string }

const mcpErrorLimit = 160

export const mcpError = (text: string): string => {
  const clean = text
    .replace(/\s+/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, (url) => {
      try {
        return new URL(url).host || "…"
      } catch {
        return "…"
      }
    })
    .replace(/\b(bearer|basic)\s+\S+/gi, "$1 …")
    .replace(/\b(authorization|cookie|x-api-key|api[_-]?key|token|secret|password|passwd|pwd)\b(\s*[:=]\s*)(?!(bearer|basic)\s)\S+/gi, "$1$2…")
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, "…")
    .trim()
  return clean.length > mcpErrorLimit ? `${clean.slice(0, mcpErrorLimit - 1)}…` : clean
}

export type ModelsRequest = { search?: string; cursor?: string; limit?: number }

export type ModelsPage = { models: ModelInfo[]; next?: string }

export const modelsPage = (models: ModelInfo[], request: ModelsRequest): ModelsPage => {
  const needle = (request.search ?? "").trim().toLowerCase()
  const matching = models.filter((model) => needle === "" || model.ref.toLowerCase().includes(needle) || model.title.toLowerCase().includes(needle))
  const limit = Math.min(Math.max(1, request.limit ?? 50), 200)
  const start = Math.max(0, Number(request.cursor ?? 0) || 0)
  const picked = matching.slice(start, start + limit)
  return { models: picked, ...(start + limit < matching.length ? { next: String(start + limit) } : {}) }
}

export const modelRefusal = (models: ModelInfo[], provider: string, model: string, reasoning: string | undefined): { code: string; error: string } | undefined => {
  const known = models.find((candidate) => candidate.ref === model)
  if (!known) return { code: "model-unknown", error: `model "${model}" does not exist in provider ${provider} (the models are in the models query)` }
  if (reasoning !== undefined && !known.reasoning.includes(reasoning))
    return {
      code: "reasoning-unknown",
      error:
        known.reasoning.length === 0
          ? `model "${model}" does not accept a reasoning level; omit the level`
          : `model "${model}" does not accept the reasoning level "${reasoning}"; it accepts ${known.reasoning.join(", ")}`,
    }
  return undefined
}

export type Place = { folder: string; group: { key: string; title: string } }

export type ModeInfo = { ref: string; title: string; description?: string; danger?: true }

export const modeRefusal = (modes: ModeInfo[] | undefined, provider: string, mode: string): { code: string; error: string } | undefined => {
  if (!modes) return { code: "modes-unsupported", error: `provider ${provider} does not support choosing the permission mode` }
  if (modes.some((candidate) => candidate.ref === mode)) return undefined
  return { code: "mode-unknown", error: `permission mode "${mode}" does not exist in provider ${provider}; it offers ${modes.map((candidate) => candidate.ref).join(", ")}` }
}

export type Provider = {
  subscribe: (listener: (event: ProviderEvent) => void) => () => void
  start?: (request: string, model?: string, group?: string, reasoning?: string, folder?: string, mode?: string) => Promise<AgentRef>
  locate?: (folder: string) => Promise<Place>
  send?: (agent: AgentRef, request: string, selection?: ModelSelection, mode?: string) => Promise<void>
  messageSubagents?: true
  attach?: (agent: AgentRef, request: string, files: FileData[], selection?: ModelSelection, mode?: string) => Promise<void>
  models?: () => Promise<ModelInfo[]>
  modes?: ModeInfo[]
  setMode?: (agent: AgentRef, mode: string) => Promise<void>
  skills?: (agent: AgentRef) => Promise<SkillInfo[]>
  runSkill?: (agent: AgentRef, skill: string, text: string | undefined, selection?: ModelSelection, mode?: string) => Promise<void>
  mcps?: (agent: AgentRef) => Promise<McpServer[]>
  reply?: (agent: AgentRef, requestId: string, kind: RequestKind, answer: string) => Promise<void>
  interrupt?: (agent: AgentRef) => Promise<void>
  load?: (agent: AgentRef, limit: number) => Promise<{ messages: HarnessMessage[]; more: boolean } | undefined>
  stop?: (agent: AgentRef) => Promise<void>
  observe?: (host: Host, options: { control: boolean; importDays?: number; resynced?: () => void }) => Promise<Imported>
  catalog?: (request: CatalogRequest) => Promise<CatalogPage>
  adopt?: (host: Host, adoption: Adoption) => Promise<void>
  regroup?: (agent: AgentRef, group: string, folder?: string) => Promise<void>
  rename?: (agent: AgentRef, title: string) => Promise<void>
  groups?: () => Promise<{ key: string; title: string }[]>
  check?: (host: Host) => Promise<Check>
  close?: () => void
}

const hidden = new Set<ProviderEvent["type"]>(["agentSaid", "agentNote", "userSaid", "agentTextPartial", "agentAsked", "agentHistory"])

export const readOnly = (provider: Provider): Provider => ({
  subscribe: (listener) => provider.subscribe((event) => (hidden.has(event.type) ? undefined : listener(event))),
  observe: provider.observe && ((host, options) => provider.observe!(host, { ...options, control: false })),
  catalog: provider.catalog,
  adopt: provider.adopt,
  check: provider.check,
  close: provider.close,
})

const capabilityNames: [string, (provider: Provider) => boolean][] = [
  ["startSession", (provider) => provider.start !== undefined],
  ["sendMessage", (provider) => provider.send !== undefined],
  ["messageSubagents", (provider) => provider.send !== undefined && provider.messageSubagents === true],
  ["attachFiles", (provider) => provider.attach !== undefined],
  ["answerRequest", (provider) => provider.reply !== undefined],
  ["interrupt", (provider) => provider.interrupt !== undefined],
  ["loadConversation", (provider) => provider.load !== undefined],
  ["models", (provider) => provider.models !== undefined],
  ["modes", (provider) => provider.modes !== undefined],
  ["skills", (provider) => provider.skills !== undefined && provider.runSkill !== undefined],
  ["mcp", (provider) => provider.mcps !== undefined],
  ["regroup", (provider) => provider.regroup !== undefined],
  ["rename", (provider) => provider.rename !== undefined],
  ["folder", (provider) => provider.locate !== undefined],
  ["catalog", (provider) => provider.catalog !== undefined],
  ["import", (provider) => provider.adopt !== undefined],
]

export const capabilitiesOf = (provider: Provider): string[] => capabilityNames.filter(([, offered]) => offered(provider)).map(([name]) => name)

export const cleanFolder = (folder: string): string => {
  const trimmed = folder.trim().replace(/\/{2,}/g, "/")
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed
}

import { t } from "./i18n"
import type { Capabilities, CatalogRequest, CatalogResult, Unowned } from "./catalog"
import type { ModelsRequest, ModelsResult } from "./models"
import type { SkillsResult } from "./schedule"
import type { McpResult } from "./harness-lists"
import type { FolderResult } from "./folders"
import type { Modes } from "./modes"
import { applyAction, validateMap, withSides, type Action, type Conversations, type MapEvent, type MindMap } from "./core"

export type Status = "connecting" | "open" | "reconnecting"

export type Partial = { messageId: string; text: string }

export type Core = {
  subscribe: (listener: (events: MapEvent[]) => void) => void
  dispatch: (actions: Action | Action[], merge?: boolean) => boolean
  undo: () => boolean
  redo: () => boolean
  onStatus: (listener: (status: Status, attempt: number) => void) => void
  onRefused: (listener: (error: string, action?: Action, code?: string) => void) => void
  live: boolean
  conversations: () => Conversations
  onConversation: (listener: () => void) => void
  more: (id: string) => boolean | undefined
  onApplied: (listener: (action: Action, ok: boolean) => void) => void
  catalog: (request: CatalogRequest, provider?: string) => Promise<CatalogResult>
  providers: () => string[]
  capabilities: () => Capabilities
  modes: () => Modes
  zone: () => string | null
  onUnowned: (listener: (sessions: Unowned[]) => void) => void
  models: (request: ModelsRequest, provider?: string) => Promise<ModelsResult>
  skills: (node: string) => Promise<SkillsResult>
  mcps: (node: string) => Promise<McpResult>
  folder: (folder: string, provider?: string) => Promise<FolderResult>
  watch: (id: string | null) => void
  partial: (id: string) => Partial | undefined
  onPartial: (listener: (id: string) => void) => void
}

export const createCore = (initial: unknown): Core => {
  const validated = validateMap(initial)
  if (!validated.ok) throw new Error(validated.errors.join("; "))
  let map = withSides(validated.map)
  let past: MindMap[] = []
  let future: MindMap[] = []
  const listeners: Array<(events: MapEvent[]) => void> = []
  const emit = (events: MapEvent[]) => listeners.forEach((listener) => listener(events))

  return {
    onStatus: () => {},
    onRefused: () => {},
    live: false,
    conversations: () => ({}),
    onConversation: () => {},
    more: () => undefined,
    onApplied: () => {},
    onUnowned: () => {},
    skills: async () => ({ ok: false, error: t("coreAdapter.noServer"), code: "skills-unsupported" }),
    mcps: async () => ({ ok: false, error: t("coreAdapter.noServer"), code: "mcp-unsupported" }),
    folder: async () => ({ ok: false, error: t("coreAdapter.noServerNoHarness"), code: "folder-unsupported" }),
    watch: () => {},
    partial: () => undefined,
    onPartial: () => {},
    providers: () => [],
    capabilities: () => null,
    modes: () => ({}),
    zone: () => null,
    catalog: async () => ({ ok: false, error: t("coreAdapter.noServerNoSessions") }),
    models: async () => ({ ok: false, error: t("coreAdapter.noServerNoHarness"), code: "models-unsupported" }),
    subscribe: (listener) => {
      listeners.push(listener)
      listener([{ type: "snapshot", map }])
    },
    dispatch: (actions, merge = false) => {
      let next = map
      const events: MapEvent[] = []
      for (const action of Array.isArray(actions) ? actions : [actions]) {
        const result = applyAction(next, action)
        if (!result.ok) return false
        next = result.map
        events.push(...result.events)
      }
      if (events.length === 0) return true
      if (!merge || past.length === 0) past = [...past, map]
      future = []
      map = next
      emit(events)
      return true
    },
    undo: () => {
      const previous = past[past.length - 1]
      if (!previous) return false
      future = [...future, map]
      past = past.slice(0, -1)
      map = previous
      emit([{ type: "snapshot", map }])
      return true
    },
    redo: () => {
      const next = future[future.length - 1]
      if (!next) return false
      past = [...past, map]
      future = future.slice(0, -1)
      map = next
      emit([{ type: "snapshot", map }])
      return true
    },
  }
}

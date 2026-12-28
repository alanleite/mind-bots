import { t } from "./i18n"
import { applyConversationEvents, applyMapEvents, type Action, type ConversationEvent, type Conversations, type MapEvent, type MindMap } from "./core"
import { capabilitiesOf, unownedOf, type Capabilities, type CatalogPage, type CatalogResult, type Unowned } from "./catalog"
import type { ModelsPage, ModelsResult } from "./models"
import type { SkillOption, SkillsResult } from "./schedule"
import type { McpInfo, McpResult } from "./harness-lists"
import type { FolderResult, Place } from "./folders"
import { modesOf, type Modes } from "./modes"
import type { Core, Partial, Status } from "./core-adapter"
import { confirmSide, entryOf, planRedo, planUndo, type Entry } from "./history"

export type SocketLike = {
  send: (data: string) => void
  close: () => void
  onopen: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
}

type ServerMessage =
  | { type: "state"; map: MindMap; conversations?: Conversations; providers?: unknown; capabilities?: unknown; modes?: unknown; zone?: unknown }
  | { type: "mapEvents"; events: MapEvent[] }
  | { type: "conversationEvents"; events: ConversationEvent[] }
  | { type: "refused"; id?: string; error: string; code?: string }
  | { type: "applied"; id: string; events: MapEvent[] }
  | { type: "catalog"; id?: string; provider: string; page: CatalogPage }
  | { type: "check"; id?: string; report?: unknown }
  | { type: "partial"; id: string; messageId: string; text: string }
  | { type: "partialCleared"; id: string }
  | { type: "skills"; id?: string; node: string; provider: string; skills: SkillOption[] }
  | { type: "mcps"; id?: string; node: string; provider: string; servers: McpInfo[] }
  | { type: "models"; id?: string; provider: string; page: ModelsPage }
  | { type: "folder"; id?: string; provider: string; place: Place }

const maxInflight = 500
const sessionActions = new Set(["startAgent", "sendMessage", "answerRequest", "loadConversation", "interruptAgent", "moveAgent", "selectModel", "selectMode", "changeFolder", "setSchedule", "pauseSchedule", "resumeSchedule", "removeSchedule"])
const isSessionAction = (action: Action): boolean => sessionActions.has(action.type)
export const handshakeMs = 10_000

export type Wait = (run: () => void, ms: number) => void

export const retryDelay = (attempt: number): number => Math.min(15_000, 500 * 2 ** Math.min(attempt, 10))

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value

export const sameMap = (a: MindMap, b: MindMap): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

export const createRemoteCore = (
  connect: () => SocketLike,
  clientId: string,
  wait: Wait = (run, ms) => void window.setTimeout(run, ms),
): Core => {
  let socket: SocketLike | null = null
  let attempt = 0
  let lost: MindMap | null = null
  let map: MindMap | null = null
  let conversations: Conversations = {}
  let providers: string[] = []
  let capabilities: Capabilities = null
  let modes: Modes = {}
  let zone: string | null = null
  const conversationListeners: Array<() => void> = []
  const appliedListeners: Array<(action: Action, ok: boolean) => void> = []
  let more: Record<string, boolean> = {}
  const talked = () => conversationListeners.forEach((listener) => listener())
  let status: Status = "connecting"
  let past: Entry[] = []
  let future: Entry[] = []
  let counter = 0
  type Sent = { entry: Entry | null; action: Action; original: boolean; failed?: boolean }
  const inflight = new Map<string, Sent>()
  const listeners: Array<(events: MapEvent[]) => void> = []
  const statusListeners: Array<(status: Status, attempt: number) => void> = []
  const refusedListeners: Array<(error: string, action?: Action, code?: string) => void> = []
  const catalogs = new Map<string, (result: CatalogResult) => void>()
  const unownedListeners: Array<(sessions: Unowned[]) => void> = []
  const partialListeners: Array<(id: string) => void> = []
  let partials: Record<string, Partial> = {}
  let watched: string | null = null
  const partialChanged = (id: string) => partialListeners.forEach((listener) => listener(id))
  const dropPartials = () => {
    const ids = Object.keys(partials)
    partials = {}
    ids.forEach(partialChanged)
  }
  let unowned: Unowned[] = []
  let checks = 0
  const publish = (next: Unowned[]) => {
    if (JSON.stringify(next) === JSON.stringify(unowned)) return
    unowned = next
    unownedListeners.forEach((listener) => listener(unowned))
  }
  const modelQueries = new Map<string, (result: ModelsResult) => void>()
  const skillQueries = new Map<string, (result: SkillsResult) => void>()
  const mcpQueries = new Map<string, (result: McpResult) => void>()
  const folderQueries = new Map<string, (result: FolderResult) => void>()
  const endCatalogs = (error: string) => {
    for (const resolve of folderQueries.values()) resolve({ ok: false, error })
    folderQueries.clear()
    for (const resolve of catalogs.values()) resolve({ ok: false, error })
    catalogs.clear()
    for (const resolve of modelQueries.values()) resolve({ ok: false, error })
    modelQueries.clear()
    for (const resolve of skillQueries.values()) resolve({ ok: false, error })
    skillQueries.clear()
    for (const resolve of mcpQueries.values()) resolve({ ok: false, error })
    mcpQueries.clear()
  }

  const setStatus = (next: Status) => {
    status = next
    statusListeners.forEach((listener) => listener(next, attempt))
  }
  const refuse = (error: string, action?: Action, code?: string) => refusedListeners.forEach((listener) => listener(error, action, code))
  const emit = (events: MapEvent[]) => listeners.forEach((listener) => listener(events))

  const send = (action: Action, entry: Entry | null, original = false) => {
    counter += 1
    const id = `${clientId}-${counter}`
    inflight.set(id, { entry, action, original })
    if (inflight.size > maxInflight) {
      const oldest = [...inflight].find(([, value]) => !isSessionAction(value.action))
      if (oldest) inflight.delete(oldest[0])
    }
    socket?.send(JSON.stringify({ type: "action", id, action }))
  }

  const trackConversation = (events: ConversationEvent[]) => {
    for (const event of events) {
      if (event.type === "conversationLoaded") more[event.id] = event.more
      else if (event.type === "conversationCleared") delete more[event.id]
      else if (event.type === "conversationMoved") {
        if (event.id in more) more[event.to] = more[event.id]!
        delete more[event.id]
      } else if (event.type === "messageAdded" && event.message.from === "system") {
        for (const sent of inflight.values()) {
          if ("id" in sent.action && sent.action.id === event.id && (event.message.text.startsWith(`failure in ${sent.action.type}:`) || event.message.text.startsWith(`falha em ${sent.action.type}:`))) sent.failed = true
        }
      }
    }
  }

  const settle = (sent: Sent, events: MapEvent[]) => {
    const { action, entry } = sent
    if (!sent.original || !entry || (action.type !== "createNode" && action.type !== "moveNode")) return
    const side = events.flatMap((event) =>
      event.type === "nodeAdded" && event.node.id === action.id && event.node.side
        ? [event.node.side]
        : event.type === "nodeMoved" && event.id === action.id && event.side
          ? [event.side]
          : [],
    )[0]
    if (!side) return
    const next = confirmSide(entry, action.id, side)
    past = past.map((candidate) => (candidate === entry ? next : candidate))
    future = future.map((candidate) => (candidate === entry ? next : candidate))
    for (const [key, other] of inflight) if (other.entry === entry) inflight.set(key, { ...other, entry: next })
  }

  const forget = (entry: Entry) => {
    past = past.filter((candidate) => candidate !== entry)
    future = future.filter((candidate) => candidate !== entry)
  }

  const retry = () => {
    attempt += 1
    setStatus("reconnecting")
    wait(start, retryDelay(attempt - 1))
  }

  const handle = (message: ServerMessage) => {
    if (message.type === "state") {
      const unchanged = lost !== null && sameMap(lost, message.map)
      if (lost !== null && !unchanged) {
        past = []
        future = []
      }
      lost = null
      attempt = 0
      map = message.map
      conversations = message.conversations ?? {}
      capabilities = capabilitiesOf(message.capabilities)
      modes = modesOf(message.modes)
      zone = typeof message.zone === "string" && message.zone !== "" ? message.zone : null
      providers = Array.isArray(message.providers) ? message.providers.filter((name): name is string => typeof name === "string" && name !== "") : []
      more = {}
      emit([{ type: "snapshot", map }])
      talked()
      if (status !== "open") setStatus("open")
      if (watched !== null) socket?.send(JSON.stringify({ type: "watchConversation", id: watched }))
      checks += 1
      socket?.send(JSON.stringify({ type: "check", id: `${clientId}-k${checks}` }))
    } else if (message.type === "check") {
      publish(unownedOf(message.report))
    } else if (message.type === "partial") {
      if (message.id !== watched) return
      partials = { ...partials, [message.id]: { messageId: message.messageId, text: message.text } }
      partialChanged(message.id)
    } else if (message.type === "partialCleared") {
      if (!(message.id in partials)) return
      const { [message.id]: _, ...rest } = partials
      partials = rest
      partialChanged(message.id)
    } else if (message.type === "mapEvents" && map) {
      map = applyMapEvents(map, message.events)
      emit(message.events)
    } else if (message.type === "conversationEvents") {
      trackConversation(message.events)
      conversations = applyConversationEvents(conversations, message.events)
      talked()
    } else if (message.type === "applied") {
      const sent = inflight.get(message.id)
      inflight.delete(message.id)
      if (sent) {
        settle(sent, message.events)
        appliedListeners.forEach((listener) => listener(sent.action, sent.failed !== true))
      }
    } else if (message.type === "catalog") {
      const resolve = message.id === undefined ? undefined : catalogs.get(message.id)
      if (resolve && message.id !== undefined) {
        catalogs.delete(message.id)
        resolve({ ok: true, provider: message.provider, page: message.page })
      }
    } else if (message.type === "models") {
      const resolve = message.id === undefined ? undefined : modelQueries.get(message.id)
      if (resolve && message.id !== undefined) {
        modelQueries.delete(message.id)
        resolve({ ok: true, provider: message.provider, page: message.page })
      }
    } else if (message.type === "skills") {
      const resolve = message.id === undefined ? undefined : skillQueries.get(message.id)
      if (resolve && message.id !== undefined) {
        skillQueries.delete(message.id)
        resolve({ ok: true, provider: message.provider, skills: message.skills })
      }
    } else if (message.type === "mcps") {
      const resolve = message.id === undefined ? undefined : mcpQueries.get(message.id)
      if (resolve && message.id !== undefined) {
        mcpQueries.delete(message.id)
        resolve({ ok: true, provider: message.provider, servers: message.servers })
      }
    } else if (message.type === "folder") {
      const resolve = message.id === undefined ? undefined : folderQueries.get(message.id)
      if (resolve && message.id !== undefined) {
        folderQueries.delete(message.id)
        resolve({ ok: true, provider: message.provider, place: message.place })
      }
    } else if (message.type === "refused" && message.id !== undefined && folderQueries.has(message.id)) {
      const resolve = folderQueries.get(message.id)!
      folderQueries.delete(message.id)
      resolve({ ok: false, error: message.error, ...(message.code ? { code: message.code } : {}) })
    } else if (message.type === "refused" && message.id !== undefined && mcpQueries.has(message.id)) {
      const resolve = mcpQueries.get(message.id)!
      mcpQueries.delete(message.id)
      resolve({ ok: false, error: message.error, ...(message.code ? { code: message.code } : {}) })
    } else if (message.type === "refused" && message.id !== undefined && skillQueries.has(message.id)) {
      const resolve = skillQueries.get(message.id)!
      skillQueries.delete(message.id)
      resolve({ ok: false, error: message.error, ...(message.code ? { code: message.code } : {}) })
    } else if (message.type === "refused" && message.id !== undefined && modelQueries.has(message.id)) {
      const resolve = modelQueries.get(message.id)!
      modelQueries.delete(message.id)
      resolve({ ok: false, error: message.error, ...(message.code ? { code: message.code } : {}) })
    } else if (message.type === "refused" && message.id !== undefined && catalogs.has(message.id)) {
      const resolve = catalogs.get(message.id)!
      catalogs.delete(message.id)
      resolve({ ok: false, error: message.error })
    } else if (message.type === "refused") {
      const sent = message.id === undefined ? undefined : inflight.get(message.id)
      refuse(t("remoteCore.refusedByServer", { error: message.error }), sent?.action, message.code)
      if (sent?.entry) forget(sent.entry)
      if (message.id !== undefined) inflight.delete(message.id)
    }
  }

  const start = () => {
    let current: SocketLike
    try {
      current = connect()
    } catch {
      retry()
      return
    }
    socket = current
    wait(() => {
      if (socket === current && status !== "open") current.close()
    }, handshakeMs)
    current.onclose = () => {
      if (socket !== current) return
      socket = null
      for (const sent of inflight.values()) if (sent.entry) forget(sent.entry)
      inflight.clear()
      endCatalogs(t("remoteCore.noConnection"))
      publish([])
      dropPartials()
      if (lost === null) lost = map
      retry()
    }
    current.onopen = () => {}
    current.onerror = () => {}
    current.onmessage = (event) => {
      if (socket !== current) return
      let message: ServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      handle(message)
    }
  }

  start()

  return {
    subscribe: (listener) => {
      listeners.push(listener)
      if (map) listener([{ type: "snapshot", map }])
    },
    onStatus: (listener) => {
      statusListeners.push(listener)
      listener(status, attempt)
    },
    onRefused: (listener) => {
      refusedListeners.push(listener)
    },
    live: true,
    conversations: () => conversations,
    more: (id) => more[id],
    onConversation: (listener) => {
      conversationListeners.push(listener)
    },
    onApplied: (listener) => {
      appliedListeners.push(listener)
    },
    watch: (id) => {
      if (id === watched) return
      if (watched !== null && status === "open") socket?.send(JSON.stringify({ type: "unwatchConversation", id: watched }))
      if (watched !== null && watched in partials) {
        const { [watched]: _, ...rest } = partials
        partials = rest
        partialChanged(watched)
      }
      watched = id
      if (id !== null && status === "open") socket?.send(JSON.stringify({ type: "watchConversation", id }))
    },
    partial: (id) => partials[id],
    skills: (node) =>
      new Promise<SkillsResult>((resolve) => {
        if (status !== "open" || socket === null) {
          resolve({ ok: false, error: t("remoteCore.noConnection") })
          return
        }
        counter += 1
        const id = `${clientId}-s${counter}`
        skillQueries.set(id, resolve)
        socket.send(JSON.stringify({ type: "skills", id, node }))
      }),
    mcps: (node) =>
      new Promise<McpResult>((resolve) => {
        if (status !== "open" || socket === null) {
          resolve({ ok: false, error: t("remoteCore.noConnection") })
          return
        }
        counter += 1
        const id = `${clientId}-p${counter}`
        mcpQueries.set(id, resolve)
        socket.send(JSON.stringify({ type: "mcps", id, node }))
      }),
    folder: (folder, provider) =>
      new Promise<FolderResult>((resolve) => {
        if (status !== "open" || socket === null) {
          resolve({ ok: false, error: t("remoteCore.noConnection") })
          return
        }
        counter += 1
        const id = `${clientId}-f${counter}`
        folderQueries.set(id, resolve)
        socket.send(JSON.stringify({ type: "folder", id, ...(provider ? { provider } : {}), folder }))
      }),
    onPartial: (listener) => {
      partialListeners.push(listener)
    },
    onUnowned: (listener) => {
      unownedListeners.push(listener)
      listener(unowned)
    },
    providers: () => providers,
    capabilities: () => capabilities,
    modes: () => modes,
    zone: () => zone,
    catalog: (request, provider) =>
      new Promise<CatalogResult>((resolve) => {
        if (status !== "open" || socket === null) {
          resolve({ ok: false, error: t("remoteCore.noConnection") })
          return
        }
        counter += 1
        const id = `${clientId}-c${counter}`
        catalogs.set(id, resolve)
        socket.send(JSON.stringify({ type: "catalog", id, ...(provider ? { provider } : {}), request }))
      }),
    models: (request, provider) =>
      new Promise<ModelsResult>((resolve) => {
        if (status !== "open" || socket === null) {
          resolve({ ok: false, error: t("remoteCore.noConnection") })
          return
        }
        counter += 1
        const id = `${clientId}-m${counter}`
        modelQueries.set(id, resolve)
        socket.send(JSON.stringify({ type: "models", id, ...(provider ? { provider } : {}), request }))
      }),
    dispatch: (actions, merge = false) => {
      if (status !== "open" || map === null) {
        refuse(t("remoteCore.editNotSent"), Array.isArray(actions) ? actions[0] : actions)
        return false
      }
      const list = Array.isArray(actions) ? actions : [actions]
      const created = entryOf(map, list)
      let entry = created
      const last = past[past.length - 1]
      if (created && merge && last) {
        const merged = { undo: last.undo, redo: [...last.redo, ...list] }
        entry = merged
        past = [...past.slice(0, -1), merged]
        for (const [key, sent] of inflight) if (sent.entry === last) inflight.set(key, { ...sent, entry: merged })
      } else if (created) past = [...past, created]
      if (created || list.some((action) => !isSessionAction(action))) future = []
      list.forEach((action) => send(action, entry, true))
      return true
    },
    undo: () => {
      const entry = past[past.length - 1]
      if (status !== "open" || map === null || !entry) return false
      past = past.slice(0, -1)
      future = [...future, entry]
      planUndo(map, entry).forEach((action) => send(action, entry))
      return true
    },
    redo: () => {
      const entry = future[future.length - 1]
      if (status !== "open" || map === null || !entry) return false
      future = future.slice(0, -1)
      past = [...past, entry]
      planRedo(map, entry).forEach((action) => send(action, entry))
      return true
    },
  }
}

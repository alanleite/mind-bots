import type { ServerWebSocket } from "bun"
import type { MindMap } from "../../core/index"
import type { Border, FileStore } from "../../provider/src/border"
import type { Check, ModeInfo } from "../../provider/src/provider"
import { handleFiles } from "./files"
import type { ClientMessage, ServerMessage } from "./protocol"
import type { Store } from "./store"

const partialIntervalMs = 100

const modesOf = (modes: Record<string, ModeInfo[]>): { modes?: Record<string, ModeInfo[]> } => (Object.keys(modes).length > 0 ? { modes } : {})

export type RunningServer = { port: number; stop: () => Promise<void>; check: (reason: string) => Promise<Check> }

export const startServer = (options: {
  border: Border
  store: Store
  port: number
  provider?: string
  providers?: string[]
  files?: FileStore
  refuse?: (map: MindMap, action: { type?: unknown; id?: unknown }) => string | undefined
  schedule?: (run: () => void, ms: number) => void
}): RunningServer => {
  const { border, store } = options
  const schedule = options.schedule ?? ((run: () => void, ms: number) => void setTimeout(run, ms))
  const clients = new Set<ServerWebSocket<undefined>>()
  const watching = new Map<ServerWebSocket<undefined>, Set<string>>()
  const watchers = (id: string) => [...clients].filter((client) => watching.get(client)?.has(id))
  const watch = (client: ServerWebSocket<undefined>, id: string) => {
    const set = watching.get(client) ?? new Set<string>()
    if (set.has(id)) return
    watching.set(client, set.add(id))
    const current = border.partials()[id]
    if (current) send(client, { type: "partial", id, ...current })
  }
  const pending = new Map<string, { messageId: string; text: string }>()
  const windows = new Set<string>()
  const emitPartial = (id: string, partial: { messageId: string; text: string }) => {
    for (const client of watchers(id)) send(client, { type: "partial", id, ...partial })
    windows.add(id)
    schedule(() => {
      windows.delete(id)
      const next = pending.get(id)
      if (!next) return
      pending.delete(id)
      emitPartial(id, next)
    }, partialIntervalMs)
  }
  border.subscribePartial(({ id, partial }) => {
    if (partial === null) {
      pending.delete(id)
      for (const client of watchers(id)) send(client, { type: "partialCleared", id })
      return
    }
    if (windows.has(id)) pending.set(id, partial)
    else emitPartial(id, partial)
  })
  let dirty = false
  let failure: unknown
  let flushing: Promise<void> | undefined

  const send = (client: ServerWebSocket<undefined>, message: ServerMessage) => {
    if (client.send(JSON.stringify(message)) === 0) client.close()
  }
  const broadcast = (message: ServerMessage) => clients.forEach((client) => send(client, message))

  const flush = async () => {
    while (dirty) {
      dirty = false
      try {
        await store.save(border.state())
        failure = undefined
      } catch (error) {
        dirty = true
        failure = error
        console.error(`failed to save the state: ${String(error)}`)
        break
      }
    }
    flushing = undefined
  }

  const persist = () => {
    dirty = true
    flushing ??= flush()
  }

  border.subscribe((events) => {
    broadcast({ type: "mapEvents", events })
    persist()
  })
  border.subscribeConversation((events) => {
    broadcast({ type: "conversationEvents", events })
    persist()
  })

  let checking: Promise<unknown> = Promise.resolve()
  const check = (reason: string): Promise<Check> => {
    const run = checking.then(async () => {
      const report = await border.check()
      const unowned = report.unowned ?? []
      const lines = [
        ...report.fixed.map((fix) => `  fixed: ${fix}`),
        ...report.issues.map((issue) => `  pending: ${issue}`),
        ...unowned.map((session) => `  unknown origin: "${session.title}" [${session.ref}]${session.group ? ` in group ${session.group.title}` : ""}`),
      ]
      const count = unowned.length > 0 ? `, ${unowned.length} new sessions with unknown origin` : ""
      console.log(`check (${reason}): ${report.fixed.length} fixes, ${report.issues.length} pending${count}${lines.length > 0 ? `\n${lines.join("\n")}` : ""}`)
      broadcast({ type: "check", reason, report })
      return report
    })
    checking = run.catch(() => undefined)
    return run
  }

  const handle = async (client: ServerWebSocket<undefined>, raw: string | Buffer) => {
    let message: ClientMessage
    try {
      message = JSON.parse(String(raw))
    } catch {
      return send(client, { type: "refused", error: "the message is not JSON" })
    }
    const id = typeof message?.id === "string" ? message.id : undefined
    if (message?.type === "catalog") {
      const provider = typeof message.provider === "string" ? message.provider : options.provider
      const request = typeof message.request === "object" && message.request !== null ? message.request : {}
      if (provider === undefined) return send(client, { type: "refused", id, error: "catalog: provide the provider" })
      try {
        return send(client, { type: "catalog", id, provider, page: await border.catalog(provider, request) })
      } catch (error) {
        return send(client, { type: "refused", id, error: String((error as Error).message ?? error) })
      }
    }
    if (message?.type === "watchConversation" || message?.type === "unwatchConversation") {
      if (typeof message.id !== "string" || message.id === "") return send(client, { type: "refused", error: `${message.type}: provide the node id` })
      if (message.type === "watchConversation") watch(client, message.id)
      else watching.get(client)?.delete(message.id)
      return
    }
    if (message?.type === "models") {
      const provider = typeof message.provider === "string" ? message.provider : options.provider
      const request = typeof message.request === "object" && message.request !== null ? message.request : {}
      if (provider === undefined) return send(client, { type: "refused", id, error: "models: provide the provider" })
      const { search, limit, cursor } = request as Record<string, unknown>
      if (
        (search !== undefined && typeof search !== "string") ||
        (limit !== undefined && !(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= 200)) ||
        (cursor !== undefined && !(typeof cursor === "string" && /^\d+$/.test(cursor)))
      )
        return send(client, { type: "refused", id, error: "models: search must be text, limit an integer from 1 to 200 and cursor the next of a previous page" })
      try {
        return send(client, { type: "models", id, provider, page: await border.models(provider, request) })
      } catch (error) {
        const code = (error as { code?: unknown }).code
        return send(client, { type: "refused", id, error: String((error as Error).message ?? error), ...(typeof code === "string" ? { code } : {}) })
      }
    }
    if (message?.type === "skills" || message?.type === "mcps") {
      if (typeof message.node !== "string" || message.node === "") return send(client, { type: "refused", id, error: `${message.type}: provide the node (node)` })
      try {
        return message.type === "skills"
          ? send(client, { type: "skills", id, node: message.node, ...(await border.skills(message.node)) })
          : send(client, { type: "mcps", id, node: message.node, ...(await border.mcps(message.node)) })
      } catch (error) {
        const code = (error as { code?: unknown }).code
        return send(client, { type: "refused", id, error: String((error as Error).message ?? error), ...(typeof code === "string" ? { code } : {}) })
      }
    }
    if (message?.type === "folder") {
      const provider = typeof message.provider === "string" ? message.provider : options.provider
      if (provider === undefined) return send(client, { type: "refused", id, error: "folder: provide the provider" })
      if (typeof message.folder !== "string" || message.folder.trim() === "") return send(client, { type: "refused", id, error: "folder: provide the folder (folder)" })
      try {
        return send(client, { type: "folder", id, provider, place: await border.locate(provider, message.folder) })
      } catch (error) {
        const code = (error as { code?: unknown }).code
        return send(client, { type: "refused", id, error: String((error as Error).message ?? error), ...(typeof code === "string" ? { code } : {}) })
      }
    }
    if (message?.type === "check") {
      try {
        const report = await check("request")
        return send(client, { type: "check", id, reason: "request", report })
      } catch (error) {
        return send(client, { type: "refused", id, error: String((error as Error).message ?? error) })
      }
    }
    if (message?.type !== "action" || typeof message.action !== "object" || message.action === null)
      return send(client, { type: "refused", id, error: "invalid message: expected { type: \"action\", action }" })
    const refusal = options.refuse?.(border.state().map, message.action)
    if (refusal !== undefined) return send(client, { type: "refused", id, error: refusal })
    try {
      if (message.action.type === "loadConversation" && typeof message.action.id === "string") watch(client, message.action.id)
      const result = await border.act(message.action)
      if (!result.ok) send(client, { type: "refused", id, error: result.error, ...(result.code ? { code: result.code } : {}) })
      else if (result.errors.length > 0) send(client, { type: "refused", id, error: result.errors.join("; ") })
      else if (id !== undefined) send(client, { type: "applied", id, events: result.events })
      if (result.ok && (message.action.type === "importSession" || message.action.type === "importGroup")) void check("import").catch(() => undefined)
    } catch (error) {
      send(client, { type: "refused", id, error: `malformed action: ${String(error)}` })
    }
  }

  const server = Bun.serve<undefined>({
    hostname: "127.0.0.1",
    port: options.port,
    fetch: (request, self) => {
      if (options.files && new URL(request.url).pathname.startsWith("/files")) return handleFiles(request, options.files)
      return self.upgrade(request) ? undefined : new Response("use WebSocket", { status: 426 })
    },
    websocket: {
      open: (client) => {
        clients.add(client)
        const { map, conversations } = border.state()
        send(client, { type: "state", map, conversations, providers: options.providers ?? (options.provider ? [options.provider] : []), capabilities: border.capabilities(), ...modesOf(border.modes()), zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
      },
      close: (client) => {
        clients.delete(client)
        watching.delete(client)
      },
      message: (client, raw) => void handle(client, raw),
    },
  })

  return {
    port: server.port!,
    stop: async () => {
      await server.stop(true)
      await border.settled()
      if (dirty) persist()
      await flushing
      if (dirty) throw new Error(`the state was not saved: ${String(failure)}`)
    },
    check,
  }
}

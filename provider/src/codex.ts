import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import type { AgentState, MindMap, ModelSelection } from "../../core/index"
import { childEnv, localPlace } from "./claude-code"
import type { Line } from "./claude-code-transcript"
import {
  closeRequest,
  codexModels,
  historyOf,
  imageInput,
  initialCodex,
  mapClient,
  notLoggedIn,
  pendingMessages,
  requestReply,
  sourceKinds,
  statusState,
  threadCreated,
  threadLoaded,
  threadParent,
  threadTime,
  threadTitle,
  threadVia,
  translateNotification,
  translateRequest,
  turnInput,
  userSaid,
  writerElsewhere,
  type CodexState,
  type LocalFiles,
  type Translated,
} from "./codex-protocol"
import type { FileData, ProviderEvent } from "./contract"
import { projectFacts, projectGroup } from "./opencode-sessions"
import { catalogPage, type CatalogItem, type Host, type ModelInfo, type Provider } from "./provider"
import { adoptChildren, describeFixes, followed, groupPlacement, nodeOfSession, placeSession, titleChanged, touched, unownedSessions, type SessionHint } from "./sessions"

export const codexName = "codex"

export type Rpc = { call: (method: string, params: unknown) => Promise<any>; respond: (id: number | string, result: unknown) => void; close: () => void }

export type Connect = (handlers: { message: (message: Line) => void; closed: () => void }) => Promise<Rpc>

export type CodexConfig = {
  home: string
  contextWindow: number
  bin?: string
  connect?: Connect
  log?: (message: string) => void
  now?: () => number
  retryMs?: number
  attachments?: string
}

const snapshotMs = 10_000
const modelsMs = 600_000
const version = "0.2.0"

const startDaemon = async (bin: string, home: string): Promise<string> => {
  const proc = (() => {
    try {
      return Bun.spawn([bin, "app-server", "daemon", "start"], { env: { ...childEnv(), CODEX_HOME: home }, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    } catch {
      throw new Error(`the Codex program was not found: ${bin} (install the Codex CLI or point MV_CODEX_BIN to it)`)
    }
  })()
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  const last = out.trim().split("\n").at(-1) ?? ""
  const parsed = (() => {
    try {
      return JSON.parse(last)
    } catch {
      return undefined
    }
  })()
  if (code !== 0 || typeof parsed?.socketPath !== "string") throw new Error(`the shared Codex server did not start (${bin} app-server daemon start, code ${code}): ${(err.trim().split("\n").at(-1) ?? last).slice(0, 200)}`)
  return parsed.socketPath
}

export const connectDaemon =
  (bin: string, home: string): Connect =>
  async (handlers) => {
    const socket = await startDaemon(bin, home)
    const ws = new WebSocket(`ws+unix://${socket}`)
    const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
    let next = 1
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the shared Codex server did not respond at ${socket}`)), 10_000)
      ws.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      ws.onerror = () => {
        clearTimeout(timer)
        reject(new Error(`could not connect to the shared Codex server at ${socket}`))
      }
    })
    ws.onmessage = (event) => {
      const message = (() => {
        try {
          return JSON.parse(String(event.data))
        } catch {
          return undefined
        }
      })()
      if (!message || typeof message !== "object") return
      if (message.method === undefined && typeof message.id === "number" && pending.has(message.id)) {
        const waiter = pending.get(message.id)!
        pending.delete(message.id)
        if (message.error) waiter.reject(new Error(String(message.error.message ?? "Codex error")))
        else waiter.resolve(message.result)
        return
      }
      handlers.message(message)
    }
    ws.onclose = () => {
      pending.forEach((waiter) => waiter.reject(new Error("the connection to the shared Codex server dropped")))
      pending.clear()
      handlers.closed()
    }
    const rpc: Rpc = {
      call: (method, params) =>
        new Promise((resolve, reject) => {
          const id = next++
          pending.set(id, { resolve, reject })
          ws.send(JSON.stringify({ id, method, params }))
        }),
      respond: (id, result) => ws.send(JSON.stringify({ id, result })),
      close: () => ws.close(),
    }
    await rpc.call("initialize", { clientInfo: { name: "mind-bots", title: "mind-bots", version }, capabilities: { experimentalApi: true, requestAttestation: false } })
    ws.send(JSON.stringify({ method: "initialized" }))
    return rpc
  }

const fileLimit = 10 * 1024 * 1024

const readLocal = (path: string): FileData | undefined => {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size > fileLimit) return undefined
    return { name: basename(path), mime: Bun.file(path).type.split(";")[0] || "application/octet-stream", data: new Uint8Array(readFileSync(path)) }
  } catch {
    return undefined
  }
}

const safeName = (name: string) => {
  const clean = name.replace(/[\u0000-\u001f\/\\]/g, "_").trim()
  return clean === "" || clean === "." || clean === ".." ? "file" : clean
}

const saveFile = (folder: string, file: FileData) => {
  const dir = join(folder, createHash("sha256").update(file.data).digest("hex"))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, safeName(file.name))
  writeFileSync(path, file.data)
  return path
}

export const createCodexProvider = (config: CodexConfig): Provider => {
  const listeners = new Set<(event: ProviderEvent) => void>()
  const log = config.log ?? ((message: string) => console.error(message))
  const now = config.now ?? Date.now
  const connect = config.connect ?? connectDaemon(config.bin ?? "codex", config.home)
  const legacy = join(tmpdir(), "mind-bots-codex-attachments")
  const local: LocalFiles = { folders: [...new Set([config.attachments ?? legacy, legacy])], read: readLocal }
  const threads = new Map<string, Line>()
  const subscribed = new Set<string>()
  const ours = new Set<string>()
  const humans = new Set<string>()
  let roots: string[] = []
  let codex: CodexState = initialCodex()
  let rpc: Promise<Rpc> | undefined
  let chain: Promise<unknown> = Promise.resolve()
  let host: Host | undefined
  let resynced: (() => void) | undefined
  let listedAt = 0
  let models: { at: number; list: ModelInfo[] } | undefined
  let unreported: string[] = []
  let retry = config.retryMs ?? 1000
  let closed = false

  const emit = (events: ProviderEvent[]) => events.forEach((event) => listeners.forEach((listener) => listener(event)))
  const queue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work)
    chain = run.catch((error) => log(`codex: ${String(error)}`))
    return run
  }

  const tracked = (ref: string) => ours.has(ref) || (host !== undefined && nodeOfSession(host.map(), ref)?.agent !== undefined)

  const setState = (ref: string, state: AgentState) => {
    const agent = host ? nodeOfSession(host.map(), ref)?.agent : undefined
    if (!agent) {
      if (ours.has(ref)) emit([{ type: "agentStateChanged", agentRef: ref, state }])
      return
    }
    const current = agent.state === "waiting_user" ? "working" : agent.state
    if (current === state) return
    emit([{ type: "agentStateChanged", agentRef: ref, state }, ...touched(host!.map(), ref, now())])
  }

  const dispatch = (result: Translated) => {
    codex = result.state
    for (const event of result.events) {
      if (!tracked(event.agentRef)) continue
      if (event.type === "agentStateChanged" && event.state !== "waiting_user") setState(event.agentRef, event.state)
      else emit([event])
    }
  }

  const dropConnection = () => {
    rpc = undefined
    subscribed.clear()
    for (const id of Object.keys(codex.requests)) dispatch(closeRequest(codex, id))
    if (closed || !host) return
    const wait = retry
    retry = Math.min(retry * 2, 30_000)
    setTimeout(() => {
      if (closed) return
      connection().then(
        () => {
          retry = config.retryMs ?? 1000
          log("codex: reconnected to the shared Codex server")
          resynced?.()
        },
        (error) => log(`codex: reconnection failed: ${String(error)}`),
      )
    }, wait)
  }

  const connection = (): Promise<Rpc> => {
    rpc ??= connect({ message: (message) => void queue(() => onMessage(message)), closed: () => dropConnection() }).catch((error) => {
      rpc = undefined
      throw error
    })
    return rpc
  }

  const listThreads = async (force = false) => {
    if (!force && now() - listedAt < snapshotMs) return
    const r = await connection()
    const found = new Map<string, Line>()
    let cursor: string | null = null
    do {
      const page: Line = await r.call("thread/list", { modelProviders: [], sourceKinds, limit: 100, sortKey: "updated_at", cursor })
      for (const thread of Array.isArray(page?.data) ? page.data : []) if (typeof thread?.id === "string") found.set(thread.id, thread)
      cursor = typeof page?.nextCursor === "string" ? page.nextCursor : null
    } while (cursor !== null)
    threads.clear()
    found.forEach((thread, id) => threads.set(id, thread))
    roots = await r.call("project/list", { limit: 200 }).then(
      (page: Line) => (Array.isArray(page?.data) ? page.data : []).flatMap((project: Line) => (Array.isArray(project?.roots) ? project.roots : []).flatMap((root: Line) => (typeof root?.path === "string" ? [root.path] : []))),
      () => [] as string[],
    )
    listedAt = now()
  }

  const cwdOf = (thread: Line): string | undefined => (typeof thread.cwd === "string" && thread.cwd !== "" ? thread.cwd : undefined)
  const mains = () => [...threads.values()].filter((thread) => threadParent(thread) === undefined && cwdOf(thread) !== undefined)
  const childrenOf = (ref: string) => [...threads.values()].filter((thread) => threadParent(thread) === ref)
  const family = (thread: Line): Line[] => [thread, ...childrenOf(thread.id).flatMap(family)]
  const human = (thread: Line) => humans.has(thread.id) || threadVia(thread) === "cli"

  const hintOf = (thread: Line, map: MindMap): SessionHint => {
    const parent = threadParent(thread)
    const cwd = cwdOf(thread)
    const title = threadTitle(thread)
    return {
      ref: thread.id,
      ...(title !== undefined ? { title } : {}),
      ...(typeof thread.model === "string" && thread.model !== "" ? { model: thread.model } : {}),
      ...(typeof thread.model === "string" && typeof thread.reasoningEffort === "string" ? { reasoning: thread.reasoningEffort } : {}),
      ...(parent !== undefined ? { parentRef: parent, parentFixed: true, createdBy: { kind: "session" as const, ref: parent } } : {}),
      ...(cwd !== undefined ? { group: projectGroup(map, cwd).group } : {}),
      ...(threadTime(thread) !== undefined ? { lastActivity: threadTime(thread) } : {}),
      ...(human(thread) ? { interaction: { human: true } } : {}),
    }
  }

  const titled = (ref: string, title: string) => {
    const known = threads.get(ref)
    if (known) threads.set(ref, { ...known, name: title })
    if (host) emit(titleChanged(host.map(), ref, title))
  }

  const catchUp = async (r: Rpc, ref: string) => {
    const page: Line = await r.call("thread/turns/list", { threadId: ref, limit: 1, itemsView: "full" })
    const turn = Array.isArray(page?.data) ? page.data[0] : undefined
    if (turn?.status !== "inProgress" || typeof turn.id !== "string") return
    codex = { ...codex, turns: { ...codex.turns, [ref]: turn.id } }
    for (const item of Array.isArray(turn.items) ? turn.items : []) if (item?.type === "userMessage") dispatch(userSaid(codex, ref, item, local))
  }

  const subscribe = async (ref: string, force = false) => {
    if (subscribed.has(ref)) return
    const thread = threads.get(ref)
    if (!force && thread?.status?.type !== "active") return
    const r = await connection()
    await r.call("thread/resume", { threadId: ref, excludeTurns: true })
    subscribed.add(ref)
    if (thread?.status?.type === "active") await catchUp(r, ref).catch((error) => log(`codex: turn in progress of ${ref}: ${String(error)}`))
  }

  const unsubscribe = async (ref: string) => {
    if (!subscribed.has(ref) || Object.values(codex.requests).some((request) => request.ref === ref)) return
    subscribed.delete(ref)
    const r = await connection()
    await r.call("thread/unsubscribe", { threadId: ref }).catch(() => undefined)
  }

  const importThread = async (target: Host, thread: Line, home?: string, explicit = false) => {
    const map = target.map()
    if (home !== undefined && !(home in map.nodes)) throw new Error(`the destination node "${home}" no longer exists`)
    if (!explicit && !followed(map, hintOf(thread, map))) return false
    const cwd = cwdOf(thread)
    const known = nodeOfSession(map, thread.id)?.agent !== undefined
    const grouping = cwd !== undefined ? projectGroup(map, cwd) : undefined
    const placement = placeSession(map, hintOf(thread, map), known ? undefined : statusState(thread.status) === "working", codexName, home, explicit)
    const creates = grouping !== undefined && placement.actions.some((action) => action.type === "createNode" && action.folder === grouping.group.key)
    for (const action of [...placement.actions, ...(creates ? grouping!.renames : [])]) await target.act(action)
    emit(placement.events)
    if (!known && nodeOfSession(target.map(), thread.id)?.agent) await subscribe(thread.id).catch((error) => log(`codex: follow ${thread.id}: ${String(error)}`))
    emit(adoptChildren(target.map(), thread.id))
    return true
  }

  const syncStates = () => {
    const target = host
    if (!target) return
    for (const node of Object.values(target.map().nodes)) {
      const agent = node.agent
      if (agent?.provider !== codexName) continue
      const thread = threads.get(agent.ref)
      if (thread) setState(agent.ref, statusState(thread.status))
      else if (agent.state === "working" || agent.state === "waiting_user") emit([{ type: "agentStateChanged", agentRef: agent.ref, state: "idle" }])
    }
  }

  const followLoaded = async () => {
    const target = host
    if (!target) return
    for (const node of Object.values(target.map().nodes))
      if (node.agent?.provider === codexName) await subscribe(node.agent.ref).catch((error) => log(`codex: follow ${node.agent!.ref}: ${String(error)}`))
  }

  const onThreadStarted = async (thread: Line) => {
    threads.set(thread.id, thread)
    const target = host
    if (!target || ours.has(thread.id)) return
    if (nodeOfSession(target.map(), thread.id)?.agent) return void (await subscribe(thread.id).catch(() => undefined))
    await importThread(target, thread)
  }

  const onMessage = async (message: Line) => {
    if (closed) return
    if (message.id !== undefined && typeof message.method === "string") {
      if (tracked(String(message.params?.threadId ?? ""))) dispatch(translateRequest(codex, message.id, message.method, message.params ?? {}))
      return
    }
    const method = typeof message.method === "string" ? message.method : ""
    const params: Line = message.params ?? {}
    if (method === "thread/started" && typeof params.thread?.id === "string") return onThreadStarted(params.thread)
    const ref = typeof params.threadId === "string" ? params.threadId : undefined
    if (ref === undefined) return
    if (method === "thread/status/changed") {
      const known = threads.get(ref)
      if (known) threads.set(ref, { ...known, status: params.status })
      if (params.status?.type === "notLoaded") subscribed.delete(ref)
    }
    if (method === "thread/closed") return void subscribed.delete(ref)
    if (!tracked(ref)) {
      if (subscribed.has(ref)) await unsubscribe(ref)
      return
    }
    if (method === "thread/status/changed" && params.status?.type === "active") await subscribe(ref).catch((error) => log(`codex: follow ${ref}: ${String(error)}`))
    const result = translateNotification(codex, method, params, config.contextWindow, local)
    dispatch(result)
    if (result.title !== undefined) titled(ref, result.title)
    if (result.ended !== undefined) await unsubscribe(ref)
  }

  const requireLogin = async (r: Rpc) => {
    const status = await r.call("getAuthStatus", {})
    if (notLoggedIn(status)) throw new Error(`Codex is not logged in at ${config.home}: run codex login (with CODEX_HOME=${config.home} if that is not the default folder) and try again`)
  }

  const readThread = async (r: Rpc, ref: string): Promise<Line> => {
    const known = threads.get(ref)
    if (known) return known
    const read: Line = await r.call("thread/read", { threadId: ref })
    if (typeof read?.thread?.id !== "string") throw new Error(`session not found in Codex: ${ref}`)
    threads.set(ref, read.thread)
    return read.thread
  }

  const writable = async (r: Rpc, ref: string, action: string) => {
    const thread = await readThread(r, ref)
    if (thread.canAcceptDirectInput === false) throw new Error(`Codex session ${ref} does not accept ${action}; talk to the owning session`)
    const cwd = cwdOf(thread)
    if (cwd !== undefined && !existsSync(cwd)) throw new Error(`the session's folder no longer exists in the harness: ${cwd}`)
    try {
      await subscribe(ref, true)
    } catch (error) {
      if (writerElsewhere(String((error as Error).message ?? error)))
        throw new Error(`session ${ref} is open in another Codex process, outside the shared server; the map only writes to sessions on the shared Codex server or that are not open elsewhere`)
      throw error
    }
  }

  const markHuman = (ref: string) => {
    humans.add(ref)
    const harness = host ? nodeOfSession(host.map(), ref)?.agent?.harness : undefined
    if (harness && !harness.interaction?.human) emit([{ type: "agentHarnessChanged", agentRef: ref, harness: { ...harness, interaction: { ...harness.interaction, human: true } } }])
  }

  const groupList = async () => {
    await listThreads()
    return [...new Map([...mains().map((thread) => cwdOf(thread)!), ...roots].map((path) => [path, projectFacts(path)])).values()]
  }

  const sendTurn = async (ref: string, text: string, files: FileData[], selection?: ModelSelection) => {
    const r = await connection()
    await requireLogin(r)
    await queue(async () => {
      await writable(r, ref, "direct messages")
      const paths = files.filter((file) => !imageInput(file)).map((file) => saveFile(local.folders[0]!, file))
      await r.call("turn/start", {
        threadId: ref,
        input: turnInput(text, files, paths),
        clientUserMessageId: `${mapClient}${randomUUID()}`,
        ...(selection ? { model: selection.model, ...(selection.reasoning !== undefined ? { effort: selection.reasoning } : {}) } : {}),
      })
    })
    markHuman(ref)
  }

  const activeTurn = async (r: Rpc, ref: string) => {
    if (codex.turns[ref]) return codex.turns[ref]
    const page: Line = await r.call("thread/turns/list", { threadId: ref, limit: 1, itemsView: "notLoaded" })
    const turn = Array.isArray(page?.data) ? page.data[0] : undefined
    return turn?.status === "inProgress" && typeof turn.id === "string" ? turn.id : undefined
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start: async (request, model, groupKey, reasoning, folder) => {
      const asked = folder ?? groupKey
      if (asked === undefined || !existsSync(asked)) throw new Error(`the group's folder does not exist: ${asked ?? "(none)"}`)
      const r = await connection()
      await requireLogin(r)
      return queue(async () => {
        const started: Line = await r.call("thread/start", { cwd: asked, ...(model ? { model } : {}) })
        const thread: Line = started?.thread
        if (typeof thread?.id !== "string") throw new Error("Codex did not return the created session")
        ours.add(thread.id)
        humans.add(thread.id)
        threads.set(thread.id, thread)
        subscribed.add(thread.id)
        const cwd = cwdOf(thread) ?? asked
        emit([
          {
            type: "agentStarted",
            agentRef: thread.id,
            harness: { group: projectFacts(cwd), folder: cwd, lastActivity: now(), interaction: { human: true } },
            title: request,
            provider: codexName,
            model: typeof started.model === "string" ? started.model : (model ?? "default"),
            ...(reasoning !== undefined ? { reasoning } : {}),
          },
        ])
        await r.call("turn/start", { threadId: thread.id, input: turnInput(request, [], []), clientUserMessageId: `${mapClient}${randomUUID()}`, ...(reasoning !== undefined ? { effort: reasoning } : {}) })
        return thread.id
      })
    },
    send: (ref, text, selection?: ModelSelection) => sendTurn(ref, text, [], selection),
    attach: (ref, text, files, selection?: ModelSelection) => sendTurn(ref, text, files, selection),
    models: async () => {
      if (models && now() - models.at < modelsMs) return models.list
      const r = await connection()
      const entries: Line[] = []
      let cursor: string | null = null
      do {
        const page: Line = await r.call("model/list", { limit: 100, cursor })
        entries.push(...(Array.isArray(page?.data) ? page.data : []))
        cursor = typeof page?.nextCursor === "string" ? page.nextCursor : null
      } while (cursor !== null)
      models = { at: now(), list: codexModels(entries) }
      return models.list
    },
    reply: async (ref, requestId, _kind, answer) => {
      const request = codex.requests[requestId]
      if (!request || request.ref !== ref) throw new Error(`unknown or already closed request: ${requestId}`)
      const r = await connection()
      r.respond(request.raw, requestReply(request, answer))
      dispatch(closeRequest(codex, requestId))
    },
    interrupt: async (ref) => {
      const r = await connection()
      await queue(async () => {
        const thread = await readThread(r, ref)
        if (!threadLoaded(thread) && !subscribed.has(ref)) return
        await writable(r, ref, "interruptions")
        const turn = await activeTurn(r, ref)
        if (turn) await r.call("turn/interrupt", { threadId: ref, turnId: turn })
      })
    },
    rename: async (ref, title) => {
      const r = await connection()
      await queue(async () => {
        await r.call("thread/name/set", { threadId: ref, name: title })
        titled(ref, title)
      })
    },
    stop: async (ref) => {
      const r = await connection()
      const turn = await activeTurn(r, ref).catch(() => undefined)
      if (turn) await r.call("turn/interrupt", { threadId: ref, turnId: turn }).catch(() => undefined)
      ours.delete(ref)
      await unsubscribe(ref)
    },
    load: async (ref, limit) => {
      const r = await connection()
      const turns: Line[] = []
      let cursor: string | null = null
      do {
        const page: Line = await r.call("thread/turns/list", { threadId: ref, itemsView: "full", limit: 20, cursor })
        turns.push(...(Array.isArray(page?.data) ? page.data : []))
        cursor = typeof page?.nextCursor === "string" ? page.nextCursor : null
      } while (cursor !== null && historyOf(turns).length <= limit)
      const all = historyOf(turns, local)
      return { messages: [...all.slice(-limit), ...pendingMessages(codex, ref)], more: all.length > limit || cursor !== null }
    },
    groups: groupList,
    locate: localPlace,
    catalog: async (request) => {
      const list = await groupList()
      const map = host?.map()
      const items = [...threads.values()].flatMap((thread): CatalogItem[] => {
        const cwd = cwdOf(thread)
        if (cwd === undefined) return []
        const parent = threadParent(thread)
        const via = threadVia(thread)
        return [
          {
            ref: thread.id,
            title: threadTitle(thread) ?? thread.id,
            group: map ? projectGroup(map, cwd).group : projectFacts(cwd),
            ...(parent !== undefined ? { parent, createdBy: { kind: "session" as const, ref: parent } } : {}),
            state: statusState(thread.status),
            ...(threadTime(thread) !== undefined ? { lastActivity: threadTime(thread) } : {}),
            ...(human(thread) ? { interaction: { human: true } } : {}),
            ...(via !== undefined ? { via } : {}),
          },
        ]
      })
      return catalogPage(items, request, list)
    },
    adopt: (target, adoption) =>
      queue(async () => {
        await listThreads(true)
        const chosen =
          "session" in adoption
            ? (() => {
                const thread = threads.get(adoption.session)
                if (!thread || cwdOf(thread) === undefined) throw new Error(`session not found in Codex: ${adoption.session}`)
                return family(thread)
              })()
            : mains()
                .filter((thread) => cwdOf(thread) === adoption.group)
                .flatMap(family)
        if (!(adoption.under in target.map().nodes)) throw new Error(`the destination node "${adoption.under}" no longer exists`)
        if ("group" in adoption && chosen.length === 0) throw new Error(`group has no sessions in the harness: ${adoption.group}`)
        const first = chosen[0]!
        const ownerPlaced = threadParent(first) !== undefined && nodeOfSession(target.map(), threadParent(first)!) !== undefined
        if (!("session" in adoption && ownerPlaced)) {
          const { group, renames } = projectGroup(target.map(), cwdOf(first)!)
          const placed = groupPlacement(target.map(), group, adoption.under, "group" in adoption)
          const creates = placed.some((action) => action.type === "createNode")
          for (const action of [...placed, ...(creates ? renames : [])]) await target.act(action)
        }
        for (const thread of chosen) await importThread(target, thread, "session" in adoption && thread.id === adoption.session ? adoption.under : undefined, true)
      }),
    check: (target) =>
      queue(async () => {
        await listThreads(true)
        const fixed = unreported
        unreported = []
        const ordered = [...mains(), ...[...threads.values()].filter((thread) => threadParent(thread) !== undefined)]
        for (const thread of ordered) {
          const before = target.map()
          if (!followed(before, hintOf(thread, before))) continue
          await importThread(target, thread)
          fixed.push(...describeFixes(before, target.map()).filter((fix) => !fixed.includes(fix)))
        }
        syncStates()
        await followLoaded()
        const missing = Object.values(target.map().nodes).filter((node) => node.agent?.provider === codexName && !threads.has(node.agent.ref))
        const unowned = unownedSessions(
          target.map(),
          mains().map((thread) => ({ hint: hintOf(thread, target.map()), ...(threadCreated(thread) !== undefined ? { createdAt: threadCreated(thread) } : {}) })),
          codexName,
          now(),
        )
        return {
          fixed,
          issues: missing.map((node) => `the node "${node.title}" points to session ${node.agent!.ref}, which does not exist in Codex (or was archived); stop following it or move the link to another session`),
          ...(unowned.length > 0 ? { unowned } : {}),
        }
      }),
    observe: async (target, options) => {
      host = target
      resynced = options.resynced
      await connection()
      let counts = { groups: 0, sessions: 0, running: 0 }
      await queue(async () => {
        await listThreads(true)
        const imported: Line[] = []
        const ordered = [...mains(), ...[...threads.values()].filter((thread) => threadParent(thread) !== undefined)]
        for (const thread of ordered) {
          const before = target.map()
          const wanted = options.importDays === undefined ? followed(before, hintOf(thread, before)) : (threadTime(thread) ?? 0) >= now() - options.importDays * 86_400_000
          if (!wanted) continue
          await importThread(target, thread, undefined, options.importDays !== undefined)
          unreported.push(...describeFixes(before, target.map()).filter((fix) => !unreported.includes(fix)))
          imported.push(thread)
        }
        syncStates()
        await followLoaded()
        counts = {
          groups: new Set(imported.map((thread) => cwdOf(thread))).size,
          sessions: imported.length,
          running: imported.filter((thread) => statusState(thread.status) === "working").length,
        }
      })
      return { ...counts, calls: [`codex app-server daemon start (CODEX_HOME=${config.home})`, "thread/list", "project/list"] }
    },
    close: () => {
      closed = true
      void rpc?.then((r) => r.close()).catch(() => undefined)
    },
  }
}

import { spawn as spawnProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, statSync, watch, type FSWatcher } from "node:fs"
import { open, readdir, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { AgentState, MindMap, ModelSelection } from "../../core/index"
import type { FileData, HarnessMessage, ProviderEvent } from "./contract"
import { readLocal, saveFile, type LocalFiles } from "./local-files"
import {
  claudeModels,
  contextOf,
  endsIn,
  laterEnds,
  lastReply,
  grantArgs,
  grantSettings,
  grantsOf,
  historyOf,
  initialStream,
  initialTail,
  inlineFile,
  mentionsOf,
  openFor,
  parseLines,
  permissionReply,
  projectDir,
  registryOf,
  sessionPermissions,
  splitRef,
  stopEvents,
  subagentRef,
  summarize,
  tailOf,
  translateLines,
  translateStream,
  type Grants,
  type StreamRequest,
  bypass,
  claudeModes,
  type Line,
  type Running,
  type SessionSummary,
  type StreamState,
  type TaskEnd,
  type TailState,
  userContent,
} from "./claude-code-transcript"
import { projectFacts, projectGroup } from "./opencode-sessions"
import { catalogPage, cleanFolder, type CatalogItem, type Host, type ModelInfo, type Place, type Provider } from "./provider"
import { recognitionEvent, recognize, type Recognition } from "./references"
import { adoptChildren, describeFixes, followed, groupPlacement, nodeOfSession, placeSession, titleChanged, touched, unownedSessions, type SessionHint } from "./sessions"

export const localPlace = async (asked: string): Promise<Place> => {
  const folder = cleanFolder(asked)
  if (!folder.startsWith("/")) throw new Error(`write the absolute path of the folder (starts with /): ${asked}`)
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`the folder ${folder} does not exist (or is not a folder)`)
  return { folder, group: projectFacts(folder) }
}

export const claudeCodeName = "claude-code"

export type Proc = { write: (line: string) => void; end: () => void; kill: () => void; lines: AsyncIterable<string>; exited: Promise<number> }

export type Spawn = (args: string[], cwd: string) => Proc

export type ClaudeCodeConfig = {
  root: string
  contextWindow: number
  bin?: string
  attachments?: string
  spawn?: Spawn
  watch?: boolean
  alive?: (pid: number) => boolean
  log?: (message: string) => void
  now?: () => number
}

type Entry = { ref: string; parent?: string; path: string; size: number; mtimeMs: number; summary: SessionSummary; description?: string; finished?: boolean }

type Tail = { path: string; offset: number; rest: string; state: TailState; cwd?: string }

type Run = { proc: Proc; ref: string; stream: StreamState; busy: boolean; ending: boolean; ended: boolean; unread: string[]; model?: string; mode?: string; bypassable: boolean }


const headBytes = 65_536
const tailBytes = 262_144
const snapshotMs = 10_000
const modelsMs = 600_000
const secrets = ["OPENCODE_SERVER_PASSWORD", "MV_OPENCODE_PASSWORD", "CLAUDE_AGENT_SDK_VERSION"]
const streamArgs = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
const controlArgs = [...streamArgs, "--include-partial-messages", "--replay-user-messages", "--permission-prompt-tool", "stdio"]

const linesOf = async function* (stream: AsyncIterable<Uint8Array>, failure: () => Error | undefined) {
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      yield buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
    }
  }
  const failed = failure()
  if (failed) throw failed
  if (buffer.trim() !== "") yield buffer
}

export const childEnv = (): Record<string, string | undefined> => Object.fromEntries(Object.entries(process.env).filter(([key]) => !secrets.includes(key)))

export const spawnClaude =
  (bin: string): Spawn =>
  (args, cwd) => {
    const proc = spawnProcess(bin, args, { cwd, env: childEnv() as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"] })
    let failure: Error | undefined
    proc.stdin.on("error", () => undefined)
    const exited = new Promise<number>((resolve, reject) => {
      proc.once("error", (error) => {
        failure = error
        reject(error)
      })
      proc.once("close", (code) => resolve(code ?? 1))
    })
    exited.catch(() => undefined)
    return {
      write: (line) => void proc.stdin.write(`${line}\n`),
      end: () => void proc.stdin.end(),
      kill: () => void proc.kill(),
      lines: linesOf(proc.stdout, () => failure),
      exited,
    }
  }

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === "EPERM"
  }
}

const blocksOf = (content: unknown): Line[] => (Array.isArray(content) ? content.filter((block) => block !== null && typeof block === "object") : [])

const userLine = (uuid: string, text: string, files: FileData[] = [], paths: string[] = []) => JSON.stringify({ type: "user", uuid, message: { role: "user", content: userContent(text, files, paths) } })

const modelArgs = (model: string | undefined, reasoning: string | undefined) => [...(model ? ["--model", model] : []), ...(reasoning ? ["--effort", reasoning] : [])]

const modeArgs = (mode: string | undefined) => (mode ? ["--permission-mode", mode, ...(mode === bypass ? ["--allow-dangerously-skip-permissions"] : [])] : [])

const stopping = "the map's server is stopping; send it again once it is back"

const modeRequest = (id: string, mode: string) => JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "set_permission_mode", mode } })

export const createClaudeCodeProvider = (config: ClaudeCodeConfig): Provider => {
  const listeners = new Set<(event: ProviderEvent) => void>()
  const spawn = config.spawn ?? spawnClaude(config.bin ?? "claude")
  const alive = config.alive ?? isAlive
  const log = config.log ?? ((message: string) => console.error(message))
  const now = config.now ?? Date.now
  const projects = join(config.root, "projects")
  const sessionsDir = join(config.root, "sessions")
  const local: LocalFiles = { folders: [config.attachments ?? join(tmpdir(), "mind-bots-claude-code-attachments")], read: readLocal }
  const entries = new Map<string, Entry>()
  const tails = new Map<string, Tail>()
  const runs = new Map<string, Run>()
  const grants = new Map<string, Grants>()
  const modeAsks = new Map<string, string | undefined>()
  const interrupts = new Map<string, string[]>()
  const renaming = new Set<string>()
  const humans = new Set<string>()
  const mapTexts = new Map<string, string[]>()
  const recognitions = new Map<string, Recognition>()
  const scannedAt = new Map<string, number>()
  const taskEnds = new Map<string, Record<string, TaskEnd>>()
  const replies = new Map<string, number>()
  const starts = new Map<string, number>()
  const watchers: FSWatcher[] = []
  let registry = new Map<string, Running>()
  let chain: Promise<unknown> = Promise.resolve()
  let scans: Promise<unknown> = Promise.resolve()
  let host: Host | undefined
  let snapshotAt = 0
  let models: { at: number; list: ModelInfo[] } | undefined
  let unreported: string[] = []
  let closed = false

  const emit = (events: ProviderEvent[]) => {
    if (!closed) events.forEach((event) => listeners.forEach((listener) => listener(event)))
  }
  const queue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work)
    chain = run.catch((error) => log(`claude-code: ${String(error)}`))
    return run
  }

  const readText = async (path: string, start: number, end?: number) => {
    const handle = await open(path, "r")
    try {
      const size = (await handle.stat()).size
      const last = Math.min(end ?? size, size)
      const buffer = Buffer.alloc(Math.max(0, last - start))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
      return buffer.subarray(0, bytesRead).toString("utf8")
    } finally {
      await handle.close()
    }
  }

  const readJson = (path: string) => readFile(path, "utf8").then((text) => JSON.parse(text))

  const refresh = async (ref: string, path: string, parent?: string) => {
    const info = await stat(path).catch(() => undefined)
    if (!info) return undefined
    const known = entries.get(ref)
    const meta = parent === undefined ? undefined : await readJson(path.replace(/\.jsonl$/, ".meta.json")).catch(() => undefined)
    const details = meta ? { ...(typeof meta.description === "string" ? { description: meta.description } : {}), finished: meta.finished === true } : {}
    if (known && known.size === info.size && known.mtimeMs === info.mtimeMs) {
      const entry = { ...known, ...details }
      entries.set(ref, entry)
      return entry
    }
    const head = parseLines(await readText(path, 0, Math.min(info.size, headBytes)))
    const tail = info.size <= headBytes ? [] : tailOf(await readText(path, Math.max(headBytes, info.size - tailBytes)), false)
    const entry: Entry = { ref, ...(parent !== undefined ? { parent } : {}), path, size: info.size, mtimeMs: info.mtimeMs, summary: summarize(head, tail), ...details }
    entries.set(ref, entry)
    return entry
  }

  const scan = async (force = false) => {
    if (!force && now() - snapshotAt < snapshotMs) return
    const seen = new Set<string>()
    const dirs = await readdir(projects).catch(() => [] as string[])
    for (const dir of dirs) {
      const names = await readdir(join(projects, dir)).catch(() => [] as string[])
      for (const name of names) {
        if (name.endsWith(".jsonl")) {
          const ref = name.slice(0, -6)
          if (await refresh(ref, join(projects, dir, name))) seen.add(ref)
          continue
        }
        const agents = await readdir(join(projects, dir, name, "subagents")).catch(() => [] as string[])
        for (const file of agents) {
          const match = file.match(/^agent-(.+)\.jsonl$/)
          if (!match) continue
          const ref = subagentRef(name, match[1]!)
          if (await refresh(ref, join(projects, dir, name, "subagents", file), name)) seen.add(ref)
        }
      }
    }
    for (const ref of [...entries.keys()]) if (!seen.has(ref)) entries.delete(ref)
    snapshotAt = now()
  }

  const cwdOf = (entry: Entry): string | undefined => entry.summary.cwd ?? (entry.parent ? entries.get(entry.parent)?.summary.cwd : undefined)
  const viaOf = (entry: Entry): string | undefined => entry.summary.via ?? (entry.parent ? entries.get(entry.parent)?.summary.via : undefined)
  const fromOpenCode = (entry: Entry) => viaOf(entry) === "opencode"
  const childrenOf = (ref: string) => [...entries.values()].filter((entry) => entry.parent === ref)
  const mains = () => [...entries.values()].filter((entry) => entry.parent === undefined && cwdOf(entry) !== undefined)

  const titleOf = (entry: Entry): string | undefined => {
    if (entry.parent === undefined || entry.description === undefined) return entry.description ?? entry.summary.title
    const started = (other: Entry) => other.summary.created ?? other.mtimeMs
    const same = childrenOf(entry.parent)
      .filter((other) => other.description === entry.description)
      .sort((a, b) => started(a) - started(b) || (a.ref < b.ref ? -1 : 1))
    const place = same.findIndex((other) => other.ref === entry.ref)
    return place > 0 ? `${entry.description} (${place + 1})` : entry.description
  }

  const hintOf = (entry: Entry, map: MindMap): SessionHint => {
    const cwd = cwdOf(entry)
    const human = humans.has(entry.ref) || entry.summary.via === "cli"
    return {
      ref: entry.ref,
      ...(titleOf(entry) !== undefined ? { title: titleOf(entry) } : {}),
      ...(entry.summary.model !== undefined ? { model: entry.summary.model } : {}),
      ...(entry.summary.reasoning !== undefined ? { reasoning: entry.summary.reasoning } : {}),
      ...(entry.summary.mode !== undefined && !runs.has(entry.ref) ? { mode: entry.summary.mode } : {}),
      ...(entry.parent !== undefined ? { parentRef: entry.parent, parentFixed: true } : {}),
      ...(cwd !== undefined ? { group: projectGroup(map, cwd).group, folder: cwd } : {}),
      lastActivity: entry.summary.updated ?? entry.mtimeMs,
      ...(human ? { interaction: { human: true } } : {}),
    }
  }

  const followHint = (entry: Entry, map: MindMap): SessionHint => {
    const hint = hintOf(entry, map)
    if (!fromOpenCode(entry) || entry.parent !== undefined) return hint
    const { group: _, folder: __, ...rest } = hint
    return rest
  }

  const otherProcess = (ref: string) => {
    const running = registry.get(splitRef(ref).session)
    return running && !runs.has(splitRef(ref).session) && !renaming.has(splitRef(ref).session) ? running : undefined
  }

  const endOf = (entry: Entry): { state: AgentState; resumed: boolean } | undefined => {
    const { session, agent } = splitRef(entry.ref)
    if (entry.parent === undefined || agent === undefined) return undefined
    const found = [...taskEnds.entries()].flatMap(([ref, ends]) => (splitRef(ref).session === session && ends[agent] ? [ends[agent]!] : []))
    const end = found.reduce<Record<string, TaskEnd>>((ends, item) => laterEnds(ends, { [agent]: item }), {})[agent]
    if (!end) return undefined
    const replied = Math.max(entry.summary.replied ?? -Infinity, replies.get(entry.ref) ?? -Infinity)
    return { state: end.status === "failed" ? "failed" : "done", resumed: !Number.isNaN(end.at) && replied > end.at }
  }

  const orphaned = (entry: Entry) => {
    const started = entry.parent === undefined ? undefined : registry.get(entry.parent)?.startedAt
    return started !== undefined && entry.mtimeMs < started
  }

  const over = (entry: Entry) => {
    const end = endOf(entry)
    return end ? !end.resumed : entry.finished === true || orphaned(entry)
  }

  const isRunning = (entry: Entry): boolean => {
    if (entry.parent !== undefined) {
      const run = runs.get(entry.parent)
      if (run) return openFor(run.stream, entry.ref) || (!over(entry) && (run.busy || run.stream.background > 0))
      const parent = entries.get(entry.parent)
      return !over(entry) && parent !== undefined && isRunning(parent)
    }
    const run = runs.get(entry.ref)
    if (run) return run.busy
    return !renaming.has(entry.ref) && registry.get(entry.ref)?.status === "busy"
  }

  const stateOf = (entry: Entry): AgentState => {
    if (isRunning(entry)) return "working"
    if (entry.parent === undefined || !over(entry)) return "idle"
    return endOf(entry)?.state ?? "done"
  }

  const readEnds = async (ref: string, path: string, size: number) => {
    const bytes = await readFile(path).catch(() => Buffer.alloc(0))
    starts.set(ref, size > 0 ? bytes.subarray(0, size).lastIndexOf(10) + 1 : 0)
    const lines = parseLines(bytes.toString("utf8").split("\n").filter((line) => line.includes("task-notification")).join("\n"))
    taskEnds.set(ref, laterEnds(taskEnds.get(ref) ?? {}, endsIn(lines)))
    syncSubagents(splitRef(ref).session)
  }

  const follow = (entry: Entry, fromStart = false) => {
    if (tails.has(entry.ref)) return
    tails.set(entry.ref, { path: entry.path, offset: fromStart ? 0 : Math.min(starts.get(entry.ref) ?? entry.size, entry.size), rest: "", state: initialTail(entry.summary), ...(cwdOf(entry) !== undefined ? { cwd: cwdOf(entry) } : {}) })
  }

  const existing = (target: string) => {
    try {
      return statSync(target).isFile()
    } catch {
      return false
    }
  }

  const scanReferences = (ref: string) => {
    scans = scans
      .then(async () => {
        const target = host
        const tail = tails.get(ref)
        if (!target || !tail?.cwd || !nodeOfSession(target.map(), ref)?.agent) return
        const info = await stat(tail.path).catch(() => undefined)
        if (!info) return
        if (scannedAt.get(ref) !== info.mtimeMs) {
          recognitions.set(ref, recognize(mentionsOf(parseLines(await readText(tail.path, 0)), tail.cwd), existing))
          scannedAt.set(ref, info.mtimeMs)
        }
        const recognition = recognitions.get(ref)
        const event = recognition && recognitionEvent(target.map(), ref, recognition)
        if (event) emit([event])
      })
      .catch((error) => log(`claude-code: references of ${ref}: ${String(error)}`))
  }

  const importEntry = async (target: Host, entry: Entry, home?: string, explicit = false) => {
    const map = target.map()
    if (home !== undefined && !(home in map.nodes)) throw new Error(`the destination node "${home}" no longer exists`)
    if (!explicit && !followed(map, followHint(entry, map))) return false
    if (!taskEnds.has(entry.ref)) await readEnds(entry.ref, entry.path, entry.size)
    const cwd = cwdOf(entry)
    const known = nodeOfSession(map, entry.ref)?.agent !== undefined
    const grouping = cwd !== undefined ? projectGroup(map, cwd) : undefined
    const placement = placeSession(map, hintOf(entry, map), known ? undefined : isRunning(entry), claudeCodeName, home, explicit)
    const creates = grouping !== undefined && placement.actions.some((action) => action.type === "createNode" && action.folder === grouping.group.key)
    for (const action of [...placement.actions, ...(creates ? grouping!.renames : [])]) await target.act(action)
    emit(placement.events)
    if (!known && nodeOfSession(target.map(), entry.ref)?.agent) {
      follow(entry)
      if (entry.summary.tokens) emit([{ type: "agentContextChanged", agentRef: entry.ref, contextUsed: contextOf(entry.summary.tokens, config.contextWindow) }])
      scanReferences(entry.ref)
    }
    if (entry.parent !== undefined) setState(entry.ref, stateOf(entry))
    emit(adoptChildren(target.map(), entry.ref))
    return true
  }

  const family = (entry: Entry): Entry[] => [entry, ...childrenOf(entry.ref).flatMap(family)]

  const setState = (ref: string, state: AgentState) => {
    const target = host
    const agent = target ? nodeOfSession(target.map(), ref)?.agent : undefined
    if (!target || !agent) return
    const current = agent.state === "waiting_user" ? "working" : agent.state
    if (current === state) return
    emit([{ type: "agentStateChanged", agentRef: ref, state }, ...touched(target.map(), ref, now())])
    if (state === "idle") scanReferences(ref)
  }

  const readRegistry = async () => {
    const names = await readdir(sessionsDir).catch(() => [] as string[])
    const found: Line[] = []
    for (const name of names) if (name.endsWith(".json")) found.push(await readJson(join(sessionsDir, name)).catch(() => ({})))
    registry = registryOf(found, alive)
  }

  const syncStates = () => {
    const target = host
    if (!target) return
    for (const node of Object.values(target.map().nodes)) {
      const agent = node.agent
      if (agent?.provider !== claudeCodeName || runs.has(agent.ref)) continue
      const entry = entries.get(agent.ref)
      if (entry) setState(agent.ref, stateOf(entry))
    }
  }

  const consumeMapText = (ref: string, events: ProviderEvent[]) =>
    events.filter((event) => {
      if (event.type !== "userSaid") return true
      const pending = mapTexts.get(ref) ?? []
      const at = pending.indexOf(event.text)
      if (at < 0) return true
      mapTexts.set(ref, pending.filter((_, index) => index !== at))
      return false
    })

  const calm = (ref: string, events: ProviderEvent[]): ProviderEvent[] => {
    const owner = runs.get(splitRef(ref).session)
    const entry = entries.get(ref)
    const live = !(owner !== undefined && openFor(owner.stream, ref)) && (entry ? isRunning(entry) : runs.get(ref)?.busy === true)
    return live ? events : events.filter((event) => event.type !== "agentActivity" || event.kind === undefined)
  }

  const readTail = async (ref: string) => {
    const target = host
    const tail = tails.get(ref)
    if (!target || !tail) return
    if (!nodeOfSession(target.map(), ref)?.agent) {
      tails.delete(ref)
      return
    }
    const info = await stat(tail.path).catch(() => undefined)
    if (!info || info.size === tail.offset) return
    const offset = info.size < tail.offset ? 0 : tail.offset
    const text = (offset === 0 ? "" : tail.rest) + (await readText(tail.path, offset, info.size))
    const cut = text.lastIndexOf("\n")
    const lines = parseLines(cut < 0 ? "" : text.slice(0, cut))
    const result = translateLines(tail.state, ref, lines, config.contextWindow, local)
    const ended = endsIn(lines)
    const reply = lastReply(lines)
    if (offset === 0) replies.delete(ref)
    if (reply !== undefined) replies.set(ref, Math.max(reply, replies.get(ref) ?? -Infinity))
    tails.set(ref, { ...tail, offset: info.size, rest: cut < 0 ? text : text.slice(cut + 1), state: result.state })
    emit(consumeMapText(ref, calm(ref, runs.has(ref) ? result.events.filter((event) => event.type !== "agentModeChanged") : result.events)))
    if (result.title !== undefined) emit(titleChanged(target.map(), ref, result.title))
    if (offset === 0) taskEnds.set(ref, ended)
    else if (Object.keys(ended).length > 0) taskEnds.set(ref, laterEnds(taskEnds.get(ref) ?? {}, ended))
    if (offset === 0 || Object.keys(ended).length > 0 || reply !== undefined) syncSubagents(splitRef(ref).session)
    if (result.ended && !runs.has(ref)) scanReferences(ref)
  }

  const onFile = async (relative: string) => {
    const target = host
    if (!target || closed) return
    const parts = relative.split("/")
    const main = parts.length === 2 && parts[1]!.endsWith(".jsonl") ? parts[1]!.slice(0, -6) : undefined
    const agent = parts.length === 4 && parts[2] === "subagents" ? parts[3]!.match(/^agent-(.+?)\.(jsonl|meta\.json)$/) : null
    const ref = main ?? (agent ? subagentRef(parts[1]!, agent[1]!) : undefined)
    if (ref === undefined) return
    const path = main !== undefined ? join(projects, relative) : join(projects, parts[0]!, parts[1]!, "subagents", `agent-${agent![1]}.jsonl`)
    const known = entries.get(ref)
    if (known && cwdOf(known) !== undefined && !tails.has(ref) && !followed(target.map(), followHint(known, target.map()))) return
    const entry = await refresh(ref, path, main === undefined ? parts[1] : undefined)
    if (!entry) return
    if (tails.has(ref)) {
      if (tails.get(ref)!.path !== path) tails.set(ref, { ...tails.get(ref)!, path })
      await readTail(ref)
      if (entry.parent !== undefined) setState(ref, stateOf(entry))
      return
    }
    if (entry.parent !== undefined && !entries.has(entry.parent)) await refresh(entry.parent, join(projects, parts[0]!, `${entry.parent}.jsonl`))
    await importEntry(target, entry)
  }

  const onRegistry = async () => {
    if (!host || closed) return
    await readRegistry()
    syncStates()
  }

  const startWatching = () => {
    if (config.watch === false || watchers.length > 0) return
    try {
      watchers.push(watch(projects, { recursive: true }, (_, name) => name && void queue(() => onFile(String(name)))))
    } catch (error) {
      log(`claude-code: could not watch ${projects}: ${String(error)}`)
    }
    try {
      watchers.push(watch(sessionsDir, () => void queue(onRegistry)))
    } catch (error) {
      log(`claude-code: could not watch ${sessionsDir}: ${String(error)}`)
    }
  }

  const endInput = (run: Run) => {
    if (run.ended) return
    run.ended = true
    run.proc.end()
  }

  const syncSubagents = (ref: string) => {
    const target = host
    if (!target) return
    for (const child of childrenOf(ref)) if (nodeOfSession(target.map(), child.ref)?.agent) setState(child.ref, stateOf(child))
  }

  const quiet = (run: Run) => run.unread.length === 0 && run.stream.background === 0 && Object.keys(run.stream.requests).length === 0

  const finishTurn = (run: Run) => {
    if (run.busy || runs.get(run.ref) !== run) return
    if (!openFor(run.stream, run.ref)) setState(run.ref, "idle")
    syncSubagents(run.ref)
    if (quiet(run)) endInput(run)
  }

  const adoptSubagent = async (main: string, sub: string) => {
    const target = host
    const path = entries.get(main)?.path ?? tails.get(main)?.path
    const agent = splitRef(sub).agent
    if (!target || path === undefined || agent === undefined || nodeOfSession(target.map(), sub)?.agent) return
    const entry = await refresh(sub, join(dirname(path), main, "subagents", `agent-${agent}.jsonl`), main)
    if (entry) await importEntry(target, entry)
  }

  const routed = async (run: Run, events: ProviderEvent[]): Promise<ProviderEvent[]> => {
    const onMap = (agentRef: string) => host !== undefined && nodeOfSession(host.map(), agentRef)?.agent !== undefined
    const asked = [...new Set(events.flatMap((event) => (event.type === "agentAsked" && event.agentRef !== run.ref ? [event.agentRef] : [])))]
    for (const sub of asked) if (!onMap(sub)) await queue(() => adoptSubagent(run.ref, sub)).catch(() => undefined)
    const away = new Set(asked.filter((sub) => !onMap(sub)))
    if (away.size === 0) return events
    run.stream = { ...run.stream, requests: Object.fromEntries(Object.entries(run.stream.requests).map(([id, request]) => [id, away.has(request.agent) ? { ...request, agent: run.ref } : request])) }
    return events.map((event) => ("agentRef" in event && away.has(event.agentRef) ? { ...event, agentRef: run.ref } : event))
  }

  const settle = (run: Run, agent: string) => {
    if (openFor(run.stream, agent)) return
    const entry = entries.get(agent)
    const next: AgentState = agent !== run.ref ? (entry ? stateOf(entry) : "working") : run.busy ? "working" : "idle"
    emit([{ type: "agentStateChanged", agentRef: agent, state: next }])
    if (quiet(run) && !run.busy) endInput(run)
  }

  const revived = (events: ProviderEvent[]): ProviderEvent[] =>
    events.flatMap((event) => {
      const agent = event.type === "agentAsked" && host ? nodeOfSession(host.map(), event.agentRef)?.agent : undefined
      return agent && (agent.state === "done" || agent.state === "failed") ? [{ type: "agentStateChanged" as const, agentRef: event.agentRef, state: "working" as const }, event] : [event]
    })

  const closeAll = (run: Run, why: string) => {
    const open = Object.entries(run.stream.requests)
    run.stream = { ...run.stream, requests: {} }
    emit(open.flatMap(([requestId, request]): ProviderEvent[] => [{ type: "agentRequestClosed", agentRef: request.agent, requestId }, { type: "agentActivity", agentRef: request.agent, activity: why }]))
  }

  const launch = (ref: string, cwd: string, args: string[], model?: string, mode?: string): Run => {
    if (closed) throw new Error(stopping)
    mkdirSync(local.folders[0]!, { recursive: true })
    const proc = spawn([...controlArgs, "--add-dir", local.folders[0]!, ...args, ...modeArgs(mode), ...grantArgs(grants.get(ref))], cwd)
    const run: Run = { proc, ref, stream: initialStream(), busy: true, ending: false, ended: false, unread: [], bypassable: mode === bypass, ...(model !== undefined ? { model } : {}), ...(mode !== undefined ? { mode } : {}) }
    runs.set(ref, run)
    void (async () => {
      for await (const raw of proc.lines) {
        if (closed) break
        let message: Line
        try {
          message = JSON.parse(raw)
        } catch {
          continue
        }
        const cancelled = message.type === "control_cancel_request" && typeof message.request_id === "string" ? run.stream.requests[message.request_id] : undefined
        const translated = translateStream(run.stream, ref, message)
        run.stream = translated.state
        const replayed = message.type === "user" && message.isReplay === true && !blocksOf(message.message?.content).some((block) => block.type === "tool_result")
        if (replayed) {
          run.unread = run.unread.filter((id) => id !== message.uuid)
          run.ending = false
        }
        if (!run.busy && (replayed || message.type === "assistant" || message.type === "stream_event")) {
          run.busy = true
          setState(ref, "working")
          syncSubagents(ref)
        }
        if (cancelled) {
          emit(translated.events.filter((event) => event.type !== "agentStateChanged"))
          settle(run, cancelled.agent)
        } else {
          const events = message.type === "control_request" ? revived(await routed(run, translated.events)) : translated.events
          if (closed) break
          emit(events)
        }
        if (message.type === "system" && typeof message.permissionMode === "string" && message.permissionMode !== "") run.mode = message.permissionMode
        if (message.type === "control_response" && typeof message.response?.request_id === "string" && modeAsks.has(message.response.request_id)) {
          const previous = modeAsks.get(message.response.request_id)
          modeAsks.delete(message.response.request_id)
          if (message.response.subtype === "error") run.mode = previous
        }
        const asked = message.type === "control_response" && typeof message.response?.request_id === "string" ? interrupts.get(message.response.request_id) : undefined
        if (asked !== undefined) {
          interrupts.delete(message.response.request_id)
          const queued: unknown[] = Array.isArray(message.response.response?.still_queued) ? message.response.response.still_queued : asked
          run.unread = run.unread.filter((id) => !asked.includes(id) || queued.includes(id))
          if (run.ending && run.unread.length === 0) {
            run.busy = false
            run.ending = false
            void queue(() => readTail(ref))
              .catch(() => undefined)
              .then(() => finishTurn(run))
          }
        }
        if (message.type === "control_response" && message.response?.subtype === "error") log(`claude-code: ${ref} refused a control request: ${String(message.response.error ?? "error")}`)
        if (message.type === "result") {
          run.busy = run.unread.length > 0
          run.ending = run.busy
          if (message.is_error === true && message.terminal_reason !== "aborted_streaming")
            emit([{ type: "agentActivity", agentRef: ref, activity: `turn failed: ${String(message.result ?? message.terminal_reason ?? message.subtype ?? "error")}` }])
          void queue(() => readTail(ref))
            .catch(() => undefined)
            .then(() => finishTurn(run))
        }
        if (message.type === "system" && message.subtype === "background_tasks_changed") {
          syncSubagents(ref)
          if (quiet(run) && !run.busy) endInput(run)
        }
      }
    })()
      .catch((error) => log(`claude-code: process of ${ref}: ${String(error)}`))
      .finally(async () => {
        await proc.exited.catch(() => undefined)
        if (closed) return
        closeAll(run, "the Claude Code process ended before the answer; the request was closed")
        run.busy = false
        if (runs.get(ref) !== run) return
        runs.delete(ref)
        await queue(() => readTail(ref)).catch(() => undefined)
        if (runs.has(ref)) return
        setState(ref, "idle")
        syncSubagents(ref)
      })
    return run
  }

  const markHuman = (ref: string) => {
    humans.add(ref)
    const harness = host ? nodeOfSession(host.map(), ref)?.agent?.harness : undefined
    if (harness && !harness.interaction?.human) emit([{ type: "agentHarnessChanged", agentRef: ref, harness: { ...harness, interaction: { ...harness.interaction, human: true } } }])
  }

  const expect = (ref: string, text: string) => mapTexts.set(ref, [...(mapTexts.get(ref) ?? []).slice(-20), text])

  const sessionCwd = async (ref: string) => {
    const entry = entries.get(ref) ?? (await scan(true), entries.get(ref))
    const cwd = (entry && cwdOf(entry)) ?? tails.get(ref)?.cwd
    if (cwd === undefined) throw new Error(`session not found in Claude Code: ${ref}`)
    if (!existsSync(cwd)) throw new Error(`the session's folder no longer exists in the harness: ${cwd}`)
    return cwd
  }

  const refuseElsewhere = (ref: string, action: string, subagent: string) => {
    if (splitRef(ref).agent !== undefined) throw new Error(subagent)
    const other = otherProcess(ref)
    if (other) throw new Error(`session ${ref} is open in another Claude Code process (pid ${other.pid}${other.via ? `, ${other.via}` : ""}); the map only ${action} sessions it runs itself or that are not open elsewhere`)
  }

  const switchMode = (run: Run, mode: string) => {
    if (run.ended || run.mode === mode || (mode === bypass && !run.bypassable)) return
    const id = randomUUID()
    modeAsks.set(id, run.mode)
    run.proc.write(modeRequest(id, mode))
    run.mode = mode
  }

  const remember = (run: Run, request: StreamRequest) => {
    const next = grantsOf(sessionPermissions(request.suggestions), grants.get(run.ref))
    grants.set(run.ref, next)
    if (!run.ended) run.proc.write(JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "apply_flag_settings", settings: grantSettings(next) } }))
  }

  const respond = (run: Run, requestId: string, request: StreamRequest, response: Record<string, unknown>): boolean => {
    const { [requestId]: _, ...requests } = run.stream.requests
    run.stream = { ...run.stream, requests }
    try {
      run.proc.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } }))
    } catch (error) {
      emit([
        { type: "agentRequestClosed", agentRef: request.agent, requestId },
        { type: "agentActivity", agentRef: request.agent, activity: `the answer could not reach Claude Code (${String(error)}); the request was closed` },
      ])
      return false
    }
    emit([{ type: "agentRequestClosed", agentRef: request.agent, requestId }])
    return true
  }

  const sendTurn = async (ref: string, text: string, files: FileData[], selection?: ModelSelection, mode?: string) => {
    if (closed) throw new Error(stopping)
    refuseElsewhere(ref, "sends messages to", "a Claude Code subagent takes no messages from the map; talk to the session that started it")
    const id = randomUUID()
    const line = userLine(id, text, files, files.filter((file) => !inlineFile(file)).map((file) => saveFile(local.folders[0]!, file)))
    const current = runs.get(ref)
    if (current && !current.ended) {
      if (selection && selection.model !== current.model) {
        current.proc.write(JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "set_model", model: selection.model } }))
        current.model = selection.model
      }
      if (mode !== undefined) switchMode(current, mode)
      expect(ref, text)
      current.proc.write(line)
      current.unread = [...current.unread, id]
      if (!current.busy) {
        current.busy = true
        setState(ref, "working")
      }
    } else {
      const cwd = await sessionCwd(ref)
      if (closed) throw new Error(stopping)
      expect(ref, text)
      const run = launch(ref, cwd, ["--resume", ref, ...modelArgs(selection?.model, selection?.reasoning)], selection?.model, mode)
      run.proc.write(line)
      run.unread = [...run.unread, id]
      setState(ref, "working")
    }
    markHuman(ref)
  }

  const scanModels = async (): Promise<ModelInfo[]> => {
    if (models && now() - models.at < modelsMs) return models.list
    const proc = spawn(streamArgs, tmpdir())
    proc.write(JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } }))
    const timer = setTimeout(() => proc.kill(), 30_000)
    try {
      for await (const raw of proc.lines) {
        const message = (() => {
          try {
            return JSON.parse(raw)
          } catch {
            return undefined
          }
        })()
        if (message?.type === "control_response" && message.response?.request_id === "models") {
          const list = claudeModels(message.response.response)
          models = { at: now(), list }
          return list
        }
      }
      throw new Error("Claude Code did not return the model list")
    } finally {
      clearTimeout(timer)
      proc.kill()
    }
  }

  const groupList = async () => {
    await scan()
    return [...new Map(mains().map((entry) => [cwdOf(entry)!, projectFacts(cwdOf(entry)!)])).values()]
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start: async (request, model, groupKey, reasoning, folder, mode) => {
      if (closed) throw new Error(stopping)
      const group = folder ?? groupKey
      if (group === undefined || !existsSync(group)) throw new Error(`the group's folder does not exist: ${group ?? "(none)"}`)
      const ref = randomUUID()
      humans.add(ref)
      expect(ref, request)
      tails.set(ref, { path: join(projects, projectDir(group), `${ref}.jsonl`), offset: 0, rest: "", state: initialTail(model ? { model } : {}), cwd: group })
      emit([
        {
          type: "agentStarted",
          agentRef: ref,
          harness: { group: projectFacts(group), folder: group, lastActivity: now(), interaction: { human: true } },
          title: request,
          provider: claudeCodeName,
          model: model ?? "default",
          ...(reasoning !== undefined ? { reasoning } : {}),
        },
      ])
      const run = launch(ref, group, ["--session-id", ref, ...modelArgs(model, reasoning)], model, mode)
      const id = randomUUID()
      run.proc.write(userLine(id, request))
      run.unread = [id]
      return ref
    },
    send: (ref, text, selection?: ModelSelection, mode?: string) => sendTurn(ref, text, [], selection, mode),
    attach: (ref, text, files, selection?: ModelSelection, mode?: string) => sendTurn(ref, text, files, selection, mode),
    models: scanModels,
    modes: claudeModes,
    setMode: async (ref, mode) => {
      const run = runs.get(ref)
      if (run) switchMode(run, mode)
    },
    reply: async (ref, requestId, kind, answer) => {
      const run = runs.get(splitRef(ref).session)
      const request = run?.stream.requests[requestId]
      if (!run || !request || run.ended) {
        if (run && request) run.stream = { ...run.stream, requests: Object.fromEntries(Object.entries(run.stream.requests).filter(([id]) => id !== requestId)) }
        emit([
          { type: "agentRequestClosed", agentRef: ref, requestId },
          { type: "agentActivity", agentRef: ref, activity: "this request is no longer open in Claude Code (the process that asked has ended); nothing was sent" },
        ])
        return
      }
      if (answer === "always" && kind === "permission" && !request.suggestions) throw new Error(`Claude Code offers no way to always allow request ${requestId}; allow it once or deny it`)
      if (respond(run, requestId, request, permissionReply(request, kind, answer)) && answer === "always" && kind === "permission") remember(run, request)
      settle(run, request.agent)
    },
    interrupt: async (ref) => {
      const { session, agent } = splitRef(ref)
      const run = runs.get(session)
      const open = run && !run.ended ? Object.entries(run.stream.requests).filter(([, request]) => agent === undefined ? request.agent !== session : request.agent === ref) : []
      if (agent !== undefined && open.length === 0) throw new Error("a Claude Code subagent cannot be stopped on its own while it works; interrupt the session that started it")
      if (agent === undefined) refuseElsewhere(ref, "interrupts", "")
      for (const [requestId, request] of open) if (respond(run!, requestId, request, { behavior: "deny", message: "interrupted by the user on the map", interrupt: true })) settle(run!, request.agent)
      if (agent === undefined && run && !run.ended) {
        const id = randomUUID()
        interrupts.set(id, run.unread)
        run.proc.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "interrupt" } }))
      }
    },
    rename: async (ref, title) => {
      refuseElsewhere(ref, "renames", "a Claude Code subagent's title is its task and cannot be renamed")
      const id = randomUUID()
      const request = JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "rename_session", title, source: "host", parent_agent_id: null } })
      const current = runs.get(ref)
      if (current && !current.ended) return current.proc.write(request)
      const cwd = await sessionCwd(ref)
      renaming.add(ref)
      const proc = spawn([...streamArgs, "--resume", ref], cwd)
      const timer = setTimeout(() => proc.kill(), 30_000)
      proc.write(request)
      try {
        for await (const raw of proc.lines) {
          const message = (() => {
            try {
              return JSON.parse(raw)
            } catch {
              return undefined
            }
          })()
          if (message?.type !== "control_response" || message.response?.request_id !== id) continue
          if (message.response.subtype !== "success") throw new Error(`Claude Code did not rename session ${ref}: ${String(message.response.error ?? message.response.subtype)}`)
          return
        }
        throw new Error(`Claude Code did not answer the rename of session ${ref}`)
      } finally {
        proc.end()
        await proc.exited.catch(() => undefined)
        clearTimeout(timer)
        renaming.delete(ref)
        await queue(() => readTail(ref)).catch(() => undefined)
      }
    },
    stop: async (ref) => {
      runs.get(ref)?.proc.kill()
    },
    load: async (ref, limit) => {
      await scan()
      const entry = entries.get(ref) ?? (await scan(true), entries.get(ref))
      if (!entry && (tails.has(ref) || runs.has(ref))) return undefined
      if (!entry) throw new Error(`session not found in Claude Code: ${ref}`)
      const all = historyOf(parseLines(await readText(entry.path, 0)), local)
      const requests = Object.entries(runs.get(splitRef(ref).session)?.stream.requests ?? {}).filter(([, request]) => request.agent === ref)
      const asked: HarnessMessage[] = requests.map(([id, request]) => ({
        from: "agent",
        text: request.text,
        ...(request.note ? { note: request.note } : {}),
        request: { id, kind: request.tool === "AskUserQuestion" ? "question" : "permission", ...(request.suggestions ? { always: true as const } : {}) },
      }))
      return { messages: [...all.slice(-limit), ...asked], more: all.length > limit }
    },
    groups: groupList,
    locate: localPlace,
    catalog: async (request) => {
      await scan()
      await readRegistry()
      const map = host?.map()
      const items = [...entries.values()].flatMap((entry): CatalogItem[] => {
        const cwd = cwdOf(entry)
        if (cwd === undefined) return []
        const via = viaOf(entry)
        const human = humans.has(entry.ref) || via === "cli"
        return [
          {
            ref: entry.ref,
            title: titleOf(entry) ?? entry.ref,
            group: map ? projectGroup(map, cwd).group : projectFacts(cwd),
            ...(entry.parent !== undefined ? { parent: entry.parent } : {}),
            state: stateOf(entry),
            lastActivity: entry.summary.updated ?? entry.mtimeMs,
            ...(human ? { interaction: { human: true } } : {}),
            ...(via !== undefined ? { via } : {}),
            ...(fromOpenCode(entry) ? { hidden: true } : {}),
          },
        ]
      })
      return catalogPage(items, request, await groupList())
    },
    adopt: (target, adoption) =>
      queue(async () => {
        await scan(true)
        await readRegistry()
        const chosen =
          "session" in adoption
            ? (() => {
                const entry = entries.get(adoption.session)
                if (!entry || cwdOf(entry) === undefined) throw new Error(`session not found in Claude Code: ${adoption.session}`)
                return family(entry)
              })()
            : mains()
                .filter((entry) => cwdOf(entry) === adoption.group && !fromOpenCode(entry))
                .flatMap(family)
        if (!(adoption.under in target.map().nodes)) throw new Error(`the destination node "${adoption.under}" no longer exists`)
        if ("group" in adoption && chosen.length === 0) throw new Error(`group has no sessions in the harness: ${adoption.group}`)
        const first = chosen[0]!
        const ownerPlaced = first.parent !== undefined && nodeOfSession(target.map(), first.parent) !== undefined
        if (!("session" in adoption && ownerPlaced)) {
          const { group, renames } = projectGroup(target.map(), cwdOf(first)!)
          const placed = groupPlacement(target.map(), group, adoption.under, "group" in adoption)
          const creates = placed.some((action) => action.type === "createNode")
          for (const action of [...placed, ...(creates ? renames : [])]) await target.act(action)
        }
        for (const entry of chosen) await importEntry(target, entry, "session" in adoption && entry.ref === adoption.session ? adoption.under : undefined, true)
      }),
    check: (target) =>
      queue(async () => {
        await scan(true)
        await readRegistry()
        const fixed = unreported
        unreported = []
        const ordered = [...mains(), ...[...entries.values()].filter((entry) => entry.parent !== undefined)]
        for (const entry of ordered) {
          const before = target.map()
          if (!followed(before, followHint(entry, before))) continue
          await importEntry(target, entry)
          fixed.push(...describeFixes(before, target.map()).filter((fix) => !fixed.includes(fix)))
        }
        syncStates()
        for (const node of Object.values(target.map().nodes)) if (node.agent?.provider === claudeCodeName && entries.has(node.agent.ref)) scanReferences(node.agent.ref)
        await scans
        const missing = Object.values(target.map().nodes).filter((node) => node.agent?.provider === claudeCodeName && !entries.has(node.agent.ref) && !runs.has(node.agent.ref))
        const unowned = unownedSessions(
          target.map(),
          mains()
            .filter((entry) => !fromOpenCode(entry))
            .map((entry) => ({ hint: hintOf(entry, target.map()), ...(entry.summary.created !== undefined ? { createdAt: entry.summary.created } : {}) })),
          claudeCodeName,
          now(),
        )
        return {
          fixed,
          issues: missing.map((node) => `the node "${node.title}" points to session ${node.agent!.ref}, which does not exist in Claude Code; stop following it or move the link to another session`),
          ...(unowned.length > 0 ? { unowned } : {}),
        }
      }),
    observe: async (target, options) => {
      host = target
      startWatching()
      let counts = { groups: 0, sessions: 0, running: 0 }
      await queue(async () => {
        await scan(true)
        await readRegistry()
        const imported: Entry[] = []
        const ordered = [...mains(), ...[...entries.values()].filter((entry) => entry.parent !== undefined)]
        for (const entry of ordered) {
          const before = target.map()
          const wanted = options.importDays === undefined ? followed(before, followHint(entry, before)) : !fromOpenCode(entry) && (entry.summary.updated ?? entry.mtimeMs) >= now() - options.importDays * 86_400_000
          if (!wanted) continue
          await importEntry(target, entry, undefined, options.importDays !== undefined)
          follow(entry)
          unreported.push(...describeFixes(before, target.map()).filter((fix) => !unreported.includes(fix)))
          imported.push(entry)
        }
        syncStates()
        for (const node of Object.values(target.map().nodes))
          if (node.agent?.provider === claudeCodeName && !entries.has(node.agent.ref) && (node.agent.state === "working" || node.agent.state === "waiting_user"))
            emit([{ type: "agentStateChanged", agentRef: node.agent.ref, state: "idle" }])
        counts = {
          groups: new Set(imported.map((entry) => cwdOf(entry))).size,
          sessions: imported.length,
          running: imported.filter(isRunning).length,
        }
      })
      return { ...counts, calls: [`read ${projects}`, `read ${sessionsDir}`] }
    },
    close: () => {
      watchers.forEach((watcher) => watcher.close())
      const onMap = (ref: string) => (host ? nodeOfSession(host.map(), ref)?.agent : undefined)
      runs.forEach((run) => {
        const active = childrenOf(run.ref).flatMap((child) => (onMap(child.ref)?.state === "working" || onMap(child.ref)?.state === "waiting_user" ? [child.ref] : []))
        emit(stopEvents(run.ref, run.stream.requests, run.busy || run.stream.background > 0, active, (ref) => onMap(ref) !== undefined))
        run.stream = { ...run.stream, requests: {} }
      })
      closed = true
      runs.forEach((run) => run.proc.kill())
    },
  }
}

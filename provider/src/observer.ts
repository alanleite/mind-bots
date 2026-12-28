import { folderOf } from "../../core/index"
import type { MindMap, ModelSelection } from "../../core/index"
import type { AgentEvent, HarnessMessage, ProviderEvent } from "./contract"
import { promptFiles, toolImages, userMessage } from "./opencode-files"
import { catalogPage, cleanFolder, type Host, type Provider } from "./provider"
import { commandPrefix, mcpList, skillList, skillPrompt, isRecent, locationGone, mentionsIn, missingLocation, parentsFirst, possibleCreators, projectFacts, projectGroup, sessionHint, sessionMentions, slimMessage, otherMentions, soleCreator, type SessionInfo } from "./opencode-sessions"
import { absolutePath, fileCandidates, recognitionEvent, recognize, type Recognition } from "./references"
import { adoptChildren, describeFixes, followed, unownedSessions, type SessionGroup, groupPlacement, titleChanged, nodeOfSession, placeSession, touched } from "./sessions"
import { parseSse } from "./sse"
import { entryRef, modelList, type HarnessModelEntry, clearInbox, failure, forgetInbox, forgetStreams, formAnswer, fromMap, initialState, isMapInbox, permissionDecision, loseStreams, mapOrigin, modelInUse, modelRef, register, storedTool, translate, unseenDelivery, type RawEvent } from "./translate"

export type ObserverConfig = {
  baseUrl: string
  password?: string
  contextWindow: number
  sleep?: (ms: number) => Promise<void>
  log?: (message: string) => void
  fetch?: typeof fetch
}

const pageSize = 200
const snapshotMs = 10_000
const scanPageSize = 50
const scanPages = 20
const listedDirectories = 40
const scanTimeoutMs = 30_000
const fallbackTimeoutMs = 5_000
const turnEdges = new Set([
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.interrupted",
  "session.execution.failed",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
])
const turnEnds = new Set(["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed"])
const firstRetryMs = 1000
const lastRetryMs = 30_000

export const createObserver = (config: ObserverConfig): Provider => {
  const listeners = new Set<(event: ProviderEvent) => void>()
  const calls: string[] = []
  const controller = new AbortController()
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const log = config.log ?? ((message: string) => console.error(message))
  const request = config.fetch ?? fetch
  let tstate = initialState(config.contextWindow)
  let windows: Record<string, number> = {}
  let projects: Record<string, string> = {}
  const missing = new Set<string>()
  let chain: Promise<void> = Promise.resolve()
  const starting = new Set<Promise<unknown>>()
  const abandoned = new Set<string>()
  let control = false
  let importDays: number | undefined
  const ignored = new Map<string, string>()
  const directories = new Map<string, string>()
  const scanned = new Map<string, number>()
  const recognitions = new Map<string, Recognition>()
  let scans: Promise<void> = Promise.resolve()
  let followedHost: Host | undefined
  let onResync: (() => void) | undefined
  const spawns = new Map<string, { by: string; at: number; until: number }[]>()
  const createdAt = new Map<string, number>()
  const children = new Set<string>()
  const toolStarts = new Map<string, { session: string; at: number }>()
  const humans = new Set<string>()
  const spawnerOf = (session: SessionInfo) => (session.parentID === undefined ? soleCreator(session.time.created, spawns.get(session.id) ?? []) : undefined)
  let unreported: string[] = []

  const parentOf = (target: string) => target.slice(0, target.lastIndexOf("/")) || "/"

  const existingFiles = async (targets: string[], signal: AbortSignal) => {
    const found = new Set<string>()
    const checked = new Set<string>()
    const parents = [...new Set(targets.map(parentOf))]
    for (const parent of parents.slice(0, listedDirectories)) {
      const listing: { location?: { directory?: string }; data?: { path: string; type: string }[] } | "absent" | undefined = await read(`/api/fs/list?path=${encodeURIComponent(parent)}`, signal).catch((error) =>
        String(error).includes(": 404") ? "absent" : undefined,
      )
      if (listing === "absent") checked.add(parent)
      const base = listing === "absent" ? undefined : listing?.location?.directory
      if (base === undefined) continue
      checked.add(parent)
      for (const entry of (listing as { data?: { path: string; type: string }[] }).data ?? []) if (entry.type === "file") found.add(absolutePath(entry.path, base)!)
    }
    return { complete: parents.every((parent) => checked.has(parent)), exists: (target: string) => (found.has(target) ? true : checked.has(parentOf(target)) ? false : undefined) }
  }

  const scanSession = async (host: Host, sessionId: string, signal: AbortSignal) => {
    if (!nodeOfSession(host.map(), sessionId)) return
    const newestFirst: Record<string, any>[] = []
    for (let cursor: string | null = null, page = 0; page < scanPages; page++) {
      const query: string = cursor === null ? "order=desc" : `cursor=${encodeURIComponent(cursor)}`
      const result: { data: Record<string, any>[]; cursor?: { next?: string | null } } = await read(`/api/session/${sessionId}/message?limit=${scanPageSize}&${query}`, signal)
      newestFirst.push(...result.data.map(slimMessage))
      cursor = result.cursor?.next ?? null
      if (result.data.length < scanPageSize || cursor === null) break
    }
    const mentions = sessionMentions([...newestFirst].reverse(), directories.get(sessionId) ?? "/")
    const existing = await existingFiles(fileCandidates(mentions), signal)
    const recognition = recognize(mentions, existing.exists)
    recognitions.set(sessionId, recognition)
    if (!existing.complete) scanned.delete(sessionId)
    reapply(host, sessionId)
    const mentioned = new Set<string>()
    for (const message of newestFirst)
      for (const part of message.content ?? [])
        for (const ref of otherMentions(part.mentions ?? [], sessionId))
          if (typeof part.at === "number") {
            recordSpawn(ref, { by: sessionId, at: part.at, until: part.until ?? part.at })
            mentioned.add(ref)
          }
    const absent = [...mentioned].filter((ref) => !nodeOfSession(host.map(), ref))
    if (absent.length > 0)
      scans = scans.then(() => {
        chain = chain.then(() => adoptCreated(host, absent)).catch((error) => log(`adding the sessions created by ${sessionId} failed: ${String(error)}`))
      })
    for (const ref of mentioned) await reconcileAuthor(host, ref, signal)
  }

  const reconcileAuthor = async (host: Host, ref: string, signal: AbortSignal = controller.signal) => {
    const candidate = nodeOfSession(host.map(), ref)
    if (!candidate?.agent || candidate.agent.harness?.parent) return
    if (!createdAt.has(ref)) {
      const session: SessionInfo | undefined = (await read(`/api/session/${ref}`, signal).catch(() => ({ data: undefined }))).data
      if (session?.time.created !== undefined) createdAt.set(ref, session.time.created)
    }
    const creators = possibleCreators(createdAt.get(ref), spawns.get(ref) ?? [])
    const node = nodeOfSession(host.map(), ref)
    if (!node?.agent || node.agent.harness?.parent) return
    const current = node.agent.harness?.createdBy
    if (creators.length === 1 && (current?.kind !== "session" || current.ref !== creators[0]))
      emit([{ type: "agentHarnessChanged", agentRef: ref, harness: { ...node.agent.harness, createdBy: { kind: "session", ref: creators[0]! } } }])
    if (creators.length > 1 && current?.kind === "session") {
      const { createdBy: _, ...rest } = node.agent.harness!
      emit([{ type: "agentHarnessChanged", agentRef: ref, harness: rest }])
    }
  }

  const recordSpawn = (ref: string, mention: { by: string; at: number; until: number }) => {
    const known = spawns.get(ref) ?? []
    if (!known.some((other) => other.by === mention.by && other.at === mention.at && other.until === mention.until)) spawns.set(ref, [...known, mention])
  }

  const adoptCreated = async (host: Host, refs: string[]) => {
    let active: Set<string> | undefined
    const isRunning = async (ref: string) => (active ??= new Set(Object.keys((await read("/api/session/active")).data))).has(ref)
    for (const ref of refs) {
      if (nodeOfSession(host.map(), ref)?.agent || missing.has(ref) || children.has(ref)) continue
      const created = createdAt.get(ref)
      if (created !== undefined && soleCreator(created, spawns.get(ref) ?? []) === undefined) continue
      const session: SessionInfo | undefined = (
        await read(`/api/session/${ref}`).catch((error) => {
          if (String(error).includes(": 404")) missing.add(ref)
          return { data: undefined }
        })
      ).data
      if (!session) continue
      if (session.parentID !== undefined) {
        children.add(ref)
        continue
      }
      if (!(session.projectID in projects)) await loadProjects()
      if (!followed(host.map(), hintOf(session))) continue
      ignored.delete(ref)
      await adoptFamily(host, session, isRunning)
    }
  }

  const adoptFamily = async (host: Host, session: SessionInfo, isRunning: (ref: string) => Promise<boolean>) => {
    const running = await isRunning(session.id)
    ignored.delete(session.id)
    await importSession(host, session, running)
    if (!nodeOfSession(host.map(), session.id)?.agent) return
    if (control && running) await importPending(host, session.id)
    const kids: SessionInfo[] = (await read(`/api/session?parentID=${encodeURIComponent(session.id)}&limit=${pageSize}`).catch(() => ({ data: [] }))).data
    for (const kid of kids) if (kid.parentID === session.id && !nodeOfSession(host.map(), kid.id)?.agent) await adoptFamily(host, kid, isRunning)
  }

  const reapply = (host: Host, sessionId: string) => {
    const recognition = recognitions.get(sessionId)
    const event = recognition && recognitionEvent(host.map(), sessionId, recognition)
    if (event) emit([event])
  }

  const queueScan = (host: Host, sessionId: string, updated?: number) => {
    if (updated !== undefined && scanned.get(sessionId) === updated) {
      scans = scans.then(() => reapply(host, sessionId))
      return
    }
    if (updated === undefined) scanned.delete(sessionId)
    else scanned.set(sessionId, updated)
    scans = scans
      .then(() => sleep(0))
      .then(() => scanSession(host, sessionId, AbortSignal.any([controller.signal, AbortSignal.timeout(scanTimeoutMs)])))
      .catch((error) => {
        scanned.delete(sessionId)
        log(`reference scan of ${sessionId} failed: ${String(error)}`)
      })
  }

  const rescan = (host: Host, sessions: SessionInfo[]) =>
    sessions.forEach((session) => nodeOfSession(host.map(), session.id)?.agent && queueScan(host, session.id, session.time.updated))

  const followSignature = (map: MindMap) =>
    Object.values(map.nodes)
      .flatMap((node) => [...(node.agent ? [node.agent.ref] : []), ...(node.followed ? [`${node.id}:${folderOf(node)}`] : [])])
      .sort()
      .join("|")
  const isIgnored = (ref: string, map: MindMap) => ignored.get(ref) === followSignature(map)
  let snapshot: { at: number; sessions: SessionInfo[]; running: Set<string> } = { at: 0, sessions: [], running: new Set() }

  const headers: Record<string, string> = {}
  if (config.password) headers.authorization = `Basic ${btoa(`opencode:${config.password}`)}`

  const read = async (path: string, signal: AbortSignal = controller.signal, whenLocationGone?: unknown): Promise<any> => {
    calls.push(`GET ${path.split("?")[0]!.replace(/ses_[A-Za-z0-9]+/, "ses_*")}`)
    const response = await request(config.baseUrl + path, { method: "GET", headers, signal })
    if (response.ok) return response.json()
    if (whenLocationGone !== undefined && missingLocation(response.status, await response.text()) !== undefined) return whenLocationGone
    throw new Error(`GET ${path}: ${response.status}`)
  }

  const write = async (method: string, path: string, body?: unknown): Promise<any> => {
    const response = await request(config.baseUrl + path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) {
      const body = await response.text()
      const gone = missingLocation(response.status, body)
      throw new Error(gone !== undefined ? locationGone(gone) : `${method} ${path}: ${response.status} ${body}`)
    }
    const text = await response.text()
    return text === "" ? undefined : JSON.parse(text)
  }

  const emit = (events: ProviderEvent[]) => events.forEach((event) => listeners.forEach((listener) => listener(event)))

  const loadProjects = async () => {
    const list: { id: string; canonical: string }[] = await read("/api/project")
    projects = Object.fromEntries(list.map((project) => [project.id, project.canonical]))
  }

  const canonicalOf = (session: SessionInfo) => projects[session.projectID] ?? session.location.directory

  const hintFor = (session: SessionInfo, group: SessionGroup) => {
    if (session.time.created !== undefined) createdAt.set(session.id, session.time.created)
    if (session.parentID !== undefined) children.add(session.id)
    const hint = sessionHint(session, group, spawnerOf(session))
    return humans.has(session.id) ? { ...hint, interaction: { ...hint.interaction, human: true } } : hint
  }
  const hintOf = (session: SessionInfo) => hintFor(session, projectFacts(canonicalOf(session)))

  const importSession = async (host: Host, session: SessionInfo, running: boolean | undefined, home?: string, explicit = false) => {
    if (starting.size > 0) {
      await Promise.allSettled([...starting])
      await sleep(0)
    }
    if (abandoned.has(session.id)) return
    if (!(session.projectID in projects)) await loadProjects()
    if (home !== undefined && !(home in host.map().nodes)) throw new Error(`the destination node "${home}" no longer exists`)
    if (!explicit && importDays === undefined && !followed(host.map(), hintOf(session))) return
    const { group, renames } = projectGroup(host.map(), canonicalOf(session))
    const placement = placeSession(host.map(), hintFor(session, group), running, "opencode", home, explicit)
    const createsGroup = placement.actions.some((action) => action.type === "createNode" && action.folder === group.key)
    for (const action of [...placement.actions, ...(createsGroup ? renames : [])]) await host.act(action)
    const model = session.model ? `${session.model.providerID}/${session.model.id}` : ""
    tstate = register(tstate, session.id, placement.parentRef, windows[model] ?? config.contextWindow)
    directories.set(session.id, session.location.directory)
    emit(placement.events)
    if (placement.events.some((event) => event.type === "agentStarted")) queueScan(host, session.id, session.time.updated)
    emit(adoptChildren(host.map(), session.id))
    if (control && running === false && nodeOfSession(host.map(), session.id)?.agent?.state === "failed")
      emit([{ type: "agentStateChanged", agentRef: session.id, state: "idle" }])
  }

  const reconcileSession = async (host: Host, session: SessionInfo, running: boolean | undefined, fixes: string[]) => {
    const before = host.map()
    await importSession(host, session, running)
    fixes.push(...describeFixes(before, host.map()).filter((fix) => !fixes.includes(fix)))
  }

  const ensure = async (host: Host, sessionId: string) => {
    if (starting.size > 0) await Promise.allSettled([...starting])
    if (sessionId in tstate.agents || missing.has(sessionId) || isIgnored(sessionId, host.map())) return
    try {
      const session: SessionInfo = (await read(`/api/session/${sessionId}`)).data
      if (!(session.projectID in projects)) await loadProjects()
      const onMap = nodeOfSession(host.map(), sessionId)?.agent !== undefined
      if (followed(host.map(), hintOf(session))) await importSession(host, session, onMap ? undefined : (await read("/api/session/active")).data[sessionId] !== undefined)
      else ignored.set(sessionId, followSignature(host.map()))
    } catch (error) {
      if (String(error).includes("404")) missing.add(sessionId)
    }
  }

  const followTools = async (host: Host, raw: RawEvent, sessionId: string) => {
    const id = raw.data?.id
    const at = typeof raw.created === "number" ? raw.created : Date.now()
    if (raw.type === "session.tool.input.started" && typeof id === "string" && !toolStarts.has(id)) toolStarts.set(id, { session: sessionId, at })
    if (turnEnds.has(raw.type)) for (const [call, start] of toolStarts) if (start.session === sessionId) toolStarts.delete(call)
    if (raw.type !== "session.tool.success") return
    const start = typeof id === "string" ? toolStarts.get(id) : undefined
    if (typeof id === "string") toolStarts.delete(id)
    if (start?.session !== sessionId) return
    const refs = otherMentions(mentionsIn({ type: "tool", state: { content: raw.data?.content ?? null, metadata: raw.data?.metadata ?? null } }), sessionId)
    refs.forEach((ref) => recordSpawn(ref, { by: sessionId, at: start.at, until: at }))
    await adoptCreated(host, refs)
    for (const ref of refs) await reconcileAuthor(host, ref)
  }

  const handle = async (host: Host, raw: RawEvent) => {
    if (controller.signal.aborted) return
    const sessionId = raw.data?.sessionID
    if (typeof sessionId === "string") await ensure(host, sessionId)
    if (raw.type === "session.created") return
    if (raw.type === "session.moved") {
      const session: SessionInfo = (await read(`/api/session/${sessionId}`)).data
      if (!(session.projectID in projects)) await loadProjects()
      const node = nodeOfSession(host.map(), sessionId)
      if (node?.agent || followed(host.map(), hintOf(session)))
        await importSession(host, session, node?.agent?.state === "working" || node?.agent?.state === "waiting_user")
      return
    }
    if (raw.type === "session.renamed") {
      if (typeof raw.data?.title === "string" && raw.data.title !== "") emit(titleChanged(host.map(), sessionId, raw.data.title))
      return
    }
    const ref = typeof sessionId === "string" ? sessionId : raw.data?.form?.sessionID
    if (typeof ref === "string" && ref in tstate.agents && !nodeOfSession(host.map(), ref)) {
      const { [ref]: _, ...agents } = tstate.agents
      tstate = forgetStreams(forgetInbox({ ...tstate, agents }, ref), ref)
      ignored.set(ref, followSignature(host.map()))
      return
    }
    const tracked = typeof ref === "string" && ref in tstate.agents
    if (tracked && typeof sessionId === "string" && turnEnds.has(raw.type)) queueScan(host, sessionId)
    if (control && raw.type === "session.execution.failed" && tracked && ref === sessionId) {
      tstate = forgetStreams(tstate, sessionId)
      emit([
        { type: "agentStateChanged", agentRef: sessionId, state: "idle" },
        { type: "agentActivity", agentRef: sessionId, activity: `turn failed: ${failure(raw.data?.error ?? {})}` },
      ])
    } else {
      const unseen = tracked && unseenDelivery(tstate, raw)
      const translation = translate(tstate, raw)
      tstate = translation.events.reduce(
        (current, event) => (event.type === "agentModelChanged" ? { ...current, windows: { ...current.windows, [event.agentRef]: windows[event.model] ?? config.contextWindow } } : current),
        translation.state,
      )
      emit(unseen ? await deliveredFromHarness(sessionId, raw.data!.inboxID) : translation.events)
    }
    if (tracked && typeof sessionId === "string") await followTools(host, raw, sessionId)
    if (tracked && turnEdges.has(raw.type)) emit(touched(host.map(), ref, typeof raw.created === "number" ? raw.created : Date.now()))
  }

  const pendingEvents = async (sessionId: string): Promise<ProviderEvent[]> => {
    const permissions: Record<string, any>[] = (await read(`/api/session/${sessionId}/permission`, controller.signal, { data: [] })).data
    const forms: Record<string, any>[] = (await read(`/api/session/${sessionId}/form`, controller.signal, { data: [] })).data
    return [
      ...permissions.map((data): RawEvent => ({ type: "permission.asked", data })),
      ...forms.map((form): RawEvent => ({ type: "form.created", data: { form } })),
    ].flatMap((raw) => {
      const translation = translate(tstate, raw)
      tstate = translation.state
      return translation.events
    })
  }

  const importPending = async (host: Host, sessionId: string) => {
    const known = new Set(nodeOfSession(host.map(), sessionId)?.agent?.pending?.map((request) => request.id))
    const events = await pendingEvents(sessionId)
    const open = new Set(events.flatMap((event) => (event.type === "agentAsked" ? [event.requestId] : [])))
    emit([
      ...[...known].filter((id) => !open.has(id)).map((requestId): AgentEvent => ({ type: "agentRequestClosed", agentRef: sessionId, requestId })),
      ...events.filter((event) => event.type !== "agentAsked" || !known.has(event.requestId)),
    ])
  }

  const openStream = async () => {
    const response = await request(`${config.baseUrl}/api/event`, { method: "GET", headers, signal: controller.signal })
    if (!response.ok || !response.body) throw new Error(`GET /api/event: ${response.status}`)
    calls.push("GET /api/event")
    return response.body.getReader()
  }

  const consume = async (host: Host, reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const decoder = new TextDecoder()
    let buffer = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Error("connection closed by OpenCode")
      const parsed = parseSse(buffer + decoder.decode(value, { stream: true }))
      buffer = parsed.rest
      parsed.events.forEach((raw) => {
        chain = chain.then(() => handle(host, raw as RawEvent)).catch((error) => log(`error handling event: ${String(error)}`))
      })
    }
  }

  const supervise = async (host: Host, first: ReadableStreamDefaultReader<Uint8Array>) => {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined = first
    for (let wait = firstRetryMs; !controller.signal.aborted; ) {
      try {
        if (reader === undefined) {
          reader = await openStream()
          log("OpenCode event stream reconnected; reimporting the sessions")
          const resynced = chain.then(() => {
            tstate = loseStreams(clearInbox(tstate))
            return sync(host)
          })
          chain = resynced.then(() => undefined, () => undefined)
          await resynced
          onResync?.()
          wait = firstRetryMs
        }
        await consume(host, reader)
      } catch (error) {
        if (controller.signal.aborted) return
        void reader?.cancel().catch(() => undefined)
        reader = undefined
        log(
          `OpenCode event stream lost (${String(error)}); retrying in ${wait / 1000}s. ` +
            "If OpenCode came back on another port or with another password, this recovery does not work: start the server again with the new MV_OPENCODE_URL and MV_OPENCODE_PASSWORD",
        )
        await Promise.race([sleep(wait), new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true }))])
        wait = Math.min(wait * 2, lastRetryMs)
      }
    }
  }

  const scan = async (archived: boolean, days?: number): Promise<SessionInfo[]> => {
    const sessions: SessionInfo[] = []
    for (let cursor: string | null = null, more = true; more; ) {
      const query: string = cursor ? `/api/session?limit=200&cursor=${encodeURIComponent(cursor)}` : `/api/session?limit=200&order=desc${archived ? "" : "&archived=false"}`
      const page: { data: SessionInfo[]; cursor: { next: string | null } } = await read(query)
      sessions.push(...page.data)
      cursor = page.cursor.next
      more = cursor !== null && page.data.length > 0 && (days === undefined || page.data.at(-1)!.time.updated >= Date.now() - days * 86_400_000)
    }
    return sessions
  }

  const sync = async (host: Host) => {
    if (starting.size > 0) await Promise.allSettled([...starting])
    await loadProjects()
    const running = new Set(Object.keys((await read("/api/session/active")).data))
    const pages = await scan(true, importDays)
    const absent = importDays === undefined ? [] : [...running].filter((id) => !pages.some((session) => session.id === id))
    const extra: SessionInfo[] = await Promise.all(absent.map(async (id) => (await read(`/api/session/${id}`)).data))
    const candidates = parentsFirst([...pages, ...extra])
    const recent: SessionInfo[] = []
    for (const session of candidates) {
      const wanted = importDays === undefined ? followed(host.map(), hintOf(session)) : isRecent(session, running, Date.now(), importDays)
      if (!wanted) continue
      recent.push(session)
      await reconcileSession(host, session, running.has(session.id), unreported)
      if (control && running.has(session.id)) await importPending(host, session.id)
    }
    rescan(host, recent)
    const seen = new Set(recent.map((session) => session.id))
    const stale = Object.values(host.map().nodes).filter((node) => node.agent?.provider === "opencode" && !seen.has(node.agent.ref))
    emit(
      stale
        .filter((node) => node.agent!.state === "working" || node.agent!.state === "waiting_user")
        .map((node) => ({ type: "agentStateChanged", agentRef: node.agent!.ref, state: "idle" })),
    )
    return { recent, running }
  }

  const said = (message: Record<string, any>): HarnessMessage[] => {
    if (message.type === "user") {
      const { text, files } = userMessage(typeof message.text === "string" ? message.text : "", message.files)
      return text.trim() !== "" || files.length > 0 ? [{ from: "user", text, ...(files.length > 0 ? { files } : {}), ...(typeof message.id === "string" ? { harnessId: message.id } : {}) }] : []
    }
    if (message.type !== "assistant" || !Array.isArray(message.content)) return []
    return message.content.flatMap((part: Record<string, any>): HarnessMessage[] => {
      if (part.type === "text" && typeof part.text === "string" && part.text.trim() !== "") return [{ from: "agent", text: part.text }]
      if (part.type !== "tool") return []
      const tool = storedTool(part)
      const files = toolImages(part.state?.content)
      return [...(tool ? [{ from: "tool" as const, text: tool.summary, tool }] : []), ...(files.length > 0 ? [{ from: "agent" as const, text: "", files }] : [])]
    })
  }

  const history = async (sessionId: string, limit: number): Promise<{ messages: HarnessMessage[]; more: boolean }> => {
    const newestFirst: HarnessMessage[] = []
    for (let cursor: string | null = null; ; ) {
      const query: string = cursor === null ? "order=desc" : `cursor=${encodeURIComponent(cursor)}`
      const page: { data: Record<string, any>[]; cursor?: { next?: string | null } } = await read(`/api/session/${sessionId}/message?limit=${pageSize}&${query}`)
      newestFirst.push(...page.data.flatMap((message) => said(message).reverse()))
      cursor = page.cursor?.next ?? null
      if (newestFirst.length > limit || page.data.length < pageSize || cursor === null) break
    }
    const asked = (await pendingEvents(sessionId)).flatMap((event): HarnessMessage[] =>
      event.type === "agentAsked" ? [{ from: "agent", text: event.text, request: { id: event.requestId, kind: event.kind, ...(event.always ? { always: true as const } : {}) } }] : [],
    )
    return { messages: [...newestFirst.slice(0, limit).reverse(), ...asked], more: newestFirst.length > limit }
  }

  const deliveredFromHarness = async (sessionId: string, messageId: string): Promise<ProviderEvent[]> => {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(fallbackTimeoutMs)])
    const page: { data: Record<string, any>[] } = await read(`/api/session/${sessionId}/message?limit=20&order=desc`, signal).catch(() => ({ data: [] }))
    const message = page.data.find((candidate) => candidate.id === messageId)
    if (!message || message.type !== "user" || fromMap(message.metadata)) return []
    const { text, files } = userMessage(typeof message.text === "string" ? message.text : "", message.files)
    return text.trim() !== "" || files.length > 0 ? [{ type: "userSaid", agentRef: sessionId, text, harnessId: messageId, ...(files.length > 0 ? { files } : {}) }] : []
  }

  const markHuman = (agent: string) => {
    humans.add(agent)
    const harness = followedHost ? nodeOfSession(followedHost.map(), agent)?.agent?.harness : undefined
    if (harness && !harness.interaction?.human) emit([{ type: "agentHarnessChanged", agentRef: agent, harness: { ...harness, interaction: { ...harness.interaction, human: true } } }])
  }

  const interrupt = async (agent: string) => {
    await write("POST", `/api/session/${agent}/interrupt`)
  }

  const selectModel = async (agent: string, selection: ModelSelection | undefined) => {
    if (selection) await write("POST", `/api/session/${agent}/model`, { model: modelRef(selection.model, selection.reasoning) })
  }

  const directoryOf = async (agent: string): Promise<string> => {
    const known = directories.get(agent)
    if (known !== undefined) return known
    const session: SessionInfo = (await read(`/api/session/${agent}`)).data
    directories.set(agent, session.location.directory)
    return session.location.directory
  }

  return {
    start: async (request, modelName, groupKey, reasoning, folder) => {
      const model = modelRef(modelName ?? "", reasoning)
      const run = (async () => {
        const directory = folder ?? groupKey
        const location = directory !== undefined && directory.startsWith("/") ? { location: { directory } } : {}
        const created = await write("POST", "/api/session", { title: request, model, ...location })
        const info: SessionInfo = created.data
        const agentRef = info.id
        humans.add(agentRef)
        const canonical = projects[info.projectID] ?? info.location.directory
        tstate = register(tstate, agentRef, null, windows[modelName!] ?? config.contextWindow)
        emit([
          {
            type: "agentStarted",
            agentRef,
            harness: { group: projectFacts(canonical), folder: info.location.directory, ...(typeof info.time?.updated === "number" ? { lastActivity: info.time.updated } : {}), interaction: { human: true } },
            title: request,
            provider: "opencode",
            ...modelInUse(info.model ?? model),
          },
        ])
        await write("POST", `/api/session/${agentRef}/prompt`, { text: request, metadata: mapOrigin }).catch((error) => {
          abandoned.add(agentRef)
          throw error
        })
        directories.set(agentRef, info.location.directory)
        if (followedHost) queueScan(followedHost, agentRef)
        return agentRef
      })()
      starting.add(run)
      try {
        return await run
      } finally {
        starting.delete(run)
      }
    },
    send: async (agent, text, selection) => {
      await selectModel(agent, selection)
      await write("POST", `/api/session/${agent}/prompt`, { text, metadata: mapOrigin })
      markHuman(agent)
    },
    attach: async (agent, text, files, selection) => {
      await selectModel(agent, selection)
      await write("POST", `/api/session/${agent}/prompt`, { text, files: promptFiles(files), metadata: mapOrigin })
      markHuman(agent)
    },
    skills: async (agent) => {
      const location = `location%5Bdirectory%5D=${encodeURIComponent(await directoryOf(agent))}`
      const [skills, commands] = await Promise.all([read(`/api/skill?${location}`), read(`/api/command?${location}`)])
      return skillList(skills.data, commands.data)
    },
    mcps: async (agent) => mcpList((await read(`/api/mcp?location%5Bdirectory%5D=${encodeURIComponent(await directoryOf(agent))}`)).data),
    runSkill: async (agent, skill, text, selection) => {
      await selectModel(agent, selection)
      if (skill.startsWith(commandPrefix)) await write("POST", `/api/session/${agent}/command`, { name: skill.slice(commandPrefix.length), text: text ?? "" })
      else await write("POST", `/api/session/${agent}/prompt`, { ...skillPrompt(skill, text), metadata: mapOrigin })
      markHuman(agent)
    },
    models: async () => {
      const entries: HarnessModelEntry[] = (await read("/api/model")).data
      return modelList(entries)
    },
    reply: async (agent, requestId, kind, answer) => {
      if (kind === "permission") {
        await write("POST", `/api/session/${agent}/permission/${requestId}/reply`, { decision: permissionDecision(answer) })
        return
      }
      const keys = tstate.forms[requestId]
      if (!keys) throw new Error(`unknown question: ${requestId}`)
      await write("POST", `/api/session/${agent}/form/${requestId}/reply`, { answer: formAnswer(keys, answer) })
    },
    stop: interrupt,
    interrupt,
    groups: async () => {
      await loadProjects()
      return Object.values(projects).map((canonical) => projectFacts(canonical))
    },
    regroup: async (agent, group, folder) => {
      const directory = folder ?? group
      if (!directory.startsWith("/")) throw new Error(`group "${group}" has no folder in OpenCode; the session cannot go to it`)
      await write("POST", `/api/session/${agent}/move`, { directory })
    },
    rename: async (agent, title) => {
      await write("PATCH", `/api/session/${agent}`, { title })
    },
    locate: async (asked) => {
      const folder = cleanFolder(asked)
      if (!folder.startsWith("/")) throw new Error(`write the absolute path of the folder (starts with /): ${asked}`)
      const listing = await request(`${config.baseUrl}/api/fs/list?path=${encodeURIComponent(folder)}`, { method: "GET", headers, signal: controller.signal })
      if (listing.status === 404) throw new Error(`folder ${folder} does not exist in OpenCode (or is not a folder)`)
      if (!listing.ok) throw new Error(`OpenCode could not read folder ${folder}: ${listing.status}`)
      await loadProjects()
      const known = Object.values(projects)
        .filter((canonical) => folder === canonical || folder.startsWith(`${canonical}/`))
        .sort((a, b) => b.length - a.length)[0]
      if (known !== undefined) return { folder, group: projectFacts(known) }
      const located: { directory: string; project: { canonical: string } } = await read(`/api/location?location%5Bdirectory%5D=${encodeURIComponent(folder)}`)
      await loadProjects()
      return { folder: located.directory, group: projectFacts(located.project.canonical) }
    },
    load: history,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    catalog: async (request) => {
      if (Date.now() - snapshot.at > snapshotMs) {
        await loadProjects()
        snapshot = { at: Date.now(), sessions: await scan(false), running: new Set(Object.keys((await read("/api/session/active")).data)) }
      }
      return catalogPage(
        snapshot.sessions.map((session) => {
          const hint = hintOf(session)
          return {
            ref: session.id,
            title: session.title || session.id,
            group: projectFacts(canonicalOf(session)),
            ...(session.parentID !== undefined ? { parent: session.parentID } : {}),
            state: snapshot.running.has(session.id) ? "working" : "idle",
            lastActivity: session.time.updated,
            ...(hint.createdBy ? { createdBy: hint.createdBy } : {}),
            ...(hint.interaction ? { interaction: hint.interaction } : {}),
          }
        }),
        request,
        Object.values(projects).map((canonical) => projectFacts(canonical)),
      )
    },
    adopt: async (host, adoption) => {
      const work = chain.then(async () => {
        await loadProjects()
        const all = await scan(true)
        const running = new Set(Object.keys((await read("/api/session/active")).data))
        const byParent = new Map<string, SessionInfo[]>()
        all.forEach((session) => session.parentID && byParent.set(session.parentID, [...(byParent.get(session.parentID) ?? []), session]))
        const family = (session: SessionInfo): SessionInfo[] => [session, ...(byParent.get(session.id) ?? []).flatMap(family)]
        const known = new Set(all.map((session) => session.id))
        const byId = new Map(all.map((session) => [session.id, session]))
        const keyOf = (session: SessionInfo) => projectFacts(canonicalOf(session)).key
        const chosen =
          "session" in adoption
            ? family(all.find((session) => session.id === adoption.session) ?? (await read(`/api/session/${adoption.session}`)).data)
            : all
                .filter((session) => keyOf(session) === adoption.group && (session.parentID === undefined || !known.has(session.parentID) || keyOf(byId.get(session.parentID)!) !== adoption.group))
                .flatMap(family)
        if (!(adoption.under in host.map().nodes)) throw new Error(`the destination node "${adoption.under}" no longer exists`)
        if ("group" in adoption && chosen.length === 0) throw new Error(`group without sessions in the harness: ${adoption.group}`)
        const ownerPlaced = chosen[0]?.parentID !== undefined && nodeOfSession(host.map(), chosen[0].parentID) !== undefined
        if (chosen.length > 0 && !("session" in adoption && ownerPlaced)) {
          const { group, renames } = projectGroup(host.map(), canonicalOf(chosen[0]!))
          const placed = groupPlacement(host.map(), group, adoption.under, "group" in adoption)
          const creates = placed.some((action) => action.type === "createNode")
          for (const action of [...placed, ...(creates ? renames : [])]) await host.act(action)
        }
        chosen.forEach((session) => {
          ignored.delete(session.id)
          abandoned.delete(session.id)
        })
        for (const session of parentsFirst(chosen)) {
          const placed = nodeOfSession(host.map(), session.id)?.agent !== undefined
          await importSession(host, session, placed ? undefined : running.has(session.id), "session" in adoption && session.id === adoption.session ? adoption.under : undefined, true)
          if (control && !placed && running.has(session.id)) await importPending(host, session.id)
        }
      })
      chain = work.then(() => undefined, () => undefined)
      await work
    },
    check: (host) => {
      const work = chain.then(async () => {
        await loadProjects()
        const all = await scan(true)
        const running = new Set(Object.keys((await read("/api/session/active")).data))
        const known = new Set(all.map((session) => session.id))
        const fixed = unreported
        unreported = []
        for (const session of parentsFirst(all))
          if (followed(host.map(), hintOf(session)))
            await reconcileSession(host, session, nodeOfSession(host.map(), session.id)?.agent ? undefined : running.has(session.id), fixed)
        rescan(host, all)
        await scans
        const unowned = unownedSessions(host.map(), all.map((session) => ({ hint: hintOf(session), createdAt: session.time.created })), "opencode", Date.now())
        const issues = Object.values(host.map().nodes)
          .filter((node) => node.agent?.provider === "opencode" && !known.has(node.agent.ref))
          .map((node) => `node "${node.title}" points to session ${node.agent!.ref}, which does not exist in OpenCode; stop following it or move the link to another session`)
        return { fixed, issues, ...(unowned.length > 0 ? { unowned } : {}) }
      })
      chain = work.then(() => undefined, () => undefined)
      return work
    },
    observe: async (host, options) => {
      followedHost = host
      onResync = options.resynced
      control = options.control
      importDays = options.importDays
      const models: HarnessModelEntry[] = (await read("/api/model")).data
      windows = Object.fromEntries(
        models.filter((model) => model.limit?.context).map((model) => [entryRef(model), model.limit!.context!]),
      )
      const reader = await openStream()
      void supervise(host, reader)
      let synced: Awaited<ReturnType<typeof sync>> | undefined
      chain = chain.then(async () => {
        synced = await sync(host)
      })
      await chain
      const { recent, running } = synced!
      return {
        groups: new Set(recent.map((session) => projectFacts(canonicalOf(session)).key)).size,
        sessions: recent.length,
        running: recent.filter((session) => running.has(session.id)).length,
        calls: [...new Set(calls)],
      }
    },
    close: () => controller.abort(),
  }
}

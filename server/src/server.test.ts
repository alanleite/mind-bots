import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { applyConversationEvents, applyMapEvents, validateState } from "../../core/index"
import type { CoreState } from "../../core/index"
import { createBorder } from "../../provider/src/border"
import { readOnly, type Provider } from "../../provider/src/provider"
import { createSimulatedProvider } from "../../provider/src/simulated"
import type { ServerMessage } from "./protocol"
import { startServer, type RunningServer } from "./server"
import { createFileStore } from "./store"

const instant = () => Promise.resolve()

type Border = ReturnType<typeof createBorder>

const when = (border: Border, predicate: (state: CoreState) => boolean) =>
  new Promise<void>((resolve) => {
    if (predicate(border.state())) return resolve()
    const check = () => {
      if (!predicate(border.state())) return
      stopMap()
      stopConversation()
      resolve()
    }
    const stopMap = border.subscribe(check)
    const stopConversation = border.subscribeConversation(check)
  })

const replied = (...ids: string[]) => (messages: ServerMessage[]) =>
  ids.every((id) => messages.some((m) => (m.type === "applied" || m.type === "refused") && m.id === id))

const savingStore = (save: (state: CoreState) => Promise<void>) => {
  const waiters: (() => void)[] = []
  let attempts = 0
  return {
    store: {
      load: async () => undefined,
      save: async (state: CoreState) => {
        attempts += 1
        try {
          await save(state)
        } finally {
          waiters.splice(0).forEach((wake) => wake())
        }
      },
    },
    attempted: (count: number) =>
      new Promise<void>((resolve) => {
        const check = () => (attempts >= count ? resolve() : waiters.push(check))
        check()
      }),
  }
}

let dir = ""
let running: RunningServer[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-server-"))
})
afterEach(async () => {
  await Promise.all(running.map((server) => server.stop()))
  running = []
  await rm(dir, { recursive: true, force: true })
})

const empty = (): CoreState => ({
  map: { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } },
  conversations: {},
})

const boot = async (initial: CoreState = empty(), file = join(dir, "map.json")) => {
  const border = createBorder(initial.map, { simulated: createSimulatedProvider(instant) }, initial.conversations)
  const server = await startServer({ border, store: createFileStore(file), port: 0 })
  running.push(server)
  return { border, server, file }
}

const connect = async (port: number) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const messages: ServerMessage[] = []
  const waiters: (() => void)[] = []
  socket.onmessage = (raw) => {
    messages.push(JSON.parse(String(raw.data)))
    waiters.splice(0).forEach((wake) => wake())
  }
  const until = (predicate: (messages: ServerMessage[]) => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => (predicate(messages) ? resolve() : waiters.push(check))
      check()
    })
  await new Promise<void>((resolve) => (socket.onopen = () => resolve()))
  await until((received) => received.length > 0)
  return { messages, until, send: (value: unknown) => socket.send(typeof value === "string" ? value : JSON.stringify(value)), close: () => socket.close() }
}

const act = (id: string, action: unknown) => ({ type: "action", id, action })

const create = { type: "createNode", id: "n1", parent: "root", title: "summarize" }
const start = { type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" }

test("the interface receives the initial state (map and conversations) on connect", async () => {
  const { server, border } = await boot()
  const client = await connect(server.port)
  expect(client.messages).toEqual([{ type: "state", map: empty().map, conversations: {}, providers: [], capabilities: border.capabilities(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }])
})

test("two interfaces receive the same events in the same order, and the local state built from events matches the server's", async () => {
  const { server, border } = await boot()
  const a = await connect(server.port)
  const b = await connect(server.port)
  a.send(act("1", create))
  a.send(act("2", start))
  await when(border, (state) => (state.map.nodes.n1?.agent?.pending?.length ?? 0) > 0)
  const pending = border.state().map.nodes.n1!.agent!.pending![0]!.id
  a.send(act("3", { type: "answerRequest", id: "n1", requestId: pending, answer: "short" }))
  await when(border, (state) => state.map.nodes.n1!.agent!.state === "idle")
  a.send(act("4", { type: "sendMessage", id: "n1", text: "one more thing" }))
  const answered = (messages: ServerMessage[]) =>
    messages.some((m) => m.type === "conversationEvents" && m.events.some((e) => e.type === "messageAdded" && e.message.text === "Noted: one more thing"))
  const idleAfterAnswer = (messages: ServerMessage[]) => {
    const said = messages.findIndex((m) => m.type === "conversationEvents" && m.events.some((e) => e.type === "messageAdded" && e.message.text === "Noted: one more thing"))
    return said >= 0 && messages.slice(said).some((m) => m.type === "mapEvents" && m.events.some((e) => e.type === "nodeChanged" && e.id === "n1" && e.changes.agent?.state === "idle"))
  }
  const done = (messages: ServerMessage[]) => answered(messages) && idleAfterAnswer(messages)
  await a.until((messages) => replied("1", "2", "3", "4")(messages) && done(messages))
  await b.until(done)
  expect(b.messages.length).toBeGreaterThan(8)
  expect(b.messages).toEqual(a.messages.filter((m) => m.type !== "applied"))
  expect(a.messages.flatMap((m) => (m.type === "applied" ? [m.id] : []))).toEqual(["1", "2", "3", "4"])
  expect(b.messages.some((m) => m.type === "applied")).toBe(false)
  const first = b.messages[0] as Extract<ServerMessage, { type: "state" }>
  const events = b.messages.slice(1)
  const map = applyMapEvents(first.map, events.flatMap((m) => (m.type === "mapEvents" ? m.events : [])))
  const conversations = applyConversationEvents(first.conversations, events.flatMap((m) => (m.type === "conversationEvents" ? m.events : [])))
  expect(map).toEqual(border.state().map)
  expect(conversations).toEqual(border.state().conversations)
  expect(conversations.n1!.at(-1)).toEqual({ from: "agent", text: "Noted: one more thing" })
})

test("whoever connects later receives the current state and only the following events", async () => {
  const { server } = await boot()
  const a = await connect(server.port)
  a.send(act("1", create))
  await a.until(replied("1"))
  const late = await connect(server.port)
  expect(late.messages).toHaveLength(1)
  expect((late.messages[0] as Extract<ServerMessage, { type: "state" }>).map.nodes.n1!.title).toBe("summarize")
  a.send(act("2", { type: "editTitle", id: "n1", title: "new" }))
  await late.until((messages) => messages.length > 1)
  expect(late.messages[1]).toEqual({ type: "mapEvents", events: [{ type: "nodeChanged", id: "n1", changes: { title: "new" } }] })
})

test("a refused action goes back only to the sender, with the id; bad messages do not bring the server down either", async () => {
  const { server } = await boot()
  const a = await connect(server.port)
  const b = await connect(server.port)
  a.send(act("x", { type: "removeNode", id: "nothing" }))
  a.send("this is not json")
  a.send({ type: "other" })
  a.send(act("y", { type: "ex" }))
  a.send(act("z", { type: "createNode", id: 7, parent: "root", title: "t" }))
  a.send(act("w", { type: "sendMessage", id: "root", text: 5 }))
  await a.until((messages) => messages.filter((m) => m.type === "refused").length === 6)
  expect(a.messages.slice(1).map((m) => (m.type === "refused" ? [m.id, m.error] : m))).toEqual([
    ["x", 'node "nothing" does not exist'],
    [undefined, "the message is not JSON"],
    [undefined, 'invalid message: expected { type: "action", action }'],
    ["y", "unknown action"],
    ["z", expect.any(String)],
    ["w", expect.any(String)],
  ])
  expect(b.messages).toHaveLength(1)
  a.send(act("ok", create))
  await a.until(replied("ok"))
  await b.until((messages) => messages.some((m) => m.type === "mapEvents" && m.events.some((e) => e.type === "nodeAdded" && e.node.id === "n1")))
  expect(b.messages).toHaveLength(2)
  expect(b.messages.some((m) => m.type === "refused")).toBe(false)
})

test("every change is saved and the state recovered from the file is the server's", async () => {
  const { server, border, file } = await boot()
  const a = await connect(server.port)
  a.send(act("1", create))
  a.send(act("2", start))
  await when(border, (state) => (state.map.nodes.n1?.agent?.pending?.length ?? 0) > 0)
  const pending = border.state().map.nodes.n1!.agent!.pending![0]!.id
  a.send(act("3", { type: "answerRequest", id: "n1", requestId: pending, answer: "long" }))
  await when(border, (state) => (state.conversations.n1 ?? []).some((m) => m.text === "long summary ready."))
  await a.until(replied("3"))
  await server.stop()
  const loaded = validateState(await createFileStore(file).load())
  expect(loaded.ok && loaded.state).toEqual(border.state())
  expect(border.state().conversations.n1!.some((m) => m.text === "long summary ready.")).toBe(true)
})

test("recovered state becomes the starting point of a new server", async () => {
  const first = await boot()
  const a = await connect(first.server.port)
  a.send(act("1", create))
  await a.until(replied("1"))
  await first.server.stop()
  const loaded = validateState(await createFileStore(first.file).load())
  if (!loaded.ok) throw new Error(loaded.errors.join())
  const second = await boot(loaded.state, first.file)
  const b = await connect(second.server.port)
  expect(b.messages[0]).toEqual({ type: "state", map: first.border.state().map, conversations: {}, providers: [], capabilities: first.border.capabilities(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
})

test("color on a hand-made text node: accepted, returned in the state and kept after a restart", async () => {
  const first = await boot()
  const a = await connect(first.server.port)
  a.send(act("1", create))
  a.send(act("2", { type: "setGroupColor", id: "n1", color: "purple" }))
  await a.until(replied("1", "2"))
  expect(a.messages.some((m) => m.type === "refused")).toBe(false)
  expect(first.border.state().map.nodes.n1!.color).toBe("purple")
  await first.server.stop()
  const loaded = validateState(await createFileStore(first.file).load())
  if (!loaded.ok) throw new Error(loaded.errors.join())
  const second = await boot(loaded.state, first.file)
  const b = await connect(second.server.port)
  expect((b.messages[0] as Extract<ServerMessage, { type: "state" }>).map.nodes.n1!.color).toBe("purple")
})

test("a file with a valid map but a conversation of a nonexistent node is refused by validation", async () => {
  const file = join(dir, "bad.json")
  await writeFile(file, JSON.stringify({ ...empty(), conversations: { ghost: [] } }))
  const result = validateState(await createFileStore(file).load())
  expect(result.ok).toBe(false)
  expect(result.ok ? [] : result.errors).toEqual(['conversation of "ghost": the node does not exist'])
})

const runMain = async (file: string) => {
  const process = Bun.spawn(["bun", "run", `${import.meta.dir}/../main.ts`, "--provider", "sim", "--port", "0", "--file", file], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stderr, code] = await Promise.all([new Response(process.stderr).text(), process.exited])
  return { stderr, code }
}

test("main refuses to start with a corrupt or invalid file, with a readable error and exit code 1", async () => {
  const broken = join(dir, "broken.json")
  await writeFile(broken, "{ not json")
  const first = await runMain(broken)
  expect(first.code).toBe(1)
  expect(first.stderr).toContain("is not valid JSON")
  const invalid = join(dir, "invalid.json")
  await writeFile(invalid, JSON.stringify({ map: { rootId: "x", nodes: {} }, conversations: {} }))
  const second = await runMain(invalid)
  expect(second.code).toBe(1)
  expect(second.stderr).toContain("is invalid")
  expect(second.stderr).toContain('rootId "x" does not exist in nodes')
})

test("a failed save is retried on the next change and shutdown fails if the state was not saved", async () => {
  const saved: CoreState[] = []
  let broken = true
  const { store, attempted } = savingStore(async (state) => {
    if (broken) throw new Error("disk full")
    saved.push(state)
  })
  const border = createBorder(empty().map, { simulated: createSimulatedProvider(instant) })
  const server = await startServer({ border, store, port: 0 })
  running.push(server)
  const a = await connect(server.port)
  a.send(act("1", create))
  await attempted(1)
  expect(saved).toEqual([])
  broken = false
  a.send(act("2", { type: "editTitle", id: "n1", title: "new" }))
  await attempted(2)
  expect(saved.at(-1)).toEqual(border.state())
  broken = true
  a.send(act("3", { type: "editTitle", id: "n1", title: "other" }))
  await attempted(3)
  await expect(server.stop()).rejects.toThrow("the state was not saved: Error: disk full")
  running = []
})

test("shutting down waits for the commands already accepted and saves the state after them", async () => {
  const saved: CoreState[] = []
  const store = { load: async () => undefined, save: async (state: CoreState) => void saved.push(state) }
  const base = createSimulatedProvider(instant)
  let release: () => void = () => {}
  const provider = { ...base, reply: async () => new Promise<void>((resolve) => (release = resolve)).then(() => Promise.reject(new Error("dropped"))) }
  const border = createBorder(empty().map, { simulated: provider })
  const server = await startServer({ border, store, port: 0 })
  running.push(server)
  const a = await connect(server.port)
  a.send(act("1", create))
  a.send(act("2", start))
  await when(border, (state) => (state.map.nodes.n1?.agent?.pending?.length ?? 0) > 0)
  const pending = border.state().map.nodes.n1!.agent!.pending![0]!.id
  a.send(act("3", { type: "answerRequest", id: "n1", requestId: pending, answer: "short" }))
  await when(border, (state) => state.map.nodes.n1!.agent!.pending === undefined)
  expect(border.state().map.nodes.n1!.agent!.pending).toBeUndefined()
  const stopping = server.stop()
  release()
  await stopping
  running = []
  expect(saved.at(-1)!.map.nodes.n1!.agent!.pending).toEqual([{ id: pending, kind: "question" }])
})

test("icon and reference of a node reach the other interface, are saved and recovered; an invalid icon is refused", async () => {
  const { server, border, file } = await boot()
  const a = await connect(server.port)
  const b = await connect(server.port)
  a.send(act("1", create))
  a.send(act("2", { type: "setIcon", id: "n1", icon: "🔥" }))
  a.send(act("3", { type: "addReference", id: "n1", reference: { kind: "link", title: "docs", target: "https://example.com" } }))
  a.send(act("4", { type: "setIcon", id: "n1", icon: "fire" }))
  await a.until(replied("1", "2", "3", "4"))
  await b.until((messages) => messages.some((m) => m.type === "mapEvents" && m.events.some((e) => e.type === "nodeChanged" && "references" in e.changes)))
  expect(a.messages.filter((m) => m.type === "refused")).toEqual([{ type: "refused", id: "4", error: "icon must be a single emoji" }])
  expect(b.messages).toContainEqual({ type: "mapEvents", events: [{ type: "nodeChanged", id: "n1", changes: { icon: "🔥" } }] })
  a.send(act("5", { type: "removeIcon", id: "n1" }))
  await b.until((messages) => messages.some((m) => m.type === "mapEvents" && m.events.some((e) => e.type === "nodeChanged" && e.changes.icon === null)))
  expect(b.messages).toContainEqual({ type: "mapEvents", events: [{ type: "nodeChanged", id: "n1", changes: { icon: null } }] })
  a.send(act("6", { type: "setIcon", id: "n1", icon: "🔥" }))
  await a.until(replied("6"))
  await server.stop()
  const loaded = validateState(await createFileStore(file).load())
  expect(loaded.ok && loaded.state.map.nodes.n1).toMatchObject({ icon: "🔥", references: [{ kind: "link", title: "docs", target: "https://example.com" }] })
  expect(loaded.ok && loaded.state).toEqual(border.state())
})

test("streaming text: partials only for whoever follows the conversation, the first at once and then at most one per window with the latest text; whoever arrives midway gets the current one; the complete message clears the partial", async () => {
  const listeners = new Set<(event: any) => void>()
  const emit = (event: any) => listeners.forEach((listener) => listener(event))
  const provider = { subscribe: (listener: (event: any) => void) => (listeners.add(listener), () => listeners.delete(listener)) }
  const initial: CoreState = {
    map: {
      rootId: "root",
      nodes: {
        root: { id: "root", parent: null, order: 0, title: "Map" },
        n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ref: "s1", provider: "fake", model: "m", state: "working", contextUsed: 0 } },
      },
    },
    conversations: {},
  }
  const timers: (() => void)[] = []
  const border = createBorder(initial.map, { fake: provider as never })
  const server = await startServer({ border, store: createFileStore(join(dir, "stream.json")), port: 0, schedule: (run) => void timers.push(run) })
  running.push(server)
  const a = await connect(server.port)
  const b = await connect(server.port)
  a.send({ type: "watchConversation", id: "n1" })
  const partials = (client: typeof a) => client.messages.filter((m) => m.type === "partial" || m.type === "partialCleared")
  let syncs = 0
  const synced = async (client: typeof a) => {
    syncs += 1
    const id = `sync-${syncs}`
    client.send(act(id, { type: "editTitle", id: "nothing", title: "x" }))
    await client.until(replied(id))
  }
  await synced(a)
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m1", text: "Hello" })
  await a.until((messages) => messages.some((m) => m.type === "partial"))
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m1", text: "Hello, wo" })
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m1", text: "Hello, world" })
  const late = await connect(server.port)
  late.send({ type: "watchConversation", id: "n1" })
  await late.until((messages) => messages.some((m) => m.type === "partial"))
  expect(partials(late)).toEqual([{ type: "partial", id: "n1", messageId: "m1", text: "Hello, world" }])
  expect(partials(a)).toEqual([{ type: "partial", id: "n1", messageId: "m1", text: "Hello" }])
  timers.splice(0).forEach((run) => run())
  await a.until((messages) => messages.filter((m) => m.type === "partial").length === 2)
  emit({ type: "agentSaid", agentRef: "s1", text: "Hello, world!" })
  await a.until((messages) => messages.some((m) => m.type === "conversationEvents"))
  expect(partials(a)).toEqual([
    { type: "partial", id: "n1", messageId: "m1", text: "Hello" },
    { type: "partial", id: "n1", messageId: "m1", text: "Hello, world" },
    { type: "partialCleared", id: "n1" },
  ])
  expect(a.messages.findIndex((m) => m.type === "partialCleared")).toBeLessThan(a.messages.findIndex((m) => m.type === "conversationEvents"))
  await b.until((messages) => messages.some((m) => m.type === "conversationEvents"))
  expect(partials(b)).toEqual([])
  const viewer = await connect(server.port)
  viewer.send(act("l", { type: "loadConversation", id: "n1" }))
  await viewer.until(replied("l"))
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m2", text: "Again" })
  expect(viewer.messages.some((m) => m.type === "partial")).toBe(false)
  timers.splice(0).forEach((run) => run())
  await viewer.until((messages) => messages.some((m) => m.type === "partial"))
  expect(border.partials()).toEqual({ n1: { messageId: "m2", text: "Again" } })
  emit({ type: "agentStateChanged", agentRef: "s1", state: "idle" })
  await viewer.until((messages) => messages.some((m) => m.type === "partialCleared"))
  expect(border.partials()).toEqual({})
  a.send({ type: "unwatchConversation", id: "n1" })
  await synced(a)
  const before = partials(a).length
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m3", text: "will not go" })
  timers.splice(0).forEach((run) => run())
  await viewer.until((messages) => messages.filter((m) => m.type === "partial").length === 2)
  expect(partials(a)).toHaveLength(before)
})

test("models query: a searchable list for whoever asked; a provider without the capability returns refused with models-unsupported", async () => {
  const { server } = await boot()
  const client = await connect(server.port)
  client.send({ type: "models", id: "M-0", provider: "simulated", request: { limit: "abc", cursor: "1.5" } })
  await client.until((messages) => messages.some((m) => m.type === "refused" && m.id === "M-0"))
  expect(client.messages.find((m) => m.type === "refused" && m.id === "M-0")).toMatchObject({ error: expect.stringContaining("limit an integer from 1 to 200") })
  client.send({ type: "models", id: "M-1", provider: "simulated", request: { search: "small" } })
  await client.until((messages) => messages.some((m) => m.type === "models" && m.id === "M-1"))
  expect(client.messages.find((m) => m.type === "models")).toEqual({
    type: "models",
    id: "M-1",
    provider: "simulated",
    page: { models: [{ ref: "simulated/small", title: "Simulated small", reasoning: ["none", "max"] }] },
  })
  const { models: _, ...bare } = createSimulatedProvider(instant)
  const other = await startServer({ border: createBorder(empty().map, { simulated: bare }), store: createFileStore(join(dir, "other.json")), port: 0, provider: "simulated" })
  running.push(other)
  const second = await connect(other.port)
  second.send({ type: "models", id: "M-2" })
  await second.until((messages) => messages.some((m) => m.type === "refused" && m.id === "M-2"))
  expect(second.messages.find((m) => m.type === "refused")).toEqual({ type: "refused", id: "M-2", code: "models-unsupported", error: "provider simulated does not support choosing the model" })
})

test("the choice of model and level of the session is saved and comes back after a restart, in the file and in SQLite; a refusal arrives with the code", async () => {
  const { createSqliteStore } = await import("./sqlite-store")
  for (const store of [createFileStore(join(dir, "selection.json")), createSqliteStore(join(dir, "selection.db"))]) {
    const border = createBorder(empty().map, { simulated: createSimulatedProvider(instant) })
    const server = await startServer({ border, store, port: 0, provider: "simulated" })
    const client = await connect(server.port)
    client.send(act("1", create))
    client.send(act("2", { ...start, model: "simulated/small", reasoning: "none" }))
    await client.until(replied("1", "2"))
    await when(border, (state) => state.map.nodes.n1?.agent !== undefined)
    client.send(act("3", { type: "selectModel", id: "n1", model: "simulated/large", reasoning: "nothing" }))
    client.send(act("4", { type: "selectModel", id: "n1", model: "simulated/large", reasoning: "medium" }))
    await client.until(replied("3", "4"))
    expect(client.messages.find((m) => m.type === "refused" && m.id === "3")).toMatchObject({ code: "reasoning-unknown" })
    client.close()
    await server.stop()
    const loaded = validateState(await store.load())
    expect(loaded.ok && loaded.state.map.nodes.n1!.agent).toMatchObject({ model: "simulated/small", reasoning: "none", selection: { model: "simulated/large", reasoning: "medium" } })
  }
})

test("several providers on the same server: the initial state lists the providers and the catalog answers for the requested provider, with the first as default", async () => {
  const border = createBorder(empty().map, { simulated: createSimulatedProvider(instant), other: createSimulatedProvider(instant) })
  const server = await startServer({ border, store: createFileStore(join(dir, "several.json")), port: 0, provider: "simulated", providers: ["simulated", "other"] })
  running.push(server)
  const client = await connect(server.port)
  expect(client.messages[0]).toMatchObject({ type: "state", providers: ["simulated", "other"] })
  client.send({ type: "catalog", id: "C-1", provider: "other", request: { limit: 1 } })
  client.send({ type: "catalog", id: "C-2", request: { limit: 1 } })
  await client.until((messages) => messages.filter((m) => m.type === "catalog").length === 2)
  expect(client.messages.filter((m) => m.type === "catalog").map((m) => [m.id, (m as { provider: string }).provider])).toEqual([
    ["C-1", "other"],
    ["C-2", "simulated"],
  ])
})

test("the state says, per provider, the optional capabilities it offers in this mode: control, read-only and two different providers", async () => {
  const subscribe = () => () => undefined
  const partial: Provider = {
    subscribe,
    start: async () => "x",
    send: async () => undefined,
    reply: async () => undefined,
    interrupt: async () => undefined,
    load: async () => ({ messages: [], more: false }),
    models: async () => [],
    skills: async () => [],
    runSkill: async () => undefined,
    catalog: async () => ({ sessions: [], hidden: 0 }),
    adopt: async () => undefined,
  }
  const simulated = createSimulatedProvider(instant)
  const all = ["startSession", "sendMessage", "messageSubagents", "attachFiles", "answerRequest", "interrupt", "loadConversation", "models", "skills", "mcp", "regroup", "rename", "folder", "catalog", "import"]
  const reading = ["catalog", "import"]
  const stateOf = async (providers: Record<string, Provider>, name: string) => {
    const border = createBorder(empty().map, providers)
    const server = await startServer({ border, store: createFileStore(join(dir, `${name}.json`)), port: 0, provider: Object.keys(providers)[0], providers: Object.keys(providers) })
    running.push(server)
    const client = await connect(server.port)
    return client.messages[0] as Extract<ServerMessage, { type: "state" }>
  }
  const control = await stateOf({ simulated, partial }, "cap-control")
  expect(control.providers).toEqual(["simulated", "partial"])
  expect(control.capabilities).toEqual({
    simulated: all,
    partial: all.filter((name) => name !== "messageSubagents" && name !== "attachFiles" && name !== "regroup" && name !== "rename" && name !== "folder" && name !== "mcp"),
  })
  const readOnlyState = await stateOf({ simulated: readOnly(simulated), partial: readOnly(partial) }, "cap-reading")
  expect(readOnlyState.capabilities).toEqual({ simulated: reading, partial: reading })
  const single = await stateOf({ simulated }, "cap-single")
  expect(single.capabilities).toEqual({ simulated: all })
  expect(single).not.toHaveProperty("modes")
  const modes = [{ ref: "ask", title: "Ask" }, { ref: "free", title: "Free", danger: true as const }]
  const moded = await stateOf({ simulated, partial: { ...partial, modes } }, "cap-modes")
  expect(moded.capabilities.partial).toContain("modes")
  expect(moded.capabilities.simulated).not.toContain("modes")
  expect(moded.modes).toEqual({ partial: modes })
  const hidden = await stateOf({ partial: readOnly({ ...partial, modes }) }, "cap-modes-reading")
  expect(hidden).not.toHaveProperty("modes")
})

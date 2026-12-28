import { afterEach, expect, test } from "bun:test"
import type { MindMap } from "../../core/index"
import { createBorder } from "./border"
import { createObserver } from "./observer"
import { readOnly } from "./provider"

const day = 86_400_000
const settle = (ms = 40) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Fake = { url: string; methods: string[]; streams: () => number; drop: () => void; push: (event: unknown) => void; add: (session: Record<string, unknown>) => void; stop: () => void }

const startFake = (sessions: Record<string, unknown>[], running: string[]): Fake => {
  const methods: string[] = []
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let streams = 0
  const now = Date.now()
  const table: Record<string, Record<string, unknown>> = Object.fromEntries(
    sessions.map((s) => [s.id as string, { projectID: "p1", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/x/proj" }, ...s, time: { updated: now - (s.age as number) * day } }]),
  )
  const add = (s: Record<string, unknown>) => {
    table[s.id as string] = { projectID: "p1", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/x/proj" }, ...s, time: { updated: Date.now() - (s.age as number) * day } }
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url)
      methods.push(request.method)
      if (url.pathname === "/api/event") streams += 1
      if (url.pathname === "/api/event")
        return new Response(new ReadableStream({ start: (c) => { controller = c; c.enqueue(encoder.encode(": connected\n\n")) } }), { headers: { "content-type": "text/event-stream" } })
      if (url.pathname === "/api/model") return Response.json({ data: [{ providerID: "claude-agent", modelID: "sonnet", limit: { context: 1000 } }] })
      if (url.pathname === "/api/project") return Response.json([{ id: "p1", canonical: "/x/proj" }])
      if (url.pathname === "/api/session/active") return Response.json({ data: Object.fromEntries(running.map((id) => [id, { type: "running" }])) })
      if (url.pathname === "/api/session") {
        const data = Object.values(table).sort((a, b) => (b.time as any).updated - (a.time as any).updated)
        return Response.json({ data, cursor: { next: null } })
      }
      const found = table[url.pathname.split("/").at(-1)!]
      return found ? Response.json({ data: found }) : new Response("nope", { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    methods,
    add,
    streams: () => streams,
    drop: () => controller?.close(),
    push: (event) => controller?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    stop: () => void server.stop(true),
  }
}

let cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.forEach((fn) => fn())
  cleanup = []
})

const boot = (fake: Fake, map?: MindMap) => {
  const logs: string[] = []
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: (message) => logs.push(message) })
  const provider = readOnly(observer)
  const border = createBorder(
    map ?? { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } },
    { opencode: provider },
  )
  cleanup.push(() => observer.close!(), fake.stop)
  return { observer, border, logs, run: () => provider.observe!({ act: border.act, map: () => border.state().map }, { control: true, importDays: 7 }) }
}

const sessions = [
  { id: "ses_a", title: "root", age: 1 },
  { id: "ses_b", title: "child", parentID: "ses_a", age: 1 },
  { id: "ses_old", title: "old", age: 30 },
]

test("imports only the recent sessions, with project, parent and child, using only reads", async () => {
  const fake = startFake(sessions, ["ses_a"])
  const { border, run } = boot(fake)
  const imported = await run()
  const nodes = border.state().map.nodes
  expect(imported).toMatchObject({ groups: 1, sessions: 2, running: 1 })
  expect(nodes["project:/x/proj"]).toMatchObject({ title: "proj", parent: "root" })
  expect(nodes["agent:ses_a"]).toMatchObject({ parent: "project:/x/proj", title: "root" })
  expect(nodes["agent:ses_a"]!.agent).toMatchObject({ state: "working", model: "claude-agent/sonnet" })
  expect(nodes["agent:ses_b"]).toMatchObject({ parent: "agent:ses_a" })
  expect(nodes["agent:ses_b"]!.agent).toMatchObject({ state: "idle", role: "subagent" })
  expect(nodes["agent:ses_old"]).toBeUndefined()
  expect(new Set(fake.methods)).toEqual(new Set(["GET"]))
  expect(imported.calls.every((call) => call.startsWith("GET "))).toBe(true)
})

test("the text of the session's conversation is not imported", async () => {
  const fake = startFake(sessions, ["ses_a"])
  const { border, run, observer } = boot(fake)
  await run()
  fake.push({ type: "session.text.ended", data: { sessionID: "ses_a", text: "conversation secret" } })
  fake.push({ type: "permission.asked", data: { id: "per_1", sessionID: "ses_a", action: "shell", resources: ["ls"] } })
  await settle()
  observer.close!()
  const state = border.state()
  expect(JSON.stringify(state.conversations)).not.toContain("secret")
  expect(state.conversations["agent:ses_a"]).toEqual([{ from: "user", text: "root" }])
  expect(state.map.nodes["agent:ses_a"]!.agent!.pending).toBeUndefined()
  expect(state.map.nodes["agent:ses_a"]!.agent!.state).toBe("waiting_user")
})

test("live events change the state and context of the imported session", async () => {
  const fake = startFake(sessions, [])
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_a" } })
  fake.push({ type: "session.step.ended", data: { sessionID: "ses_a", tokens: { input: 100, output: 50, cache: { read: 100, write: 50 } } } })
  await settle()
  expect(border.state().map.nodes["agent:ses_a"]!.agent).toMatchObject({ state: "working", contextUsed: 0.3 })
})

test("a session that appears while the server is up becomes a node right away, and stays on the map after finishing", async () => {
  const fake = startFake(sessions, [])
  const { border, run } = boot(fake)
  await run()
  fake.add({ id: "ses_new", title: "new", age: 0 })
  fake.push({ type: "session.created", data: { sessionID: "ses_new", model: { providerID: "claude-agent", id: "sonnet" } } })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_new" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_new"]).toMatchObject({ parent: "project:/x/proj", title: "new" })
  expect(border.state().map.nodes["agent:ses_new"]!.agent!.state).toBe("working")
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_new" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_new"]!.agent!.state).toBe("idle")
})

test("importing again does not duplicate and respects where the node was put", async () => {
  const first = boot(startFake(sessions, []))
  await first.run()
  await first.border.act({ type: "createNode", id: "mine", parent: "project:/x/proj", title: "mine group" })
  await first.border.act({ type: "moveNode", id: "agent:ses_a", parent: "mine" })
  const kept = first.border.state().map
  first.observer.close!()
  const second = boot(startFake(sessions, ["ses_a"]), kept)
  await second.run()
  const nodes = second.border.state().map.nodes
  expect(Object.keys(nodes).sort()).toEqual(["agent:ses_a", "agent:ses_b", "mine", "project:/x/proj", "root"])
  expect(nodes["agent:ses_a"]!.parent).toBe("mine")
  expect(nodes["agent:ses_a"]!.agent!.state).toBe("working")
  expect(second.border.rejected()).toEqual([])
})

test("in read-only mode the provider offers no commands and the border refuses the actions without writing to the harness", async () => {
  const fake = startFake(sessions, ["ses_a"])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "x" })
  const actions = [
    { type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet" },
    { type: "sendMessage", id: "agent:ses_a", text: "hi" },
    { type: "interruptAgent", id: "agent:ses_a" },
    { type: "loadConversation", id: "agent:ses_a" },
  ] as const
  const errors = await Promise.all(actions.map(async (action) => {
    const result = await border.act(action)
    return result.ok ? "" : result.error
  }))
  expect(errors).toEqual([
    "provider opencode does not support starting sessions",
    "provider opencode does not support sending messages",
    "provider opencode does not support interrupting",
    "provider opencode does not support reading conversations",
  ])
  expect(new Set(fake.methods)).toEqual(new Set(["GET"]))
})

test("the todowrite task list reaches the node (the translation state is kept)", async () => {
  const fake = startFake(sessions, [])
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "session.tool.input.started", data: { sessionID: "ses_a", id: "t1", name: "todowrite" } })
  fake.push({ type: "session.tool.called", data: { sessionID: "ses_a", id: "t1", input: { todos: [{ content: "x", status: "completed" }, { content: "y", status: "pending" }] } } })
  await settle()
  expect(border.state().map.nodes["agent:ses_a"]!.agent!.tasks).toEqual([
    { title: "x", status: "done" },
    { title: "y", status: "pending" },
  ])
})

test("a running session that fell outside the pages is fetched by id", async () => {
  const fake = startFake([...sessions, { id: "ses_running", title: "running old", age: 30 }], ["ses_running"])
  const { border, run } = boot(fake)
  const imported = await run()
  expect(imported.running).toBe(1)
  expect(border.state().map.nodes["agent:ses_running"]!.agent!.state).toBe("working")
})

test("renaming the session changes the node's title live", async () => {
  const fake = startFake(sessions, [])
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "session.renamed", data: { sessionID: "ses_a", title: "automatic title" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_a"]!.title).toBe("automatic title")
})

test("a title renamed while the server was away is fixed on reimport", async () => {
  const first = boot(startFake(sessions, []))
  await first.run()
  const kept = first.border.state().map
  first.observer.close!()
  const renamed = sessions.map((s) => (s.id === "ses_a" ? { ...s, title: "renamed" } : s))
  const second = boot(startFake(renamed, []), kept)
  await second.run()
  expect(second.border.state().map.nodes["agent:ses_a"]!.title).toBe("renamed")
})

test("if the event connection drops, it reconnects with a wait, logs it and reimports what it lost", async () => {
  const fake = startFake(sessions, [])
  const { border, run, logs } = boot(fake)
  await run()
  expect(fake.streams()).toBe(1)
  fake.add({ id: "ses_lost", title: "appeared while offline", age: 0 })
  fake.drop()
  await settle(150)
  expect(fake.streams()).toBeGreaterThanOrEqual(2)
  expect(logs.some((line) => line.includes("lost") && line.includes("MV_OPENCODE_URL"))).toBe(true)
  expect(logs.some((line) => line.includes("reconnected"))).toBe(true)
  expect(border.state().map.nodes["agent:ses_lost"]).toMatchObject({ title: "appeared while offline", parent: "project:/x/proj" })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_a" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_a"]!.agent!.state).toBe("working")
})

test("an event that arrives after a subagent finished does not bring it back to working", async () => {
  const fake = startFake(sessions, [])
  const { border, run } = boot(fake)
  await run()
  const state = () => border.state().map.nodes["agent:ses_b"]!.agent!.state
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_b" } })
  await settle()
  expect(state()).toBe("working")
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  fake.push({ type: "experimental.job.updated", data: { info: { kind: "subagent", childSessionID: "ses_b", status: "completed" } } })
  await settle()
  expect(state()).toBe("done")
  fake.push({ type: "session.metadata.updated", data: { sessionID: "ses_b", metadata: {} } })
  fake.push({ type: "session.usage.updated", data: { sessionID: "ses_b", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } })
  await settle()
  expect(state()).toBe("done")
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_b" } })
  await settle()
  expect(state()).toBe("working")
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await settle()
  expect(state()).toBe("idle")
})

test("a subagent seen for the first time through an event takes its state from the harness, not from the event", async () => {
  const fake = startFake([...sessions, { id: "ses_hot", title: "hot", age: 30, parentID: "ses_a" }, { id: "ses_calm", title: "calm", age: 30, parentID: "ses_a" }], ["ses_hot"])
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "session.step.started", data: { sessionID: "ses_hot" } })
  fake.push({ type: "session.metadata.updated", data: { sessionID: "ses_calm", metadata: {} } })
  await settle()
  expect(border.state().map.nodes["agent:ses_hot"]!.agent!.state).toBe("working")
  expect(border.state().map.nodes["agent:ses_calm"]!.agent!.state).toBe("idle")
})

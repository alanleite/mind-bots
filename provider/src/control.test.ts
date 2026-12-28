import { afterEach, expect, test } from "bun:test"
import { applyAction, validateMap } from "../../core/index"
import type { Action, MindMap } from "../../core/index"
import { createBorder } from "./border"
import { createObserver } from "./observer"
import { readOnly } from "./provider"
import { parseSse } from "./sse"

const settle = (ms = 60) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Raw = Record<string, any>

type Fake = {
  url: string
  writes: { method: string; path: string; body: any }[]
  gets: string[]
  push: (event: unknown) => void
  drop: () => void
  messages: Record<string, Raw[]>
  files: Set<string>
  broken: Set<string>
  permissions: Record<string, Raw[]>
  forms: Record<string, Raw[]>
  failing: Record<string, { status: number; body: string }>
  delays: Record<string, number>
  queries: string[]
  arrived: (predicate: (queries: string[]) => boolean) => Promise<void>
  hold: (path: string) => () => void
  inFlight: (paths: string[]) => number
  add: (id: string, directory: string, parentID?: string) => void
  set: (id: string, patch: Raw | undefined) => void
  running: string[]
  stop: () => void
}

const startFake = (sessionIds: string[], running: string[]): Fake => {
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const writes: Fake["writes"] = []
  const gets: string[] = []
  const messages: Fake["messages"] = {}
  const files = new Set<string>()
  const broken = new Set<string>()
  const permissions: Fake["permissions"] = {}
  const forms: Fake["forms"] = {}
  const failing: Fake["failing"] = {}
  const delays: Fake["delays"] = {}
  const queries: string[] = []
  const arrivals: (() => void)[] = []
  const holds = new Map<string, Promise<void>>()
  const flying = new Map<string, number>()
  const info = (id: string, title: string, directory = "/x/proj"): Raw => ({
    id,
    projectID: directory === "/x/proj" ? "p1" : `p:${directory}`,
    title,
    model: { providerID: "claude-agent", id: "sonnet" },
    location: { directory },
    time: { created: Date.now(), updated: Date.now(), viewed: Date.now() },
  })
  const table: Record<string, Raw> = Object.fromEntries(sessionIds.map((id) => [id, info(id, `session ${id}`)]))
  let created = 0
  const enqueue = (event: unknown) => {
    try {
      controller?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
    } catch {}
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      queries.push(url.pathname + url.search)
      arrivals.splice(0).forEach((wake) => wake())
      flying.set(url.pathname, (flying.get(url.pathname) ?? 0) + 1)
      try {
        await holds.get(url.pathname)
        return await answer(request, url)
      } finally {
        flying.set(url.pathname, flying.get(url.pathname)! - 1)
      }
    },
  })
  const answer = async (request: Request, url: URL): Promise<Response> => {
      const parts = url.pathname.split("/")
      if (delays[url.pathname]) await settle(delays[url.pathname])
      const failure = failing[`${request.method} ${url.pathname}`]
      if (failure) {
        if (request.method !== "GET") writes.push({ method: request.method, path: url.pathname, body: JSON.parse((await request.text()) || "null") ?? undefined })
        return new Response(failure.body, { status: failure.status, headers: { "content-type": "application/json" } })
      }
      if (request.method !== "GET") {
        const text = await request.text()
        writes.push({ method: request.method, path: url.pathname, body: text === "" ? undefined : JSON.parse(text) })
        if (url.pathname === "/api/session") {
          created += 1
          const id = `ses_new${created}`
          table[id] = { ...info(id, JSON.parse(text).title, JSON.parse(text).location?.directory), ...(JSON.parse(text).model ? { model: JSON.parse(text).model } : {}) }
          if (delays["/api/session:answer"]) await settle(delays["/api/session:answer"])
          setTimeout(() => enqueue({ type: "session.created", data: { sessionID: id, title: JSON.parse(text).title } }), 0)
          return Response.json({ data: table[id] })
        }
        if (url.pathname.endsWith("/permission/per_1/reply") && url.pathname.includes("ses_falha")) return new Response("boom", { status: 500 })
        if (url.pathname.endsWith("/prompt") && delays["prompt:failure"]) {
          await settle(delays["prompt:failure"])
          return new Response("prompt refused", { status: 500 })
        }
        return new Response(null, { status: 204 })
      }
      gets.push(url.pathname)
      if (url.pathname === "/api/event")
        return new Response(
          new ReadableStream({
            start: (c) => {
              controller = c
              c.enqueue(encoder.encode(": connected\n\n"))
              queries.push("#stream-open")
              arrivals.splice(0).forEach((wake) => wake())
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      if (url.pathname === "/api/model")
        return Response.json({
          data: [
            { providerID: "claude-agent", modelID: "sonnet", limit: { context: 1000 } },
            { providerID: "opencode", modelID: "deep", name: "Deep", type: "chat", variants: [{ id: "low", settings: { reasoningEffort: "low" } }, { id: "high", settings: { reasoningEffort: "high" } }], limit: { context: 2000 } },
            { providerID: "opencode", modelID: "image", name: "Image", type: "image", variants: [] },
            { providerID: "opencode", modelID: "disabled", name: "Disabled", enabled: false, variants: [] },
          ],
        })
      if (url.pathname === "/api/project") return Response.json([{ id: "p1", canonical: "/x/proj" }])
      if (url.pathname === "/api/session/active") return Response.json({ data: Object.fromEntries(running.map((id) => [id, { type: "running" }])) })
      if (url.pathname === "/api/session") return Response.json({ data: Object.values(table), cursor: { next: null } })
      if (url.pathname === "/api/location") {
        const directory = url.searchParams.get("location[directory]")!
        if (![...files].some((file) => file.startsWith(`${directory}/`))) return Response.json({ _tag: "LocationNotFoundError" }, { status: 404 })
        return Response.json({ directory, project: { id: `p:${directory}`, directory, canonical: directory } })
      }
      if (url.pathname === "/api/fs/list") {
        if (broken.has(url.searchParams.get("path")!)) return new Response("failed", { status: 500 })
        const directory = `${url.searchParams.get("path")!.replace(/\/$/, "")}/`
        const inside = [...files].filter((file) => file.startsWith(directory) && !file.slice(directory.length).includes("/"))
        const known = directory === "/x/proj/" || Object.values(table).some((session) => `${session.location.directory}/` === directory)
        if (inside.length === 0 && !known) return Response.json({ _tag: "FileNotFoundError" }, { status: 404 })
        return Response.json({ location: { directory: "/x" }, data: inside.map((file) => ({ path: `..${file}`, type: "file" })) })
      }
      const id = parts[3]!
      if (parts[4] === "permission") return Response.json({ data: permissions[id] ?? [] })
      if (parts[4] === "form") return Response.json({ data: forms[id] ?? [] })
      if (parts[4] === "message") {
        const limit = Number(url.searchParams.get("limit"))
        if (limit > 200) return Response.json({ _tag: "InvalidRequestError" }, { status: 400 })
        const all = [...(messages[id] ?? [])].reverse()
        const start = url.searchParams.has("cursor") ? Number(url.searchParams.get("cursor")) : 0
        const data = all.slice(start, start + limit)
        return Response.json({ data, cursor: { next: String(start + data.length) } })
      }
      return table[id] ? Response.json({ data: table[id] }) : new Response("nope", { status: 404 })
  }
  return {
    url: `http://127.0.0.1:${server.port}`,
    writes,
    gets,
    messages,
    files,
    broken,
    permissions,
    forms,
    failing,
    delays,
    queries,
    arrived: (predicate) =>
      new Promise<void>((resolve) => {
        const check = () => (predicate(queries) ? resolve() : arrivals.push(check))
        check()
      }),
    hold: (path) => {
      let release: () => void = () => {}
      holds.set(path, new Promise<void>((resolve) => (release = resolve)))
      return () => {
        holds.delete(path)
        release()
      }
    },
    inFlight: (paths) => paths.reduce((sum, path) => sum + (flying.get(path) ?? 0), 0),
    add: (id, directory, parentID) => {
      table[id] = { ...info(id, `session ${id}`, directory), ...(parentID ? { parentID } : {}) }
    },
    set: (id, patch) => {
      if (patch === undefined) delete table[id]
      else table[id] = { ...table[id]!, ...patch }
    },
    running,
    push: enqueue,
    drop: () => controller?.close(),
    stop: () => void server.stop(true),
  }
}

const until = (border: { state: () => { map: MindMap }; subscribe: (listener: () => void) => () => void }, predicate: (map: MindMap) => boolean) =>
  new Promise<void>((resolve) => {
    if (predicate(border.state().map)) return resolve()
    const stop = border.subscribe(() => {
      if (!predicate(border.state().map)) return
      stop()
      resolve()
    })
  })

let marks = 0
const drain = async (fake: Fake) => {
  marks += 1
  const path = `/api/session/ses_marco${marks}`
  const handled = fake.arrived((queries) => queries.includes(path))
  fake.push({ type: "session.renamed", data: { sessionID: `ses_marco${marks}` } })
  await handled
}

const eventStreams = (fake: Fake, count: number) => fake.arrived((queries) => queries.filter((query) => query === "#stream-open").length >= count)

let cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.forEach((fn) => fn())
  cleanup = []
})

const emptyMap = (): MindMap => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

const boot = (fake: Fake, control = true, map = emptyMap()) => {
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const provider = control ? observer : readOnly(observer)
  const border = createBorder(map, { opencode: provider })
  cleanup.push(() => observer.close!(), fake.stop)
  return { observer, border, run: () => provider.observe!({ act: border.act, map: () => border.state().map }, { control, importDays: 7 }) }
}

const user = (text: string): Raw => ({ id: `msg_${text}`, type: "user", text })
const assistant = (...texts: string[]): Raw => ({ id: `msg_a_${texts[0]}`, type: "assistant", content: texts.map((text) => ({ type: "text", text })) })
const idle: Raw = { id: "msg_idle", type: "idle", outcome: "succeeded" }

const permission = (id: string, sessionID: string): Raw => ({ id, sessionID, action: "shell", resources: ["ls docs"] })

test("a permission request pending at startup appears on the node, with text in the conversation, and reimporting does not repeat it", async () => {
  const fake = startFake(["ses_p"], ["ses_p"])
  fake.permissions.ses_p = [permission("per_1", "ses_p")]
  const { border, run } = boot(fake)
  await run()
  const node = border.state().map.nodes["agent:ses_p"]!
  expect(node.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "per_1", kind: "permission" }] })
  expect(border.conversation("agent:ses_p").filter((m) => m.request)).toEqual([{ from: "agent", text: "shell ls docs", request: { id: "per_1", kind: "permission" } }])
  fake.drop()
  await settle(80)
  expect(border.conversation("agent:ses_p").filter((m) => m.request)).toHaveLength(1)
  expect(border.rejected()).toEqual([])
})

test("a question pending at startup also appears and can be answered", async () => {
  const fake = startFake(["ses_q"], ["ses_q"])
  fake.forms.ses_q = [{ id: "frm_1", sessionID: "ses_q", metadata: { kind: "question" }, fields: [{ key: "k", description: "Which units?", options: [{ label: "metric" }] }] }]
  const { border, run } = boot(fake)
  await run()
  expect(border.state().map.nodes["agent:ses_q"]!.agent!.pending).toEqual([{ id: "frm_1", kind: "question" }])
  await border.act({ type: "answerRequest", id: "agent:ses_q", requestId: "frm_1", answer: "blue" })
  expect(fake.writes).toEqual([{ method: "POST", path: "/api/session/ses_q/form/frm_1/reply", body: { answer: { k: "blue" } } }])
})

test("reading the conversation: the latest messages of the conversation, in order, with 'more' and pages of 200", async () => {
  const fake = startFake(["ses_c"], [])
  const history: Raw[] = []
  for (let i = 1; i <= 300; i++) history.push(user(`question ${i}`), assistant(`answer ${i}`, `extra ${i}`), idle)
  fake.messages.ses_c = history
  const { border, run } = boot(fake)
  await run()
  const ok = await border.act({ type: "loadConversation", id: "agent:ses_c", limit: 7 })
  expect(ok).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation("agent:ses_c")).toEqual([
    { from: "agent", text: "extra 298" },
    { from: "user", text: "question 299", harnessId: "msg_question 299" },
    { from: "agent", text: "answer 299" },
    { from: "agent", text: "extra 299" },
    { from: "user", text: "question 300", harnessId: "msg_question 300" },
    { from: "agent", text: "answer 300" },
    { from: "agent", text: "extra 300" },
  ])
  const events: unknown[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  await border.act({ type: "loadConversation", id: "agent:ses_c", limit: 500 })
  expect(events).toEqual([{ type: "conversationLoaded", id: "agent:ses_c", messages: expect.any(Array), more: true }])
  expect(border.conversation("agent:ses_c")).toHaveLength(500)
  expect(border.conversation("agent:ses_c").at(-1)).toEqual({ from: "agent", text: "extra 300" })
  expect(fake.queries.filter((query) => query.startsWith("/api/session/ses_c/message?limit=200")).length).toBe(4)
})

test("no 'more' when the session fits the limit, and the pending request enters once at the end", async () => {
  const fake = startFake(["ses_c"], ["ses_c"])
  fake.messages.ses_c = [user("hi"), assistant("hello"), idle]
  fake.permissions.ses_c = [permission("per_9", "ses_c")]
  const { border, run } = boot(fake)
  await run()
  const events: any[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  await border.act({ type: "loadConversation", id: "agent:ses_c" })
  expect(events[0].more).toBe(false)
  expect(border.conversation("agent:ses_c")).toEqual([
    { from: "user", text: "hi", harnessId: "msg_hi" },
    { from: "agent", text: "hello" },
    { from: "agent", text: "shell ls docs", request: { id: "per_9", kind: "permission" } },
  ])
})

test("message, answer and interruption reach the imported session", async () => {
  const fake = startFake(["ses_m"], ["ses_m"])
  fake.permissions.ses_m = [permission("per_1", "ses_m")]
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "sendMessage", id: "agent:ses_m", text: "continue" })
  await border.act({ type: "answerRequest", id: "agent:ses_m", requestId: "per_1", answer: "deny" })
  await border.act({ type: "interruptAgent", id: "agent:ses_m" })
  expect(fake.writes).toEqual([
    { method: "POST", path: "/api/session/ses_m/prompt", body: { text: "continue", metadata: { mindBots: "map" } } },
    { method: "POST", path: "/api/session/ses_m/permission/per_1/reply", body: { decision: "reject" } },
    { method: "POST", path: "/api/session/ses_m/interrupt", body: undefined },
  ])
})

test("a permission OpenCode can save offers always, and answering always replies always", async () => {
  const fake = startFake(["ses_m"], ["ses_m"])
  fake.permissions.ses_m = [{ ...permission("per_1", "ses_m"), save: ["ls *"] }, permission("per_2", "ses_m")]
  const { border, run } = boot(fake)
  await run()
  expect(border.state().map.nodes["agent:ses_m"]!.agent!.pending).toEqual([{ id: "per_1", kind: "permission", always: true }, { id: "per_2", kind: "permission" }])
  expect(await border.act({ type: "answerRequest", id: "agent:ses_m", requestId: "per_2", answer: "always" })).toMatchObject({ ok: false })
  await border.act({ type: "answerRequest", id: "agent:ses_m", requestId: "per_1", answer: "always" })
  expect(fake.writes).toEqual([{ method: "POST", path: "/api/session/ses_m/permission/per_1/reply", body: { decision: "always" } }])
})

test("interrupting a session stopped at a request clears the node's pending request", async () => {
  const fake = startFake(["ses_i"], ["ses_i"])
  fake.permissions.ses_i = [permission("per_1", "ses_i")]
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "interruptAgent", id: "agent:ses_i" })
  fake.push({ type: "session.execution.interrupted", data: { sessionID: "ses_i" } })
  await settle()
  const agent = border.state().map.nodes["agent:ses_i"]!.agent!
  expect(agent.state).toBe("idle")
  expect(agent.pending).toBeUndefined()
})

test("a failure to answer returns the request and records the failure in the conversation", async () => {
  const fake = startFake(["ses_falha"], ["ses_falha"])
  fake.permissions.ses_falha = [permission("per_1", "ses_falha")]
  const { border, run } = boot(fake)
  await run()
  const acted = await border.act({ type: "answerRequest", id: "agent:ses_falha", requestId: "per_1", answer: "allow" })
  expect(acted).toMatchObject({ ok: true, errors: [expect.stringContaining("500")] })
  expect(border.state().map.nodes["agent:ses_falha"]!.agent!.pending).toEqual([{ id: "per_1", kind: "permission" }])
  expect(border.conversation("agent:ses_falha").at(-1)).toMatchObject({ from: "system" })
})

const goneDirectory = "/nonexistent/worktree/gone"
const locationNotFound = {
  status: 404,
  body: JSON.stringify({ _tag: "LocationNotFoundError", location: { directory: goneDirectory }, message: `Location not found: ${goneDirectory}` }),
}

const markGone = (fake: Fake, id: string) => {
  fake.set(id, { location: { directory: goneDirectory } })
  for (const route of [`GET /api/session/${id}/permission`, `POST /api/session/${id}/prompt`, `POST /api/session/${id}/permission/per_1/reply`, `POST /api/session/${id}/form/frm_1/reply`])
    fake.failing[route] = locationNotFound
}

test("the conversation of a session whose folder vanished from the harness loads whole, with no pending request and no error", async () => {
  const fake = startFake(["ses_vanished"], [])
  markGone(fake, "ses_vanished")
  fake.messages.ses_vanished = [user("hi"), assistant("hello"), idle]
  const { border, run } = boot(fake)
  await run()
  const loaded = await border.act({ type: "loadConversation", id: "agent:ses_vanished" })
  expect(loaded).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation("agent:ses_vanished")).toEqual([
    { from: "user", text: "hi", harnessId: "msg_hi" },
    { from: "agent", text: "hello" },
  ])
})

test("startup and reconnection with a running session whose folder vanished do not break the import of the others", async () => {
  const fake = startFake(["ses_vanished", "ses_other"], ["ses_vanished", "ses_other"])
  markGone(fake, "ses_vanished")
  fake.permissions.ses_other = [permission("per_1", "ses_other")]
  const { border, run } = boot(fake)
  await run()
  const nodes = border.state().map.nodes
  expect(nodes["agent:ses_vanished"]!.agent).toMatchObject({ state: "working" })
  expect(nodes["agent:ses_vanished"]!.agent!.pending).toBeUndefined()
  expect(nodes["agent:ses_other"]!.agent!.pending).toEqual([{ id: "per_1", kind: "permission" }])
  fake.permissions.ses_other = []
  fake.drop()
  await eventStreams(fake, 2)
  await until(border, (map) => map.nodes["agent:ses_other"]!.agent!.pending === undefined)
  expect(border.rejected()).toEqual([])
})

test("another error when reading the pending requests is still an error when loading the conversation", async () => {
  const fake = startFake(["ses_a", "ses_b"], [])
  fake.failing["GET /api/session/ses_a/permission"] = { status: 404, body: JSON.stringify({ _tag: "SessionNotFoundError", sessionID: "ses_a", message: "Session not found: ses_a" }) }
  fake.failing["GET /api/session/ses_b/form"] = { status: 500, body: "failed" }
  const { border, run } = boot(fake)
  await run()
  expect(await border.act({ type: "loadConversation", id: "agent:ses_a" })).toMatchObject({ ok: true, errors: ["loadConversation: Error: GET /api/session/ses_a/permission: 404"] })
  expect(await border.act({ type: "loadConversation", id: "agent:ses_b" })).toMatchObject({ ok: true, errors: ["loadConversation: Error: GET /api/session/ses_b/form: 500"] })
})

test("sending a message to a session whose folder vanished returns a clear refusal with the path; interrupting does not fail", async () => {
  const fake = startFake(["ses_vanished"], [])
  markGone(fake, "ses_vanished")
  const { border, run } = boot(fake)
  await run()
  const sent = await border.act({ type: "sendMessage", id: "agent:ses_vanished", text: "continue" })
  expect(sent).toMatchObject({ ok: true, errors: [`sendMessage: Error: the session's folder no longer exists in the harness: ${goneDirectory}`] })
  expect(border.conversation("agent:ses_vanished").at(-1)).toMatchObject({ from: "system", text: expect.stringContaining(goneDirectory) })
  expect(await border.act({ type: "interruptAgent", id: "agent:ses_vanished" })).toMatchObject({ ok: true, errors: [] })
})

test("a new session from a node stays linked to the node and does not create a duplicate node, not even on reimport", async () => {
  const fake = startFake(["ses_old"], [])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "project:/x/proj", title: "Do this" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet" })
  await settle()
  expect(fake.writes).toEqual([
    { method: "POST", path: "/api/session", body: { title: "Do this", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/x/proj" } } },
    { method: "POST", path: "/api/session/ses_new1/prompt", body: { text: "Do this", metadata: { mindBots: "map" } } },
  ])
  const nodes = () => Object.values(border.state().map.nodes).filter((node) => node.agent)
  expect(nodes().map((node) => [node.id, node.agent!.ref, node.agent!.role])).toEqual([
    ["agent:ses_old", "ses_old", undefined],
    ["n1", "ses_new1", "lead"],
  ])
  expect(border.state().map.nodes.n1!.title).toBe("Do this")
  fake.drop()
  await settle(120)
  expect(nodes()).toHaveLength(2)
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:"))).toEqual(["agent:ses_old"])
  fake.push({ type: "session.renamed", data: { sessionID: "ses_new1", title: "New title" } })
  await settle()
  expect(border.state().map.nodes.n1!.title).toBe("Do this")
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:"))).toEqual(["agent:ses_old"])
})

test("a model the harness does not list is refused with model-unknown before writing; the node stays without an agent", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "x" })
  const acted = await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "no-slash", group: "/x/proj" })
  expect(acted).toMatchObject({ ok: false, code: "model-unknown" })
  expect(border.state().map.nodes.n1!.agent).toBeUndefined()
  expect(fake.writes).toEqual([])
})

test("in read-only mode the provider writes nothing", async () => {
  const fake = startFake(["ses_r"], [])
  const { border, run } = boot(fake, false)
  await run()
  expect(await border.act({ type: "sendMessage", id: "agent:ses_r", text: "hi" })).toEqual({ ok: false, error: "provider opencode does not support sending messages" })
  expect(await border.act({ type: "loadConversation", id: "agent:ses_r" })).toEqual({ ok: false, error: "provider opencode does not support reading conversations" })
  expect(fake.writes).toEqual([])
})

test("OpenCode: renaming the node created for a session goes through PATCH /api/session/{id} and the title only changes with session.renamed; read-only refuses without writing", async () => {
  const fake = startFake(["ses_m"], [])
  const { border, run } = boot(fake)
  await run()
  const node = "agent:ses_m"
  const before = border.state().map.nodes[node]!.title
  expect(await border.act({ type: "editTitle", id: node, title: "Renamed" })).toMatchObject({ ok: true, errors: [] })
  expect(fake.writes.at(-1)).toEqual({ method: "PATCH", path: "/api/session/ses_m", body: { title: "Renamed" } })
  expect(border.state().map.nodes[node]!.title).toBe(before)
  fake.push({ type: "session.renamed", data: { sessionID: "ses_m", title: "Renamed" } })
  await until(border, (map) => map.nodes[node]!.title === "Renamed")
  const reading = startFake(["ses_r"], [])
  const quiet = boot(reading, false)
  await quiet.run()
  expect(await quiet.border.act({ type: "editTitle", id: "agent:ses_r", title: "x" })).toEqual({ ok: false, error: "provider opencode does not support renaming sessions" })
  expect(reading.writes).toEqual([])
})

test("a session moved to another node stays there after reimporting; the title of User's node does not change", async () => {
  const fake = startFake(["ses_m"], ["ses_m"])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "project", parent: "project:/x/proj", title: "My project" })
  expect(await border.act({ type: "moveAgent", id: "agent:ses_m", to: "project" })).toMatchObject({ ok: true })
  fake.push({ type: "session.renamed", data: { sessionID: "ses_m", title: "other name" } })
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_m" } })
  await settle()
  fake.drop()
  await settle(120)
  const nodes = border.state().map.nodes
  expect(nodes.project).toMatchObject({ title: "My project", agent: { ref: "ses_m", state: "working" } })
  expect(nodes["agent:ses_m"]!.agent).toBeUndefined()
  expect(Object.values(nodes).filter((node) => node.agent?.ref === "ses_m")).toHaveLength(1)
  await border.act({ type: "sendMessage", id: "project", text: "segue" })
  expect(fake.writes.at(-1)).toEqual({ method: "POST", path: "/api/session/ses_m/prompt", body: { text: "segue", metadata: { mindBots: "map" } } })
})

test("a request answered outside the map disappears from the node, live and on reconnect", async () => {
  const fake = startFake(["ses_e"], ["ses_e"])
  fake.permissions.ses_e = [permission("per_1", "ses_e"), permission("per_2", "ses_e")]
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "permission.replied", data: { sessionID: "ses_e", requestID: "per_1", reply: "once" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_e"]!.agent!.pending).toEqual([{ id: "per_2", kind: "permission" }])
  fake.permissions.ses_e = []
  fake.drop()
  await settle(120)
  expect(border.state().map.nodes["agent:ses_e"]!.agent!.pending).toBeUndefined()
  expect(border.rejected()).toEqual([])
})

test("a turn that failed in an existing session does not end it: it stays idle and accepts the next message", async () => {
  const fake = startFake(["ses_f"], ["ses_f"])
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "session.execution.failed", data: { sessionID: "ses_f", error: { type: "api", message: "overload" } } })
  await settle()
  expect(border.state().map.nodes["agent:ses_f"]!.agent).toMatchObject({ state: "idle", activity: "turn failed: api: overload" })
  expect(await border.act({ type: "sendMessage", id: "agent:ses_f", text: "again" })).toMatchObject({ ok: true, errors: [] })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_f" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_f"]!.agent!.state).toBe("working")
})

test("a reimport that lists the session in the middle of startAgent does not create a duplicate node", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  fake.delays["/api/session/active"] = 80
  fake.delays["/api/session/ses_new1/prompt"] = 250
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "Do this" })
  fake.drop()
  await settle(30)
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  await settle(150)
  const linked = Object.values(border.state().map.nodes).filter((node) => node.agent)
  expect(linked.map((node) => node.id)).toEqual(["n1"])
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:"))).toEqual([])
})

test("free arrangement: a session and the folder node go anywhere, with no request to the harness; reimporting does not undo it and a new session enters the node that follows the folder, wherever it is", async () => {
  const fake = startFake(["ses_a", "ses_b"], [])
  fake.add("ses_c", "/y/other")
  fake.add("ses_d", "/z/third")
  const first = boot(fake)
  await first.run()
  const moves = [
    { type: "createNode", id: "middle", parent: "root", title: "plain node" },
    { type: "moveNode", id: "agent:ses_b", parent: "agent:ses_a" },
    { type: "moveNode", id: "middle", parent: "agent:ses_a" },
    { type: "moveNode", id: "project:/y/other", parent: "agent:ses_b" },
    { type: "moveNode", id: "project:/z/third", parent: "project:/x/proj" },
  ] as const
  for (const action of moves) expect(await first.border.act(action)).toMatchObject({ ok: true })
  expect(await first.border.act({ type: "moveNode", id: "agent:ses_c", parent: "middle" })).toMatchObject({ ok: true, errors: [] })
  expect(await first.border.act({ type: "moveNode", id: "agent:ses_a", parent: "root" })).toMatchObject({ ok: true, errors: [] })
  expect(fake.writes).toEqual([])
  const parents = (map: MindMap) => Object.fromEntries(Object.values(map.nodes).map((node) => [node.id, node.parent]))
  const arranged = parents(first.border.state().map)
  expect(arranged).toEqual({
    root: null,
    "project:/x/proj": "root",
    "agent:ses_a": "root",
    "agent:ses_b": "agent:ses_a",
    middle: "agent:ses_a",
    "agent:ses_c": "middle",
    "project:/y/other": "agent:ses_b",
    "project:/z/third": "project:/x/proj",
    "agent:ses_d": "project:/z/third",
  })
  fake.drop()
  await eventStreams(fake, 2)
  await drain(fake)
  expect(parents(first.border.state().map)).toEqual(arranged)
  const kept = first.border.state().map
  first.observer.close!()
  const fake2 = startFake(["ses_a", "ses_b"], [])
  fake2.add("ses_c", "/y/other")
  fake2.add("ses_d", "/z/third")
  const second = (() => {
    const observer = createObserver({ baseUrl: fake2.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
    const border = createBorder(kept, { opencode: observer })
    cleanup.push(() => observer.close!(), fake2.stop)
    return { observer, border }
  })()
  await second.observer.observe!({ act: second.border.act, map: () => second.border.state().map }, { control: true, importDays: 7 })
  expect(parents(second.border.state().map)).toEqual(arranged)
  fake2.add("ses_new_other", "/y/other")
  fake2.add("ses_new_third", "/z/third")
  fake2.push({ type: "session.created", data: { sessionID: "ses_new_other" } })
  fake2.push({ type: "session.created", data: { sessionID: "ses_new_third" } })
  await until(second.border, (map) => "agent:ses_new_other" in map.nodes && "agent:ses_new_third" in map.nodes)
  await drain(fake2)
  const after = parents(second.border.state().map)
  expect(after["agent:ses_new_other"]).toBe("project:/y/other")
  expect(after["agent:ses_new_third"]).toBe("project:/z/third")
  expect(Object.keys(after)).toHaveLength(Object.keys(arranged).length + 2)
  expect(second.border.rejected()).toEqual([])
})

test("a reimport that lists the session before the creation response arrives does not create a duplicate node", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  fake.delays["/api/session:answer"] = 200
  fake.delays["/api/session/active"] = 80
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "Do this" })
  fake.drop()
  await settle(30)
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  await settle(150)
  expect(Object.values(border.state().map.nodes).filter((node) => node.agent).map((node) => node.id)).toEqual(["n1"])
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:"))).toEqual([])
})

test("a question cancelled in the harness leaves the node; answering one of two permissions keeps the node waiting", async () => {
  const fake = startFake(["ses_c"], ["ses_c"])
  fake.permissions.ses_c = [permission("per_1", "ses_c"), permission("per_2", "ses_c")]
  fake.forms.ses_c = [{ id: "frm_1", sessionID: "ses_c", metadata: { kind: "question" }, fields: [{ key: "k", description: "Cor?" }] }]
  const { border, run } = boot(fake)
  await run()
  fake.push({ type: "form.cancelled", data: { id: "frm_1", sessionID: "ses_c" } })
  fake.push({ type: "permission.replied", data: { sessionID: "ses_c", requestID: "per_1", reply: "once" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_c"]!.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "per_2", kind: "permission" }] })
})

test("a session recorded as failed goes back to idle when imported in control mode and accepts a message", async () => {
  const fake = startFake(["ses_f"], [])
  const map: MindMap = {
    rootId: "root",
    nodes: {
      ...emptyMap().nodes,
      "agent:ses_f": {
        id: "agent:ses_f",
        parent: "root",
        order: 1,
        title: "session ses_f",
        agent: { ref: "ses_f", role: "orchestrator", provider: "opencode", model: "claude-agent/sonnet", state: "failed", contextUsed: 0, activity: "api: error" },
      },
    },
  }
  const { border, run } = boot(fake, true, map)
  await run()
  expect(border.state().map.nodes["agent:ses_f"]!.agent!.state).toBe("idle")
  expect(await border.act({ type: "sendMessage", id: "agent:ses_f", text: "again" })).toMatchObject({ ok: true, errors: [] })
})

test("an OpenCode child session enters as a fixed subagent of the parent session: it does not leave it, the parent goes anywhere", async () => {
  const fake2 = startFake(["ses_parent"], [])
  const { border, run } = boot(fake2)
  await run()
  fake2.add("ses_child", "/x/proj", "ses_parent")
  fake2.push({ type: "session.created", data: { sessionID: "ses_child", parentID: "ses_parent", title: "child" } })
  await settle()
  const child = border.state().map.nodes["agent:ses_child"]!
  expect(child.parent).toBe("agent:ses_parent")
  expect(child.agent!.owner).toBe("ses_parent")
  await border.act({ type: "createNode", id: "other", parent: "project:/x/proj", title: "other" })
  expect(await border.act({ type: "moveNode", id: "agent:ses_child", parent: "other" })).toMatchObject({ ok: false, error: expect.stringContaining("belongs to session") })
  expect(await border.act({ type: "moveNode", id: "agent:ses_parent", parent: "other" })).toMatchObject({ ok: true })
  expect(border.state().map.nodes["agent:ses_child"]!.parent).toBe("agent:ses_parent")
})

test("a session that changes project in the harness: the facts follow, the position stays (pending decision by User)", async () => {
  const fake = startFake(["ses_m"], [])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "mine", parent: "project:/x/proj", title: "my place" })
  await border.act({ type: "moveNode", id: "agent:ses_m", parent: "mine" })
  expect(border.state().map.nodes["agent:ses_m"]!.agent!.harness).toMatchObject({ group: { key: "/x/proj", title: "proj" }, lastActivity: expect.any(Number) })
  fake.add("ses_m", "/y/new")
  fake.push({ type: "session.moved", data: { sessionID: "ses_m", projectID: "p:/y/new", location: { directory: "/y/new" } } })
  await settle()
  const node = border.state().map.nodes["agent:ses_m"]!
  expect(node.agent!.harness).toMatchObject({ group: { key: "/y/new", title: "new" }, lastActivity: expect.any(Number) })
  expect(node.parent).toBe("mine")
  expect(border.state().map.nodes["project:/y/new"]).toBeUndefined()
})

test("a session started by the map is born with the last activity and its node cannot be deleted", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "Do this" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  expect(border.state().map.nodes.n1!.agent!.harness).toMatchObject({ group: { key: "/x/proj", title: "proj" }, lastActivity: expect.any(Number) })
  expect(await border.act({ type: "removeNode", id: "n1" })).toMatchObject({ ok: false })
  expect(fake.writes.filter((write) => write.path.endsWith("/interrupt"))).toEqual([])
})

test("a child imported before the parent session is adopted when the parent enters the map", async () => {
  const fake = startFake([], [])
  fake.add("ses_child", "/x/proj", "ses_parent")
  const { border, run } = boot(fake)
  await run()
  expect(border.state().map.nodes["agent:ses_child"]).toMatchObject({ parent: "project:/x/proj", agent: { harness: { parent: "ses_parent", fixed: true } } })
  expect(border.state().map.nodes["agent:ses_child"]!.agent!.owner).toBeUndefined()
  fake.add("ses_parent", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_parent" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_child"]).toMatchObject({ parent: "agent:ses_parent", agent: { owner: "ses_parent" } })
})

test("a session whose first prompt failed does not become an empty node when the reconnection lists it in the middle of start", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  fake.delays["prompt:failure"] = 150
  fake.delays["/api/session/active"] = 60
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "Do this" })
  const starting = border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  await settle(20)
  fake.drop()
  expect(await starting).toMatchObject({ ok: true, errors: [expect.stringContaining("prompt refused")] })
  await settle(150)
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:"))).toEqual([])
  expect(border.state().map.nodes.n1!.agent).toBeUndefined()
})

test("last activity: comes from the harness on import, follows the ends of turns through events and is corrected on reimport", async () => {
  const fake = startFake(["ses_t"], [])
  const { border, run } = boot(fake)
  await run()
  const first = border.state().map.nodes["agent:ses_t"]!.agent!.harness!.lastActivity!
  expect(first).toBeGreaterThan(0)
  fake.push({ type: "session.execution.started", created: first + 5000, data: { sessionID: "ses_t" } })
  fake.push({ type: "session.text.ended", created: first + 6000, data: { sessionID: "ses_t", text: "hi" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_t"]!.agent!.harness!.lastActivity).toBe(first + 5000)
  fake.push({ type: "session.execution.succeeded", created: first + 9000, data: { sessionID: "ses_t" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_t"]!.agent!.harness).toEqual({ group: { key: "/x/proj", title: "proj" }, folder: "/x/proj", lastActivity: first + 9000, interaction: { human: true, viewedAt: expect.any(Number) } })
  fake.drop()
  await settle(120)
  expect(border.state().map.nodes["agent:ses_t"]!.agent!.harness!.lastActivity).toBeGreaterThanOrEqual(first)
})

test("opening or cancelling a question updates the last activity; a session started by the map is born with it", async () => {
  const fake = startFake(["ses_q"], ["ses_q"])
  const { border, run } = boot(fake)
  await run()
  const at = border.state().map.nodes["agent:ses_q"]!.agent!.harness!.lastActivity! + 7000
  fake.push({ type: "form.created", created: at, data: { form: { id: "frm_9", sessionID: "ses_q", metadata: { kind: "question" }, fields: [{ key: "k", description: "?" }] } } })
  await settle()
  expect(border.state().map.nodes["agent:ses_q"]!.agent!.harness!.lastActivity).toBe(at)
  fake.push({ type: "form.cancelled", created: at + 1000, data: { id: "frm_9", sessionID: "ses_q" } })
  await settle()
  expect(border.state().map.nodes["agent:ses_q"]!.agent!.harness!.lastActivity).toBe(at + 1000)
  await border.act({ type: "createNode", id: "n1", parent: "project:/x/proj", title: "x" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet" })
  expect(border.state().map.nodes.n1!.agent!.harness!.lastActivity).toEqual(expect.any(Number))
})

const empty = (fake: Fake) => {
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(emptyMap(), { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  return { observer, border, run: () => observer.observe!({ act: border.act, map: () => border.state().map }, { control: true }) }
}

const scenario = () => {
  const fake = startFake(["ses_a", "ses_b"], ["ses_a"])
  fake.add("ses_a1", "/x/proj", "ses_a")
  fake.add("ses_a2", "/x/proj", "ses_a")
  fake.add("ses_c", "/y/other")
  return fake
}

test("OpenCode: by default the map starts empty and a session that shows up on its own does not become a node", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  expect(await run()).toMatchObject({ sessions: 0 })
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
  fake.add("ses_new", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new" } })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_new" } })
  await drain(fake)
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
  expect(fake.writes).toEqual([])
})

test("OpenCode: catalog of groups (top-level sessions and last activity) and of the sessions of a group, with state and subagents", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  const root = await border.catalog("opencode", {})
  expect(root.groups!.map((group) => [group.key, group.title, group.sessions]).sort()).toEqual([
    ["/x/proj", "proj", 2],
    ["/y/other", "other", 1],
  ])
  const page = await border.catalog("opencode", { group: "/x/proj", limit: 1 })
  expect(page.sessions).toHaveLength(1)
  expect(page.next).toEqual(expect.any(String))
  const all = [...page.sessions, ...(await border.catalog("opencode", { group: "/x/proj", limit: 1, cursor: page.next })).sessions]
  expect(all.map((session) => [session.ref, session.state, session.subagents]).sort()).toEqual([
    ["ses_a", "working", 2],
    ["ses_b", "idle", 0],
  ])
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
})

test("OpenCode: importing a session brings it and the subagents under the given node, and a new subagent of it enters on its own", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "createNode", id: "mine", parent: "root", title: "mine" })
  expect(await border.act({ type: "importSession", provider: "opencode", ref: "ses_a", under: "mine" })).toMatchObject({ ok: true, errors: [] })
  const nodes = border.state().map.nodes
  expect(nodes["project:/x/proj"]).toMatchObject({ parent: "mine", folder: "/x/proj" })
  expect(nodes["project:/x/proj"]!.followed).toBeUndefined()
  expect(nodes["agent:ses_a"]!.parent).toBe("project:/x/proj")
  expect([nodes["agent:ses_a1"]!.parent, nodes["agent:ses_a2"]!.parent]).toEqual(["agent:ses_a", "agent:ses_a"])
  expect(nodes["agent:ses_a1"]!.agent!.owner).toBe("ses_a")
  expect(nodes["agent:ses_b"]).toBeUndefined()
  fake.add("ses_a3", "/x/proj", "ses_a")
  fake.push({ type: "session.created", data: { sessionID: "ses_a3", parentID: "ses_a" } })
  fake.add("ses_sibling", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_sibling" } })
  await drain(fake)
  expect(border.state().map.nodes["agent:ses_a3"]!.parent).toBe("agent:ses_a")
  expect(border.state().map.nodes["agent:ses_sibling"]).toBeUndefined()
})

test("OpenCode: importing a group creates the group node and brings the sessions; a new session of that group starts entering on its own", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  expect(await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })).toMatchObject({ ok: true, errors: [] })
  const nodes = border.state().map.nodes
  expect(nodes["project:/x/proj"]).toMatchObject({ parent: "root", title: "proj" })
  expect(["agent:ses_a", "agent:ses_b"].map((id) => nodes[id]!.parent)).toEqual(["project:/x/proj", "project:/x/proj"])
  expect(nodes["agent:ses_a1"]!.parent).toBe("agent:ses_a")
  expect(nodes["agent:ses_c"]).toBeUndefined()
  fake.add("ses_new", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new" } })
  fake.add("ses_other", "/y/other")
  fake.push({ type: "session.created", data: { sessionID: "ses_other" } })
  await drain(fake)
  expect(border.state().map.nodes["agent:ses_new"]!.parent).toBe("project:/x/proj")
  expect(border.state().map.nodes["agent:ses_other"]).toBeUndefined()
  expect(fake.writes).toEqual([])
})

test("OpenCode: unfollowing removes from the map without touching the harness; later events are ignored and reimporting does not bring it back", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  expect(await border.act({ type: "untrack", id: "agent:ses_b" })).toMatchObject({ ok: true })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_b" } })
  await drain(fake)
  fake.drop()
  await eventStreams(fake, 2)
  await drain(fake)
  expect(Object.keys(border.state().map.nodes)).toEqual(["root", "project:/x/proj"])
  expect(border.rejected()).toEqual([])
  expect(fake.writes).toEqual([])
})

test("OpenCode: on starting again, the imported group and session are followed again and the rest are not", async () => {
  const fake = scenario()
  const first = empty(fake)
  await first.run()
  await first.border.act({ type: "importSession", provider: "opencode", ref: "ses_c" })
  const kept = first.border.state().map
  first.observer.close!()
  const fake2 = scenario()
  const observer = createObserver({ baseUrl: fake2.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(kept, { opencode: observer })
  cleanup.push(() => observer.close!(), fake2.stop)
  expect(await observer.observe!({ act: border.act, map: () => border.state().map }, { control: true })).toMatchObject({ sessions: 1 })
  expect(Object.keys(border.state().map.nodes).sort()).toEqual(["agent:ses_c", "project:/y/other", "root"])
})

test("OpenCode: main catalog, search by title and group, and a session imported from outside the list", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  const main = await border.catalog("opencode", { limit: 8 })
  expect(main.sessions.map((session) => session.ref).sort()).toEqual(["ses_a", "ses_b", "ses_c"])
  expect(main.sessions.find((session) => session.ref === "ses_a")).toMatchObject({ group: { key: "/x/proj", title: "proj" }, state: "working", subagents: 2 })
  const byGroup = await border.catalog("opencode", { search: "oth", limit: 8 })
  expect(byGroup.groups!.map((group) => group.key)).toEqual(["/y/other"])
  expect(byGroup.sessions.map((session) => session.ref)).toEqual(["ses_c"])
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_c" })
  expect((await border.catalog("opencode", { search: "oth" })).sessions).toEqual([])
})

test("OpenCode: an unfollowed session that changes project does not enter the map", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  fake.add("ses_b", "/y/other")
  fake.push({ type: "session.moved", data: { sessionID: "ses_b", projectID: "p:/y/other", location: { directory: "/y/other" } } })
  await drain(fake)
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
})

test("OpenCode: a session started on a node inside a group is born in that project's folder and the node shows the group", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.act({ type: "createNode", id: "idea", parent: "project:/x/proj", title: "new task" })
  await border.act({ type: "startAgent", id: "idea", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  expect(fake.writes.find((write) => write.path === "/api/session")!.body).toEqual({ title: "new task", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/x/proj" } })
  expect(border.state().map.nodes.idea!.agent!.harness!.group).toEqual({ key: "/x/proj", title: "proj" })
  await border.act({ type: "createNode", id: "loose", parent: "root", title: "without group" })
  const writes = fake.writes.length
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "opencode", model: "claude-agent/sonnet" })).toMatchObject({ ok: false, code: "group-required" })
  expect(fake.writes).toHaveLength(writes)
})

test("OpenCode: importing the session does not wait for the scan; what the session cites in a new turn enters at the end of the turn, without reimporting", async () => {
  const fake = scenario()
  fake.files.add("/x/proj/docs/plan.md")
  fake.files.add("/x/proj/docs/new.md")
  fake.files.add("/x/proj/src/a.ts")
  fake.messages.ses_b = [
    user("read https://example.com/specification and docs/plan.md"),
    { id: "m2", type: "assistant", content: [{ type: "tool", name: "write", state: { status: "completed", input: { path: "/x/proj/src/a.ts" } } }, { type: "tool", name: "shell", state: { status: "completed", input: { command: "curl http://127.0.0.1:9/x" } } }] },
  ]
  const release = fake.hold("/api/session/ses_b/message")
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  expect(border.state().map.nodes["agent:ses_b"]!.references).toBeUndefined()
  release()
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 2)
  expect(border.state().map.nodes["agent:ses_b"]!.references).toEqual([
    { kind: "link", title: "example.com/specification", target: "https://example.com/specification", origin: "harness" },
    { kind: "file", title: "docs/plan.md", target: "/x/proj/docs/plan.md", origin: "harness" },
  ])
  fake.messages.ses_b.push({ id: "m3", type: "assistant", content: [{ type: "text", text: "done, see https://docs.new.dev/x and `docs/new.md`." }] })
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 4)
  expect(border.state().map.nodes["agent:ses_b"]!.references!.map((reference) => reference.target)).toEqual([
    "https://example.com/specification",
    "/x/proj/docs/plan.md",
    "https://docs.new.dev/x",
    "/x/proj/docs/new.md",
  ])
})

test("OpenCode: deleting a recognized reference does not bring it back in a new turn, reimport or check; adding it by hand does", async () => {
  const fake = scenario()
  fake.messages.ses_b = [user("see https://a.dev e https://b.dev")]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 2)
  const index = border.state().map.nodes["agent:ses_b"]!.references!.findIndex((reference) => reference.target === "https://a.dev")
  await border.act({ type: "removeReference", id: "agent:ses_b", index })
  fake.messages.ses_b.push(user("e https://c.dev"))
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 2 && map.nodes["agent:ses_b"]!.references!.some((reference) => reference.target === "https://c.dev"))
  fake.set("ses_b", { time: { updated: Date.now() + 1 } })
  await border.check()
  const reconnected = eventStreams(fake, 2)
  fake.drop()
  await reconnected
  await border.check()
  fake.messages.ses_b.push(user("marco https://marco.dev"))
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await until(border, (map) => map.nodes["agent:ses_b"]!.references!.some((reference) => reference.target === "https://marco.dev"))
  await border.act({ type: "removeReference", id: "agent:ses_b", index: 2, target: "https://marco.dev" })
  expect(border.state().map.nodes["agent:ses_b"]!.references!.map((reference) => reference.target)).toEqual(["https://b.dev", "https://c.dev"])
  expect(border.state().map.nodes["agent:ses_b"]!.dismissedReferences).toEqual(["https://a.dev", "https://marco.dev"])
  await border.act({ type: "addReference", id: "agent:ses_b", reference: { kind: "link", title: "a", target: "https://a.dev" } })
  expect(border.state().map.nodes["agent:ses_b"]!.references!.at(-1)).toEqual({ kind: "link", title: "a", target: "https://a.dev", origin: "user" })
  expect(border.state().map.nodes["agent:ses_b"]!.dismissedReferences).toEqual(["https://marco.dev"])
})

test("OpenCode: a folder that could not be read does not remove the reference; at the next check the session is read again", async () => {
  const fake = scenario()
  fake.files.add("/x/proj/docs/a.md")
  fake.messages.ses_b = [user("see docs/a.md")]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 1)
  fake.broken.add("/x/proj/docs")
  fake.messages.ses_b.push(user("e https://b.dev"))
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await until(border, (map) => (map.nodes["agent:ses_b"]!.references?.length ?? 0) === 2)
  expect(border.state().map.nodes["agent:ses_b"]!.references!.map((reference) => reference.target)).toEqual(["/x/proj/docs/a.md", "https://b.dev"])
  const reads = () => fake.queries.filter((query) => query.startsWith("/api/session/ses_b/message")).length
  const before = reads()
  await border.check()
  await fake.arrived(() => reads() > before)
})

test("OpenCode: a slot opened by deleting is filled at the check, without the session changing and without rereading the conversation", async () => {
  const fake = scenario()
  fake.messages.ses_b = [user(Array.from({ length: 13 }, (_, i) => `https://l.dev/${i}`).join(" "))]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await until(border, (map) => map.nodes["agent:ses_b"]!.moreReferences === 1)
  await border.act({ type: "removeReference", id: "agent:ses_b", index: 0 })
  const reads = fake.queries.filter((query) => query.startsWith("/api/session/ses_b/message")).length
  await border.check()
  await until(border, (map) => map.nodes["agent:ses_b"]!.references!.length === 12 && map.nodes["agent:ses_b"]!.moreReferences === undefined)
  expect(fake.queries.filter((query) => query.startsWith("/api/session/ses_b/message")).length).toBe(reads)
})

test("OpenCode: at startup, an old map loses the recognized references that fail the criterion and keeps what the session never cited", async () => {
  const fake = scenario()
  fake.messages.ses_b = [
    user("see https://valid.dev"),
    { id: "m2", type: "assistant", content: [{ type: "text", text: "run\n```\ncurl http://localhost:3000\n```" }, { type: "tool", name: "read", state: { status: "completed", input: { path: "/x/proj/AGENTS.md" } } }] },
  ]
  const legacy = (target: string, kind: "file" | "link" = "link") => ({ kind, title: target, target })
  const map: MindMap = {
    rootId: "root",
    nodes: {
      ...emptyMap().nodes,
      "project:/x/proj": { id: "project:/x/proj", parent: "root", order: 0, title: "proj", side: "right", folder: "/x/proj" },
      "agent:ses_b": {
        id: "agent:ses_b",
        parent: "project:/x/proj",
        order: 0,
        title: "session ses_b",
        references: [legacy("/x/proj/AGENTS.md", "file"), legacy("http://localhost:3000"), legacy("https://valid.dev"), legacy("https://hand-added.dev")],
        agent: { ref: "ses_b", provider: "opencode", model: "claude-agent/sonnet", state: "idle", contextUsed: 0, harness: { group: { key: "/x/proj", title: "proj" } } },
      },
    },
  }
  const { border, run } = boot(fake, true, map)
  await run()
  await until(border, (current) => current.nodes["agent:ses_b"]!.references!.length === 2)
  expect(border.state().map.nodes["agent:ses_b"]!.references).toEqual([
    { kind: "link", title: "https://valid.dev", target: "https://valid.dev", origin: "harness" },
    { kind: "link", title: "https://hand-added.dev", target: "https://hand-added.dev", origin: "user" },
  ])
})

test("OpenCode: a session that changes project in the harness stays where User put it, with what hangs from it; the facts show the new project", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.act({ type: "importGroup", provider: "opencode", key: "/y/other" })
  await border.act({ type: "createNode", id: "note", parent: "agent:ses_b", title: "User's note" })
  await border.act({ type: "addReference", id: "agent:ses_b", reference: { kind: "link", title: "mine link", target: "https://my.link" } })
  fake.add("ses_b", "/y/other")
  fake.push({ type: "session.moved", data: { sessionID: "ses_b", projectID: "p:/y/other", location: { directory: "/y/other" } } })
  await drain(fake)
  const nodes = border.state().map.nodes
  expect(nodes["agent:ses_b"]).toMatchObject({ parent: "project:/x/proj", references: [{ target: "https://my.link" }], agent: { harness: { group: { key: "/y/other" }, folder: "/y/other" } } })
  expect(nodes.note!.parent).toBe("agent:ses_b")
})

test("OpenCode read-only: dragging a session under another folder only changes the place; changing the folder is refused because the provider does not support it", async () => {
  const fake = scenario()
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const provider = readOnly(observer)
  const border = createBorder(emptyMap(), { opencode: provider })
  cleanup.push(() => observer.close!(), fake.stop)
  await provider.observe!({ act: border.act, map: () => border.state().map }, { control: false })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.act({ type: "importGroup", provider: "opencode", key: "/y/other" })
  expect(await border.act({ type: "moveNode", id: "agent:ses_b", parent: "project:/y/other" })).toMatchObject({ ok: true, errors: [] })
  expect(await border.act({ type: "changeFolder", id: "agent:ses_b", folder: "/y/other" })).toEqual({ ok: false, error: "provider opencode does not support changing a session's folder; start a new session in that folder" })
  expect(fake.writes).toEqual([])
})

test("OpenCode: limit of 12 recognized references not counting User's; the rest becomes moreReferences", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await border.act({ type: "addReference", id: "agent:ses_b", reference: { kind: "link", title: "do User", target: "https://user.dev" } })
  fake.messages.ses_b = [{ id: "m1", type: "assistant", content: [{ type: "text", text: Array.from({ length: 20 }, (_, i) => `https://l.com/${i}`).join(" ") }] }]
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await until(border, (map) => map.nodes["agent:ses_b"]!.moreReferences !== undefined)
  const node = border.state().map.nodes["agent:ses_b"]!
  expect(node.references).toHaveLength(13)
  expect(node.references![0]!.target).toBe("https://user.dev")
  expect(node.moreReferences).toBe(8)
})

test("OpenCode: a session started by the map is also scanned", async () => {
  const fake = scenario()
  fake.messages.ses_new1 = [user("base: https://initial.request/doc")]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "do" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  await until(border, (map) => map.nodes.n1!.references !== undefined)
  expect(border.state().map.nodes.n1!.references).toEqual([{ kind: "link", title: "initial.request/doc", target: "https://initial.request/doc", origin: "harness" }])
})

test("check on OpenCode: fixes title, group and missing session on its own, without touching the state or the place of a session already on the map; reports a node whose session vanished", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.act({ type: "importGroup", provider: "opencode", key: "/y/other" })
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  await border.act({ type: "moveNode", id: "project:/y/other", parent: "agent:ses_b" })
  fake.set("ses_b", { title: "new title", projectID: "p:/y/other", location: { directory: "/y/other" } })
  fake.running.splice(0, fake.running.length)
  fake.add("ses_d", "/x/proj")
  fake.set("ses_c", undefined)
  const report = await border.check()
  expect(border.state().map.nodes["agent:ses_a"]!.agent!.state).toBe("working")
  expect(report.fixed).toEqual([
    '"new title": title "session ses_b" → "new title"; group proj → other',
    '"session ses_d": the session entered the map',
  ])
  expect(report.issues).toEqual([
    'node "session ses_c" points to session ses_c, which does not exist in OpenCode; stop following it or move the link to another session',
  ])
  expect(border.state().map.nodes["agent:ses_b"]!.parent).toBe("project:/x/proj")
  expect(border.state().map.nodes["agent:ses_d"]!.parent).toBe("project:/x/proj")
  expect(await border.check()).toEqual({ fixed: [], issues: report.issues })
})

test("check on OpenCode: what the startup reimport fixed enters the next report, once; nothing changes place", async () => {
  const fake = scenario()
  const first = empty(fake)
  await first.run()
  await first.border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await first.border.act({ type: "importGroup", provider: "opencode", key: "/y/other" })
  expect(await first.border.act({ type: "moveNode", id: "agent:ses_b", parent: "agent:ses_a" })).toMatchObject({ ok: true })
  const saved = first.border.state().map
  first.observer.close!()
  fake.set("ses_b", { title: "renamed while the server was stopped" })
  fake.set("ses_a", { projectID: "p:/y/other", location: { directory: "/y/other" } })
  fake.running.splice(0, fake.running.length)
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(saved, { opencode: observer })
  cleanup.push(() => observer.close!())
  await observer.observe!(border.host, { control: true })
  expect((await border.check()).fixed.sort()).toEqual([
    '"renamed while the server was stopped": title "session ses_b" → "renamed while the server was stopped"',
    '"session ses_a": state working → idle; group proj → other',
  ])
  expect(border.state().map.nodes["agent:ses_b"]!.parent).toBe("agent:ses_a")
  expect(border.state().map.nodes["agent:ses_a"]!.parent).toBe("project:/x/proj")
  expect((await border.check()).fixed).toEqual([])
})

const watchedEvents = () => {
  let read = 0
  const waiters: (() => void)[] = []
  const transport = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await fetch(input, init)
    if (!String(input).endsWith("/api/event")) return response
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const body = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          const { done, value } = await reader.read()
          if (done) return controller.close()
          controller.enqueue(value)
          const parsed = parseSse(buffer + decoder.decode(value, { stream: true }))
          buffer = parsed.rest
          read += parsed.events.length
          waiters.splice(0).forEach((wake) => wake())
        },
        cancel: () => reader.cancel(),
      },
      { highWaterMark: 0 },
    )
    return new Response(body, { status: response.status, headers: response.headers })
  }) as typeof fetch
  const queued = async (count: number) => {
    await new Promise<void>((resolve) => {
      const check = () => (read >= count ? resolve() : waiters.push(check))
      check()
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return { transport, queued, read: () => read }
}

test("check on OpenCode during a turn: does not write to the harness, does not publish the state of an old snapshot, and the turn events queued during it apply afterwards, in order", async () => {
  const fake = scenario()
  const events = watchedEvents()
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined, fetch: events.transport })
  const border = createBorder(emptyMap(), { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  await observer.observe!(border.host, { control: true })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await drain(fake)
  const state = () => border.state().map.nodes["agent:ses_a"]!.agent!.state
  expect(state()).toBe("working")
  const actives = () => fake.queries.filter((query) => query === "/api/session/active").length
  const before = actives()
  const release = fake.hold("/api/session/active")
  const checking = border.check()
  await fake.arrived(() => actives() === before + 1)
  fake.running.splice(0, fake.running.length)
  const read = events.read()
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_a" } })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_a" } })
  await events.queued(read + 2)
  const changes: string[] = []
  border.subscribe((batch) => batch.forEach((event) => event.type === "nodeChanged" && event.id === "agent:ses_a" && event.changes.agent && changes.push(event.changes.agent.state)))
  release()
  expect((await checking).fixed).toEqual([])
  expect(changes).toEqual([])
  await drain(fake)
  expect(changes.filter((change, index) => change !== changes[index - 1])).toEqual(["idle", "working"])
  expect(state()).toBe("working")
  expect(fake.writes).toEqual([])
})

test("check and import on OpenCode, in control mode, do not swap failed for idle nor bring an open request of a session already on the map; startup does both", async () => {
  const fake = scenario()
  const first = empty(fake)
  await first.run()
  await first.border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await first.border.act({ type: "importSession", provider: "opencode", ref: "ses_a" })
  fake.permissions.ses_a = [permission("per_7", "ses_a")]
  first.observer.close!()
  const saved = first.border.state().map
  let map: MindMap = { ...saved, nodes: { ...saved.nodes, "agent:ses_b": { ...saved.nodes["agent:ses_b"]!, agent: { ...saved.nodes["agent:ses_b"]!.agent!, state: "failed" } } } }
  const host = {
    act: async (action: Action) => {
      const result = applyAction(map, action)
      if (result.ok) map = result.map
      return result
    },
    map: () => map,
  }
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  cleanup.push(() => observer.close!())
  const emitted: unknown[] = []
  observer.subscribe((event) => emitted.push(event))
  await observer.observe!(host, { control: true })
  expect(emitted).toContainEqual({ type: "agentStateChanged", agentRef: "ses_b", state: "idle" })
  expect(emitted).toContainEqual(expect.objectContaining({ type: "agentAsked", agentRef: "ses_a", requestId: "per_7" }))
  emitted.length = 0
  await observer.check!(host)
  await observer.adopt!(host, { group: "/x/proj", under: "root" })
  const touched = (ref: string) => emitted.filter((event) => ["agentStateChanged", "agentAsked"].includes((event as { type: string }).type) && (event as { agentRef: string }).agentRef === ref)
  expect([...touched("ses_b"), ...touched("ses_a")]).toEqual([])
})

test("OpenCode: document scans run one at a time, each read counted until the end of the body", async () => {
  const fake = scenario()
  const held: { path: string; release: () => void }[] = []
  const heldWaiters: (() => void)[] = []
  let outstanding = 0
  let most = 0
  const transport = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (!(url.pathname.endsWith("/message") && url.searchParams.get("limit") === "50")) return fetch(input, init)
    outstanding += 1
    most = Math.max(most, outstanding)
    await new Promise<void>((resolve) => {
      held.push({ path: url.pathname, release: resolve })
      heldWaiters.splice(0).forEach((wake) => wake())
    })
    const response = await fetch(input, init)
    const text = await response.text()
    outstanding -= 1
    return new Response(text, { status: response.status, headers: response.headers })
  }) as typeof fetch
  const nextHeld = () => new Promise<void>((resolve) => (held.length > 0 ? resolve() : heldWaiters.push(resolve)))
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => Promise.resolve(), log: () => undefined, fetch: transport })
  const border = createBorder(emptyMap(), { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  await observer.observe!(border.host, { control: true })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  const scanned: string[] = []
  while (scanned.length < 4) {
    await nextHeld()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(held).toHaveLength(1)
    const next = held.shift()!
    scanned.push(next.path)
    next.release()
  }
  expect(scanned.sort()).toEqual(["ses_a", "ses_a1", "ses_a2", "ses_b"].map((id) => `/api/session/${id}/message`))
  expect(most).toBe(1)
})

test("OpenCode: importing a loose session brings its project as a place, without following the project; following later makes the next one enter; unfollowing keeps those already there", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "createNode", id: "target", parent: "root", title: "target" })
  expect(await border.act({ type: "importSession", provider: "opencode", ref: "ses_b", under: "target" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["project:/x/proj"]).toMatchObject({ parent: "target", title: "proj", folder: "/x/proj" })
  expect(border.state().map.nodes["project:/x/proj"]!.followed).toBeUndefined()
  expect(border.state().map.nodes["agent:ses_b"]!.parent).toBe("project:/x/proj")
  expect(await border.act({ type: "importSession", provider: "opencode", ref: "ses_a" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:ses_a"]!.parent).toBe("project:/x/proj")
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("project:"))).toEqual(["project:/x/proj"])
  fake.add("ses_new1x", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new1x" } })
  await drain(fake)
  expect(border.state().map.nodes["agent:ses_new1x"]).toBeUndefined()
  expect(await border.check()).toMatchObject({ fixed: [], issues: [], unowned: [{ ref: "ses_new1x", provider: "opencode" }] })
  expect((await border.catalog("opencode", { group: "/x/proj" })).sessions.map((session) => session.ref)).toEqual(["ses_new1x"])
  expect(await border.act({ type: "followFolder", id: "project:/x/proj" })).toMatchObject({ ok: true })
  fake.add("ses_new2x", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new2x" } })
  await until(border, (map) => "agent:ses_new2x" in map.nodes)
  expect(border.state().map.nodes["agent:ses_new2x"]!.parent).toBe("project:/x/proj")
  expect(await border.act({ type: "unfollowFolder", id: "project:/x/proj" })).toMatchObject({ ok: true })
  fake.add("ses_new3x", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new3x" } })
  await drain(fake)
  expect(border.state().map.nodes["agent:ses_new3x"]).toBeUndefined()
  expect(["agent:ses_a", "agent:ses_b", "agent:ses_new2x"].every((id) => id in border.state().map.nodes)).toBe(true)
  expect(await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["project:/x/proj"]!.followed).toBe(true)
  expect(border.state().map.nodes["agent:ses_new3x"]!.parent).toBe("project:/x/proj")
  expect(fake.writes).toEqual([])
})

test("old map: a group node without the field loads as a node with the folder it follows, and the folder's sessions enter again", async () => {
  const fake = scenario()
  const loaded = validateMap({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, kind: "structure", title: "Map" },
      "project:/y/other": { id: "project:/y/other", parent: "root", order: 0, kind: "structure", title: "other" },
    },
  })
  if (!loaded.ok) throw new Error(loaded.errors.join("; "))
  expect(loaded.map.nodes["project:/y/other"]).toEqual({ id: "project:/y/other", parent: "root", order: 0, title: "other", folder: "/y/other", followed: true })
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(loaded.map, { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  await observer.observe!(border.host, { control: true })
  expect(border.state().map.nodes["agent:ses_c"]!.parent).toBe("project:/y/other")
  expect((await border.check()).issues).toEqual([])
})

test("OpenCode: a child of a session from another project, imported alone, goes to its owner without creating its empty group; importing the child's group counts it as a member", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  fake.add("ses_k", "/y/other", "ses_b")
  expect(await border.act({ type: "importSession", provider: "opencode", ref: "ses_k" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:ses_k"]!.parent).toBe("agent:ses_b")
  expect(border.state().map.nodes["project:/y/other"]).toBeUndefined()
  await border.act({ type: "untrack", id: "project:/x/proj" })
  fake.add("ses_c", "/z/alone")
  expect(await border.act({ type: "importGroup", provider: "opencode", key: "/y/other" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:ses_k"]!.parent).toBe("project:/y/other")
})

test("check on OpenCode: a node that follows a folder with no sessions in the harness is not an issue", async () => {
  const fake = scenario()
  const map: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      "project:chats": { id: "project:chats", parent: "root", order: 0, title: "Chats", folder: "chats", followed: true },
    },
  }
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(map, { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  await observer.observe!(border.host, { control: true })
  expect((await border.check()).issues).toEqual([])
})

test("role on OpenCode: an imported session without a role, a child as subagent; a role chosen when starting from the map resists reimport and check; a role invented by an old map is removed by the check", async () => {
  const fake = scenario()
  const first = empty(fake)
  await first.run()
  await first.border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  const nodes = () => first.border.state().map.nodes
  expect(nodes()["agent:ses_a"]!.agent!.role).toBeUndefined()
  expect(nodes()["agent:ses_a1"]!.agent!.role).toBe("subagent")
  await first.border.act({ type: "createNode", id: "n1", parent: "project:/x/proj", title: "do" })
  await first.border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })
  expect(nodes().n1!.agent!.role).toBe("orchestrator")
  expect(await first.border.check()).toEqual({ fixed: [], issues: [] })
  expect(nodes().n1!.agent!.role).toBe("orchestrator")
  first.observer.close!()
  const saved = first.border.state().map
  const legacy: MindMap = { ...saved, nodes: { ...saved.nodes, "agent:ses_b": { ...saved.nodes["agent:ses_b"]!, agent: { ...saved.nodes["agent:ses_b"]!.agent!, role: "orchestrator" } } } }
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(legacy, { opencode: observer })
  cleanup.push(() => observer.close!())
  await observer.observe!(border.host, { control: true })
  expect(border.state().map.nodes["agent:ses_b"]!.agent!.role).toBe("orchestrator")
  expect((await border.check()).fixed.filter((fix) => fix.includes("role"))).toEqual(['"session ses_b": role orchestrator removed (a session imported from the harness has no chosen role)'])
  expect(border.state().map.nodes["agent:ses_b"]!.agent!.role).toBeUndefined()
  expect(border.state().map.nodes.n1!.agent!.role).toBe("orchestrator")
  expect((await border.check()).fixed).toEqual([])
})

test("the group's color is User's: importing again, following and checking do not touch it", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  expect(await border.act({ type: "setGroupColor", id: "project:/x/proj", color: "orange" })).toMatchObject({ ok: true })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.check()
  fake.add("ses_new", "/x/proj")
  fake.push({ type: "session.created", data: { sessionID: "ses_new" } })
  await until(border, (map) => "agent:ses_new" in map.nodes)
  expect(border.state().map.nodes["project:/x/proj"]).toMatchObject({ color: "orange", followed: true })
})

test("visibility on OpenCode: human interaction comes from viewed; a child has the parent session as its creator; a top-level session gets its creator from the trail in its scan; the catalog filters by default; a message through the map counts as interaction; the facts resist reimport", async () => {
  const fake = scenario()
  fake.add("ses_createdByAnotherABCDEFGHIJK1", "/x/proj")
  const born = Date.now()
  fake.set("ses_createdByAnotherABCDEFGHIJK1", { title: "created by another", time: { created: born, updated: born } })
  fake.set("ses_b", { time: { created: born - 60_000, updated: born, viewed: born } })
  fake.messages.ses_b = [
    user("create a session to review"),
    { id: "m2", type: "assistant", time: { created: born - 2000 }, content: [{ type: "tool", name: "bash", time: { created: born - 1500, completed: born + 500 }, state: { status: "completed", input: { command: "create" }, content: [{ type: "text", text: "session created: ses_createdByAnotherABCDEFGHIJK1" }] } }] },
  ]
  const { border, run } = empty(fake)
  await run()
  const before = await border.catalog("opencode", { group: "/x/proj" })
  expect(before.sessions.map((session) => session.ref).sort()).toEqual(["ses_a", "ses_b"])
  expect(before.hidden).toBe(1)
  const all = await border.catalog("opencode", { group: "/x/proj", all: true })
  expect(all.sessions.find((session) => session.ref === "ses_createdByAnotherABCDEFGHIJK1")).toMatchObject({ interaction: { human: false } })
  expect(all.sessions.find((session) => session.ref === "ses_createdByAnotherABCDEFGHIJK1")!.createdBy).toBeUndefined()
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await until(border, (map) => map.nodes["agent:ses_createdByAnotherABCDEFGHIJK1"]?.agent?.harness?.createdBy !== undefined)
  const harness = (ref: string) => border.state().map.nodes[`agent:${ref}`]!.agent!.harness!
  expect(harness("ses_createdByAnotherABCDEFGHIJK1")).toMatchObject({ createdBy: { kind: "session", ref: "ses_b" }, interaction: { human: false } })
  expect(harness("ses_a1")).toMatchObject({ createdBy: { kind: "session", ref: "ses_a" } })
  expect(harness("ses_b").interaction).toEqual({ human: true, viewedAt: expect.any(Number) })
  expect((await border.catalog("opencode", { all: true, search: "created by another" })).sessions).toEqual([])
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(harness("ses_createdByAnotherABCDEFGHIJK1").createdBy).toEqual({ kind: "session", ref: "ses_b" })
  await border.act({ type: "sendMessage", id: "agent:ses_createdByAnotherABCDEFGHIJK1", text: "now I said it" })
  expect(harness("ses_createdByAnotherABCDEFGHIJK1").interaction!.human).toBe(true)
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(harness("ses_createdByAnotherABCDEFGHIJK1")).toMatchObject({ createdBy: { kind: "session", ref: "ses_b" }, interaction: { human: true } })
})

test("trail on OpenCode: an id only in the input is not authorship; an old session listed in the output is not authorship, one created during the call in the same output is; two possible creators attribute none; interaction through the map counts in the catalog after untracking", async () => {
  const fake = scenario()
  const born = Date.now()
  const read = "ses_readInInputABCDEFGHIJKLMNOP1"
  const double = "ses_twoCreatorsABCDEFGHIJKLMNOP1"
  const right = "ses_createdByBABCDEFGHIJKLMNOPQ1"
  const listed = "ses_onlyListedABCDEFGHIJKLMNOPQ1"
  const together = "ses_createdTogetherABCDEFGHIJKL1"
  for (const ref of [read, double, right, listed, together]) {
    fake.add(ref, "/x/proj")
    fake.set(ref, { title: ref, time: { created: ref === listed ? born - 600_000 : born, updated: born } })
  }
  const tool = (text: string, input = {}) => ({ type: "tool", name: "bash", time: { created: born - 1000, completed: born + 1000 }, state: { status: "completed", input, content: [{ type: "text", text }] } })
  fake.messages.ses_b = [{ id: "b1", type: "assistant", time: { created: born - 1500 }, content: [tool(`created ${right}`), tool(`created ${double}`), tool("ok", { command: `read ${read}` }), tool(`sessions: ${listed} ${together} ses_anyOtherABCDEFGHIJKLMNOPQRS1`)] }]
  fake.messages.ses_a = [{ id: "a1", type: "assistant", time: { created: born - 1500 }, content: [tool(`created ${double}`)] }]
  fake.add("ses_marker", "/z/marker")
  fake.messages.ses_marker = [user("end of the scans: https://marker.dev/end")]
  const { border, run } = empty(fake)
  await run()
  for (const ref of [read, double, right, listed, together]) await border.act({ type: "importSession", provider: "opencode", ref })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_marker" })
  await until(border, (map) => map.nodes["agent:ses_marker"]?.references !== undefined)
  const harness = (ref: string) => border.state().map.nodes[`agent:${ref}`]!.agent!.harness!
  expect(harness(right).createdBy).toEqual({ kind: "session", ref: "ses_b" })
  expect(harness(read).createdBy).toBeUndefined()
  expect(harness(double).createdBy).toBeUndefined()
  expect(harness(listed).createdBy).toBeUndefined()
  expect(harness(together).createdBy).toEqual({ kind: "session", ref: "ses_b" })
  await border.act({ type: "sendMessage", id: `agent:${right}`, text: "I said so" })
  expect(harness(right).interaction!.human).toBe(true)
  await border.act({ type: "unfollowFolder", id: "project:/x/proj" })
  expect(await border.act({ type: "untrack", id: `agent:${right}` })).toMatchObject({ ok: true })
  const page = await border.catalog("opencode", { search: "createdByB" })
  expect(page.sessions.map((session) => [session.ref, session.interaction?.human, session.createdBy?.ref])).toEqual([[right, true, "ses_b"]])
})

test("OpenCode: a chosen group creates the session in the project's folder and the node stays where it is; an unknown group and a missing folder are refused without writing; a folder set by hand on a node passes to the children created later", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "createNode", id: "loose", parent: "root", title: "do this" })
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "opencode", model: "claude-agent/sonnet" })).toMatchObject({ ok: false, code: "group-required" })
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/not/exist" })).toMatchObject({ ok: false, code: "group-unknown" })
  expect(fake.writes).toEqual([])
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "opencode", model: "claude-agent/sonnet", group: "/x/proj" })).toMatchObject({ ok: true, errors: [] })
  expect(fake.writes[0]).toEqual({ method: "POST", path: "/api/session", body: { title: "do this", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/x/proj" } } })
  expect(border.state().map.nodes.loose).toMatchObject({ parent: "root", agent: { harness: { group: { key: "/x/proj" } } } })
  expect(border.state().map.nodes["project:/x/proj"]).toBeUndefined()
  await border.act({ type: "createNode", id: "mine", parent: "root", title: "my project" })
  await border.act({ type: "changeFolder", id: "mine", folder: "/x/proj" })
  await border.act({ type: "createNode", id: "task", parent: "mine", title: "task do project" })
  expect(await border.act({ type: "startAgent", id: "task", role: "lead", provider: "opencode", model: "claude-agent/sonnet" })).toMatchObject({ ok: true, errors: [] })
  expect(fake.writes.filter((write) => write.path === "/api/session").at(-1)!.body).toMatchObject({ location: { directory: "/x/proj" } })
  expect(border.state().map.nodes.task!.parent).toBe("mine")
})

test("choosing is interacting on OpenCode: importing the session one by one marks only it; the imported group and the subagent that came along do not; reimport and check do not undo it; a session out of the import's place in an old map is marked by the check", async () => {
  const fake = scenario()
  for (const ref of ["ses_a", "ses_b", "ses_a1", "ses_a2", "ses_c"]) fake.set(ref, { time: { created: Date.now(), updated: Date.now() } })
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_a" })
  await border.act({ type: "importGroup", provider: "opencode", key: "/x/proj" })
  const human = (ref: string) => border.state().map.nodes[`agent:${ref}`]!.agent!.harness!.interaction!.human
  expect([human("ses_a"), human("ses_a1"), human("ses_b")]).toEqual([true, false, false])
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(human("ses_a")).toBe(true)
  await border.act({ type: "createNode", id: "folder", parent: "project:/x/proj", title: "my arrangement" })
  await border.act({ type: "moveNode", id: "agent:ses_b", parent: "folder" })
  expect(human("ses_b")).toBe(true)
  const saved = border.state().map
  const legacy: MindMap = { ...saved, nodes: Object.fromEntries(Object.entries(saved.nodes).map(([id, node]) => [id, node.agent ? { ...node, agent: { ...node.agent, harness: { ...node.agent.harness, interaction: { human: false } } } } : node])) }
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const again = createBorder(legacy, { opencode: observer })
  cleanup.push(() => observer.close!())
  await observer.observe!(again.host, { control: true })
  const report = await again.check()
  expect(report.fixed.filter((fix) => fix.includes("chosen"))).toEqual(['"session ses_b": counts as chosen by the user (it is out of the place where the import would put it)'])
  expect(again.state().map.nodes["agent:ses_b"]!.agent!.harness!.interaction!.human).toBe(true)
  expect(again.state().map.nodes["agent:ses_a"]!.agent!.harness!.interaction!.human).toBe(false)
})

test("OpenCode models: only the enabled chat ones, with the variants as levels, search and pages", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  expect(await border.models("opencode", {})).toEqual({
    models: [
      { ref: "claude-agent/sonnet", title: "sonnet", reasoning: [] },
      { ref: "opencode/deep", title: "Deep", reasoning: ["low", "high"] },
    ],
  })
  expect(await border.models("opencode", { search: "DEE" })).toEqual({ models: [{ ref: "opencode/deep", title: "Deep", reasoning: ["low", "high"] }] })
  expect(await border.models("opencode", { limit: 1 })).toEqual({ models: [{ ref: "claude-agent/sonnet", title: "sonnet", reasoning: [] }], next: "1" })
  expect(await border.models("opencode", { limit: 1, cursor: "1" })).toEqual({ models: [{ ref: "opencode/deep", title: "Deep", reasoning: ["low", "high"] }] })
  expect(fake.writes).toEqual([])
})

test("session choice on OpenCode: applies to the next sends through the map (POST /model before the prompt); the model in use is a harness fact and may diverge without changing the choice", async () => {
  const fake = startFake(["ses_m"], [])
  const { border, run } = boot(fake)
  await run()
  const agent = () => border.state().map.nodes["agent:ses_m"]!.agent!
  expect(agent()).toMatchObject({ model: "claude-agent/sonnet" })
  expect(agent().selection).toBeUndefined()
  expect(await border.act({ type: "selectModel", id: "agent:ses_m", model: "opencode/nothing" })).toMatchObject({ ok: false, code: "model-unknown" })
  expect(await border.act({ type: "selectModel", id: "agent:ses_m", model: "opencode/deep", reasoning: "max" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
  expect(await border.act({ type: "selectModel", id: "agent:ses_m", model: "claude-agent/sonnet", reasoning: "low" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
  expect(await border.act({ type: "selectModel", id: "agent:ses_m", model: "opencode/deep", reasoning: "high" })).toMatchObject({ ok: true, errors: [] })
  expect(agent()).toMatchObject({ model: "claude-agent/sonnet", selection: { model: "opencode/deep", reasoning: "high" } })
  expect(fake.writes).toEqual([])
  await border.act({ type: "sendMessage", id: "agent:ses_m", text: "continue" })
  expect(fake.writes).toEqual([
    { method: "POST", path: "/api/session/ses_m/model", body: { model: { providerID: "opencode", id: "deep", variant: "high" } } },
    { method: "POST", path: "/api/session/ses_m/prompt", body: { text: "continue", metadata: { mindBots: "map" } } },
  ])
  fake.push({ type: "session.model.selected", data: { sessionID: "ses_m", model: { providerID: "opencode", id: "deep", variant: "high" } } })
  await until(border, () => agent().model === "opencode/deep")
  expect(agent()).toMatchObject({ model: "opencode/deep", reasoning: "high", selection: { model: "opencode/deep", reasoning: "high" } })
  fake.push({ type: "session.model.selected", data: { sessionID: "ses_m", model: { providerID: "claude-agent", id: "sonnet", variant: "default" } } })
  await until(border, () => agent().model === "claude-agent/sonnet")
  expect(agent().reasoning).toBeUndefined()
  expect(agent().selection).toEqual({ model: "opencode/deep", reasoning: "high" })
  await border.act({ type: "selectModel", id: "agent:ses_m", model: "opencode/deep" })
  await border.act({ type: "sendMessage", id: "agent:ses_m", text: "again" })
  expect(fake.writes.slice(2)).toEqual([
    { method: "POST", path: "/api/session/ses_m/model", body: { model: { providerID: "opencode", id: "deep" } } },
    { method: "POST", path: "/api/session/ses_m/prompt", body: { text: "again", metadata: { mindBots: "map" } } },
  ])
  fake.set("ses_m", { model: { providerID: "opencode", id: "deep", variant: "low" } })
  const report = await border.check()
  expect(report.fixed).toContain('"session ses_m": model in use claude-agent/sonnet → opencode/deep (low)')
  expect(agent()).toMatchObject({ model: "opencode/deep", reasoning: "low", selection: { model: "opencode/deep" } })
})

test("starting with a level on OpenCode: the session is born with the variant, and the node keeps the choice and the model in use", async () => {
  const fake = startFake([], [])
  const { border, run } = boot(fake)
  await run()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "Think deep" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "opencode/deep", reasoning: "medium", group: "/x/proj" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
  expect(fake.writes).toEqual([])
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "opencode", model: "opencode/deep", reasoning: "low", group: "/x/proj" })).toMatchObject({ ok: true, errors: [] })
  expect(fake.writes[0]).toEqual({ method: "POST", path: "/api/session", body: { title: "Think deep", model: { providerID: "opencode", id: "deep", variant: "low" }, location: { directory: "/x/proj" } } })
  expect(border.state().map.nodes.n1!.agent).toMatchObject({ model: "opencode/deep", reasoning: "low", selection: { model: "opencode/deep", reasoning: "low" } })
})

test("read-only mode: no model list and no switch, refused with models-unsupported", async () => {
  const fake = startFake(["ses_r"], [])
  const { border, run } = boot(fake, false)
  await run()
  await expect(border.models("opencode", {})).rejects.toMatchObject({ code: "models-unsupported" })
  expect(await border.act({ type: "selectModel", id: "agent:ses_r", model: "opencode/deep" })).toMatchObject({ ok: false, code: "models-unsupported" })
  expect(border.state().map.nodes["agent:ses_r"]!.agent!.selection).toBeUndefined()
})

test("OpenCode: a user message sent by another client appears in the node's conversation before the answer; the one sent through the map is not duplicated", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const conversation = () => border.conversation("agent:ses_b").map((message) => `${message.from}: ${message.text}`)
  fake.push({ type: "session.inbox.enqueued", data: { sessionID: "ses_b", inboxID: "msg_fora1", item: { type: "user", payload: { text: "sent from the other client" }, delivery: "steer" } } })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_b" } })
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_fora1" } })
  fake.push({ type: "session.text.ended", data: { sessionID: "ses_b", text: "received" } })
  fake.push({ type: "session.execution.succeeded", data: { sessionID: "ses_b" } })
  await drain(fake)
  expect(conversation().slice(1)).toEqual(["user: sent from the other client", "agent: received"])
  await border.act({ type: "sendMessage", id: "agent:ses_b", text: "through the map" })
  expect(fake.writes.at(-1)).toEqual({ method: "POST", path: "/api/session/ses_b/prompt", body: { text: "through the map", metadata: { mindBots: "map" } } })
  fake.push({ type: "session.inbox.enqueued", data: { sessionID: "ses_b", inboxID: "msg_map", item: { type: "user", payload: { text: "through the map", metadata: { mindBots: "map" } }, delivery: "steer" } } })
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_map" } })
  fake.push({ type: "session.text.ended", data: { sessionID: "ses_b", text: "ok" } })
  await drain(fake)
  expect(conversation().slice(1)).toEqual(["user: sent from the other client", "agent: received", "user: through the map", "agent: ok"])
})

test("OpenCode: a message delivery whose entry was not seen fetches the message from the session; the map's stays out; reloading the conversation does not duplicate the one that arrived live", async () => {
  const fake = scenario()
  fake.messages.ses_b = [user("before")]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  fake.messages.ses_b = [user("before"), { id: "msg_no_entry", type: "user", text: "only the delivery arrived", time: { created: Date.now() } }, { id: "msg_from_map", type: "user", text: "from the map", metadata: { mindBots: "map" } }]
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_no_entry" } })
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_from_map" } })
  await drain(fake)
  const users = () => border.conversation("agent:ses_b").filter((message) => message.from === "user").map((message) => message.text)
  expect(users()).toEqual(["session ses_b", "only the delivery arrived"])
  await border.act({ type: "loadConversation", id: "agent:ses_b", limit: 10 })
  expect(users()).toEqual(["before", "only the delivery arrived", "from the map"])
  const release = fake.hold("/api/session/ses_b/message")
  const reads = fake.queries.filter((query) => query.startsWith("/api/session/ses_b/message?limit=200")).length
  const loading = border.act({ type: "loadConversation", id: "agent:ses_b", limit: 10 })
  await fake.arrived((queries) => queries.filter((query) => query.startsWith("/api/session/ses_b/message?limit=200")).length > reads)
  fake.messages.ses_b = [...fake.messages.ses_b!, { id: "msg_during", type: "user", text: "during the read" }]
  fake.push({ type: "session.inbox.enqueued", data: { sessionID: "ses_b", inboxID: "msg_during", item: { type: "user", payload: { text: "during the read" }, delivery: "steer" } } })
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_during" } })
  await drain(fake)
  expect(users()).toContain("during the read")
  release()
  await loading
  expect(users().filter((text) => text === "during the read")).toHaveLength(1)
})

test("OpenCode: the delivery of a message sent through the map fetches nothing from the session", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await drain(fake)
  const reads = () => fake.queries.filter((query) => query.startsWith("/api/session/ses_b/message?limit=20&order=desc")).length
  const before = reads()
  fake.push({ type: "session.inbox.enqueued", data: { sessionID: "ses_b", inboxID: "msg_m", item: { type: "user", payload: { text: "from the map", metadata: { mindBots: "map" } }, delivery: "steer" } } })
  fake.push({ type: "session.inbox.delivered", data: { sessionID: "ses_b", inboxID: "msg_m" } })
  await drain(fake)
  expect(reads()).toBe(before)
})

test("after a model switch on OpenCode, the context used is computed with the new model's limit", async () => {
  const fake = startFake(["ses_m"], [])
  const { border, run } = boot(fake)
  await run()
  const agent = () => border.state().map.nodes["agent:ses_m"]!.agent!
  const step = { type: "session.step.ended", data: { sessionID: "ses_m", tokens: { input: 400, output: 100, cache: { read: 0, write: 0 } } } }
  fake.push(step)
  await until(border, () => agent().contextUsed === 0.5)
  fake.push({ type: "session.model.selected", data: { sessionID: "ses_m", model: { providerID: "opencode", id: "deep" } } })
  fake.push(step)
  await until(border, () => agent().contextUsed === 0.25)
  expect(agent()).toMatchObject({ model: "opencode/deep", contextUsed: 0.25 })
})

const withMap = (fake: Fake, map: MindMap) => {
  const observer = createObserver({ baseUrl: fake.url, contextWindow: 500, sleep: () => settle(5), log: () => undefined })
  const border = createBorder(map, { opencode: observer })
  cleanup.push(() => observer.close!(), fake.stop)
  return { observer, border, run: () => observer.observe!({ act: border.act, map: () => border.state().map }, { control: true }) }
}

const spawned = (fake: Fake, creator: string, ref: string, call: string) => {
  const born = Date.now()
  fake.add(ref, "/x/proj")
  fake.set(ref, { title: `created ${ref}`, time: { created: born - 3000, updated: born } })
  fake.push({ type: "session.tool.input.started", created: born - 4000, data: { sessionID: creator, id: call, name: "bash" } })
  fake.push({ type: "session.created", created: born - 3000, data: { sessionID: ref } })
  fake.push({ type: "session.tool.success", created: born + 6000, data: { sessionID: creator, id: call, content: [{ type: "text", text: `{"id":"${ref}"}` }], metadata: {} } })
}

test("OpenCode: a session created by a session on the map, during a tool call, enters on its own under the creator, in a chain and without human interaction; one untracked does not come back, nor do those it creates", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const child = "ses_childOfBABCDEFGHIJKLMNOPQRS1"
  const grandchild = "ses_grandchildOfBABCDEFGHIJKLMN1"
  spawned(fake, "ses_b", child, "t1")
  await until(border, (map) => map.nodes[`agent:${child}`]?.agent !== undefined)
  spawned(fake, child, grandchild, "t2")
  await until(border, (map) => map.nodes[`agent:${grandchild}`]?.agent !== undefined)
  const nodes = border.state().map.nodes
  expect(nodes[`agent:${child}`]).toMatchObject({ parent: "agent:ses_b", agent: { harness: { createdBy: { kind: "session", ref: "ses_b" }, interaction: { human: false } } } })
  expect(nodes[`agent:${grandchild}`]).toMatchObject({ parent: `agent:${child}`, agent: { harness: { createdBy: { kind: "session", ref: child }, interaction: { human: false } } } })
  expect(await border.check()).toMatchObject({ fixed: [], issues: [], unowned: [{ ref: "ses_a" }] })
  expect(await border.act({ type: "untrack", id: `agent:${child}` })).toMatchObject({ ok: true })
  expect(border.state().map.nodes["agent:ses_b"]!.dismissedSessions).toEqual([child])
  await border.check()
  expect([child, grandchild].map((ref) => `agent:${ref}` in border.state().map.nodes)).toEqual([false, false])
  spawned(fake, child, "ses_greatGrandchildABCDEFGHIJKL1", "t3")
  spawned(fake, "ses_b", "ses_otherOfBABCDEFGHIJKLMNOPQR1", "t4")
  await until(border, (map) => map.nodes["agent:ses_otherOfBABCDEFGHIJKLMNOPQR1"]?.agent !== undefined)
  expect([child, grandchild, "ses_greatGrandchildABCDEFGHIJKL1"].map((ref) => `agent:${ref}` in border.state().map.nodes)).toEqual([false, false, false])
  expect(fake.writes).toEqual([])
})

test("OpenCode: sessions created while the server was down enter at startup, in a chain; the place User gave is respected after restarting", async () => {
  const child = "ses_childOutsideABCDEFGHIJKLMNO1"
  const grandchild = "ses_grandchildOutsideABCDEFGHIJ1"
  const born = Date.now()
  const tool = (ref: string) => ({ id: `m_${ref}`, type: "assistant", time: { created: born - 2000 }, content: [{ type: "tool", name: "bash", time: { created: born - 1000, completed: born + 500 }, state: { status: "completed", input: { command: "create" }, content: [{ type: "text", text: `created ${ref}` }] } }] })
  const first = scenario()
  const before = empty(first)
  await before.run()
  await before.border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const kept = before.border.state().map
  before.observer.close!()
  const fake = scenario()
  for (const ref of [child, grandchild]) {
    fake.add(ref, "/x/proj")
    fake.set(ref, { title: `created ${ref}`, time: { created: born, updated: born } })
  }
  fake.messages.ses_b = [tool(child)]
  fake.messages[child] = [tool(grandchild)]
  const second = withMap(fake, kept)
  await second.run()
  await until(second.border, (map) => map.nodes[`agent:${grandchild}`]?.agent !== undefined)
  const nodes = second.border.state().map.nodes
  expect(nodes[`agent:${child}`]).toMatchObject({ parent: "agent:ses_b", agent: { harness: { createdBy: { ref: "ses_b" }, interaction: { human: false } } } })
  expect(nodes[`agent:${grandchild}`]).toMatchObject({ parent: `agent:${child}`, agent: { harness: { createdBy: { ref: child } } } })
  expect(await second.border.act({ type: "moveNode", id: `agent:${grandchild}`, parent: "project:/x/proj" })).toMatchObject({ ok: true, errors: [] })
  expect(await second.border.act({ type: "moveNode", id: `agent:${child}`, parent: "agent:ses_b" })).toMatchObject({ ok: true, errors: [] })
  const moved = second.border.state().map
  second.observer.close!()
  const again = scenario()
  for (const ref of [child, grandchild]) {
    again.add(ref, "/x/proj")
    again.set(ref, { title: `created ${ref}`, time: { created: born, updated: born } })
  }
  again.messages.ses_b = [tool(child)]
  again.messages[child] = [tool(grandchild)]
  const third = withMap(again, moved)
  await third.run()
  await third.border.check()
  expect(third.border.state().map.nodes[`agent:${grandchild}`]).toMatchObject({ parent: "project:/x/proj", agent: { harness: { interaction: { human: true } } } })
  expect(third.border.state().map.nodes[`agent:${child}`]!.parent).toBe("agent:ses_b")
  expect([...first.writes, ...fake.writes, ...again.writes]).toEqual([])
})

test("OpenCode: a leader on one of User's text nodes, with no group node on the map: the created one enters live directly under the leader, without creating a project node", async () => {
  const fake = scenario()
  const map: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      mine: { id: "mine", parent: "root", order: 1, title: "Agents mind map", side: "right", agent: { ref: "ses_b", provider: "opencode", model: "claude-agent/sonnet", state: "working", contextUsed: 0, harness: { group: { key: "/x/proj", title: "proj" } } } },
    },
  }
  const { border, run } = withMap(fake, map)
  await run()
  spawned(fake, "ses_b", "ses_parallelABCDEFGHIJKLMNOPQRS1", "t1")
  await until(border, (map) => map.nodes["agent:ses_parallelABCDEFGHIJKLMNOPQRS1"]?.agent !== undefined)
  const nodes = border.state().map.nodes
  expect(Object.keys(nodes).sort()).toEqual(["agent:ses_parallelABCDEFGHIJKLMNOPQRS1", "mine", "root"])
  expect(nodes["agent:ses_parallelABCDEFGHIJKLMNOPQRS1"]).toMatchObject({ parent: "mine", agent: { harness: { createdBy: { kind: "session", ref: "ses_b" }, interaction: { human: false } } } })
  const page = await border.catalog("opencode", { all: true, search: "parallel" })
  expect(page.sessions).toEqual([])
})

test("OpenCode: a call that creates two sessions and cites an old session brings the two created ones under the creator, and not the old one", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const born = Date.now()
  const old = "ses_oldABCDEFGHIJKLMNOPQRSTUVWX1"
  fake.add(old, "/x/proj")
  fake.set(old, { title: "old", time: { created: born - 600_000, updated: born } })
  for (const ref of ["ses_firstABCDEFGHIJKLMNOPQRSTUV1", "ses_secondABCDEFGHIJKLMNOPQRSTU1"]) {
    fake.add(ref, "/x/proj")
    fake.set(ref, { title: ref, time: { created: born, updated: born } })
  }
  fake.push({ type: "session.tool.input.started", created: born - 1000, data: { sessionID: "ses_b", id: "t9", name: "execute" } })
  fake.push({ type: "session.tool.success", created: born + 500, data: { sessionID: "ses_b", id: "t9", content: [{ type: "text", text: `created ses_firstABCDEFGHIJKLMNOPQRSTUV1 and ses_secondABCDEFGHIJKLMNOPQRSTU1; message sent to ${old}` }] } })
  await until(border, (map) => ["ses_firstABCDEFGHIJKLMNOPQRSTUV1", "ses_secondABCDEFGHIJKLMNOPQRSTU1"].every((ref) => map.nodes[`agent:${ref}`]?.agent !== undefined))
  await drain(fake)
  const nodes = border.state().map.nodes
  expect(["ses_firstABCDEFGHIJKLMNOPQRSTUV1", "ses_secondABCDEFGHIJKLMNOPQRSTU1"].map((ref) => nodes[`agent:${ref}`]!.parent)).toEqual(["agent:ses_b", "agent:ses_b"])
  expect(`agent:${old}` in nodes).toBe(false)
})

test("OpenCode: a tool end without the start seen (connection dropped in the middle) does not attribute creation live", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const born = Date.now()
  fake.add("ses_fromOtherClientABCDEFGHIJKL1", "/x/proj")
  fake.set("ses_fromOtherClientABCDEFGHIJKL1", { title: "from another", time: { created: born - 2000, updated: born } })
  fake.push({ type: "session.tool.success", created: born, data: { sessionID: "ses_b", id: "without-start", content: [{ type: "text", text: "sessions: ses_fromOtherClientABCDEFGHIJKL1" }] } })
  await drain(fake)
  expect("agent:ses_fromOtherClientABCDEFGHIJKL1" in border.state().map.nodes).toBe(false)
})

test("OpenCode, ownership: a session imported and dragged under another brings the subagents and the ones it creates; a subagent of a subagent and a session created by a subagent enter live; after restarting, what was born while the server was away enters", async () => {
  const fake = scenario()
  fake.set("ses_c", { location: { directory: "/x/proj" }, projectID: "p1" })
  const { border, run, observer } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_c" })
  expect(await border.act({ type: "moveNode", id: "agent:ses_c", parent: "agent:ses_b" })).toMatchObject({ ok: true, errors: [] })
  fake.add("ses_c1", "/x/proj", "ses_c")
  fake.push({ type: "session.created", data: { sessionID: "ses_c1", parentID: "ses_c", title: "sub de c" } })
  await until(border, (map) => map.nodes["agent:ses_c1"]?.agent !== undefined)
  fake.add("ses_c11", "/x/proj", "ses_c1")
  fake.push({ type: "session.created", data: { sessionID: "ses_c11", parentID: "ses_c1", title: "sub do sub" } })
  await until(border, (map) => map.nodes["agent:ses_c11"]?.agent !== undefined)
  spawned(fake, "ses_c", "ses_createdByCABCDEFGHIJKLMNOPQ1", "t1")
  await until(border, (map) => map.nodes["agent:ses_createdByCABCDEFGHIJKLMNOPQ1"]?.agent !== undefined)
  spawned(fake, "ses_c11", "ses_createdBySubABCDEFGHIJKLMNO1", "t2")
  await until(border, (map) => map.nodes["agent:ses_createdBySubABCDEFGHIJKLMNO1"]?.agent !== undefined)
  const nodes = border.state().map.nodes
  expect(nodes["agent:ses_c"]!.parent).toBe("agent:ses_b")
  expect(nodes["agent:ses_c1"]).toMatchObject({ parent: "agent:ses_c", agent: { owner: "ses_c", role: "subagent" } })
  expect(nodes["agent:ses_c11"]).toMatchObject({ parent: "agent:ses_c1", agent: { owner: "ses_c1", role: "subagent" } })
  expect(nodes["agent:ses_createdByCABCDEFGHIJKLMNOPQ1"]).toMatchObject({ parent: "agent:ses_c", agent: { harness: { createdBy: { ref: "ses_c" } } } })
  expect(nodes["agent:ses_createdBySubABCDEFGHIJKLMNO1"]).toMatchObject({ parent: "agent:ses_c11", agent: { harness: { createdBy: { ref: "ses_c11" } } } })
  fake.push({ type: "session.execution.started", data: { sessionID: "ses_createdBySubABCDEFGHIJKLMNO1" } })
  await until(border, (map) => map.nodes["agent:ses_createdBySubABCDEFGHIJKLMNO1"]!.agent!.state === "working")
  const kept = border.state().map
  observer.close!()
  const born = Date.now()
  const later = scenario()
  later.set("ses_c", { location: { directory: "/x/proj" }, projectID: "p1" })
  for (const [ref, parent] of [["ses_c1", "ses_c"], ["ses_c11", "ses_c1"], ["ses_c111", "ses_c11"]] as const) later.add(ref, "/x/proj", parent)
  for (const ref of ["ses_createdByCABCDEFGHIJKLMNOPQ1", "ses_createdBySubABCDEFGHIJKLMNO1", "ses_outsideBySubABCDEFGHIJKLMNO1", "ses_outsideByGrandchildABCDEFGH1"]) {
    later.add(ref, "/x/proj")
    later.set(ref, { title: ref, time: { created: born, updated: born } })
  }
  later.add("ses_subOfOutsideABCDEFGHIJKLMNO1", "/x/proj", "ses_outsideBySubABCDEFGHIJKLMNO1")
  const tool = (id: string, ref: string) => ({ id, type: "assistant", time: { created: born - 2000 }, content: [{ type: "tool", name: "bash", time: { created: born - 1000, completed: born + 500 }, state: { status: "completed", input: { command: "create" }, content: [{ type: "text", text: `created ${ref}` }] } }] })
  later.messages.ses_c11 = [tool("m1", "ses_outsideBySubABCDEFGHIJKLMNO1")]
  later.messages.ses_subOfOutsideABCDEFGHIJKLMNO1 = [tool("m2", "ses_outsideByGrandchildABCDEFGH1")]
  const again = withMap(later, kept)
  await again.run()
  await until(again.border, (map) => map.nodes["agent:ses_outsideByGrandchildABCDEFGH1"]?.agent !== undefined)
  const after = again.border.state().map.nodes
  expect(after["agent:ses_c111"]).toMatchObject({ parent: "agent:ses_c11", agent: { owner: "ses_c11" } })
  expect(after["agent:ses_outsideBySubABCDEFGHIJKLMNO1"]).toMatchObject({ parent: "agent:ses_c11", agent: { harness: { createdBy: { ref: "ses_c11" } } } })
  expect(after["agent:ses_subOfOutsideABCDEFGHIJKLMNO1"]).toMatchObject({ parent: "agent:ses_outsideBySubABCDEFGHIJKLMNO1", agent: { owner: "ses_outsideBySubABCDEFGHIJKLMNO1" } })
  expect(after["agent:ses_outsideByGrandchildABCDEFGH1"]).toMatchObject({ parent: "agent:ses_subOfOutsideABCDEFGHIJKLMNO1", agent: { harness: { createdBy: { ref: "ses_subOfOutsideABCDEFGHIJKLMNO1" } } } })
  expect(after["agent:ses_c"]!.parent).toBe("agent:ses_b")
  expect([...fake.writes, ...later.writes]).toEqual([])
})

test("OpenCode: a created session moved to another node and untracked does not come back through the old empty node", async () => {
  const fake = scenario()
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  spawned(fake, "ses_b", "ses_passedABCDEFGHIJKLMNOPQRSTU1", "t1")
  await until(border, (map) => map.nodes["agent:ses_passedABCDEFGHIJKLMNOPQRSTU1"]?.agent !== undefined)
  await border.act({ type: "createNode", id: "mine", parent: "project:/x/proj", title: "mine" })
  expect(await border.act({ type: "moveAgent", id: "agent:ses_passedABCDEFGHIJKLMNOPQRSTU1", to: "mine" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "untrack", id: "mine" })).toMatchObject({ ok: true })
  await border.check()
  expect(Object.values(border.state().map.nodes).some((node) => node.agent?.ref === "ses_passedABCDEFGHIJKLMNOPQRSTU1")).toBe(false)
})

test("OpenCode: the check reports, without importing, the new sessions in the group of a session on the map that have no known origin", async () => {
  const fake = scenario()
  const born = Date.now()
  fake.add("ses_noOriginABCDEFGHIJKLMNOPQRS1", "/x/proj")
  fake.set("ses_noOriginABCDEFGHIJKLMNOPQRS1", { title: "no origin", time: { created: born - 3_600_000, updated: born } })
  fake.add("ses_oldNoOriginABCDEFGHIJKLMNOP1", "/x/proj")
  fake.set("ses_oldNoOriginABCDEFGHIJKLMNOP1", { title: "old", time: { created: born - 2 * 86_400_000, updated: born } })
  fake.add("ses_withTrailABCDEFGHIJKLMNOPQR1", "/x/proj")
  fake.set("ses_withTrailABCDEFGHIJKLMNOPQR1", { title: "with trail", time: { created: born, updated: born } })
  fake.add("ses_otherGroupABCDEFGHIJKLMNOPQ1", "/y/other")
  fake.set("ses_otherGroupABCDEFGHIJKLMNOPQ1", { title: "other group", time: { created: born, updated: born } })
  fake.messages.ses_b = [{ id: "m1", type: "assistant", time: { created: born - 2000 }, content: [{ type: "tool", name: "bash", time: { created: born - 1000, completed: born + 500 }, state: { status: "completed", input: {}, content: [{ type: "text", text: "created ses_withTrailABCDEFGHIJKLMNOPQR1" }] } }] }]
  const { border, run } = empty(fake)
  await run()
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_b" })
  const report = await border.check()
  expect(report.unowned!.map((session) => [session.ref, session.title, session.group?.key])).toEqual([
    ["ses_a", "session ses_a", "/x/proj"],
    ["ses_noOriginABCDEFGHIJKLMNOPQRS1", "no origin", "/x/proj"],
  ])
  expect(["ses_a", "ses_noOriginABCDEFGHIJKLMNOPQRS1"].map((ref) => `agent:${ref}` in border.state().map.nodes)).toEqual([false, false])
  await border.act({ type: "importSession", provider: "opencode", ref: "ses_noOriginABCDEFGHIJKLMNOPQRS1" })
  expect((await border.check()).unowned!.map((session) => session.ref)).toEqual(["ses_a"])
  expect(fake.writes).toEqual([])
})

test("OpenCode: the folder is checked by OpenCode itself before starting or changing; a subfolder of a known project stays in the project, a never-seen folder becomes a project through /api/location, a nonexistent one is refused without creating a session; the change goes through /move and the map only changes with session.moved", async () => {
  const fake = scenario()
  fake.files.add("/x/proj/sub/a.ts")
  fake.files.add("/z/new/b.ts")
  const { border, run } = empty(fake)
  await run()
  expect(await border.locate("opencode", "/x/proj/sub/")).toEqual({ folder: "/x/proj/sub", group: { key: "/x/proj", title: "proj" } })
  expect(fake.queries.filter((query) => query.startsWith("/api/location"))).toEqual([])
  expect(await border.locate("opencode", "/z/new")).toEqual({ folder: "/z/new", group: { key: "/z/new", title: "new" } })
  await expect(border.locate("opencode", "/z/missing")).rejects.toMatchObject({ code: "folder-unknown", message: "folder /z/missing does not exist in OpenCode (or is not a folder)" })
  await border.act({ type: "createNode", id: "missing", parent: "root", title: "missing" })
  const writes = fake.writes.length
  expect(await border.act({ type: "startAgent", id: "missing", role: "lead", provider: "opencode", model: "claude-agent/sonnet", folder: "/z/missing" })).toMatchObject({ ok: false, code: "folder-unknown" })
  expect(fake.writes).toHaveLength(writes)
  await border.act({ type: "createNode", id: "new", parent: "root", title: "in the new folder" })
  expect(await border.act({ type: "startAgent", id: "new", role: "lead", provider: "opencode", model: "claude-agent/sonnet", folder: "/z/new" })).toMatchObject({ ok: true })
  expect(fake.writes.findLast((write) => write.path === "/api/session")!.body).toEqual({ title: "in the new folder", model: { providerID: "claude-agent", id: "sonnet" }, location: { directory: "/z/new" } })
  expect(border.state().map.nodes.new!.agent!.harness).toMatchObject({ group: { key: "/z/new", title: "new" }, folder: "/z/new" })
  const ref = border.state().map.nodes.new!.agent!.ref
  expect(await border.act({ type: "changeFolder", id: "new", folder: "/x/proj/sub" })).toMatchObject({ ok: true })
  expect(fake.writes.at(-1)).toEqual({ method: "POST", path: `/api/session/${ref}/move`, body: { directory: "/x/proj/sub" } })
  expect(border.state().map.nodes.new!.agent!.harness).toMatchObject({ group: { key: "/z/new" }, folder: "/z/new" })
  fake.set(ref, { projectID: "p1", location: { directory: "/x/proj/sub" } })
  fake.push({ type: "session.moved", data: { sessionID: ref, projectID: "p1", location: { directory: "/x/proj/sub" } } })
  await until(border, (map) => map.nodes.new!.agent!.harness?.folder === "/x/proj/sub")
  expect(border.state().map.nodes.new!.agent!.harness).toMatchObject({ group: { key: "/x/proj", title: "proj" }, folder: "/x/proj/sub" })
})

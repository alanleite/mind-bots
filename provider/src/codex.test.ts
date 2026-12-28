import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { MindMap } from "../../core/index"
import { createBorder, type FileStore } from "./border"
import { parseLines, type Line } from "./claude-code-transcript"
import { codexName, connectDaemon, createCodexProvider, type Connect } from "./codex"

const fixtures = join(import.meta.dir, "..", "fixtures", "codex")
const A = "00000000-0000-4000-9000-000000000022"
const B = "00000000-0000-4000-9000-000000000029"
const SUB = "00000000-0000-4000-9000-000000000038"
const cleanup: (() => void)[] = []

afterEach(() => cleanup.splice(0).forEach((step) => step()))

const empty = (): MindMap => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

const until = async (check: () => boolean, ms = 3000) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > ms) throw new Error(`timed out: ${check.toString().slice(0, 120)}`)
    await Bun.sleep(10)
  }
}

type Daemon = {
  calls: { method: string; params: Line }[]
  responses: { id: number | string; result: unknown }[]
  threads: Map<string, Line>
  push: (message: Line) => void
  auth: Line
  busyElsewhere: Set<string>
  connections: number
  stored: Map<string, Line[]>
}

const setup = async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mv-codex-")))
  const work = join(root, "project")
  mkdirSync(work)
  const swap = (text: string) => text.replaceAll("/example/workspace/app", work)
  const listing: Line[] = JSON.parse(swap(await Bun.file(join(fixtures, "list.json")).text())).data
  const turns: Line[] = (await Bun.file(join(fixtures, "turns.json")).json()).data
  const models = await Bun.file(join(fixtures, "models.json")).json()
  const live = parseLines(swap(await Bun.file(join(fixtures, "turn.jsonl")).text()))
  const main = listing.find((thread) => thread.id === A)!
  const sub = { ...main, id: SUB, parentThreadId: A, agentNickname: "Pascal", agentRole: "worker", preview: "name a planet", source: { subAgent: { thread_spawn: { parent_thread_id: A, depth: 1, agent_path: null, agent_nickname: "Pascal", agent_role: "worker" } } } }
  let deliver: (message: Line) => void = () => undefined
  let made = 0
  const daemon: Daemon = {
    calls: [],
    responses: [],
    threads: new Map([...listing, sub].map((thread) => [thread.id, thread])),
    push: (message) => deliver(message),
    auth: { authMethod: "chatgpt", authToken: null, requiresOpenaiAuth: true },
    busyElsewhere: new Set(),
    connections: 0,
    stored: new Map(),
  }
  const answer = (method: string, params: Line): unknown => {
    if (method === "thread/list") return { data: [...daemon.threads.values()], nextCursor: null }
    if (method === "project/list") return { data: [], nextCursor: null }
    if (method === "model/list") return models
    if (method === "getAuthStatus") return daemon.auth
    if (method === "thread/read") {
      const thread = daemon.threads.get(params.threadId)
      if (!thread) throw new Error(`thread not found: ${params.threadId}`)
      return { thread }
    }
    if (method === "thread/resume") {
      if (daemon.busyElsewhere.has(params.threadId)) throw new Error(`thread ${params.threadId} already has an active writer`)
      return { thread: daemon.threads.get(params.threadId) }
    }
    if (method === "thread/unsubscribe") return { status: "unsubscribed" }
    if (method === "thread/turns/list" && daemon.stored.has(params.threadId)) return { data: daemon.stored.get(params.threadId), nextCursor: null }
    if (method === "thread/turns/list") return { data: params.threadId === A ? (params.limit === 1 ? turns.slice(0, 1) : turns) : [], nextCursor: null }
    if (method === "thread/start") {
      made += 1
      const thread = { ...main, id: `00000000-0000-7000-8000-00000000000${made}`, cwd: params.cwd, preview: "", status: { type: "idle" }, model: params.model ?? "acme-large" }
      daemon.threads.set(thread.id, thread)
      return { thread, model: thread.model }
    }
    if (method === "turn/start") return { turn: { id: `turn-${daemon.calls.length}`, status: "inProgress", items: [] } }
    if (method === "turn/interrupt") return {}
    if (method === "thread/name/set") {
      daemon.threads.set(params.threadId, { ...daemon.threads.get(params.threadId)!, name: params.name })
      return {}
    }
    throw new Error(`unexpected method: ${method}`)
  }
  const connect: Connect = async (handlers) => {
    daemon.connections += 1
    deliver = (message) => handlers.message(message)
    return {
      call: async (method, params) => {
        daemon.calls.push({ method, params: params as Line })
        return answer(method, params as Line)
      },
      respond: (id, result) => daemon.responses.push({ id, result }),
      close: () => undefined,
    }
  }
  const provider = createCodexProvider({ home: join(root, "codex"), contextWindow: 1_000_000, connect, log: () => undefined, attachments: join(root, "attachments") })
  const border = createBorder(empty(), { [codexName]: provider })
  cleanup.push(() => {
    provider.close!()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, work, provider, border, daemon, live }
}

test("catalog: top-level sessions from newest to oldest, by folder, with the subagent counted and the Codex client", async () => {
  const { provider, work } = await setup()
  const page = await provider.catalog!({})
  expect(page.sessions[0]).toMatchObject({ ref: A, title: "Say hello", group: { key: work, title: "project" }, state: "idle", subagents: 1, via: "vscode" })
  expect(page.sessions.map((session) => session.ref)).not.toContain(SUB)
  expect(page.groups).toEqual(expect.arrayContaining([expect.objectContaining({ key: work, sessions: 4 }), expect.objectContaining({ key: "/tmp/other", sessions: 1 })]))
  expect((await provider.catalog!({ search: "greet" })).sessions.map((session) => session.ref)).toEqual(["00000000-0000-4000-9000-000000000032"])
  expect(await provider.groups!()).toEqual(expect.arrayContaining([{ key: work, title: "project" }]))
})

test("importing a session brings the folder as a place and the subagent fixed to it; state, streaming speech, request, answer and the end of the turn arrive live", async () => {
  const { border, provider, daemon, live, work } = await setup()
  await provider.observe!(border.host, { control: true })
  expect(await border.act({ type: "importSession", provider: codexName, ref: A })).toMatchObject({ ok: true, errors: [] })
  const nodes = () => border.state().map.nodes
  expect(nodes()[`project:${work}`]).toMatchObject({ title: "project", folder: work })
  expect(nodes()[`project:${work}`]!.followed).toBeUndefined()
  expect(nodes()[`agent:${A}`]).toMatchObject({ parent: `project:${work}`, title: "Say hello", agent: { provider: codexName, model: "example-local", state: "idle" } })
  expect(nodes()[`agent:${SUB}`]).toMatchObject({ parent: `agent:${A}`, title: "Pascal", agent: { owner: A, role: "subagent" } })
  expect(daemon.calls.filter((call) => call.method === "thread/resume")).toEqual([])

  daemon.threads.set(A, { ...daemon.threads.get(A)!, status: { type: "active", activeFlags: [] } })
  daemon.push({ method: "thread/status/changed", params: { threadId: A, status: { type: "active", activeFlags: [] } } })
  await until(() => nodes()[`agent:${A}`]!.agent!.state === "working")
  await until(() => daemon.calls.some((call) => call.method === "thread/resume" && call.params.threadId === A))
  const request = live.findIndex((message) => message.method === "item/commandExecution/requestApproval")
  for (const message of live.slice(0, request + 1)) daemon.push(message)
  await until(() => nodes()[`agent:${A}`]!.agent!.state === "waiting_user")
  expect(border.conversation(`agent:${A}`).filter((message) => message.from === "agent").map((message) => message.text)).toEqual([
    "hello",
    "command: touch fixture.txt\nShell permission to run a simple write command.",
  ])
  expect(border.conversation(`agent:${A}`).filter((message) => message.from === "user").map((message) => message.harnessId)).toContain("00000000-0000-4000-9000-000000000024")
  expect(nodes()[`agent:${A}`]!.agent).toMatchObject({ pending: [{ id: "call_Fixture0000000000000000000000002", kind: "permission" }], activityKind: "waiting" })
  expect(await border.act({ type: "answerRequest", id: `agent:${A}`, requestId: "call_Fixture0000000000000000000000002", answer: "allow" })).toMatchObject({ ok: true, errors: [] })
  expect(daemon.responses).toEqual([{ id: 0, result: { decision: "accept" } }])
  for (const message of live.slice(request + 1)) daemon.push(message)
  await until(() => border.conversation(`agent:${A}`).at(-1)?.text === "Write a long list of colors, twenty lines")
  await until(() => nodes()[`agent:${A}`]!.agent!.state === "idle")
  expect(border.conversation(`agent:${A}`).filter((message) => message.from === "agent").map((message) => message.text)).toContain("finished")
  expect(nodes()[`agent:${A}`]!.agent!.contextUsed).toBeGreaterThan(0)
  expect(border.conversation(`agent:${A}`).filter((message) => message.from === "tool").map((message) => message.tool)).toEqual([
    { id: "call_Fixture0000000000000000000000001", kind: "command", name: "shell", summary: "touch fixture.txt", output: "Command denied by sandbox", exit: 1, state: "failed" },
    { id: "call_Fixture0000000000000000000000002", kind: "command", name: "shell", summary: "touch fixture.txt", exit: 0, state: "done" },
  ])
  await until(() => daemon.calls.some((call) => call.method === "thread/unsubscribe" && call.params.threadId === A))
})

test("followed group: a new session of the folder and a new subagent of a map session enter on their own", async () => {
  const { border, provider, daemon, work } = await setup()
  await provider.observe!(border.host, { control: true })
  expect(await border.act({ type: "importGroup", provider: codexName, key: work })).toMatchObject({ ok: true, errors: [] })
  const nodes = () => border.state().map.nodes
  expect(nodes()[`project:${work}`]!.followed).toBe(true)
  expect(nodes()[`agent:${B}`]).toBeDefined()
  const fresh = { ...daemon.threads.get(B)!, id: "00000000-0000-4000-9000-000000000039", preview: "from the terminal", source: "cli", status: { type: "idle" } }
  daemon.threads.set(fresh.id, fresh)
  daemon.push({ method: "thread/started", params: { thread: fresh } })
  await until(() => nodes()[`agent:${fresh.id}`] !== undefined)
  expect(nodes()[`agent:${fresh.id}`]).toMatchObject({ parent: `project:${work}`, title: "from the terminal", agent: { harness: { interaction: { human: true } } } })
  const child = { ...fresh, id: "00000000-0000-4000-9000-000000000040", parentThreadId: fresh.id, agentNickname: "Euler", source: { subAgent: { thread_spawn: { parent_thread_id: fresh.id, depth: 1 } } } }
  daemon.threads.set(child.id, child)
  daemon.push({ method: "thread/started", params: { thread: child } })
  await until(() => nodes()[`agent:${child.id}`] !== undefined)
  expect(nodes()[`agent:${child.id}`]).toMatchObject({ parent: `agent:${fresh.id}`, title: "Euler", agent: { owner: fresh.id, harness: { createdBy: { kind: "session", ref: fresh.id } } } })
})

test("control: starts the session in the folder with model and level, sends again with the choice, interrupts the turn, reads the conversation; the message itself does not duplicate", async () => {
  const { border, provider, daemon, work } = await setup()
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hello" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: codexName, model: "acme-small", reasoning: "low", group: work })).toMatchObject({ ok: true, errors: [] })
  const node = () => border.state().map.nodes.n1!
  const ref = node().agent!.ref
  expect(daemon.calls.find((call) => call.method === "thread/start")!.params).toEqual({ cwd: work, model: "acme-small" })
  const first = daemon.calls.find((call) => call.method === "turn/start")!.params
  expect(first).toMatchObject({ threadId: ref, input: [{ type: "text", text: "say hello", text_elements: [] }], effort: "low" })
  expect(first.clientUserMessageId).toStartWith("mv:")
  expect(node().agent).toMatchObject({ model: "acme-small", reasoning: "low", selection: { model: "acme-small", reasoning: "low" }, harness: { group: { key: work }, interaction: { human: true } } })
  daemon.push({ method: "turn/started", params: { threadId: ref, turn: { id: "t1", status: "inProgress", items: [] } } })
  daemon.push({ method: "item/completed", params: { threadId: ref, turnId: "t1", item: { type: "userMessage", id: "u1", clientId: first.clientUserMessageId, content: [{ type: "text", text: "say hello", text_elements: [] }] } } })
  daemon.push({ method: "item/agentMessage/delta", params: { threadId: ref, turnId: "t1", itemId: "m1", delta: "o" } })
  daemon.push({ method: "item/completed", params: { threadId: ref, turnId: "t1", item: { type: "agentMessage", id: "m1", text: "hello" } } })
  daemon.push({ method: "turn/completed", params: { threadId: ref, turn: { id: "t1", status: "completed", items: [] } } })
  await until(() => node().agent!.state === "idle")
  expect(border.conversation("n1")).toEqual([
    { from: "user", text: "say hello" },
    { from: "agent", text: "hello" },
  ])

  expect(await border.act({ type: "selectModel", id: "n1", model: "acme-large", reasoning: "high" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "sendMessage", id: "n1", text: "again" })).toMatchObject({ ok: true, errors: [] })
  expect(daemon.calls.filter((call) => call.method === "turn/start").at(-1)!.params).toMatchObject({ threadId: ref, input: [{ type: "text", text: "again" }], model: "acme-large", effort: "high" })
  daemon.threads.set(ref, { ...daemon.threads.get(ref)!, status: { type: "active", activeFlags: [] } })
  daemon.push({ method: "thread/status/changed", params: { threadId: ref, status: { type: "active", activeFlags: [] } } })
  daemon.push({ method: "turn/started", params: { threadId: ref, turn: { id: "t2", status: "inProgress", items: [] } } })
  await until(() => node().agent!.state === "working")
  expect(await border.act({ type: "interruptAgent", id: "n1" })).toMatchObject({ ok: true, errors: [] })
  expect(daemon.calls.filter((call) => call.method === "turn/interrupt")).toEqual([{ method: "turn/interrupt", params: { threadId: ref, turnId: "t2" } }])

  await border.act({ type: "importSession", provider: codexName, ref: A })
  expect(await border.act({ type: "loadConversation", id: `agent:${A}`, limit: 2 })).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation(`agent:${A}`).map((message) => message.text)).toEqual(["finished", "Write a long list of colors, twenty lines"])
  expect((await border.models(codexName, {})).models.map((model) => model.ref)).toEqual(["acme-large", "acme-small"])
})

test("typed folder: the session starts in any existing absolute folder, even one Codex never saw; changing a started session's folder is refused naming what is possible", async () => {
  const { border, provider, daemon, root } = await setup()
  await provider.observe!(border.host, { control: true })
  const fresh = join(root, "fresh")
  mkdirSync(fresh)
  expect(await border.locate(codexName, `${fresh}/`)).toEqual({ folder: fresh, group: { key: fresh, title: "fresh" } })
  await expect(border.locate(codexName, join(root, "missing"))).rejects.toMatchObject({ code: "folder-unknown" })
  await expect(border.locate(codexName, "relative")).rejects.toMatchObject({ code: "folder-unknown" })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hello" })
  expect(await border.act({ type: "changeFolder", id: "n1", folder: fresh })).toMatchObject({ ok: true })
  expect(await border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: codexName, model: "acme-small" })).toMatchObject({ ok: true, errors: [] })
  expect(daemon.calls.find((call) => call.method === "thread/start")!.params).toEqual({ cwd: fresh, model: "acme-small" })
  expect(border.state().map.nodes.n1!.agent).toMatchObject({ role: "orchestrator", harness: { group: { key: fresh, title: "fresh" }, folder: fresh } })
  expect(await border.act({ type: "changeFolder", id: "n1", folder: root })).toEqual({ ok: false, error: "provider codex does not support changing a session's folder; start a new session in that folder" })
})

test("attachments: images go as data URL image items, other files are saved in the attachments folder and named in the text; reloading brings both back", async () => {
  const { provider, daemon, root } = await setup()
  const blobs = new Map<string, Uint8Array>()
  const store: FileStore = { put: (file) => (blobs.set(file.name, file.data), { ref: file.name, name: file.name, mime: file.mime, size: file.data.length }), get: (ref) => blobs.get(ref) }
  const border = createBorder(empty(), { [codexName]: provider }, {}, store)
  await provider.observe!(border.host, { control: true })
  expect(border.capabilities()[codexName]).toContain("attachFiles")
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hello" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: codexName, model: "acme-small", group: join(root, "project") })
  const ref = border.state().map.nodes.n1!.agent!.ref
  const shot = store.put({ name: "shot.png", mime: "image/png", data: new Uint8Array(Buffer.from("png-bytes")) })
  const notes = store.put({ name: "notes.txt", mime: "text/plain", data: new Uint8Array(Buffer.from("the secret word is heliotrope\n")) })
  expect(await border.act({ type: "sendMessage", id: "n1", text: "read these", attachments: [shot, notes] })).toMatchObject({ ok: true, errors: [] })
  const input: Line[] = daemon.calls.filter((call) => call.method === "turn/start").at(-1)!.params.input
  const saved = /- (\S+)$/.exec(input[0]!.text)![1]!
  expect(saved.startsWith(join(root, "attachments") + "/")).toBe(true)
  expect(readFileSync(saved, "utf8")).toBe("the secret word is heliotrope\n")
  expect(input).toEqual([
    { type: "text", text: `read these\n\nAttached files (open them from these paths):\n- ${saved}`, text_elements: [] },
    { type: "image", url: `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}` },
  ])
  daemon.stored.set(ref, [{ id: "t1", status: "completed", items: [{ type: "userMessage", id: "u1", clientId: "mv:1", content: input }, { type: "agentMessage", id: "m1", text: "heliotrope" }] }])
  expect(await border.act({ type: "loadConversation", id: "n1", limit: 10 })).toMatchObject({ ok: true, errors: [] })
  const history = border.conversation("n1")
  expect(history.map((message) => [message.from, message.text, (message.attachments ?? []).map((attachment) => attachment.name)])).toEqual([
    ["user", "read these", ["image.png", "notes.txt"]],
    ["agent", "heliotrope", []],
  ])
})

test("clear refusals: no login, a session open in another Codex process and a subagent that does not accept direct messages", async () => {
  const { border, provider, daemon, work } = await setup()
  await provider.observe!(border.host, { control: true })
  daemon.auth = { authMethod: null, authToken: null, requiresOpenaiAuth: true }
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hello" })
  const refused = await border.act({ type: "startAgent", id: "n1", role: "lead", provider: codexName, model: "acme-small", group: work })
  expect(refused).toMatchObject({ errors: [expect.stringContaining("Codex is not logged in")] })
  expect(border.state().map.nodes.n1!.agent).toBeUndefined()
  expect(daemon.calls.some((call) => call.method === "thread/start")).toBe(false)
  daemon.auth = { authMethod: "chatgpt", authToken: null, requiresOpenaiAuth: true }
  await border.act({ type: "importSession", provider: codexName, ref: B })
  daemon.busyElsewhere.add(B)
  expect(await border.act({ type: "sendMessage", id: `agent:${B}`, text: "hello" })).toMatchObject({ ok: true, errors: [expect.stringContaining(`session ${B} is open in another Codex process`)] })
  expect(daemon.calls.some((call) => call.method === "turn/start")).toBe(false)
  daemon.threads.set(SUB, { ...daemon.threads.get(SUB)!, canAcceptDirectInput: false })
  await border.act({ type: "importSession", provider: codexName, ref: A })
  expect(await border.act({ type: "sendMessage", id: `agent:${SUB}`, text: "hello" })).toMatchObject({ errors: [expect.stringContaining("does not accept direct messages")] })
})

test("renaming a session from the map goes through thread/name/set; a rename in another client follows live and the check keeps it", async () => {
  const { border, provider, daemon } = await setup()
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "importSession", provider: codexName, ref: A })
  const title = () => border.state().map.nodes[`agent:${A}`]!.title
  expect(await border.act({ type: "editTitle", id: `agent:${A}`, title: "Greeting" })).toMatchObject({ ok: true, errors: [] })
  expect(daemon.calls.filter((call) => call.method === "thread/name/set")).toEqual([{ method: "thread/name/set", params: { threadId: A, name: "Greeting" } }])
  expect(title()).toBe("Greeting")
  daemon.threads.set(A, { ...daemon.threads.get(A)!, name: "Named in the terminal" })
  daemon.push({ method: "thread/name/updated", params: { threadId: A, threadName: "Named in the terminal" } })
  await until(() => title() === "Named in the terminal")
  await border.check()
  expect(title()).toBe("Named in the terminal")
  expect(provider.rename).toBeDefined()
})

test("check: a session that vanished from Codex becomes an issue and the known folders go to the group list", async () => {
  const { border, provider, daemon, work } = await setup()
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "importSession", provider: codexName, ref: B })
  daemon.threads.delete(B)
  const report = await border.check()
  expect(report.issues).toContain(`the node "Say hello" points to session ${B}, which does not exist in Codex (or was archived); stop following it or move the link to another session`)
  expect(report.issues.filter((issue) => issue.includes(`"project"`))).toEqual([])
  expect(border.state().map.nodes[`project:${work}`]).toBeDefined()
})

test("missing Codex program: clear refusal, without trying another path", async () => {
  const connect = connectDaemon("/does/not/exist/codex", "/tmp/nothing")
  await expect(connect({ message: () => undefined, closed: () => undefined })).rejects.toThrow("the Codex program was not found: /does/not/exist/codex")
})

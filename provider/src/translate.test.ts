import { expect, test } from "bun:test"
import type { AgentEvent, ProviderEvent } from "./contract"
import { entryRef, formAnswer, fromMap, initialState, modelList, modelRef, startRoot, translate, type RawEvent } from "./translate"
import roots from "../fixtures/roots.json"
import models from "../fixtures/opencode-models.json"

const model = "acme-agent/acme-medium"

const streamed = async (name: keyof typeof roots): Promise<ProviderEvent[]> => {
  const text = await Bun.file(`${import.meta.dir}/../fixtures/${name}.jsonl`).text()
  const raws = text.trim().split("\n").map((line) => JSON.parse(line) as RawEvent)
  const first = startRoot(initialState(1_000_000), roots[name], model, "request")
  return raws.reduce(
    (acc, raw) => {
      const next = translate(acc.state, raw)
      return { state: next.state, events: [...acc.events, ...next.events] }
    },
    first,
  ).events
}

const recorded = async (name: keyof typeof roots): Promise<AgentEvent[]> =>
  (await streamed(name)).filter((event): event is AgentEvent => event.type !== "agentTextPartial" && event.type !== "agentTool")

const started = (agentRef: string, parentAgentRef?: string): AgentEvent =>
  parentAgentRef === undefined
    ? { type: "agentStarted", agentRef, title: "request", provider: "opencode", model }
    : { type: "agentStarted", agentRef, parentAgentRef, owner: parentAgentRef, harness: { parent: parentAgentRef, fixed: true }, role: "subagent", title: "Capital lookup", provider: "opencode", model }
const state = (agentRef: string, s: "working" | "idle" | "waiting_user"): AgentEvent => ({ type: "agentStateChanged", agentRef, state: s })
const activity = (agentRef: string, text: string, kind?: string): AgentEvent => ({ type: "agentActivity", agentRef, activity: text, ...(kind ? { kind } : {}) }) as AgentEvent
const context = (agentRef: string, contextUsed: number): AgentEvent => ({ type: "agentContextChanged", agentRef, contextUsed })
const said = (agentRef: string, text: string): AgentEvent => ({ type: "agentSaid", agentRef, text, messageId: expect.stringMatching(new RegExp(`^${agentRef}:msg_`)) }) as AgentEvent
const user = (agentRef: string, text: string): AgentEvent => ({ type: "userSaid", agentRef, text, harnessId: expect.any(String) as unknown as string })

test("a simple recorded request becomes state, activity and context", async () => {
  const r = roots.simple
  expect(await recorded("simple")).toEqual([
    started(r),
    state(r, "working"),
    user(r, "Name a primary color."),
    activity(r, "thinking", "thinking"),
    activity(r, "responding", "writing"),
    said(r, "Blue."),
    context(r, 0.0182),
    state(r, "idle"),
  ])
})

test("a recorded subagent becomes a child agent and ends with agentFinished", async () => {
  const r = roots.subagent
  const events = await recorded("subagent")
  const child = events.find((event) => event.type === "agentStarted" && event.parentAgentRef === r)
  expect(child).toBeDefined()
  const c = child!.agentRef
  expect(events).toEqual([
    started(r),
    state(r, "working"),
    user(r, "Use the subagent tool to ask one subagent for the capital of France, then tell me its answer."),
    activity(r, "thinking", "thinking"),
    activity(r, "using subagent", "delegating"),
    activity(r, "Capital lookup", "delegating"),
    started(c, r),
    context(r, 0.0091),
    state(c, "working"),
    user(c, "You are a subagent spawned by another session.\nState the capital of France."),
    activity(r, "thinking", "thinking"),
    activity(c, "thinking", "thinking"),
    activity(r, "responding", "writing"),
    said(r, "Subagent started; I will report its answer shortly."),
    context(r, 0.0098),
    state(r, "idle"),
    activity(c, "responding", "writing"),
    said(c, "Paris"),
    context(c, 0.0109),
    state(c, "idle"),
    { type: "agentFinished", agentRef: c },
    state(r, "working"),
    activity(r, "thinking", "thinking"),
    activity(r, "responding", "writing"),
    said(r, "Paris"),
    context(r, 0.011),
    state(r, "idle"),
  ])
})

test("a recorded permission request becomes waiting_user and goes back to working", async () => {
  const r = roots.permission
  const events = await recorded("permission")
  expect(events.slice(0, 9)).toEqual([
    started(r),
    state(r, "working"),
    user(r, "Run the shell command: date -u +%Y. Then reply with the year only."),
    activity(r, "thinking", "thinking"),
    activity(r, "using shell", "command"),
    activity(r, "date", "command"),
    state(r, "waiting_user"),
    activity(r, "waiting for permission: shell", "waiting"),
    { type: "agentAsked", agentRef: r, requestId: "per_000000000001FIXTURE0000001", kind: "permission", text: "shell date -u +%Y", always: true },
  ])
  expect(events.slice(9)).toEqual([
    { type: "agentRequestClosed", agentRef: r, requestId: "per_000000000001FIXTURE0000001" },
    state(r, "working"),
    context(r, 0.0182),
    activity(r, "thinking", "thinking"),
    activity(r, "responding", "writing"),
    said(r, "2026"),
    context(r, 0.0098),
    state(r, "idle"),
  ])
})

test("a recorded question becomes agentAsked of kind question, goes back to working and the answer becomes agentSaid", async () => {
  const r = roots.question
  const events = await recorded("question")
  expect(events.slice(0, 7)).toEqual([
    started(r),
    state(r, "working"),
    user(r, "Ask me one question using your question tool (not plain text): which unit system do I prefer, metric or imperial? Then wait for my answer."),
    activity(r, "thinking", "thinking"),
    activity(r, "using question", "waiting"),
    state(r, "waiting_user"),
    activity(r, "waiting for an answer", "waiting"),
  ])
  expect(events[7]).toEqual({
    type: "agentAsked",
    agentRef: r,
    requestId: "frm_000000000001FIXTURE0000001",
    kind: "question",
    text: "Which unit system do you prefer? (Metric / Imperial)",
  })
  expect(events.slice(8, 10)).toEqual([{ type: "agentRequestClosed", agentRef: r, requestId: "frm_000000000001FIXTURE0000001" }, state(r, "working")])
  expect(events).toContainEqual(said(r, "You picked imperial."))
  expect(events.at(-1)).toEqual(state(r, "idle"))
})

test("a form that is not a question, from an unknown session or without fields is ignored", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const created = (form: Record<string, unknown>) => translate(start.state, { type: "form.created", data: { form } }).events
  const base = { id: "frm_1", sessionID: "ses_x", fields: [{ key: "q0", type: "string" }] }
  expect(created({ ...base, metadata: { kind: "other" } })).toEqual([])
  expect(created({ ...base, sessionID: "ses_y", metadata: { kind: "question" } })).toEqual([])
  expect(created({ ...base, fields: [], metadata: { kind: "question" } })).toEqual([])
  expect(created({ ...base, metadata: { kind: "question" } })).toHaveLength(3)
})

test("form.replied of an unknown form does not change the state", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  expect(translate(start.state, { type: "form.replied", data: { id: "frm_z", sessionID: "ses_x", answer: {} } }).events).toEqual([])
})

test("empty text does not become agentSaid", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  expect(translate(start.state, { type: "session.text.ended", data: { sessionID: "ses_x", text: "  " } }).events).toEqual([])
})

test("formAnswer: one field gets the whole text; several get one line each", () => {
  expect(formAnswer(["q0"], "Blue\nmore")).toEqual({ q0: "Blue\nmore" })
  expect(formAnswer(["q0", "q1"], "a\nb")).toEqual({ q0: "a", q1: "b" })
  expect(formAnswer(["q0", "q1"], "a")).toEqual({ q0: "a", q1: "" })
})

test("a recorded interruption leaves the agent idle", async () => {
  const events = await recorded("interrupt")
  expect(events.at(-1)).toEqual(state(roots.interrupt, "idle"))
})

test("an execution failure (schema format, not recorded) becomes agentFailed", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const result = translate(start.state, {
    type: "session.execution.failed",
    data: { sessionID: "ses_x", error: { type: "provider", message: "without credits" } },
  })
  expect(result.events).toEqual([{ type: "agentFailed", agentRef: "ses_x", reason: "provider: without credits" }])
})

test("events of unknown sessions are ignored", () => {
  const start = initialState(1000)
  expect(translate(start, { type: "session.execution.started", data: { sessionID: "ses_other" } }).events).toEqual([])
  expect(
    translate(start, {
      type: "session.created",
      data: { sessionID: "ses_y", parentID: "ses_other", title: "t", model: { providerID: "p", id: "m" } },
    }).events,
  ).toEqual([])
})

test("a recorded todowrite becomes agentTasksChanged with the whole list", async () => {
  const r = roots.todo
  const tasks = (statuses: ("pending" | "in_progress" | "done")[]): AgentEvent => ({
    type: "agentTasksChanged",
    agentRef: r,
    tasks: ["draft", "review", "publish"].map((title, index) => ({ title, status: statuses[index]! })),
  })
  const events: AgentEvent[] = (await recorded("todo")).filter((event) => event.type === "agentTasksChanged")
  expect(events).toEqual([tasks(["pending", "pending", "pending"]), tasks(["done", "in_progress", "pending"])])
})

test("a malformed todo or one from another tool does not become agentTasksChanged", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const called = (id: string, input: unknown) => ({ type: "session.tool.called", data: { sessionID: "ses_x", id, input } })
  const named = translate(start.state, { type: "session.tool.input.started", data: { sessionID: "ses_x", id: "t1", name: "todowrite" } })
  const tasks = (raw: RawEvent) => translate(named.state, raw).events.filter((event) => event.type === "agentTasksChanged")
  expect(tasks(called("t1", { todos: [null] }))).toEqual([])
  expect(tasks(called("t2", { todos: [{ content: "a", status: "pending" }] }))).toEqual([])
  expect(tasks(called("t1", { todos: [] }))).toHaveLength(1)
})

test("an agent that failed leaves the state and no longer receives events", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const failed = translate(start.state, { type: "session.execution.failed", data: { sessionID: "ses_x", error: { message: "x" } } })
  expect("ses_x" in failed.state.agents).toBe(false)
  expect(translate(failed.state, { type: "session.execution.started", data: { sessionID: "ses_x" } }).events).toEqual([])
})

test("a user message from another client: enters when OpenCode delivers it, with attachments; the one sent through the map, the synthetic one, the cancelled one and the one from an unknown session stay out", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const run = (raws: RawEvent[]) => raws.reduce((acc, raw) => { const next = translate(acc.state, raw); return { state: next.state, events: [...acc.events, ...next.events] } }, { state: start.state, events: [] as ProviderEvent[] }).events
  const enqueued = (inboxID: string, item: Record<string, unknown>, sessionID = "ses_x"): RawEvent => ({ type: "session.inbox.enqueued", data: { sessionID, inboxID, item } })
  const delivered = (inboxID: string, sessionID = "ses_x"): RawEvent => ({ type: "session.inbox.delivered", data: { sessionID, inboxID } })
  const image = { data: Buffer.from("png").toString("base64"), mime: "image/png", name: "/tmp/photo.png", source: { type: "file" } }
  expect(run([enqueued("msg_1", { type: "user", payload: { text: "hi from outside", files: [image] }, delivery: "steer" })])).toEqual([])
  expect(run([enqueued("msg_1", { type: "user", payload: { text: "hi from outside", files: [image] }, delivery: "steer" }), delivered("msg_1")])).toEqual([
    { type: "userSaid", agentRef: "ses_x", text: "hi from outside", harnessId: "msg_1", files: [{ name: "photo.png", mime: "image/png", data: new Uint8Array(Buffer.from("png")) }] },
  ])
  expect(run([enqueued("msg_2", { type: "user", payload: { text: "from the map", metadata: { mindBots: "map" } }, delivery: "steer" }), delivered("msg_2")])).toEqual([])
  expect(run([enqueued("msg_3", { type: "synthetic", payload: { text: "<background-result>" }, delivery: "steer" }), delivered("msg_3")])).toEqual([])
  expect(run([enqueued("msg_4", { type: "user", payload: { text: "gave up" }, delivery: "queue" }), { type: "session.inbox.cancelled", data: { sessionID: "ses_x", inboxID: "msg_4" } }, delivered("msg_4")])).toEqual([])
  expect(run([enqueued("msg_5", { type: "user", payload: { text: "other" }, delivery: "steer" }, "ses_other"), delivered("msg_5", "ses_other")])).toEqual([])
})

test("message queue: an attachment without bytes becomes a notice in the text; an old entry expires; the queue has a limit; removing the session forgets what it had", async () => {
  const { forgetInbox } = await import("./translate")
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const step = (state: typeof start.state, raw: RawEvent) => translate(state, raw)
  const enqueued = (inboxID: string, payload: Record<string, unknown>, created: number): RawEvent => ({ type: "session.inbox.enqueued", created, data: { sessionID: "ses_x", inboxID, item: { type: "user", payload, delivery: "steer" } } })
  const remote = step(start.state, enqueued("msg_url", { text: "", files: [{ mime: "image/png", name: "remote.png", source: { type: "url" } }] }, 1000))
  expect(step(remote.state, { type: "session.inbox.delivered", data: { sessionID: "ses_x", inboxID: "msg_url" } }).events).toEqual([
    { type: "userSaid", agentRef: "ses_x", text: "[attachment unavailable: remote.png]", harnessId: "msg_url" },
  ])
  const old = step(start.state, enqueued("msg_old", { text: "old" }, 1000)).state
  const later = step(old, enqueued("msg_nova", { text: "new" }, 1000 + 16 * 60_000)).state
  expect(Object.keys(later.inbox)).toEqual(["msg_nova"])
  let full = start.state
  for (let index = 0; index < 250; index++) full = step(full, enqueued(`msg_${index}`, { text: String(index) }, 5000)).state
  expect(Object.keys(full.inbox)).toHaveLength(200)
  expect(full.inbox.msg_249).toBeDefined()
  expect(Object.keys(forgetInbox(full, "ses_x").inbox)).toEqual([])
})

test("message queue: the one from the map is remembered only by id until delivery; the deadline holds on any inbox event; clearInbox empties", async () => {
  const { clearInbox, isMapInbox } = await import("./translate")
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const map = translate(start.state, { type: "session.inbox.enqueued", created: 1000, data: { sessionID: "ses_x", inboxID: "msg_map", item: { type: "user", payload: { text: "from the map", metadata: { mindBots: "map" } }, delivery: "steer" } } }).state
  expect(isMapInbox(map, "msg_map")).toBe(true)
  expect(map.inbox).toEqual({})
  const delivered = translate(map, { type: "session.inbox.delivered", created: 1100, data: { sessionID: "ses_x", inboxID: "msg_map" } })
  expect(delivered.events).toEqual([])
  expect(isMapInbox(delivered.state, "msg_map")).toBe(false)
  const fora = translate(start.state, { type: "session.inbox.enqueued", created: 1000, data: { sessionID: "ses_x", inboxID: "msg_fora", item: { type: "user", payload: { text: "de fora" }, delivery: "queue" } } }).state
  const after = translate(fora, { type: "session.inbox.cancelled", created: 1000 + 16 * 60_000, data: { sessionID: "ses_x", inboxID: "other" } }).state
  expect(after.inbox).toEqual({})
  expect(clearInbox(fora).inbox).toEqual({})
})

test("recorded streaming text: partials with the accumulated text and the same messageId; the end of the turn forgets the accumulated text", async () => {
  const events = await streamed("interrupt")
  const partials = events.filter((event) => event.type === "agentTextPartial") as Extract<ProviderEvent, { type: "agentTextPartial" }>[]
  expect(partials.length).toBeGreaterThan(2)
  expect(new Set(partials.map((partial) => partial.messageId)).size).toBe(1)
  partials.slice(1).forEach((partial, index) => expect(partial.text.startsWith(partials[index]!.text) && partial.text.length > partials[index]!.text.length).toBe(true))
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const delta = (text: string): RawEvent => ({ type: "session.text.delta", data: { sessionID: "ses_x", assistantMessageID: "msg_a", ordinal: 0, delta: text } })
  expect(translate(start.state, delta("without start")).events).toEqual([])
  const opened = translate(start.state, { type: "session.text.started", data: { sessionID: "ses_x", assistantMessageID: "msg_a", ordinal: 0 } }).state
  const first = translate(opened, delta("Hello"))
  const second = translate(first.state, delta(", world"))
  expect(second.events).toEqual([{ type: "agentTextPartial", agentRef: "ses_x", messageId: "ses_x:msg_a:0", text: "Hello, world" }])
  expect(translate(second.state, { type: "session.execution.interrupted", data: { sessionID: "ses_x" } }).state.texts).toEqual({})
  expect(translate(second.state, { type: "session.text.ended", data: { sessionID: "ses_x", assistantMessageID: "msg_a", ordinal: 0, text: "Hello, world" } }).state.texts).toEqual({})
})

test("current activity: kind by the tool and short label from the input, without secret or output", async () => {
  const { toolKind, toolLabel } = await import("./translate")
  expect(["shell", "read", "webfetch", "task", "question", "todowrite"].map(toolKind)).toEqual(["command", "file", "web", "delegating", "waiting", "other"])
  expect(toolLabel("command", { command: "bun test   provider" })).toBe("bun test provider")
  expect(toolLabel("command", { command: "curl -H 'Authorization: Bearer abc' https://x" })).toBe("curl")
  expect(toolLabel("command", { command: "mysql --password=secret" })).toBe("mysql")
  expect(toolLabel("command", { command: `echo ${"word ".repeat(20)}` })).toHaveLength(80)
  expect(toolLabel("command", { command: "API_KEY=value program --x" })).toBe("command")
  expect(toolLabel("command", { command: "TOKEN='part1 part2' program" })).toBe("command")
  expect(toolLabel("command", { command: "FOO=1 node app.js" })).toBe("command")
  expect(toolLabel("command", { command: "/usr/bin/curl -H 'Authorization: x' https://a" })).toBe("curl")
  expect(toolLabel("command", { command: "git clone https://user:secret@github.com/x/y" })).toBe("git")
  expect(toolLabel("command", { command: "curl https://example.test/download?sig=value" })).toBe("curl")
  expect(toolLabel("command", { command: "curl example.test/download?sig=value" })).toBe("curl")
  expect(toolLabel("command", { command: "ssh user@server" })).toBe("ssh")
  expect(toolLabel("command", { command: "mysql -uroot -psecret" })).toBe("mysql")
  expect(toolLabel("command", { command: `deploy ghp_${"a".repeat(36)}` })).toBe("deploy")
  expect(toolLabel("command", { command: "x".repeat(120) })!.length).toBeLessThanOrEqual(40)
  expect(toolLabel("web", { url: "https://user:secret@example.com/a?token=1" })).toBe("example.com/a")
  expect(toolLabel("file", { filePath: "/Users/a/proj/src/app.ts" })).toBe("src/app.ts")
  expect(toolLabel("web", { url: "https://bun.sh/docs/api?x=1" })).toBe("bun.sh/docs/api")
  expect(toolLabel("web", { query: "bun websockets" })).toBe("bun websockets")
  expect(toolLabel("delegating", { description: "Review the PR", prompt: "long text" })).toBe("Review the PR")
  expect(toolLabel("other", { anything: 1 })).toBeUndefined()
})

test("streaming text after reconnecting or restarting: only the message whose start was seen streams; the interrupted one stops until it ends, and the new ones continue", async () => {
  const { loseStreams, forgetStreams } = await import("./translate")
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const delta = (message: string, text: string): RawEvent => ({ type: "session.text.delta", data: { sessionID: "ses_x", assistantMessageID: message, ordinal: 0, delta: text } })
  const opening = (message: string): RawEvent => ({ type: "session.text.started", data: { sessionID: "ses_x", assistantMessageID: message, ordinal: 0 } })
  const before = translate(translate(start.state, opening("msg_a")).state, delta("msg_a", "Hello")).state
  const lost = loseStreams(before)
  expect(translate(lost, delta("msg_a", " world")).events).toEqual([])
  expect(translate(translate(lost, opening("msg_b")).state, delta("msg_b", "Novo")).events).toEqual([{ type: "agentTextPartial", agentRef: "ses_x", messageId: "ses_x:msg_b:0", text: "Novo" }])
  const ended = translate(lost, { type: "session.text.ended", data: { sessionID: "ses_x", assistantMessageID: "msg_a", ordinal: 0, text: "Hello world" } })
  expect(ended.events).toEqual([{ type: "agentSaid", agentRef: "ses_x", text: "Hello world", messageId: "ses_x:msg_a:0" }])
  expect(ended.state.texts).toEqual({})
  expect(forgetStreams(before, "ses_x").texts).toEqual({})
  expect(forgetStreams(before, "ses_y").texts).toEqual(before.texts)
  const tool = translate(start.state, { type: "session.tool.input.started", data: { sessionID: "ses_x", id: "t1", name: "shell" } }).state
  expect(Object.keys(tool.tools)).toEqual(["ses_x:t1"])
  expect(translate(tool, { type: "session.execution.interrupted", data: { sessionID: "ses_x" } }).state.tools).toEqual({})
})

test("delivery after the queue deadline: the expired entry counts as unseen, so the message is fetched from the session", async () => {
  const { unseenDelivery } = await import("./translate")
  const start = startRoot(initialState(1000), "ses_x", model, "request").state
  const queued = translate(start, { type: "session.inbox.enqueued", created: 1_000, data: { sessionID: "ses_x", inboxID: "in_1", item: { type: "user", payload: { text: "hi" } } } }).state
  const delivered = (created: number): RawEvent => ({ type: "session.inbox.delivered", created, data: { sessionID: "ses_x", inboxID: "in_1" } })
  expect(unseenDelivery(queued, delivered(2_000))).toBe(false)
  expect(unseenDelivery(queued, delivered(1_000 + 16 * 60_000))).toBe(true)
  expect(unseenDelivery(queued, { type: "session.inbox.delivered", created: 2_000, data: { sessionID: "ses_x", inboxID: "in_2" } })).toBe(true)
})

test("real model list: each ref is unique and identifies the option (id, not modelID)", () => {
  const entries = models.data as Parameters<typeof modelList>[0]
  const naive = entries.filter((entry) => entry.type === undefined || entry.type === "chat").map((entry) => `${entry.providerID}/${entry.modelID}`)
  expect(new Set(naive).size).toBeLessThan(naive.length)
  const list = modelList(entries)
  const refs = list.map((model) => model.ref)
  expect(new Set(refs).size).toBe(refs.length)
  expect(list.find((model) => model.ref === "acme/acme-large")?.title).toBe("Acme Large")
  expect(list.find((model) => model.ref === "acme/acme-large-fast")?.title).toBe("Acme Large Fast")
  expect(modelRef("acme/acme-large-fast", "high")).toEqual({ providerID: "acme", id: "acme-large-fast", variant: "high" })
  expect(entryRef({ providerID: "a", modelID: "b" })).toBe("a/b")
})

test("model list: a repeated ref becomes a single item", () => {
  expect(modelList([{ providerID: "a", id: "m", modelID: "m", name: "M" }, { providerID: "a", id: "m", modelID: "m", name: "M2" }])).toEqual([{ ref: "a/m", title: "M", reasoning: [] }])
})

test("messages tagged by the map are recognized", () => {
  expect(fromMap({ mindBots: "map" })).toBe(true)
  expect(fromMap({})).toBe(false)
})

const toolEvents = async (name: keyof typeof roots) => (await streamed(name)).filter((event) => event.type === "agentTool")

test("a recorded shell call becomes one running tool and the same id again with output and exit code", async () => {
  const calls = await toolEvents("permission")
  expect(calls.map((event) => (event as { tool: unknown }).tool)).toEqual([
    { id: "toolu_01Fixture000000000000001", kind: "command", name: "shell", summary: "date -u +%Y", state: "running" },
    { id: "toolu_01Fixture000000000000001", kind: "command", name: "shell", summary: "date -u +%Y", output: "2026\n", exit: 0, state: "done" },
  ])
})

test("a recorded subagent call is a delegating tool with the task description as summary", async () => {
  const calls = (await toolEvents("subagent")).map((event) => (event as { tool: Record<string, unknown> }).tool)
  expect(calls.map((tool) => [tool.kind, tool.name, tool.summary, tool.state])).toEqual([
    ["delegating", "subagent", "Capital lookup", "running"],
    ["delegating", "subagent", "Capital lookup", "done"],
  ])
  expect(calls[1]!.output).toContain("working in the background")
})

test("a recorded question call is a tool that waits and ends with the answer", async () => {
  const calls = (await toolEvents("question")).map((event) => (event as { tool: Record<string, unknown> }).tool)
  expect(calls.map((tool) => [tool.kind, tool.state])).toEqual([["waiting", "running"], ["waiting", "done"]])
})

const toolRun = (name: string, input: unknown, end: RawEvent) => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const steps: RawEvent[] = [
    { type: "session.tool.input.started", data: { sessionID: "ses_x", id: "t1", name } },
    { type: "session.tool.called", data: { sessionID: "ses_x", id: "t1", input } },
    end,
  ]
  const result = steps.reduce((acc, raw) => {
    const next = translate(acc.state, raw)
    return { state: next.state, tools: [...acc.tools, ...next.events.flatMap((event) => (event.type === "agentTool" ? [event.tool] : []))] }
  }, { state: start.state, tools: [] as any[] })
  return result
}

test("a shell call that exits non-zero ends failed with the exit code and its output", () => {
  const { tools, state } = toolRun("shell", { command: "bun test\n  --bail", description: "Run the tests" }, {
    type: "session.tool.success",
    data: { sessionID: "ses_x", id: "t1", content: [{ type: "text", text: "1 fail\n" }], metadata: { exit: 1, truncated: false } },
  })
  expect(tools).toEqual([
    { id: "t1", kind: "command", name: "shell", summary: "bun test --bail", description: "Run the tests", detail: "bun test\n  --bail", state: "running" },
    { id: "t1", kind: "command", name: "shell", summary: "bun test --bail", description: "Run the tests", detail: "bun test\n  --bail", output: "1 fail\n", exit: 1, state: "failed" },
  ])
  expect(state.calls).toEqual({})
  expect(state.tools).toEqual({})
})

test("session.tool.failed ends the call failed with the error message as output", () => {
  const { tools } = toolRun("grep", { pattern: "Message", path: "/home/user/projects/app/core/src" }, {
    type: "session.tool.failed",
    data: { sessionID: "ses_x", id: "t1", error: { type: "tool.execution", message: "Search path does not exist: /home/user/projects/app/core/src" } },
  })
  expect(tools.map((tool) => [tool.state, tool.summary, tool.output])).toEqual([
    ["running", "Message · /home/user/projects/app/core/src", undefined],
    ["failed", "Message · /home/user/projects/app/core/src", "Search path does not exist: /home/user/projects/app/core/src"],
  ])
})

test("file, web and unnamed-server tools keep their summary; secrets in commands and output are masked", () => {
  expect(toolRun("read", { path: "/home/user/projects/app/src/a.ts" }, { type: "session.tool.success", data: { sessionID: "ses_x", id: "t1", content: [{ type: "text", text: "x" }], metadata: {} } }).tools[0].summary).toBe("/home/user/projects/app/src/a.ts")
  expect(toolRun("webfetch", { url: "https://example.com/docs" }, { type: "session.tool.success", data: { sessionID: "ses_x", id: "t1", content: [], metadata: {} } }).tools[1]).toEqual({ id: "t1", kind: "web", name: "webfetch", summary: "https://example.com/docs", state: "done" })
  const secret = toolRun("shell", { command: "API_TOKEN=abc123 bun run deploy" }, { type: "session.tool.success", data: { sessionID: "ses_x", id: "t1", content: [{ type: "text", text: "password: hunter2" }], metadata: { exit: 0 } } }).tools[1]
  expect(secret.summary).toBe("API_TOKEN=*** bun run deploy")
  expect(secret.output).toBe("password: ***")
})

test("a tool that ends without its start being seen produces no tool event", () => {
  const start = startRoot(initialState(1000), "ses_x", model, "request")
  const ended = translate(start.state, { type: "session.tool.success", data: { sessionID: "ses_x", id: "lost", content: [{ type: "text", text: "x" }], metadata: {} } })
  expect(ended.events).toEqual([])
})

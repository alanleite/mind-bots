import { expect, test } from "bun:test"
import type { CoreState, MindMap } from "../../core/index"
import { createBorder } from "./border"
import { readOnly, type Provider } from "./provider"
import { createSimulatedProvider } from "./simulated"

const fast = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / 100))
const settle = (ms = 60) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type Watched = { state: () => CoreState; subscribe: (listener: () => void) => () => void; subscribeConversation: (listener: () => void) => () => void }

const until = (border: Watched, predicate: (state: CoreState) => boolean) =>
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

const emptyMap = (): MindMap => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

const boot = async (options: { control?: boolean; map?: MindMap } = {}) => {
  const control = options.control ?? true
  const sim = createSimulatedProvider(fast, "new")
  const provider: Provider = control ? sim : readOnly(sim)
  const border = createBorder(options.map ?? emptyMap(), { simulated: provider })
  const imported = await provider.observe!({ act: border.act, map: () => border.state().map }, { control, importDays: 30 })
  return { border, imported }
}

const agentOf = (border: Awaited<ReturnType<typeof boot>>["border"], id: string) => border.state().map.nodes[id]!.agent!

test("the simulated provider imports existing sessions into a project, with the pending request flagged", async () => {
  const { border, imported } = await boot()
  expect(imported).toEqual({ groups: 1, sessions: 4, running: 1, calls: [] })
  const nodes = border.state().map.nodes
  expect(nodes["project:/simulated/demo-project"]).toMatchObject({ title: "demo-project" })
  expect(nodes["agent:existing-conversation"]).toMatchObject({ parent: "project:/simulated/demo-project", title: "Previous conversation" })
  expect(agentOf(border, "agent:existing-conversation")).toMatchObject({ state: "idle", provider: "simulated" })
  expect(agentOf(border, "agent:existing-permission")).toMatchObject({ state: "waiting_user", pending: [{ id: "existing-permission.p", kind: "permission" }] })
  expect(border.conversation("agent:existing-permission").at(-1)).toEqual({ from: "agent", text: "shell ls", request: { id: "existing-permission.p", kind: "permission" } })
  expect(nodes["provider:simulated"]).toMatchObject({ title: "simulated", parent: "root" })
  expect(nodes["agent:existing-no-group"]).toMatchObject({ parent: "provider:simulated", title: "Session without a project" })
  expect(border.rejected()).toEqual([])
})

test("reading the conversation of an existing session: the latest messages, with 'more', and the pending request at the end", async () => {
  const { border } = await boot()
  const events: unknown[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  await border.act({ type: "loadConversation", id: "agent:existing-conversation", limit: 3 })
  expect(events.at(-1)).toEqual({
    type: "conversationLoaded",
    id: "agent:existing-conversation",
    messages: [
      { from: "agent", text: "answer 29" },
      { from: "user", text: "question 30" },
      { from: "agent", text: "answer 30" },
    ],
    more: true,
  })
  await border.act({ type: "loadConversation", id: "agent:existing-conversation", limit: 500 })
  expect(events.at(-1)).toMatchObject({ more: false })
  expect(border.conversation("agent:existing-conversation")).toHaveLength(60)
  await border.act({ type: "loadConversation", id: "agent:existing-permission" })
  expect(border.conversation("agent:existing-permission")).toEqual([
    { from: "user", text: "list the files" },
    { from: "agent", text: "I will run ls." },
    { from: "agent", text: "shell ls", request: { id: "existing-permission.p", kind: "permission" } },
  ])
})

test("answering the pending request makes the existing session continue", async () => {
  const { border } = await boot()
  await border.act({ type: "answerRequest", id: "agent:existing-permission", requestId: "existing-permission.p", answer: "allow" })
  await settle()
  expect(border.conversation("agent:existing-permission").at(-1)).toEqual({ from: "agent", text: "Rodei ls: a.txt b.txt" })
  expect(agentOf(border, "agent:existing-permission")).toMatchObject({ state: "idle" })
  expect(agentOf(border, "agent:existing-permission").pending).toBeUndefined()
})

test("a message to an existing session gets an answer", async () => {
  const { border } = await boot()
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "all good?" })
  await settle()
  expect(border.conversation("agent:existing-idle").slice(-2)).toEqual([
    { from: "user", text: "all good?" },
    { from: "agent", text: "Noted: all good?" },
  ])
  await border.act({ type: "loadConversation", id: "agent:existing-idle" })
  expect(border.conversation("agent:existing-idle")).toEqual([
    { from: "user", text: "hi" },
    { from: "agent", text: "Hello!" },
    { from: "user", text: "all good?" },
    { from: "agent", text: "Noted: all good?" },
  ])
})

test("a long turn is interrupted: it stays idle, the node continues and the final text does not arrive", async () => {
  const { border } = await boot()
  await border.act({ type: "sendMessage", id: "agent:existing-conversation", text: "write a long text" })
  await settle(30)
  expect(agentOf(border, "agent:existing-conversation").state).toBe("working")
  await border.act({ type: "interruptAgent", id: "agent:existing-conversation" })
  expect(agentOf(border, "agent:existing-conversation")).toMatchObject({ state: "idle", activity: "interrupted" })
  await settle(200)
  expect(border.conversation("agent:existing-conversation").some((m) => m.text === "Long text ready.")).toBe(false)
  expect(agentOf(border, "agent:existing-conversation").state).toBe("idle")
})

test("interrupting a session stopped at a request clears the request, and answering afterwards is refused", async () => {
  const { border } = await boot()
  await border.act({ type: "interruptAgent", id: "agent:existing-permission" })
  expect(agentOf(border, "agent:existing-permission")).toMatchObject({ state: "idle" })
  expect(agentOf(border, "agent:existing-permission").pending).toBeUndefined()
  expect(await border.act({ type: "answerRequest", id: "agent:existing-permission", requestId: "existing-permission.p", answer: "allow" })).toMatchObject({ ok: false })
})

test("a new session from a node stays on the node and reimporting does not duplicate", async () => {
  const first = await boot()
  await first.border.act({ type: "createNode", id: "n1", parent: "root", title: "do something" })
  await first.border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await settle()
  expect(agentOf(first.border, "n1")).toMatchObject({ ref: "new-1", role: "lead" })
  const second = await boot({ map: first.border.state().map })
  expect(Object.keys(second.border.state().map.nodes).sort()).toEqual(Object.keys(first.border.state().map.nodes).sort())
  expect(second.border.rejected()).toEqual([])
})

test("moving the session to another node: the link continues on the new node after reimporting, without recreating the old one", async () => {
  const first = await boot()
  await first.border.act({ type: "createNode", id: "project", parent: "project:/simulated/demo-project", title: "My project" })
  await first.border.act({ type: "loadConversation", id: "agent:existing-idle" })
  const moved = await first.border.act({ type: "moveAgent", id: "agent:existing-idle", to: "project" })
  expect(moved).toMatchObject({ ok: true })
  expect(first.border.conversation("project")).toEqual([
    { from: "user", text: "hi" },
    { from: "agent", text: "Hello!" },
  ])
  const second = await boot({ map: first.border.state().map })
  const nodes = second.border.state().map.nodes
  expect(nodes.project!.agent!.ref).toBe("existing-idle")
  expect(nodes.project!.title).toBe("My project")
  expect(nodes["agent:existing-idle"]!.agent).toBeUndefined()
  expect(Object.values(nodes).filter((node) => node.agent?.ref === "existing-idle")).toHaveLength(1)
  await second.border.act({ type: "sendMessage", id: "project", text: "continue" })
  await settle()
  expect(second.border.conversation("project").at(-1)).toEqual({ from: "agent", text: "Noted: continue" })
})

test("in read-only mode the simulated provider imports without requests or text, and the control actions are refused", async () => {
  const { border } = await boot({ control: false })
  expect(agentOf(border, "agent:existing-permission").pending).toBeUndefined()
  expect(await border.act({ type: "loadConversation", id: "agent:existing-conversation" })).toEqual({ ok: false, error: "provider simulated does not support reading conversations" })
  expect(await border.act({ type: "interruptAgent", id: "agent:existing-conversation" })).toEqual({ ok: false, error: "provider simulated does not support interrupting" })
  expect(await border.act({ type: "sendMessage", id: "agent:existing-conversation", text: "x" })).toEqual({ ok: false, error: "provider simulated does not support sending messages" })
})

test("without --control, the simulated provider does not command a session it does not know (map saved with imported sessions)", async () => {
  const sim = createSimulatedProvider(fast, "new")
  await expect(sim.send("existing-no-group", "hi")).rejects.toThrow("unknown session")
  await expect(sim.interrupt("existing-no-group")).rejects.toThrow("unknown session")
  await expect(sim.load("existing-no-group", 5)).rejects.toThrow("unknown session")
})

test("a simulated subagent belongs to the session that created it: it does not leave it, but the session goes to another node taking it along", async () => {
  const { border } = await boot()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "do something" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await settle()
  expect(border.state().map.nodes["agent:new-1.a"]).toMatchObject({ parent: "n1", agent: { owner: "new-1" } })
  expect(await border.act({ type: "moveNode", id: "agent:new-1.a", parent: "root" })).toMatchObject({ ok: false })
  expect(await border.act({ type: "moveNode", id: "agent:new-1.a", parent: "n1", after: "agent:new-1.b" })).toMatchObject({ ok: false })
  await border.act({ type: "createNode", id: "project", parent: "root", title: "Project" })
  expect(await border.act({ type: "moveAgent", id: "n1", to: "project" })).toMatchObject({ ok: true })
  expect(["agent:new-1.a", "agent:new-1.b"].map((id) => border.state().map.nodes[id]!.parent)).toEqual(["project", "project"])
})

test("the simulated provider reports the last activity of the existing sessions and updates it at the end of each turn", async () => {
  const { border } = await boot()
  const idle = border.state().map.nodes["agent:existing-idle"]!.agent!.harness!.lastActivity!
  expect(Date.now() - idle).toBeGreaterThan(24 * 86_400_000)
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "I am back" })
  await settle()
  expect(Date.now() - border.state().map.nodes["agent:existing-idle"]!.agent!.harness!.lastActivity!).toBeLessThan(60_000)
})

test("a harness that does not report the date: the field stays absent and nothing breaks", async () => {
  const listeners = new Set<(event: any) => void>()
  const bare: Provider = {
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    observe: async (host) => {
      await host.act({ type: "createNode", id: "agent:x", parent: "root", title: "x" })
      listeners.forEach((listener) => listener({ type: "agentStarted", agentRef: "x", nodeId: "agent:x", harness: {}, role: "orchestrator", provider: "nu", model: "m" }))
      return { groups: 0, sessions: 1, running: 0, calls: [] }
    },
  }
  const border = createBorder(emptyMap(), { nu: bare })
  await bare.observe!({ act: border.act, map: () => border.state().map }, { control: true })
  expect(border.state().map.nodes["agent:x"]!.agent!.harness).toEqual({})
  expect(border.rejected()).toEqual([])
})

test("in the simulated provider, the start of a turn and the end of a subagent also update the last activity", async () => {
  let clock = 1_000
  const sim = createSimulatedProvider(fast, "new", () => clock)
  const border = createBorder(emptyMap(), { simulated: sim })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "x" })
  clock = 2_000
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await settle()
  expect(border.state().map.nodes.n1!.agent!.harness!.lastActivity).toBe(2_000)
  clock = 3_000
  await border.act({ type: "answerRequest", id: "n1", requestId: "new-1.q", answer: "short" })
  await settle()
  expect(border.state().map.nodes["agent:new-1.a"]!.agent).toMatchObject({ state: "done", harness: { lastActivity: 3_000 } })
  expect(border.state().map.nodes.n1!.agent!.harness!.lastActivity).toBe(3_000)
})

const fresh = async () => {
  const sim = createSimulatedProvider(fast, "new")
  const border = createBorder(emptyMap(), { simulated: sim })
  const imported = await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  return { sim, border, imported }
}

test("by default the map starts empty: starting does not import anything", async () => {
  const { border, imported } = await fresh()
  expect(imported).toEqual({ groups: 0, sessions: 0, running: 0, calls: [] })
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
})

test("catalog: the most recent sessions not yet imported, with limit, group, state, last activity and subagents", async () => {
  const { border } = await fresh()
  const first = await border.catalog("simulated", { all: true, limit: 2 })
  expect(first.sessions).toEqual([
    { ref: "existing-permission", title: "Stopped at a permission", group: { key: "/simulated/demo-project", title: "demo-project" }, state: "working", lastActivity: expect.any(Number), subagents: 0, interaction: { human: true, userMessages: 1, lastUserMessageAt: expect.any(Number) } },
    { ref: "existing-conversation", title: "Previous conversation", group: { key: "/simulated/demo-project", title: "demo-project" }, state: "idle", lastActivity: expect.any(Number), subagents: 0, interaction: { human: true, userMessages: 30, lastUserMessageAt: expect.any(Number) } },
  ])
  expect(first.next).toEqual(expect.any(String))
  const rest = await border.catalog("simulated", { all: true, limit: 2, cursor: first.next })
  expect(rest.sessions.map((session) => session.ref)).toEqual(["existing-no-group", "existing-idle"])
  expect(rest.sessions[0]).not.toHaveProperty("group")
  expect(first.groups).toEqual([{ key: "/simulated/demo-project", title: "demo-project", sessions: 3, hidden: 0, lastActivity: expect.any(Number) }, { key: "/simulated/other", title: "other", sessions: 0, hidden: 0 }, { key: "/simulated/new", title: "new", sessions: 0, hidden: 0 }])
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
})

test("catalog: search by title and group name; a matching group comes as an item; an already imported session does not appear", async () => {
  const { border } = await fresh()
  const byTitle = await border.catalog("simulated", { all: true, search: "idle", limit: 8 })
  expect(byTitle.sessions.map((session) => session.ref)).toEqual(["existing-idle"])
  expect(byTitle.groups).toEqual([])
  const byGroup = await border.catalog("simulated", { all: true, search: "DEMO", limit: 8 })
  expect(byGroup.groups!.map((group) => group.key)).toEqual(["/simulated/demo-project"])
  expect(byGroup.sessions.map((session) => session.ref).sort()).toEqual(["existing-conversation", "existing-idle", "existing-permission"])
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-permission" })
  const after = await border.catalog("simulated", { all: true, limit: 8 })
  expect(after.sessions.map((session) => session.ref)).toEqual(["existing-conversation", "existing-no-group", "existing-idle"])
  expect((await border.catalog("simulated", { all: true, group: "/simulated/demo-project" })).sessions.map((session) => session.ref)).toEqual(["existing-conversation", "existing-idle"])
})

test("importing a session puts it under the given node (or the root) and it becomes followed; it cannot be imported twice", async () => {
  const { border } = await fresh()
  await border.act({ type: "createNode", id: "mine", parent: "root", title: "my project" })
  expect(await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle", under: "mine" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:existing-idle"]).toMatchObject({ parent: "project:/simulated/demo-project", agent: { harness: { group: { key: "/simulated/demo-project" } } } })
  expect(border.state().map.nodes["project:/simulated/demo-project"]).toMatchObject({ parent: "mine", folder: "/simulated/demo-project" })
  expect(border.state().map.nodes["project:/simulated/demo-project"]!.followed).toBeUndefined()
  expect(await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })).toMatchObject({ ok: false, error: expect.stringContaining("is already on the map") })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-no-group" })
  expect(border.state().map.nodes["agent:existing-no-group"]!.parent).toBe("root")
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "hi" })
  await until(border, () => border.conversation("agent:existing-idle").at(-1)?.text === "Noted: hi")
  expect(border.conversation("agent:existing-idle").at(-1)).toEqual({ from: "agent", text: "Noted: hi" })
})

test("importing a group creates the group node under the given node and brings its sessions, with the pending request", async () => {
  const { border } = await fresh()
  expect(await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })).toMatchObject({ ok: true, errors: [] })
  const nodes = border.state().map.nodes
  expect(nodes["project:/simulated/demo-project"]).toMatchObject({ parent: "root", title: "demo-project" })
  expect(["existing-conversation", "existing-permission", "existing-idle"].map((ref) => nodes[`agent:${ref}`]!.parent)).toEqual(Array(3).fill("project:/simulated/demo-project"))
  expect(nodes["agent:existing-permission"]!.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "existing-permission.p" }] })
  expect(nodes["agent:existing-no-group"]).toBeUndefined()
  expect(await border.act({ type: "importGroup", provider: "simulated", key: "/nothing" })).toMatchObject({ ok: true, errors: [expect.stringContaining("unknown group")] })
})

test("unfollowing removes the session or the group from the map without touching the harness; on starting again they do not come back", async () => {
  const { border } = await fresh()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-no-group" })
  expect(await border.act({ type: "removeNode", id: "agent:existing-no-group" })).toMatchObject({ ok: false })
  expect(await border.act({ type: "untrack", id: "agent:existing-no-group" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "untrack", id: "project:/simulated/demo-project" })).toMatchObject({ ok: true })
  expect(Object.keys(border.state().map.nodes)).toEqual(["root"])
  const again = createSimulatedProvider(fast, "other")
  const next = createBorder(border.state().map, { simulated: again })
  expect(await again.observe({ act: next.act, map: () => next.state().map }, { control: true })).toMatchObject({ sessions: 0 })
})

test("on starting again, only what was already on the map is followed again, plus what belongs to it", async () => {
  const { border } = await fresh()
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  const again = createSimulatedProvider(fast, "other")
  const next = createBorder(border.state().map, { simulated: again })
  expect(await again.observe({ act: next.act, map: () => next.state().map }, { control: true })).toMatchObject({ sessions: 2 })
  await next.act({ type: "loadConversation", id: "agent:existing-conversation", limit: 2 })
  expect(next.conversation("agent:existing-conversation")).toHaveLength(2)
  expect(Object.keys(next.state().map.nodes).sort()).toEqual(["agent:existing-conversation", "agent:existing-idle", "project:/simulated/demo-project", "root"])
  expect(next.state().map.nodes["agent:existing-idle"]).toMatchObject({ parent: "agent:existing-conversation" })
})

test("catalog: importing a session between pages does not skip the next one", async () => {
  const { border } = await fresh()
  const first = await border.catalog("simulated", { limit: 1 })
  expect(first.sessions.map((session) => session.ref)).toEqual(["existing-permission"])
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-permission" })
  const second = await border.catalog("simulated", { limit: 1, cursor: first.next })
  expect(second.sessions.map((session) => session.ref)).toEqual(["existing-conversation"])
})

test("simulated: --import-days cuts by last activity; a session created by the simulated provider and removed from the map returns to the catalog", async () => {
  const sim = createSimulatedProvider(fast, "new")
  const border = createBorder(emptyMap(), { simulated: sim })
  expect(await sim.observe({ act: border.act, map: () => border.state().map }, { control: true, importDays: 3 })).toMatchObject({ sessions: 2 })
  expect(border.state().map.nodes["agent:existing-idle"]).toBeUndefined()
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "task new" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await until(border, (state) => (state.map.nodes.n1!.agent?.pending?.length ?? 0) > 0)
  await border.act({ type: "untrack", id: "n1" })
  const found = await border.catalog("simulated", { search: "task new" })
  expect(found.sessions.map((session) => session.ref)).toEqual(["new-1"])
  expect(await border.act({ type: "importSession", provider: "simulated", ref: "new-1" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:new-1"]).toMatchObject({ parent: "project:/simulated/new", title: "task new" })
})

test("simulated: a session started on a node under an imported group is born in that group and the node shows the group", async () => {
  const { border } = await fresh()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "createNode", id: "idea", parent: "project:/simulated/demo-project", title: "new" })
  await border.act({ type: "startAgent", id: "idea", role: "lead", provider: "simulated", model: "simulated/large" })
  await until(border, (state) => state.map.nodes.idea!.agent?.harness?.group !== undefined)
  expect(border.state().map.nodes.idea!.agent!.harness!.group).toEqual({ key: "/simulated/demo-project", title: "demo-project" })
})

test("simulated: a session created by it, removed while waiting for an answer, comes back with subagents, request and state", async () => {
  const sim = createSimulatedProvider(fast, "new")
  const border = createBorder(emptyMap(), { simulated: sim })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "task" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await until(border, (state) => (state.map.nodes.n1!.agent?.pending?.length ?? 0) > 0)
  expect(border.state().map.nodes.n1!.agent!.pending).toEqual([{ id: "new-1.q", kind: "question" }])
  await border.act({ type: "untrack", id: "n1" })
  expect(await border.act({ type: "importSession", provider: "simulated", ref: "new-1" })).toMatchObject({ ok: true, errors: [] })
  const nodes = border.state().map.nodes
  expect(nodes["agent:new-1"]!.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "new-1.q", kind: "question" }] })
  expect(["agent:new-1.a", "agent:new-1.b"].map((id) => [nodes[id]!.parent, nodes[id]!.agent!.owner])).toEqual([
    ["agent:new-1", "new-1"],
    ["agent:new-1", "new-1"],
  ])
})

test("simulated: an imported session receives what was cited in the text; what only passed through a tool or code block stays out", async () => {
  const { border } = await fresh()
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  await until(border, (state) => (state.map.nodes["agent:existing-conversation"]!.references?.length ?? 0) === 2)
  expect(border.state().map.nodes["agent:existing-conversation"]!.references).toEqual([
    { kind: "file", title: "docs/architecture.md", target: "/simulated/demo-project/docs/architecture.md", origin: "harness" },
    { kind: "link", title: "nodejs.org/docs", target: "https://nodejs.org/docs", origin: "harness" },
  ])
})

test("simulated: a link and a file cited in a new turn enter at the end of the turn; a command and a deleted one do not; User's stays", async () => {
  const { border } = await fresh()
  const id = "agent:existing-conversation"
  const targets = () => (border.state().map.nodes[id]!.references ?? []).map((reference) => reference.target)
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  await until(border, () => targets().length === 2)
  await border.act({ type: "addReference", id, reference: { kind: "link", title: "do User", target: "https://user.dev" } })
  await border.act({ type: "removeReference", id, index: targets().indexOf("https://nodejs.org/docs") })
  await border.act({ type: "sendMessage", id, text: "run the health test" })
  await until(border, (state) => state.map.nodes[id]!.agent!.state === "idle" && border.conversation(id).at(-1)?.text === "Command run: the service answered.")
  await border.act({ type: "sendMessage", id, text: "keep https://new.dev/guide" })
  await until(border, () => targets().includes("https://new.dev/guide"))
  await border.act({ type: "sendMessage", id, text: "write notes/summary.md" })
  await until(border, () => targets().includes("/simulated/demo-project/notes/summary.md"))
  await border.check()
  expect(targets()).toEqual(["/simulated/demo-project/docs/architecture.md", "https://user.dev", "https://new.dev/guide", "/simulated/demo-project/notes/summary.md"])
  expect(border.state().map.nodes[id]!.dismissedReferences).toEqual(["https://nodejs.org/docs"])
})

test("simulated: dragging a session under a node of another folder only changes the place; the session's folder only changes by the request to the harness", async () => {
  const { border } = await fresh()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "createNode", id: "other", parent: "root", title: "other", folder: "/simulated/other" })
  await border.act({ type: "createNode", id: "note", parent: "agent:existing-idle", title: "note" })
  expect(await border.act({ type: "moveNode", id: "agent:existing-idle", parent: "other" })).toMatchObject({ ok: true, errors: [] })
  const nodes = border.state().map.nodes
  expect(nodes["agent:existing-idle"]).toMatchObject({ parent: "other", agent: { harness: { group: { key: "/simulated/demo-project" } } } })
  expect(nodes.note!.parent).toBe("agent:existing-idle")
})

test("simulated: a finished session with subagents, removed and reimported, comes back with the subagents finished", async () => {
  const sim = createSimulatedProvider(fast, "new")
  const border = createBorder(emptyMap(), { simulated: sim })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "task" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await until(border, (state) => (state.map.nodes.n1!.agent?.pending?.length ?? 0) > 0)
  await border.act({ type: "answerRequest", id: "n1", requestId: "new-1.q", answer: "short" })
  await until(border, (state) => state.map.nodes.n1!.agent!.state === "idle" && ["agent:new-1.a", "agent:new-1.b"].every((id) => state.map.nodes[id]?.agent?.state === "done"))
  await border.act({ type: "untrack", id: "n1" })
  await border.act({ type: "importSession", provider: "simulated", ref: "new-1" })
  const nodes = border.state().map.nodes
  expect(["agent:new-1.a", "agent:new-1.b"].map((id) => nodes[id]!.agent!.state)).toEqual(["done", "done"])
})

test("simulated: a session that changed folder, removed and reimported, comes back on the new folder's node", async () => {
  const { border } = await fresh()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "createNode", id: "project:/simulated/other", parent: "root", title: "other", folder: "/simulated/other" })
  expect(await border.act({ type: "changeFolder", id: "agent:existing-idle", folder: "/simulated/other" })).toMatchObject({ ok: true })
  expect(border.state().map.nodes["agent:existing-idle"]!.parent).toBe("project:/simulated/demo-project")
  expect(await border.act({ type: "untrack", id: "agent:existing-idle" })).toMatchObject({ ok: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  expect(border.state().map.nodes["agent:existing-idle"]).toMatchObject({ parent: "project:/simulated/other", agent: { harness: { group: { key: "/simulated/other" } } } })
  expect(border.state().map.nodes["project:/simulated/other"]!.followed).toBeUndefined()
  await border.act({ type: "untrack", id: "agent:existing-idle" })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/other" })
  expect(border.state().map.nodes["agent:existing-idle"]!.parent).toBe("project:/simulated/other")
  expect(border.state().map.nodes["project:/simulated/other"]!.followed).toBe(true)
  await border.act({ type: "untrack", id: "project:/simulated/other" })
  const page = await border.catalog("simulated", { limit: 8 })
  expect(page.groups!.map((group) => group.key).sort()).toEqual(["/simulated/demo-project", "/simulated/new", "/simulated/other"])
})

test("check on the simulated provider: an up-to-date map has nothing; a node linked to a session the simulated provider does not know and an inactive provider node are reported", async () => {
  const map: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      old: { id: "old", parent: "root", order: 0, title: "session old", agent: { ref: "vanished", role: "lead", provider: "simulated", model: "m", state: "idle", contextUsed: 0 } },
      other: { id: "other", parent: "root", order: 1, title: "from opencode", agent: { ref: "ses_x", role: "lead", provider: "opencode", model: "m", state: "idle", contextUsed: 0 } },
    },
  }
  const sim = createSimulatedProvider(fast, "new")
  const border = createBorder(map, { simulated: sim })
  await sim.observe!(border.host, { control: true })
  expect(await border.check()).toEqual({
    fixed: [
      '"session old": counts as chosen by the user (it is out of the place where the import would put it)',
      '"from opencode": counts as chosen by the user (it is out of the place where the import would put it)',
    ],
    issues: [
      'node "session old" points to session vanished, which does not exist in the simulated provider; stop following it or move the link to another session',
      'node "from opencode" is linked to session ses_x of provider opencode, which is not active on this server',
    ],
  })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "untrack", id: "old" })
  await border.act({ type: "untrack", id: "other" })
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
})

const manualClock = () => {
  const due: (() => void)[] = []
  return {
    sleep: () => new Promise<void>((resolve) => due.push(resolve)),
    advance: async () => {
      due.splice(0).forEach((resolve) => resolve())
      await new Promise<void>((resolve) => setImmediate(resolve))
    },
  }
}

test("check on the simulated provider does not interrupt a turn in progress", async () => {
  const clock = manualClock()
  const sim = createSimulatedProvider(clock.sleep, "new")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  const state = () => border.state().map.nodes["agent:existing-idle"]!.agent!.state
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "continue" })
  await clock.advance()
  expect(state()).toBe("working")
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(state()).toBe("working")
  await clock.advance()
  expect(state()).toBe("working")
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  await clock.advance()
  await clock.advance()
  expect(state()).toBe("idle")
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(state()).toBe("idle")
})

test("simulated: importing a loose session brings the group as a place, without following; another of the same group falls on the same node; only after following the group, its other sessions enter on their own at startup", async () => {
  const first = await fresh()
  await first.border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  await first.border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  const nodes = first.border.state().map.nodes
  expect(nodes["project:/simulated/demo-project"]).toMatchObject({ parent: "root", folder: "/simulated/demo-project" })
  expect(nodes["project:/simulated/demo-project"]!.followed).toBeUndefined()
  expect(["agent:existing-idle", "agent:existing-conversation"].map((id) => nodes[id]!.parent)).toEqual(["project:/simulated/demo-project", "project:/simulated/demo-project"])
  const again = createSimulatedProvider(fast, "new")
  const second = createBorder(first.border.state().map, { simulated: again })
  await again.observe(second.host, { control: true })
  expect(second.state().map.nodes["agent:existing-permission"]).toBeUndefined()
  expect(await second.check()).toEqual({ fixed: [], issues: [] })
  await second.act({ type: "followFolder", id: "project:/simulated/demo-project" })
  const third = createSimulatedProvider(fast, "new")
  const border = createBorder(second.state().map, { simulated: third })
  await third.observe(border.host, { control: true })
  expect(border.state().map.nodes["agent:existing-permission"]!.parent).toBe("project:/simulated/demo-project")
})

test("simulated: a group made only of sessions created through the map appears in the catalog and can be imported whole", async () => {
  const { border } = await fresh()
  await border.act({ type: "createNode", id: "project:/simulated/new", parent: "root", title: "new", folder: "/simulated/new", followed: true })
  await border.act({ type: "createNode", id: "idea", parent: "project:/simulated/new", title: "new idea" })
  await border.act({ type: "startAgent", id: "idea", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await until(border, (state) => state.map.nodes.idea!.agent?.harness?.group?.key === "/simulated/new")
  await border.act({ type: "untrack", id: "project:/simulated/new" })
  const page = await border.catalog("simulated", { limit: 20 })
  expect(page.groups!.map((group) => group.key)).toContain("/simulated/new")
  expect(await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/new" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["agent:new-1"]).toMatchObject({ parent: "project:/simulated/new", title: "new idea" })
  expect(border.state().map.nodes["project:/simulated/new"]!.followed).toBe(true)
})

test("visibility in the simulated provider: the catalog by default only with human interaction and counts the hidden ones; with all, every one with who created it; importing the group brings all with the facts; a message through the map counts as interaction", async () => {
  const { border } = await fresh()
  const page = await border.catalog("simulated", { limit: 20 })
  expect(page.sessions.map((session) => session.ref)).toEqual(["existing-permission", "existing-conversation"])
  expect(page.hidden).toBe(2)
  expect(page.groups).toEqual([{ key: "/simulated/demo-project", title: "demo-project", sessions: 2, hidden: 1, lastActivity: expect.any(Number) }, { key: "/simulated/other", title: "other", sessions: 0, hidden: 0 }, { key: "/simulated/new", title: "new", sessions: 0, hidden: 0 }])
  const all = await border.catalog("simulated", { limit: 20, all: true })
  expect(all.hidden).toBe(0)
  expect(Object.fromEntries(all.sessions.map((session) => [session.ref, [session.createdBy, session.interaction?.human]]))).toEqual({
    "existing-permission": [undefined, true],
    "existing-conversation": [undefined, true],
    "existing-no-group": [{ kind: "automation" }, false],
    "existing-idle": [{ kind: "session", ref: "existing-conversation" }, false],
  })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  const harness = (id: string) => border.state().map.nodes[id]!.agent!.harness!
  expect(harness("agent:existing-idle")).toMatchObject({ createdBy: { kind: "session", ref: "existing-conversation" }, interaction: { human: false, userMessages: 0 } })
  expect(harness("agent:existing-conversation").interaction).toMatchObject({ human: true, userMessages: 30 })
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "now I said so" })
  await until(border, (state) => state.map.nodes["agent:existing-idle"]!.agent!.harness!.interaction!.human === true)
  expect(harness("agent:existing-idle").createdBy).toEqual({ kind: "session", ref: "existing-conversation" })
  expect(harness("agent:existing-idle").interaction).toMatchObject({ human: true, userMessages: 1, lastUserMessageAt: expect.any(Number) })
  await border.act({ type: "createNode", id: "n1", parent: "project:/simulated/demo-project", title: "new" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" })
  await until(border, (state) => state.map.nodes.n1!.agent?.harness?.interaction !== undefined)
  expect(border.state().map.nodes.n1!.agent!.harness!.interaction).toMatchObject({ human: true, userMessages: 1 })
  expect(await border.check()).toEqual({ fixed: [], issues: [] })
  expect(harness("agent:existing-idle").interaction!.human).toBe(true)
})

test("simulated: starting on a node without a folder is refused with group-required; a chosen group starts on it and the node stays where it is; an unknown group is refused; a node with a folder passes the folder to children created afterwards; a provider without groups starts directly", async () => {
  const { border } = await fresh()
  await border.act({ type: "createNode", id: "loose", parent: "root", title: "do" })
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: false, code: "group-required" })
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/does-not-exist" })).toMatchObject({ ok: false, code: "group-unknown" })
  expect(border.state().map.nodes.loose!.agent).toBeUndefined()
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/other" })).toMatchObject({ ok: true })
  await until(border, (state) => state.map.nodes.loose!.agent?.harness?.group !== undefined)
  expect(border.state().map.nodes.loose).toMatchObject({ parent: "root", agent: { harness: { group: { key: "/simulated/other" } } } })
  await border.act({ type: "createNode", id: "mine", parent: "root", title: "my project" })
  await border.act({ type: "changeFolder", id: "mine", folder: "/simulated/new" })
  await border.act({ type: "createNode", id: "task", parent: "mine", title: "task" })
  expect(await border.act({ type: "startAgent", id: "task", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: true })
  await until(border, (state) => state.map.nodes.task!.agent?.harness?.group !== undefined)
  expect(border.state().map.nodes.task).toMatchObject({ parent: "mine", agent: { harness: { group: { key: "/simulated/new" }, folder: "/simulated/new" } } })
  const sim = createSimulatedProvider(fast, "nogroup")
  const flat = createBorder(emptyMap(), { simulated: { ...sim, groups: undefined } })
  await flat.act({ type: "createNode", id: "n1", parent: "root", title: "do" })
  expect(await flat.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: true })
  await until(flat, (state) => state.map.nodes.n1!.agent !== undefined)
  expect(flat.state().map.nodes.n1!.agent!.harness?.group).toBeUndefined()
})

test("border: an action that arrives while the border checks the folder of a startAgent is not lost; a node folder that changes in between refuses the start", async () => {
  const sim = createSimulatedProvider(fast, "gate")
  let release: () => void = () => {}
  const gated = { ...sim, locate: async (folder: string) => { await new Promise<void>((resolve) => (release = resolve)); return sim.locate(folder) } }
  const border = createBorder(emptyMap(), { simulated: gated })
  await border.act({ type: "createNode", id: "mine", parent: "root", title: "mine", folder: "/simulated/new" })
  await border.act({ type: "createNode", id: "n1", parent: "mine", title: "do" })
  const starting = border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" })
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(await border.act({ type: "createNode", id: "other", parent: "root", title: "during" })).toMatchObject({ ok: true })
  release()
  expect(await starting).toMatchObject({ ok: true })
  expect(border.state().map.nodes.other).toBeDefined()
  await border.act({ type: "createNode", id: "n2", parent: "mine", title: "again" })
  const second = border.act({ type: "startAgent", id: "n2", role: "lead", provider: "simulated", model: "simulated/large" })
  await new Promise<void>((resolve) => setImmediate(resolve))
  await border.act({ type: "changeFolder", id: "n2", folder: "/simulated/other" })
  release()
  expect(await second).toEqual({ ok: false, error: "the node's folder changed while the session was starting; start it again" })
  expect(border.state().map.nodes.n2!.agent).toBeUndefined()
})

test("simulated: a user message coming from outside enters the conversation before the answer, with an attachment, and the history matches", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "fora")
  const blobs = new Map<string, Uint8Array>()
  const files = {
    put: (file: { name: string; mime: string; data: Uint8Array }) => {
      const ref = `file-${blobs.size + 1}`
      blobs.set(ref, file.data)
      return { ref, name: file.name, mime: file.mime }
    },
    get: (ref: string) => blobs.get(ref),
  }
  const border = createBorder(emptyMap(), { simulated: sim }, {}, files)
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  await sim.external("existing-conversation", "from the other client", [{ name: "note.txt", mime: "text/plain", data: new TextEncoder().encode("x") }])
  await until(border, () => border.conversation("agent:existing-conversation").at(-1)?.text === "Noted: from the other client")
  const live = border.conversation("agent:existing-conversation").slice(-2)
  expect(live.map((message) => [message.from, message.text, message.attachments?.map((attachment) => attachment.name)])).toEqual([
    ["user", "from the other client", ["note.txt"]],
    ["agent", "Noted: from the other client", undefined],
  ])
  await border.act({ type: "loadConversation", id: "agent:existing-conversation", limit: 2 })
  expect(border.conversation("agent:existing-conversation").map((message) => [message.from, message.text])).toEqual([
    ["user", "from the other client"],
    ["agent", "Noted: from the other client"],
  ])
})

test("simulated: the answer arrives streaming before the complete message, and the current activity follows the turn with kind and label; at the end of the turn, the partial and the activity disappear", async () => {
  const clock = manualClock()
  const sim = createSimulatedProvider(clock.sleep, "stream")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "do" })
  const changes: string[] = []
  border.subscribePartial(({ partial }) => changes.push(partial ? `partial: ${partial.text}` : "cleared"))
  const kinds: string[] = []
  border.subscribe(() => {
    const agents = Object.values(border.state().map.nodes).filter((node) => node.agent?.activityKind)
    agents.forEach((node) => {
      const line = `${node.id === "n1" ? "session" : "subagent"}: ${node.agent!.activityKind} ${node.agent!.activity}`
      if (kinds.at(-1) !== line && !kinds.includes(line)) kinds.push(line)
    })
  })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  for (let step = 0; step < 8; step++) await clock.advance()
  expect(kinds).toEqual([
    "session: thinking reading the request: do",
    "session: thinking planning",
    "session: delegating research",
    "subagent: web researching",
    "session: delegating draft",
    "subagent: writing drafting",
    "subagent: web nodejs.org/docs",
    "subagent: file notes/draft.md",
    "session: waiting waiting for an answer",
  ])
  await border.act({ type: "answerRequest", id: "n1", requestId: "stream-1.q", answer: "short" })
  for (let step = 0; step < 8; step++) await clock.advance()
  expect(changes).toEqual(["partial: short", "partial: short summary", "cleared"])
  expect(border.state().conversations.n1!.at(-1)).toEqual({ from: "agent", text: "short summary ready." })
  expect(border.state().map.nodes.n1!.agent).toMatchObject({ state: "idle" })
  expect(border.state().map.nodes.n1!.agent).not.toHaveProperty("activityKind")
  expect(border.partials()).toEqual({})
})

test("simulated: a session on the map creates another, which creates another; they enter on their own in a chain, without human interaction; one removed from the map does not come back, nor do those it created; the place User gave stays", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "create")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-permission" })
  await border.act({ type: "sendMessage", id: "agent:existing-permission", text: "create review > test" })
  await until(border, () => border.conversation("agent:create-2").some((message) => message.text === "Started: test"))
  const nodes = border.state().map.nodes
  expect(nodes["agent:create-1"]).toMatchObject({ parent: "agent:existing-permission", title: "review" })
  expect(nodes["agent:create-2"]).toMatchObject({ parent: "agent:create-1", title: "test" })
  expect(nodes["agent:create-1"]!.agent!.harness).toMatchObject({ createdBy: { kind: "session", ref: "existing-permission" }, interaction: { human: false } })
  expect(nodes["agent:create-2"]!.agent!.harness).toMatchObject({ createdBy: { kind: "session", ref: "create-1" }, interaction: { human: false } })
  expect((await border.check()).fixed.filter((fix) => fix.includes("chosen"))).toEqual([])
  expect(border.state().map.nodes["agent:create-1"]!.agent!.harness!.interaction!.human).toBe(false)
  expect(await border.act({ type: "untrack", id: "agent:create-1" })).toMatchObject({ ok: true })
  expect(border.state().map.nodes["agent:existing-permission"]!.dismissedSessions).toEqual(["create-1"])
  await border.check()
  expect(["agent:create-1", "agent:create-2"].map((id) => id in border.state().map.nodes)).toEqual([false, false])
  await border.act({ type: "sendMessage", id: "agent:existing-permission", text: "create document" })
  await until(border, () => border.conversation("agent:create-3").some((message) => message.text === "Started: document"))
  expect(border.state().map.nodes["agent:create-3"]).toMatchObject({ parent: "agent:existing-permission" })
  expect(await border.act({ type: "moveNode", id: "agent:create-3", parent: "project:/simulated/demo-project" })).toMatchObject({ ok: true })
  await border.check()
  expect(border.state().map.nodes["agent:create-3"]).toMatchObject({ parent: "project:/simulated/demo-project", agent: { harness: { interaction: { human: true } } } })
})

test("simulated: a session created while its creator was off the map enters when the creator enters", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "fora")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-conversation" })
  expect("agent:existing-idle" in border.state().map.nodes).toBe(false)
  expect((await border.check()).fixed).toEqual(['"Idle session": the session entered the map'])
  expect(border.state().map.nodes["agent:existing-idle"]).toMatchObject({ parent: "agent:existing-conversation", agent: { harness: { createdBy: { ref: "existing-conversation" }, interaction: { human: false } } } })
})

test("simulated: interrupting the turn that was going to create the session does not create it", async () => {
  const sim = createSimulatedProvider(fast, "corta")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "create never" })
  await border.act({ type: "interruptAgent", id: "agent:existing-idle" })
  await border.act({ type: "sendMessage", id: "agent:existing-idle", text: "after that" })
  await until(border, () => border.conversation("agent:existing-idle").some((message) => message.text === "Noted: after that"))
  expect(Object.keys(border.state().map.nodes).filter((id) => id.startsWith("agent:corta"))).toEqual([])
  expect((await sim.catalog({ all: true, search: "never" })).sessions).toEqual([])
})

test("simulated: a created session moved to another node and removed from the map does not come back through the old empty node", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "passed")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-permission" })
  await border.act({ type: "sendMessage", id: "agent:existing-permission", text: "create move" })
  await until(border, () => border.conversation("agent:passed-1").some((message) => message.text === "Started: move"))
  await border.act({ type: "createNode", id: "mine", parent: "project:/simulated/demo-project", title: "mine" })
  expect(await border.act({ type: "moveAgent", id: "agent:passed-1", to: "mine" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "untrack", id: "mine" })).toMatchObject({ ok: true })
  await border.check()
  expect(border.state().map.nodes["agent:passed-1"]!.agent).toBeUndefined()
  expect(Object.values(border.state().map.nodes).some((node) => node.agent?.ref === "passed-1")).toBe(false)
})

test("an archived project: it disappears only as metadata; what is under it keeps being maintained, and importing, checking and restarting do not touch it", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "files")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  const group = "project:/simulated/demo-project"
  const before = border.state().map
  expect(await border.act({ type: "archiveNode", id: group })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes[group]).toEqual({ ...before.nodes[group]!, archived: true })
  await border.act({ type: "sendMessage", id: "agent:existing-permission", text: "create new" })
  await until(border, () => border.conversation("agent:files-1").some((message) => message.text === "Started: new"))
  expect(border.state().map.nodes["agent:files-1"]).toMatchObject({ parent: "agent:existing-permission", agent: { state: "idle" } })
  await border.check()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  expect(border.state().map.nodes[group]!.archived).toBe(true)
  const again = createSimulatedProvider(fast, "other")
  const next = createBorder(border.state().map, { simulated: again })
  await again.observe(next.host, { control: true })
  await next.check()
  expect(next.state().map.nodes[group]!.archived).toBe(true)
  expect(next.state().map.nodes["agent:existing-conversation"]!.parent).toBe(group)
  expect(await next.act({ type: "restoreNode", id: group })).toMatchObject({ ok: true })
  expect(next.state().map.nodes[group]).toEqual(before.nodes[group])
})

test("an archived session and the deep idea: they stay followed, what is born from them enters under, and importing, checking and restarting neither archive nor unarchive", async () => {
  const sim = createSimulatedProvider(() => Promise.resolve(), "filesb")
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe(border.host, { control: true })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  const session = "agent:existing-permission"
  await border.act({ type: "createNode", id: "idea", parent: "project:/simulated/demo-project", title: "idea" })
  await border.act({ type: "createNode", id: "deep", parent: "idea", title: "deep" })
  const before = border.state().map
  expect(await border.act({ type: "archiveNode", id: session })).toMatchObject({ ok: true, errors: [] })
  expect(await border.act({ type: "archiveNode", id: "deep" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes[session]).toEqual({ ...before.nodes[session]!, archived: true })
  await border.act({ type: "sendMessage", id: session, text: "create new" })
  await until(border, () => border.conversation("agent:filesb-1").some((message) => message.text === "Started: new"))
  expect(border.state().map.nodes["agent:filesb-1"]).toMatchObject({ parent: session, agent: { state: "idle" } })
  expect(border.state().map.nodes["agent:filesb-1"]!.archived).toBeUndefined()
  await border.check()
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  const flagged = () => Object.values(border.state().map.nodes).filter((node) => node.archived).map((node) => node.id).sort()
  expect(flagged()).toEqual([session, "deep"].sort())
  const again = createSimulatedProvider(fast, "other")
  const next = createBorder(border.state().map, { simulated: again })
  await again.observe(next.host, { control: true })
  await next.check()
  expect(Object.values(next.state().map.nodes).filter((node) => node.archived).map((node) => node.id).sort()).toEqual([session, "deep"].sort())
  expect(await next.act({ type: "restoreNode", id: session })).toMatchObject({ ok: true })
  expect(await next.act({ type: "restoreNode", id: "deep" })).toMatchObject({ ok: true })
  expect({ ...next.state().map.nodes[session], agent: undefined }).toEqual({ ...before.nodes[session], agent: undefined })
  expect(next.state().map.nodes.deep).toEqual(before.nodes.deep)
})

test("archiving also works in read-only mode, because it does not command the harness", async () => {
  const { border } = await boot({ control: false })
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  expect(await border.act({ type: "archiveNode", id: "project:/simulated/demo-project" })).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes["project:/simulated/demo-project"]!.archived).toBe(true)
})

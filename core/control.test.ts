import { expect, test } from "bun:test"
import { applyConversationEvents, applyMapEvents, conversationOf, initialState, stepAction, stepAgentEvent, validateMap } from "./index"
import type { Action, AgentEvent, CoreState, Stepped } from "./index"

const state = (): CoreState => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      free: { id: "free", parent: "root", order: 0, title: "no agent" },
      s1: { id: "s1", parent: "root", order: 1, title: "session" },
      s2: { id: "s2", parent: "root", order: 2, title: "session 2" },
    },
  })
  const started = (agentRef: string, nodeId: string): AgentEvent => ({ type: "agentStarted", agentRef, nodeId, role: "orchestrator", provider: "opencode", model: "m" })
  return [started("ses_1", "s1"), started("ses_2", "s2")].reduce((current, event) => ok(stepAgentEvent(current, event)).state, base)
}

const ok = (result: Stepped): Extract<Stepped, { ok: true }> => {
  if (!result.ok) throw new Error(result.error)
  return result
}
const error = (result: Stepped) => (result.ok ? "" : result.error)
const act = (current: CoreState, action: Action) => stepAction(current, action)

test("interruptAgent returns the command and changes neither the map nor the conversation", () => {
  const before = state()
  const result = ok(act(before, { type: "interruptAgent", id: "s1" }))
  expect(result.commands).toEqual([{ type: "interruptAgent", provider: "opencode", agentRef: "ses_1" }])
  expect(result.events).toEqual([])
  expect(result.conversationEvents).toEqual([])
  expect(result.state).toEqual(before)
})

test("interruptAgent is refused without a node, without an agent and with a finished agent", () => {
  const finished = ok(stepAgentEvent(state(), { type: "agentFinished", agentRef: "ses_2" })).state
  expect(error(act(finished, { type: "interruptAgent", id: "nothing" }))).toContain("does not exist")
  expect(error(act(finished, { type: "interruptAgent", id: "free" }))).toContain("has no agent")
  expect(error(act(finished, { type: "interruptAgent", id: "s2" }))).toContain("has already finished")
  expect(error(act(finished, { type: "interruptAgent", id: 5 } as unknown as Action))).toContain("must be text")
})

test("loadConversation uses the default limit of 50 and accepts another from 1 to 500", () => {
  expect(ok(act(state(), { type: "loadConversation", id: "s1" })).commands).toEqual([
    { type: "loadConversation", provider: "opencode", agentRef: "ses_1", limit: 50 },
  ])
  expect(ok(act(state(), { type: "loadConversation", id: "s1", limit: 500 })).commands[0]).toMatchObject({ limit: 500 })
  for (const limit of [0, 501, 1.5, "7", null])
    expect(error(act(state(), { type: "loadConversation", id: "s1", limit } as unknown as Action))).toContain("limit must be")
})

test("loadConversation also works for a finished agent and is refused without a node or without an agent", () => {
  const finished = ok(stepAgentEvent(state(), { type: "agentFinished", agentRef: "ses_2" })).state
  expect(ok(act(finished, { type: "loadConversation", id: "s2" })).commands).toHaveLength(1)
  expect(error(act(finished, { type: "loadConversation", id: "nothing" }))).toContain("does not exist")
  expect(error(act(finished, { type: "loadConversation", id: "free" }))).toContain("has no agent")
})

test("agentHistory replaces the node's conversation and comes out as conversationLoaded", () => {
  const first = ok(stepAgentEvent(state(), { type: "agentSaid", agentRef: "ses_1", text: "partial" })).state
  expect(conversationOf(first, "s1").at(-1)!.text).toBe("partial")
  const messages = [
    { from: "user" as const, text: "hi" },
    { from: "agent" as const, text: "hello", request: { id: "per_1", kind: "permission" as const } },
  ]
  const result = ok(stepAgentEvent(first, { type: "agentHistory", agentRef: "ses_1", messages, more: true }))
  expect(result.events).toEqual([])
  expect(result.conversationEvents).toEqual([{ type: "conversationLoaded", id: "s1", messages, more: true }])
  expect(conversationOf(result.state, "s1")).toEqual(messages)
  expect(conversationOf(result.state, "s2")).toEqual(conversationOf(first, "s2"))
  expect(applyConversationEvents(first.conversations, result.conversationEvents)).toEqual(result.state.conversations)
})

test("agentHistory of an unknown agent is refused", () => {
  expect(error(stepAgentEvent(state(), { type: "agentHistory", agentRef: "ses_x", messages: [], more: false }))).toContain("does not exist")
})

test("returning to idle clears the pending requests, like finishing", () => {
  const asked = ok(stepAgentEvent(state(), { type: "agentAsked", agentRef: "ses_1", requestId: "per_1", kind: "permission", text: "shell ls" })).state
  expect(asked.map.nodes.s1!.agent!.pending).toEqual([{ id: "per_1", kind: "permission" }])
  const working = ok(stepAgentEvent(asked, { type: "agentStateChanged", agentRef: "ses_1", state: "waiting_user" })).state
  expect(working.map.nodes.s1!.agent!.pending).toHaveLength(1)
  const idle = ok(stepAgentEvent(working, { type: "agentStateChanged", agentRef: "ses_1", state: "idle" })).state
  expect(idle.map.nodes.s1!.agent!.pending).toBeUndefined()
  expect(idle.map.nodes.s1!.agent!.state).toBe("idle")
})

test("moveAgent moves the agent to a text node without an agent; the source stays, without an agent and with its children", () => {
  const base = state()
  const withChild = ok(act(base, { type: "createNode", id: "child", parent: "s1", title: "child" })).state
  const said = ok(stepAgentEvent(withChild, { type: "agentSaid", agentRef: "ses_1", text: "hello" })).state
  const result = ok(act(said, { type: "moveAgent", id: "s1", to: "free" }))
  expect(result.commands).toEqual([])
  expect(result.events).toEqual([
    { type: "nodeChanged", id: "s1", changes: { agent: null } },
    { type: "nodeChanged", id: "free", changes: { agent: { ...said.map.nodes.s1!.agent!, harness: { interaction: { human: true } } } } },
  ])
  expect(result.state.map.nodes.s1!.agent).toBeUndefined()
  expect("agent" in result.state.map.nodes.s1!).toBe(false)
  expect(result.state.map.nodes.child!.parent).toBe("s1")
  expect(result.state.map.nodes.free!.agent!.ref).toBe("ses_1")
  expect(result.conversationEvents).toEqual([{ type: "conversationMoved", id: "s1", to: "free" }])
  expect(conversationOf(result.state, "free")).toEqual(conversationOf(said, "s1"))
  expect(conversationOf(result.state, "s1")).toEqual([])
  expect(applyConversationEvents(said.conversations, result.conversationEvents)).toEqual(result.state.conversations)
  const next = ok(stepAgentEvent(result.state, { type: "agentStateChanged", agentRef: "ses_1", state: "working" })).state
  expect(next.map.nodes.free!.agent!.state).toBe("working")
})

test("moveAgent is refused: source without an agent, nonexistent destination, with an agent or the node itself; any node without a session receives", () => {
  const base = ok(act(state(), { type: "createNode", id: "group", parent: "root", title: "g" })).state
  expect(error(act(base, { type: "moveAgent", id: "free", to: "s1" }))).toContain("has no agent")
  expect(error(act(base, { type: "moveAgent", id: "nothing", to: "free" }))).toContain("does not exist")
  expect(error(act(base, { type: "moveAgent", id: "s1", to: "nothing" }))).toContain("does not exist")
  expect(ok(act(base, { type: "moveAgent", id: "s1", to: "group" })).state.map.nodes.group!.agent!.ref).toBe("ses_1")
  expect(error(act(base, { type: "moveAgent", id: "s1", to: "s2" }))).toContain("already has an agent")
  expect(error(act(base, { type: "moveAgent", id: "s1", to: "s1" }))).toContain("already has an agent")
  expect(error(act(base, { type: "moveAgent", id: "s1", to: 3 } as unknown as Action))).toContain("must be text")
})

test("agentRequestClosed removes only the indicated request; working with a pending request becomes waiting_user", () => {
  const ask = (current: CoreState, requestId: string) =>
    ok(stepAgentEvent(current, { type: "agentAsked", agentRef: "ses_1", requestId, kind: "permission", text: "shell ls" })).state
  const asked = ask(ask(state(), "per_1"), "per_2")
  const closed = ok(stepAgentEvent(asked, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "per_1" }))
  expect(closed.events).toHaveLength(1)
  expect(closed.state.map.nodes.s1!.agent!.pending).toEqual([{ id: "per_2", kind: "permission" }])
  expect(ok(stepAgentEvent(closed.state, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "per_1" })).events).toEqual([])
  const working = ok(stepAgentEvent(closed.state, { type: "agentStateChanged", agentRef: "ses_1", state: "working" })).state
  expect(working.map.nodes.s1!.agent!.state).toBe("waiting_user")
  const last = ok(stepAgentEvent(working, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "per_2" })).state
  expect(last.map.nodes.s1!.agent!.pending).toBeUndefined()
  expect(ok(stepAgentEvent(last, { type: "agentStateChanged", agentRef: "ses_1", state: "working" })).state.map.nodes.s1!.agent!.state).toBe("working")
  expect(error(stepAgentEvent(last, { type: "agentRequestClosed", agentRef: "ses_x", requestId: "per_1" }))).toContain("does not exist")
})

const withSubagent = (): CoreState => {
  const base = state()
  const child = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "sub_1", parentAgentRef: "ses_1", owner: "ses_1", role: "subagent", title: "sub", provider: "opencode", model: "m" })).state
  const free = ok(stepAgentEvent(child, { type: "agentStarted", agentRef: "sub_livre", parentAgentRef: "ses_1", role: "subagent", title: "free", provider: "opencode", model: "m" })).state
  return ok(act(free, { type: "createNode", id: "sibling", parent: "s1", title: "sibling" })).state
}

test("a subagent with an owner does not leave the owner session's node, but can be reordered within it", () => {
  const current = withSubagent()
  expect(current.map.nodes["agent:sub_1"]!.agent!.owner).toBe("ses_1")
  expect(error(act(current, { type: "moveNode", id: "agent:sub_1", parent: "root" }))).toBe('the subagent belongs to session "session" and can only be reordered within it')
  expect(error(act(current, { type: "moveNode", id: "agent:sub_1", parent: "sibling" }))).toContain("can only be reordered within it")
  expect(ok(act(current, { type: "moveNode", id: "agent:sub_1", parent: "s1", after: "sibling" })).events).toEqual([
    { type: "nodeMoved", id: "agent:sub_1", parent: "s1", order: expect.any(Number) },
    { type: "nodeChanged", id: "agent:sub_1", changes: { agent: expect.objectContaining({ harness: expect.objectContaining({ interaction: { human: true } }) }) } },
  ])
  expect(ok(act(current, { type: "moveNode", id: "agent:sub_livre", parent: "root" })).events).toHaveLength(2)
  expect(ok(act(current, { type: "moveNode", id: "s1", parent: "s2" })).state.map.nodes["agent:sub_1"]!.parent).toBe("s1")
})

test("the subagent's link does not pass to another node; when the owner session moves, its subagents go along", () => {
  const current = withSubagent()
  expect(error(act(current, { type: "moveAgent", id: "agent:sub_1", to: "free" }))).toContain("the subagent belongs to the session that created it")
  const moved = ok(act(current, { type: "moveAgent", id: "s1", to: "free" }))
  expect(moved.state.map.nodes.free!.agent!.ref).toBe("ses_1")
  expect(moved.state.map.nodes["agent:sub_1"]!.parent).toBe("free")
  expect(moved.state.map.nodes["agent:sub_livre"]!.parent).toBe("s1")
  expect(moved.state.map.nodes.sibling!.parent).toBe("s1")
  const inside = ok(act(current, { type: "createNode", id: "inside", parent: "agent:sub_1", title: "inside" })).state
  expect(error(act(inside, { type: "moveAgent", id: "s1", to: "inside" }))).toContain("inside a subagent of this session")
})

test("a subagent whose owner session is not on the map is free; owner is validated", () => {
  const orphan = ok(stepAgentEvent(state(), { type: "agentStarted", agentRef: "sub_x", owner: "ses_fora", role: "subagent", provider: "opencode", model: "m" })).state
  expect(ok(act(orphan, { type: "moveNode", id: "agent:sub_x", parent: "s1" })).events).toHaveLength(2)
  expect(error(stepAgentEvent(state(), { type: "agentStarted", agentRef: "y", owner: "", role: "subagent", provider: "p", model: "m" }))).toContain("owner")
  const bad = { ...orphan.map, nodes: { ...orphan.map.nodes, s1: { ...orphan.map.nodes.s1!, agent: { ...orphan.map.nodes.s1!.agent!, owner: 3 } } } }
  expect(validateMap(bad)).toMatchObject({ ok: false, errors: [expect.stringContaining("agent.owner")] })
})

test("agentHarnessChanged records the harness facts on the agent; the position only changes when the fixed relation requires it", () => {
  const facts = { group: { key: "/b", title: "b" } }
  const changed = ok(stepAgentEvent(state(), { type: "agentHarnessChanged", agentRef: "ses_2", harness: facts }))
  expect(changed.events).toEqual([{ type: "nodeChanged", id: "s2", changes: { agent: { ...state().map.nodes.s2!.agent!, harness: facts } } }])
  const fixed = ok(stepAgentEvent(changed.state, { type: "agentHarnessChanged", agentRef: "ses_2", harness: { ...facts, parent: "ses_1", fixed: true } })).state
  expect(fixed.map.nodes.s2).toMatchObject({ parent: "s1", agent: { owner: "ses_1", harness: { parent: "ses_1", fixed: true } } })
  const freed = ok(stepAgentEvent(fixed, { type: "agentHarnessChanged", agentRef: "ses_2", harness: facts })).state
  expect(freed.map.nodes.s2!.agent!.owner).toBeUndefined()
  expect(freed.map.nodes.s2!.parent).toBe("s1")
  expect(error(stepAgentEvent(state(), { type: "agentHarnessChanged", agentRef: "ses_2", harness: { fixed: "yes" } as never }))).toContain("fixed")
})

test("linking a subagent with an owner to a node outside the owner session moves the node into it", () => {
  const base = ok(act(state(), { type: "createNode", id: "loose", parent: "root", title: "loose" })).state
  const bound = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "sub", nodeId: "loose", owner: "ses_1", role: "subagent", provider: "p", model: "m" }))
  expect(bound.events.at(-1)).toMatchObject({ type: "nodeMoved", id: "loose", parent: "s1" })
  const invalid = { ...bound.state.map, nodes: { ...bound.state.map.nodes, loose: { ...bound.state.map.nodes.loose!, parent: "root" } } }
  expect(validateMap(invalid)).toMatchObject({ ok: false, errors: [expect.stringContaining("outside the owner session's node")] })
})

test("closing the last request takes the node out of waiting_user; with another pending request, it keeps waiting", () => {
  const asked = ok(stepAgentEvent(ok(stepAgentEvent(state(), { type: "agentAsked", agentRef: "ses_1", requestId: "q1", kind: "question", text: "?" })).state, { type: "agentStateChanged", agentRef: "ses_1", state: "waiting_user" })).state
  expect(ok(stepAgentEvent(asked, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "q1" })).state.map.nodes.s1!.agent).toMatchObject({ state: "working" })
})

test("the fixed relation comes from the harness facts by the same path at start and on change, and never creates a cycle", () => {
  const base = ok(act(state(), { type: "createNode", id: "loose", parent: "root", title: "loose" })).state
  const facts = { parent: "ses_1", fixed: true }
  const bound = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "sub", nodeId: "loose", harness: facts, role: "subagent", provider: "p", model: "m" })).state
  expect(bound.map.nodes.loose).toMatchObject({ parent: "s1", agent: { owner: "ses_1", harness: facts } })
  const cyclic = ok(act(base, { type: "moveNode", id: "s1", parent: "loose" })).state
  const noCycle = ok(stepAgentEvent(cyclic, { type: "agentStarted", agentRef: "sub", nodeId: "loose", harness: facts, role: "subagent", provider: "p", model: "m" })).state
  expect(noCycle.map.nodes.loose!.agent!.owner).toBeUndefined()
  expect(validateMap(noCycle.map).ok).toBe(true)
  expect(error(stepAgentEvent(base, { type: "agentStarted", agentRef: "sub", nodeId: "loose", harness: { parent: "" }, role: "subagent", provider: "p", model: "m" }))).toContain("parent")
})

test("agentStarted without nodeId: an owner diverging from parentAgentRef is refused; with only owner, it is born under the owner session", () => {
  expect(error(stepAgentEvent(state(), { type: "agentStarted", agentRef: "x", parentAgentRef: "ses_1", owner: "ses_2", role: "subagent", provider: "p", model: "m" }))).toBe("owner and parentAgentRef diverge")
  const born = ok(stepAgentEvent(state(), { type: "agentStarted", agentRef: "x", owner: "ses_2", role: "subagent", provider: "p", model: "m" })).state
  expect(born.map.nodes["agent:x"]).toMatchObject({ parent: "s2", agent: { owner: "ses_2" } })
  expect(validateMap(born.map).ok).toBe(true)
})

test("a subagent child of the root (with a side) that gains an owner goes inside the owner session and loses the side; the map stays valid", () => {
  const root = ok(stepAgentEvent(state(), { type: "agentStarted", agentRef: "sub", harness: { parent: "ses_fora", fixed: true }, role: "subagent", provider: "p", model: "m" })).state
  expect(root.map.nodes["agent:sub"]!.side).toBeDefined()
  const adopted = ok(stepAgentEvent(root, { type: "agentHarnessChanged", agentRef: "sub", harness: { parent: "ses_1", fixed: true } })).state
  expect(adopted.map.nodes["agent:sub"]!.parent).toBe("s1")
  expect("side" in adopted.map.nodes["agent:sub"]!).toBe(false)
  expect(validateMap(adopted.map).ok).toBe(true)
  const moved = ok(act(adopted, { type: "moveAgent", id: "s1", to: "free" })).state
  expect(moved.map.nodes["agent:sub"]!.parent).toBe("free")
  expect(validateMap(moved.map).ok).toBe(true)
})

test("text root with a session: subagents that go to it get an explicit side", () => {
  const textRoot = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Root" },
      s1: { id: "s1", parent: "root", order: 0, title: "session", side: "left" },
    },
  })
  const started = ok(stepAgentEvent(textRoot, { type: "agentStarted", agentRef: "ses_1", nodeId: "s1", role: "orchestrator", provider: "p", model: "m" })).state
  const child = ok(stepAgentEvent(started, { type: "agentStarted", agentRef: "sub", parentAgentRef: "ses_1", owner: "ses_1", role: "subagent", provider: "p", model: "m" })).state
  const moved = ok(act(child, { type: "moveAgent", id: "s1", to: "root" }))
  expect(moved.events.at(-1)).toMatchObject({ type: "nodeMoved", id: "agent:sub", parent: "root", side: expect.stringMatching(/^(left|right)$/) })
  expect(validateMap(moved.state.map).ok).toBe(true)
  const loose = ok(act(started, { type: "createNode", id: "loose", parent: "s1", title: "loose" })).state
  const rootSession = ok(stepAgentEvent(ok(act(loose, { type: "moveAgent", id: "s1", to: "root" })).state, { type: "agentStarted", agentRef: "sub2", nodeId: "loose", owner: "ses_1", role: "subagent", provider: "p", model: "m" }))
  expect(rootSession.events.at(-1)).toMatchObject({ type: "nodeMoved", id: "loose", parent: "root", side: expect.stringMatching(/^(left|right)$/) })
})

test("lastActivity is optional in the harness facts and validated as an instant in milliseconds", () => {
  expect(ok(stepAgentEvent(state(), { type: "agentHarnessChanged", agentRef: "ses_1", harness: { lastActivity: 1798300000000 } })).state.map.nodes.s1!.agent!.harness).toEqual({ lastActivity: 1798300000000 })
  for (const lastActivity of [-1, Number.NaN, "yesterday"])
    expect(error(stepAgentEvent(state(), { type: "agentHarnessChanged", agentRef: "ses_1", harness: { lastActivity } as never }))).toContain("lastActivity")
})

test("importSession and importGroup become a command with under resolved and do not change the map; clear refusals", () => {
  const base = state()
  expect(ok(act(base, { type: "importSession", provider: "opencode", ref: "ses_9" })).commands).toEqual([{ type: "importSession", provider: "opencode", ref: "ses_9", under: "root" }])
  expect(ok(act(base, { type: "importGroup", provider: "opencode", key: "/dev/app", under: "free" })).commands).toEqual([{ type: "importGroup", provider: "opencode", key: "/dev/app", under: "free" }])
  expect(ok(act(base, { type: "importSession", provider: "opencode", ref: "ses_9" })).events).toEqual([])
  expect(error(act(base, { type: "importSession", provider: "opencode", ref: "ses_1" }))).toContain("is already on the map")
  expect(error(act(base, { type: "importSession", provider: "opencode", ref: "ses_9", under: "nothing" }))).toContain("does not exist")
  expect(error(act(base, { type: "importGroup", provider: "", key: "/a" }))).toContain("cannot be empty")
  expect(error(act(base, { type: "importGroup", provider: "p", key: 3 } as unknown as Action))).toContain("must be text")
})

test("untrack removes a node with a session and the subtree, with the conversations, without a command; not the root", () => {
  const said = ok(stepAgentEvent(state(), { type: "agentSaid", agentRef: "ses_1", text: "hi" })).state
  expect(error(act(said, { type: "removeNode", id: "s1" }))).toContain("linked to 1 session")
  const result = ok(act(said, { type: "untrack", id: "s1" }))
  expect(result.commands).toEqual([])
  expect(result.events).toEqual([{ type: "nodeRemoved", id: "s1" }])
  expect(result.conversationEvents).toEqual([{ type: "conversationCleared", id: "s1" }])
  expect(result.state.map.nodes.s1).toBeUndefined()
  expect(error(act(said, { type: "untrack", id: "root" }))).toContain("root")
  expect(error(act(said, { type: "untrack", id: "nothing" }))).toContain("does not exist")
})

test("untrack refuses to remove a session that would stay followed by the node that follows its folder or by the parent session; removing that node or the whole parent passes", () => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      "project:/a": { id: "project:/a", parent: "root", order: 0, title: "a", folder: "/a", followed: true },
      s1: { id: "s1", parent: "project:/a", order: 0, title: "session" },
    },
  })
  const events: AgentEvent[] = [
    { type: "agentStarted", agentRef: "ses_1", nodeId: "s1", harness: { group: { key: "/a", title: "a" } }, role: "orchestrator", provider: "p", model: "m" },
    { type: "agentStarted", agentRef: "sub", parentAgentRef: "ses_1", harness: { parent: "ses_1", fixed: true }, role: "subagent", provider: "p", model: "m" },
  ]
  const live = events.reduce((current, event) => ok(stepAgentEvent(current, event)).state, base)
  expect(error(act(live, { type: "untrack", id: "s1" }))).toBe('session "session" is still followed by node "a", which follows its folder; stop following the folder on that node')
  expect(error(act(live, { type: "untrack", id: "agent:sub" }))).toContain('is still followed by session "session"')
  expect(ok(act(live, { type: "untrack", id: "project:/a" })).state.map.nodes.s1).toBeUndefined()
})

test("untrack on an old map uses the owner when harness.parent is missing", () => {
  const legacy = ok(stepAgentEvent(state(), { type: "agentStarted", agentRef: "sub", parentAgentRef: "ses_1", owner: "ses_1", role: "subagent", provider: "p", model: "m" })).state
  expect(legacy.map.nodes["agent:sub"]!.agent!.harness).toBeUndefined()
  expect(error(act(legacy, { type: "untrack", id: "agent:sub" }))).toContain('is still followed by session "session"')
})

const twoGroups = (): CoreState => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      "project:/a": { id: "project:/a", parent: "root", order: 0, title: "a" },
      "project:/b": { id: "project:/b", parent: "root", order: 1, title: "b" },
      s1: { id: "s1", parent: "project:/a", order: 0, title: "session a" },
      note: { id: "note", parent: "s1", order: 0, title: "note", references: [{ kind: "file", title: "x.md", target: "/a/x.md" }] },
      inside: { id: "inside", parent: "project:/a", order: 1, title: "inside a" },
      free: { id: "free", parent: "root", order: 2, title: "free" },
    },
  })
  const events: AgentEvent[] = [
    { type: "agentStarted", agentRef: "ses_1", nodeId: "s1", harness: { group: { key: "/a", title: "a" } }, role: "orchestrator", provider: "opencode", model: "m" },
    { type: "agentStarted", agentRef: "sub", parentAgentRef: "ses_1", harness: { parent: "ses_1", fixed: true, group: { key: "/a", title: "a" } }, role: "subagent", provider: "opencode", model: "m" },
  ]
  return events.reduce((current, event) => ok(stepAgentEvent(current, event)).state, base)
}

const harnessOf = (key: string) => ({ group: { key, title: key.slice(1) } })

const bind = (state: CoreState, id: string, ref: string, parent: string, key: string): CoreState => {
  const created = ok(act(state, { type: "createNode", id, parent, title: id })).state
  return ok(stepAgentEvent(created, { type: "agentStarted", agentRef: ref, nodeId: id, harness: harnessOf(key), role: "lead", provider: "opencode", model: "m" })).state
}

test("role: a session without a chosen role stays without a role; agentRoleCleared only clears orchestrator or lead on a node created by the import", () => {
  const base = initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" }, my: { id: "my", parent: "root", order: 0, title: "my node" } } })
  const imported = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "ses_1", provider: "opencode", model: "m" })).state
  expect(imported.map.nodes["agent:ses_1"]!.agent!.role).toBeUndefined()
  const legacy = { ...imported, map: { ...imported.map, nodes: { ...imported.map.nodes, "agent:ses_1": { ...imported.map.nodes["agent:ses_1"]!, agent: { ...imported.map.nodes["agent:ses_1"]!.agent!, role: "orchestrator" as const } } } } }
  const cleared = ok(stepAgentEvent(legacy, { type: "agentRoleCleared", agentRef: "ses_1" }))
  expect(cleared.state.map.nodes["agent:ses_1"]!.agent!.role).toBeUndefined()
  expect(ok(stepAgentEvent(cleared.state, { type: "agentRoleCleared", agentRef: "ses_1" })).events).toEqual([])
  const chosen = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "ses_2", nodeId: "my", role: "orchestrator", provider: "opencode", model: "m" })).state
  expect(error(stepAgentEvent(chosen, { type: "agentRoleCleared", agentRef: "ses_2" }))).toBe("the role is only cleared on a node created by the import")
  expect(validateMap(imported.map).ok).toBe(true)
})

test("role: startAgent with subagent is refused; the subagent follows the parent session's fact and the chosen role stays; agentRoleCleared does not clear lead", () => {
  const base = initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" }, my: { id: "my", parent: "root", order: 0, title: "do it" } } })
  expect(error(act(base, { type: "startAgent", id: "my", role: "subagent", provider: "opencode", model: "m" }))).toContain("subagent is a harness fact")
  const plain = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "ses_1", provider: "opencode", model: "m" })).state
  const child = ok(stepAgentEvent(plain, { type: "agentHarnessChanged", agentRef: "ses_1", harness: { parent: "ses_x" } })).state
  expect(child.map.nodes["agent:ses_1"]!.agent!.role).toBe("subagent")
  const orphan = ok(stepAgentEvent(child, { type: "agentHarnessChanged", agentRef: "ses_1", harness: {} })).state
  expect(orphan.map.nodes["agent:ses_1"]!.agent!.role).toBeUndefined()
  const chosen = ok(stepAgentEvent(base, { type: "agentStarted", agentRef: "ses_3", nodeId: "my", role: "lead", provider: "opencode", model: "m" })).state
  const stillChosen = ok(stepAgentEvent(chosen, { type: "agentHarnessChanged", agentRef: "ses_3", harness: { parent: "ses_x" } })).state
  expect(stillChosen.map.nodes.my!.agent!.role).toBe("lead")
  const leadImported = { ...plain, map: { ...plain.map, nodes: { ...plain.map.nodes, "agent:ses_1": { ...plain.map.nodes["agent:ses_1"]!, agent: { ...plain.map.nodes["agent:ses_1"]!.agent!, role: "lead" as const } } } } }
  expect(ok(stepAgentEvent(leadImported, { type: "agentRoleCleared", agentRef: "ses_1" })).events).toEqual([])
})

test("color on any node, including a session one, from the palette; setting, changing and removing emit nodeChanged with color; the map validates", () => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      "project:/a": { id: "project:/a", parent: "root", order: 0, title: "a", followed: true },
      note: { id: "note", parent: "root", order: 1, title: "note" },
    },
  })
  const painted = ok(act(base, { type: "setGroupColor", id: "project:/a", color: "teal" }))
  expect(painted.events).toEqual([{ type: "nodeChanged", id: "project:/a", changes: { color: "teal" } }])
  expect(painted.state.map.nodes["project:/a"]).toMatchObject({ color: "teal", followed: true, title: "a" })
  expect(ok(act(painted.state, { type: "setGroupColor", id: "project:/a", color: "teal" })).events).toEqual([])
  const changed = ok(act(painted.state, { type: "setGroupColor", id: "project:/a", color: "pink" })).state
  expect(changed.map.nodes["project:/a"]!.color).toBe("pink")
  const removed = ok(act(changed, { type: "removeGroupColor", id: "project:/a" }))
  expect(removed.events).toEqual([{ type: "nodeChanged", id: "project:/a", changes: { color: null } }])
  expect("color" in removed.state.map.nodes["project:/a"]!).toBe(false)
  expect(ok(act(removed.state, { type: "removeGroupColor", id: "project:/a" })).events).toEqual([])
  const sessions = bind(base, "s", "ses_s", "project:/a", "/a")
  const sessionPainted = ok(act(sessions, { type: "setGroupColor", id: "s", color: "teal" })).state
  expect(sessionPainted.map.nodes.s).toMatchObject({ color: "teal", agent: { ref: "ses_s" } })
  expect(ok(act(sessionPainted, { type: "removeGroupColor", id: "s" })).events).toEqual([{ type: "nodeChanged", id: "s", changes: { color: null } }])
  expect(error(act(base, { type: "setGroupColor", id: "project:/a", color: "#ff0000" as never }))).toBe("color must be one of red, orange, yellow, green, teal, blue, purple, pink")
  expect(error(act(base, { type: "removeGroupColor", id: "nothing" }))).toBe('node "nothing" does not exist')
  expect(validateMap(changed.map).ok).toBe(true)
  expect(validateMap({ ...base.map, nodes: { ...base.map.nodes, note: { ...base.map.nodes.note!, color: "teal" } } }).ok).toBe(true)
  expect(validateMap({ ...base.map, nodes: { ...base.map.nodes, "project:/a": { ...base.map.nodes["project:/a"]!, color: "chartreuse" as never } } }).ok).toBe(false)
})

test("color on any node: first-level text, structure and nested node; undo and automatic", () => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      proj: { id: "proj", parent: "root", order: 0, title: "Mind Map" },
      est: { id: "est", parent: "root", order: 1, title: "Structure" },
      deep: { id: "deep", parent: "proj", order: 0, title: "Fundo" },
    },
  })
  for (const id of ["proj", "est", "deep"]) {
    const painted = ok(act(base, { type: "setGroupColor", id, color: "green" }))
    expect(painted.events).toEqual([{ type: "nodeChanged", id, changes: { color: "green" } }])
    expect(painted.state.map.nodes[id]!.color).toBe("green")
    expect(validateMap(painted.state.map).ok).toBe(true)
    expect(ok(act(painted.state, { type: "setGroupColor", id, color: "green" })).events).toEqual([])
    const cleared = ok(act(painted.state, { type: "removeGroupColor", id }))
    expect(cleared.events).toEqual([{ type: "nodeChanged", id, changes: { color: null } }])
    expect("color" in cleared.state.map.nodes[id]!).toBe(false)
  }
  const painted = ok(act(base, { type: "setGroupColor", id: "proj", color: "red" })).state
  const repainted = ok(act(painted, { type: "setGroupColor", id: "proj", color: "blue" })).state
  const undone = ok(act(repainted, { type: "setGroupColor", id: "proj", color: "red" })).state
  expect(undone.map.nodes.proj!.color).toBe("red")
  expect("color" in ok(act(undone, { type: "removeGroupColor", id: "proj" })).state.map.nodes.proj!).toBe(false)
})

test("untrack does not delete a place node that becomes empty; nodeChanged applies color, icon, agent and follow together", () => {
  const base = initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })
  const placed = ok(act(base, { type: "createNode", id: "project:/a", parent: "root", title: "a", folder: "/a" })).state
  const painted = ok(act(placed, { type: "setGroupColor", id: "project:/a", color: "blue" })).state
  const withSession = bind(painted, "s", "ses_s", "project:/a", "/a")
  expect(ok(act(withSession, { type: "untrack", id: "s" })).events).toEqual([{ type: "nodeRemoved", id: "s" }])
  const agent = withSession.map.nodes.s!.agent!
  const node = applyMapEvents(withSession.map, [{ type: "nodeChanged", id: "project:/a", changes: { color: null, icon: "🔥", title: "a2", followed: true } }, { type: "nodeChanged", id: "s", changes: { agent: { ...agent, state: "idle" }, icon: "🧪" } }])
  expect(node.nodes["project:/a"]).toMatchObject({ icon: "🔥", title: "a2", folder: "/a", followed: true })
  expect("color" in node.nodes["project:/a"]!).toBe(false)
  expect(node.nodes.s).toMatchObject({ icon: "🧪", agent: { state: "idle" } })
  expect(applyMapEvents(node, [{ type: "nodeChanged", id: "project:/a", changes: { followed: null } }]).nodes["project:/a"]!.followed).toBeUndefined()
})

test("choosing is interacting: moving a session or passing it to another node marks interaction.human, once", () => {
  const base = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      s1: { id: "s1", parent: "root", order: 0, title: "session", agent: { ref: "ses_1", provider: "p", model: "m", state: "idle", contextUsed: 0, harness: { interaction: { human: false } } } },
      box: { id: "box", parent: "root", order: 1, title: "box" },
      free: { id: "free", parent: "root", order: 2, title: "free" },
    },
  })
  const moved = ok(act(base, { type: "moveNode", id: "s1", parent: "box" }))
  expect(moved.state.map.nodes.s1!.agent!.harness!.interaction).toEqual({ human: true })
  expect(ok(act(moved.state, { type: "moveNode", id: "s1", parent: "root" })).events.map((event) => event.type)).toEqual(["nodeMoved"])
  expect(ok(act(base, { type: "moveAgent", id: "s1", to: "free" })).state.map.nodes.free!.agent!.harness!.interaction).toEqual({ human: true })
  expect(ok(act(base, { type: "moveNode", id: "box", parent: "free" })).events.map((event) => event.type)).toEqual(["nodeMoved"])
})

test("userSaid with the same harnessId as a message already in the conversation does not enter again", () => {
  const base = state()
  const first = ok(stepAgentEvent(base, { type: "userSaid", agentRef: "ses_1", text: "from outside", harnessId: "msg_1" }))
  expect(first.conversationEvents).toHaveLength(1)
  expect(ok(stepAgentEvent(first.state, { type: "userSaid", agentRef: "ses_1", text: "from outside", harnessId: "msg_1" })).conversationEvents).toEqual([])
  expect(ok(stepAgentEvent(first.state, { type: "userSaid", agentRef: "ses_1", text: "from outside" })).conversationEvents).toHaveLength(1)
})

test("current activity: the kind follows the activity and disappears with it at the end of the turn; an activity without a kind (like a failure reason) stays", () => {
  const base = state()
  const doing = ok(stepAgentEvent(base, { type: "agentActivity", agentRef: "ses_1", activity: "bun test", kind: "command" })).state
  expect(doing.map.nodes.s1!.agent).toMatchObject({ activity: "bun test", activityKind: "command" })
  const plain = ok(stepAgentEvent(doing, { type: "agentActivity", agentRef: "ses_1", activity: "free text" })).state
  expect(plain.map.nodes.s1!.agent!.activityKind).toBeUndefined()
  const ended = ok(stepAgentEvent(doing, { type: "agentStateChanged", agentRef: "ses_1", state: "idle" })).state
  expect(ended.map.nodes.s1!.agent).not.toHaveProperty("activity")
  expect(ended.map.nodes.s1!.agent).not.toHaveProperty("activityKind")
  expect(ok(stepAgentEvent(plain, { type: "agentStateChanged", agentRef: "ses_1", state: "idle" })).state.map.nodes.s1!.agent!.activity).toBe("free text")
  expect(ok(stepAgentEvent(doing, { type: "agentFailed", agentRef: "ses_1", reason: "crashed" })).state.map.nodes.s1!.agent).toMatchObject({ activity: "crashed", state: "failed" })
  expect(error(stepAgentEvent(base, { type: "agentActivity", agentRef: "ses_1", activity: "x", kind: "dancing" as never }))).toBe("invalid activity kind")
  expect(validateMap(doing.map).ok).toBe(true)
})

test("a waiting activity disappears when the last request closes; another activity stays", () => {
  const asked = ok(stepAgentEvent(state(), { type: "agentAsked", agentRef: "ses_1", requestId: "p1", kind: "permission", text: "shell ls" })).state
  const waiting = ok(stepAgentEvent(asked, { type: "agentActivity", agentRef: "ses_1", activity: "waiting for permission: shell ls", kind: "waiting" })).state
  const closed = ok(stepAgentEvent(waiting, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "p1" })).state
  expect(closed.map.nodes.s1!.agent).not.toHaveProperty("activity")
  expect(closed.map.nodes.s1!.agent).not.toHaveProperty("activityKind")
  const running = ok(stepAgentEvent(asked, { type: "agentActivity", agentRef: "ses_1", activity: "ls", kind: "command" })).state
  expect(ok(stepAgentEvent(running, { type: "agentRequestClosed", agentRef: "ses_1", requestId: "p1" })).state.map.nodes.s1!.agent).toMatchObject({ activity: "ls", activityKind: "command" })
})

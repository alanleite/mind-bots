import { describe, expect, test } from "bun:test"
import {
  applyConversationEvents,
  conversationOf,
  initialState,
  stepAction,
  stepAgentEvent,
  stepCommandFailure,
  validateMap,
  validateState,
} from "./index"
import type { Action, AgentEvent, Command, ConversationEvent, CoreState, Stepped } from "./index"

const start = (): CoreState =>
  initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      n1: { id: "n1", parent: "root", order: 0, title: "Summarize the report" },
      structure: { id: "structure", parent: "root", order: 1, title: "Grupo" },
      empty: { id: "empty", parent: "root", order: 2, title: "  " },
    },
  })

const ok = (result: Stepped): Extract<Stepped, { ok: true }> => {
  if (!result.ok) throw new Error(result.error)
  return result
}

const act = (state: CoreState, action: Action) => ok(stepAction(state, action))
const feed = (state: CoreState, event: AgentEvent) => ok(stepAgentEvent(state, event)).state
const error = (result: Stepped) => (result.ok ? "" : result.error)

const startAction: Action = { type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" }
const started: AgentEvent = {
  type: "agentStarted",
  agentRef: "a1",
  nodeId: "n1",
  role: "lead",
  provider: "simulated",
  model: "simulated/large",
}

const running = (): CoreState => feed(start(), started)

describe("startAgent", () => {
  test("does not change the map and returns the command with the node's text as the request", () => {
    const state = start()
    const result = act(state, startAction)
    expect(result.events).toEqual([])
    expect(result.state.map).toEqual(state.map)
    expect(result.commands).toEqual([
      { type: "startAgent", nodeId: "n1", request: "Summarize the report", role: "lead", provider: "simulated", model: "simulated/large" },
    ])
  })

  test("refuses a nonexistent node, without text, with an agent, invalid role or provider; any node with text can receive an agent", () => {
    expect(error(stepAction(start(), { ...startAction, id: "x" }))).toContain("does not exist")
    expect(stepAction(start(), { ...startAction, id: "structure" })).toMatchObject({ ok: true })
    expect(error(stepAction(start(), { ...startAction, id: "empty" }))).toContain("initial request")
    expect(error(stepAction(running(), startAction))).toContain("already has an agent")
    expect(error(stepAction(start(), { ...startAction, role: "boss" as never }))).toContain("role")
    expect(error(stepAction(start(), { ...startAction, provider: "" }))).toContain("provider")
  })
})

describe("agentStarted with nodeId", () => {
  test("links the agent to the existing node, without creating a new node, and seeds the conversation with the request", () => {
    const state = running()
    expect(Object.keys(state.map.nodes).sort()).toEqual(["empty", "n1", "root", "structure"])
    expect(state.map.nodes.n1!.agent).toEqual({
      ref: "a1",
      role: "lead",
      provider: "simulated",
      model: "simulated/large",
      state: "working",
      contextUsed: 0,
    })
    expect(conversationOf(state, "n1")).toEqual([{ from: "user", text: "Summarize the report" }])
  })

  test("refuses a nonexistent node, with an agent, or together with parentAgentRef; any node receives the session", () => {
    expect(error(stepAgentEvent(start(), { ...started, nodeId: "x" }))).toContain("does not exist")
    expect(stepAgentEvent(start(), { ...started, nodeId: "structure" })).toMatchObject({ ok: true })
    expect(error(stepAgentEvent(running(), { ...started, agentRef: "a2" }))).toContain("already has an agent")
    expect(error(stepAgentEvent(start(), { ...started, parentAgentRef: "a0" }))).toContain("together")
  })

  test("a subagent of the node's agent becomes a child of that node", () => {
    const state = feed(running(), {
      type: "agentStarted",
      agentRef: "a1.s",
      parentAgentRef: "a1",
      role: "subagent",
      title: "research",
      provider: "simulated",
      model: "simulated/small",
    })
    expect(state.map.nodes["agent:a1.s"]!.parent).toBe("n1")
    expect(conversationOf(state, "agent:a1.s")).toEqual([{ from: "user", text: "research" }])
  })
})

describe("conversation", () => {
  test("agentSaid enters the conversation without changing the map", () => {
    const before = running()
    const result = ok(stepAgentEvent(before, { type: "agentSaid", agentRef: "a1", text: "Hello" }))
    expect(result.events).toEqual([])
    expect(result.state.map).toEqual(before.map)
    expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "agent", text: "Hello" })
  })

  test("agentSaid refuses a nonexistent agent and empty text", () => {
    expect(error(stepAgentEvent(running(), { type: "agentSaid", agentRef: "x", text: "a" }))).toContain("does not exist")
    expect(error(stepAgentEvent(running(), { type: "agentSaid", agentRef: "a1", text: " " }))).toContain("empty")
  })

  test("sendMessage returns the command with the agent's provider and ref and records the message", () => {
    const result = act(running(), { type: "sendMessage", id: "n1", text: "and now?" })
    expect(result.commands).toEqual([{ type: "sendMessage", provider: "simulated", agentRef: "a1", text: "and now?" }])
    expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "user", text: "and now?" })
  })

  test("sendMessage refuses a node without an agent, empty text and a finished agent", () => {
    expect(error(stepAction(start(), { type: "sendMessage", id: "n1", text: "a" }))).toContain("has no agent")
    expect(error(stepAction(start(), { type: "sendMessage", id: "x", text: "a" }))).toContain("does not exist")
    expect(error(stepAction(running(), { type: "sendMessage", id: "n1", text: " " }))).toContain("empty")
    const done = feed(running(), { type: "agentFinished", agentRef: "a1" })
    expect(error(stepAction(done, { type: "sendMessage", id: "n1", text: "a" }))).toContain("has already finished")
  })

  test("conversationOf returns an empty list for a node without a conversation, including with a prototype id", () => {
    expect(conversationOf(start(), "n1")).toEqual([])
    expect(conversationOf(start(), "constructor")).toEqual([])
  })
})

const asked = (id: string, kind: "permission" | "question", text = "can?"): AgentEvent => ({
  type: "agentAsked",
  agentRef: "a1",
  requestId: id,
  kind,
  text,
})

describe("requests", () => {
  test("agentAsked marks the pending request on the node and stores the text in the conversation", () => {
    const state = feed(running(), asked("r1", "permission", "shell: echo hi"))
    expect(state.map.nodes.n1!.agent!.pending).toEqual([{ id: "r1", kind: "permission" }])
    expect(conversationOf(state, "n1").at(-1)).toEqual({
      from: "agent",
      text: "shell: echo hi",
      request: { id: "r1", kind: "permission" },
    })
    expect(JSON.stringify(state.map)).not.toContain("echo hi")
    expect(validateMap(state.map).ok).toBe(true)
  })

  test("agentAsked refuses a repeated id, invalid kind, empty text and a nonexistent agent", () => {
    const state = feed(running(), asked("r1", "question"))
    expect(error(stepAgentEvent(state, asked("r1", "question")))).toContain("already exists")
    expect(error(stepAgentEvent(state, asked("r2", "x" as never)))).toContain("kind")
    expect(error(stepAgentEvent(state, asked("r2", "question", "")))).toContain("empty")
    expect(error(stepAgentEvent(state, { ...asked("r2", "question"), agentRef: "x" }))).toContain("does not exist")
    expect(error(stepAgentEvent(state, { ...asked("", "question") }))).toContain("requestId")
  })

  test("answerRequest clears the request, returns the command with the kind and records the answer", () => {
    const state = feed(running(), asked("r1", "permission"))
    const result = act(state, { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" })
    expect(result.commands).toEqual([
      { type: "answerRequest", provider: "simulated", agentRef: "a1", requestId: "r1", kind: "permission", answer: "allow" },
    ])
    expect("pending" in result.state.map.nodes.n1!.agent!).toBe(false)
    expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "user", text: "allow", answerTo: "r1" })
  })

  test("with two requests, answering one keeps the other", () => {
    const state = feed(feed(running(), asked("r1", "question")), asked("r2", "permission"))
    const result = act(state, { type: "answerRequest", id: "n1", requestId: "r1", answer: "short" })
    expect(result.state.map.nodes.n1!.agent!.pending).toEqual([{ id: "r2", kind: "permission" }])
  })

  test("answerRequest refuses a request that is not pending, an invalid permission answer and an empty answer", () => {
    const state = feed(feed(running(), asked("r1", "permission")), asked("r2", "question"))
    expect(error(stepAction(state, { type: "answerRequest", id: "n1", requestId: "x", answer: "allow" }))).toContain("is not pending")
    expect(error(stepAction(state, { type: "answerRequest", id: "n1", requestId: "r1", answer: "maybe" }))).toContain("allow")
    expect(error(stepAction(state, { type: "answerRequest", id: "n1", requestId: "r2", answer: " " }))).toContain("empty")
    expect(error(stepAction(start(), { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" }))).toContain("has no agent")
    expect(error(stepAction(state, { type: "answerRequest", id: "x", requestId: "r1", answer: "allow" }))).toContain("does not exist")
  })

  test("a repeated request after being answered is accepted again", () => {
    const answered = act(feed(running(), asked("r1", "question")), { type: "answerRequest", id: "n1", requestId: "r1", answer: "a" }).state
    expect(error(stepAction(answered, { type: "answerRequest", id: "n1", requestId: "r1", answer: "a" }))).toContain("is not pending")
  })
})

describe("removeNode with an agent", () => {
  test("is refused when the node or the subtree has a session, without a command or change", () => {
    const state = feed(
      feed(running(), {
        type: "agentStarted",
        agentRef: "a1.s",
        parentAgentRef: "a1",
        role: "subagent",
        provider: "simulated",
        model: "simulated/small",
      }),
      { type: "agentSaid", agentRef: "a1", text: "hi" },
    )
    expect(error(stepAction(state, { type: "removeNode", id: "n1" }))).toBe(
      "the node is linked to 2 session(s) and cannot be deleted; deleting does not command the harness, to stop a session use interrupt",
    )
    expect(error(stepAction(state, { type: "removeNode", id: "agent:a1.s" }))).toContain("linked to 1 session")
  })

  test("removing a node without an agent returns no commands", () => {
    expect(act(start(), { type: "removeNode", id: "n1" }).commands).toEqual([])
  })

  test("existing map actions return no commands", () => {
    expect(act(start(), { type: "editTitle", id: "n1", title: "x" }).commands).toEqual([])
  })
})

describe("validateMap with pending", () => {
  const withPending = (pending: unknown) => {
    const state = running()
    const node = state.map.nodes.n1!
    return validateMap({ ...state.map, nodes: { ...state.map.nodes, n1: { ...node, agent: { ...node.agent, pending } } } })
  }

  test("accepts a valid list and refuses the rest", () => {
    expect(withPending([{ id: "r1", kind: "question" }]).ok).toBe(true)
    expect(withPending("x").ok).toBe(false)
    expect(withPending([{ id: "", kind: "question" }]).ok).toBe(false)
    expect(withPending([{ id: "r1", kind: "other" }]).ok).toBe(false)
    expect(withPending([null]).ok).toBe(false)
  })
})

describe("conversation events", () => {
  const script: (Action | AgentEvent)[] = [
    { type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" },
    started,
    { type: "agentSaid", agentRef: "a1", text: "I will start" },
    { type: "agentStarted", agentRef: "a1.s", parentAgentRef: "a1", role: "subagent", title: "research", provider: "simulated", model: "m" },
    { type: "agentAsked", agentRef: "a1", requestId: "r1", kind: "permission", text: "shell echo hi" },
    { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" },
    { type: "agentSaid", agentRef: "a1", text: "hi" },
    { type: "sendMessage", id: "n1", text: "and now?" },
    { type: "agentAsked", agentRef: "a1", requestId: "r2", kind: "question", text: "short or long?" },
    { type: "answerRequest", id: "n1", requestId: "r2", answer: "short" },
  ]

  const isAction = (step: Action | AgentEvent): step is Action =>
    ["startAgent", "sendMessage", "answerRequest", "removeNode"].includes(step.type)

  const play = (steps: (Action | AgentEvent)[]) => {
    let state = start()
    const events: ConversationEvent[] = []
    for (const step of steps) {
      const result = ok(isAction(step) ? stepAction(state, step) : stepAgentEvent(state, step))
      state = result.state
      events.push(...result.conversationEvents)
    }
    return { state, events }
  }

  test("the initial state plus the conversation events give the same as conversationOf", () => {
    const { state, events } = play(script)
    expect(events.length).toBeGreaterThan(8)
    const replayed = applyConversationEvents({}, events)
    expect(replayed).toEqual(state.conversations)
    for (const id of ["n1", "agent:a1.s", "root"]) expect(replayed[id] ?? []).toEqual(conversationOf(state, id))
  })

  test("an interface that starts in the middle receives only what came after and ends up equal", () => {
    const first = play(script.slice(0, 5))
    const all = play(script)
    const later = all.events.slice(first.events.length)
    expect(applyConversationEvents(first.state.conversations, later)).toEqual(all.state.conversations)
  })

  test("each utterance, question and answer becomes a messageAdded on the right node", () => {
    const { events } = play(script.slice(0, 6))
    expect(events).toEqual([
      { type: "messageAdded", id: "n1", message: { from: "user", text: "Summarize the report" } },
      { type: "messageAdded", id: "n1", message: { from: "agent", text: "I will start" } },
      { type: "messageAdded", id: "agent:a1.s", message: { from: "user", text: "research" } },
      { type: "messageAdded", id: "n1", message: { from: "agent", text: "shell echo hi", request: { id: "r1", kind: "permission" } } },
      { type: "messageAdded", id: "n1", message: { from: "user", text: "allow", answerTo: "r1" } },
    ])
  })

  test("removeNode of a node without a session emits conversationCleared only for nodes with a conversation", () => {
    const base = start()
    const withNote: CoreState = { ...base, conversations: { n1: [{ from: "system", text: "failure in startAgent: x" }] } }
    const result = act(withNote, { type: "removeNode", id: "n1" })
    expect(result.conversationEvents).toEqual([{ type: "conversationCleared", id: "n1" }])
    expect(applyConversationEvents(withNote.conversations, result.conversationEvents)).toEqual({})
  })

  test("refused actions and events without a conversation emit no conversation events", () => {
    const base = running()
    expect(ok(stepAgentEvent(base, { type: "agentContextChanged", agentRef: "a1", contextUsed: 0.2 })).conversationEvents).toEqual([])
    expect(ok(stepAction(base, { type: "editTitle", id: "n1", title: "x" })).conversationEvents).toEqual([])
  })
})

describe("consistent pending request", () => {
  const answer: Command = { type: "answerRequest", provider: "simulated", agentRef: "a1", requestId: "r1", kind: "permission", answer: "allow" }

  test("an answer that fails returns the request to pending, records the failure in the conversation and allows answering again", () => {
    const answered = act(feed(running(), asked("r1", "permission")), { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" }).state
    expect(answered.map.nodes.n1!.agent!.pending).toBeUndefined()
    const failed = ok(stepCommandFailure(answered, answer, "crashed"))
    expect(failed.events).toHaveLength(1)
    expect(failed.state.map.nodes.n1!.agent!.pending).toEqual([{ id: "r1", kind: "permission" }])
    expect(failed.conversationEvents).toEqual([
      { type: "messageAdded", id: "n1", message: { from: "system", text: "failure in answerRequest: crashed" } },
    ])
    expect(conversationOf(failed.state, "n1").at(-1)).toEqual({ from: "system", text: "failure in answerRequest: crashed" })
    expect(act(failed.state, { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" }).commands).toEqual([answer])
    expect(validateMap(failed.state.map).ok).toBe(true)
  })

  test("another command's failure only records in the conversation; a nonexistent node is refused; a finished agent receives no pending item", () => {
    const state = running()
    const send: Command = { type: "sendMessage", provider: "simulated", agentRef: "a1", text: "hi" }
    const failed = ok(stepCommandFailure(state, send, "crashed"))
    expect(failed.events).toEqual([])
    expect(failed.state.map).toEqual(state.map)
    expect(error(stepCommandFailure(state, { ...send, agentRef: "x" }, "crashed"))).toContain("does not exist")
    const ended = feed(state, { type: "agentFinished", agentRef: "a1" })
    expect(ok(stepCommandFailure(ended, answer, "crashed")).events).toEqual([])
    const startFail: Command = { type: "startAgent", nodeId: "n1", request: "r", role: "lead", provider: "p", model: "m" }
    expect(conversationOf(ok(stepCommandFailure(start(), startFail, "x")).state, "n1")).toHaveLength(1)
  })

  test("agentFinished and agentFailed clear the node's pending items", () => {
    const withPending = feed(feed(running(), asked("r1", "permission")), asked("r2", "question"))
    for (const event of [{ type: "agentFinished", agentRef: "a1" }, { type: "agentFailed", agentRef: "a1", reason: "x" }] as AgentEvent[]) {
      const agent = feed(withPending, event).map.nodes.n1!.agent!
      expect("pending" in agent).toBe(false)
      expect(agent.state).toBe(event.type === "agentFinished" ? "done" : "failed")
    }
  })

  test("a finished agent accepts no new request and agentStateChanged done/failed also clears pending items", () => {
    const withPending = feed(running(), asked("r1", "permission"))
    const agent = feed(withPending, { type: "agentStateChanged", agentRef: "a1", state: "failed" }).map.nodes.n1!.agent!
    expect("pending" in agent).toBe(false)
    const done = feed(running(), { type: "agentFinished", agentRef: "a1" })
    expect(error(stepAgentEvent(done, asked("r2", "question")))).toContain("has already finished")
  })

  test("validateMap refuses repeated pending ids on the same node", () => {
    const state = running()
    const node = state.map.nodes.n1!
    const dup = [{ id: "r1", kind: "question" }, { id: "r1", kind: "permission" }]
    const result = validateMap({ ...state.map, nodes: { ...state.map.nodes, n1: { ...node, agent: { ...node.agent, pending: dup } } } })
    expect(result.ok).toBe(false)
    expect(result.ok ? [] : result.errors.join()).toContain("repeated")
  })
})

describe("validateState", () => {
  const state = () => feed(feed(running(), asked("r1", "permission")), { type: "agentSaid", agentRef: "a1", text: "hi" })

  test("accepts the core's state, including after passing through JSON", () => {
    const result = validateState(JSON.parse(JSON.stringify(state())))
    expect(result.ok).toBe(true)
    expect(result.ok && result.state).toEqual(state())
  })

  test("refuses what is not a state, an invalid map, a conversation of a nonexistent node and malformed messages", () => {
    const base = state()
    const bad = (conversations: unknown) => validateState({ map: base.map, conversations })
    expect(validateState(null).ok).toBe(false)
    expect(validateState({ map: {}, conversations: {} }).ok).toBe(false)
    expect(validateState({ map: base.map }).ok).toBe(false)
    expect(bad({ x: [] }).ok).toBe(false)
    expect(bad({ n1: "x" }).ok).toBe(false)
    expect(bad({ n1: [null] }).ok).toBe(false)
    expect(bad({ n1: [{ from: "other", text: "a" }] }).ok).toBe(false)
    expect(bad({ n1: [{ from: "user", text: 1 }] }).ok).toBe(false)
    expect(bad({ n1: [{ from: "agent", text: "a", request: { id: "", kind: "question" } }] }).ok).toBe(false)
    expect(bad({ n1: [{ from: "user", text: "a", answerTo: 1 }] }).ok).toBe(false)
    expect(bad({ n1: [{ from: "user", text: "a" }] }).ok).toBe(true)
  })
})

test("an action with an unknown type or an empty one is refused without an exception", () => {
  expect(error(stepAction(start(), { type: "x" } as never))).toBe("unknown action")
  expect(error(stepAction(start(), null as never))).toBe("unknown action")
})

test("action fields with the wrong type are refused before touching the map", () => {
  const state = running()
  const bad = (action: unknown) => error(stepAction(state, action as Action))
  expect(bad({ type: "createNode", id: 7, parent: "root", title: "t" })).toContain("id")
  expect(bad({ type: "createNode", id: "x", parent: "root" })).toContain("title")
  expect(bad({ type: "createNode", id: "x", parent: "root", title: "t", after: 3 })).toContain("after")
  expect(bad({ type: "sendMessage", id: "n1", text: 5 })).toContain("text")
  expect(bad({ type: "answerRequest", id: "n1", requestId: 1, answer: "a" })).toContain("requestId")
  expect(bad({ type: "removeNode" })).toContain("id")
  expect(bad({ type: "startAgent", id: "n1", role: "lead", provider: "p", model: null })).toContain("model")
})

describe("integration with icons and references", () => {
  test("setIcon and removeIcon go through the core step, without a conversation or commands, and fields with the wrong type are refused", () => {
    const set = act(start(), { type: "setIcon", id: "n1", icon: "🔥" })
    expect(set.state.map.nodes.n1!.icon).toBe("🔥")
    expect(set.commands).toEqual([])
    expect(set.conversationEvents).toEqual([])
    expect("icon" in act(set.state, { type: "removeIcon", id: "n1" }).state.map.nodes.n1!).toBe(false)
    expect(error(stepAction(start(), { type: "setIcon", id: "n1", icon: 5 } as never))).toContain("icon")
    expect(error(stepAction(start(), { type: "setIcon", id: "n1", icon: "ab" }))).toContain("emoji")
  })

  test("validateState accepts icon and references on a node with an agent and refuses invalid ones", () => {
    const base = running()
    const node = base.map.nodes.n1!
    const make = (extra: Record<string, unknown>) =>
      validateState({ ...base, map: { ...base.map, nodes: { ...base.map.nodes, n1: { ...node, ...extra } } } })
    expect(make({ icon: "🔥", references: [{ kind: "file", title: "a.md", target: "docs/a.md" }] }).ok).toBe(true)
    expect(make({ icon: "fogo" }).ok).toBe(false)
    expect(make({ references: [{ kind: "file", title: "", target: "x" }] }).ok).toBe(false)
    expect(make({ references: "x" }).ok).toBe(false)
  })
})

test("order between opposite extremes does not overflow and a loose ZWJ is not an emoji", () => {
  const map = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "r" },
      a: { id: "a", parent: "root", order: -1e308, title: "a" },
      b: { id: "b", parent: "root", order: 1e308, title: "b" },
    },
  }
  const created = ok(stepAction(initialState(map), { type: "createNode", id: "c", parent: "root", after: "a", title: "c" }))
  expect(Number.isFinite(created.state.map.nodes.c!.order)).toBe(true)
  expect(validateState(JSON.parse(JSON.stringify(created.state))).ok).toBe(true)
  expect(error(stepAction(start(), { type: "setIcon", id: "n1", icon: "🔥\u200D" }))).toContain("emoji")
  expect(act(start(), { type: "setIcon", id: "n1", icon: "👨\u200D👩\u200D👧" }).state.map.nodes.n1!.icon).toBe("👨‍👩‍👧")
})

test("answering the last request through the map removes the waiting activity; if sending fails, it comes back with the request", () => {
  const waiting = feed(feed(feed(running(), { type: "agentStateChanged", agentRef: "a1", state: "waiting_user" }), asked("r1", "permission")), { type: "agentActivity", agentRef: "a1", activity: "waiting for permission: shell", kind: "waiting" })
  const answered = act(waiting, { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" }).state
  expect(answered.map.nodes.n1!.agent).not.toHaveProperty("activityKind")
  expect(answered.map.nodes.n1!.agent).not.toHaveProperty("activity")
  const command: Command = { type: "answerRequest", provider: "simulated", agentRef: "a1", requestId: "r1", kind: "permission", answer: "allow" }
  expect(ok(stepCommandFailure(answered, command, "crashed")).state.map.nodes.n1!.agent).toMatchObject({ activity: "waiting for permission", activityKind: "waiting", pending: [{ id: "r1", kind: "permission" }] })
  const next = feed(answered, { type: "agentStateChanged", agentRef: "a1", state: "working" })
  expect(ok(stepCommandFailure(next, command, "crashed")).state.map.nodes.n1!.agent).not.toHaveProperty("activityKind")
  const ended = feed(answered, { type: "agentStateChanged", agentRef: "a1", state: "idle" })
  expect(ok(stepCommandFailure(ended, command, "crashed")).state.map.nodes.n1!.agent).not.toHaveProperty("pending")
  expect(ok(stepCommandFailure(ended, command, "crashed")).state.map.nodes.n1!.agent).not.toHaveProperty("activityKind")
  const busy = feed(feed(running(), asked("r1", "permission")), { type: "agentActivity", agentRef: "a1", activity: "ls", kind: "command" })
  expect(act(busy, { type: "answerRequest", id: "n1", requestId: "r1", answer: "allow" }).state.map.nodes.n1!.agent).toMatchObject({ activity: "ls", activityKind: "command" })
})

test("a provider note enters the conversation as a system message and changes nothing on the map", () => {
  const state = feed(act(start(), startAction).state, started)
  const result = ok(stepAgentEvent(state, { type: "agentNote", agentRef: "a1", text: "The turn was interrupted." }))
  expect(result.events).toEqual([])
  expect(result.conversationEvents).toEqual([{ type: "messageAdded", id: "n1", message: { from: "system", text: "The turn was interrupted." } }])
  expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "system", text: "The turn was interrupted." })
  expect(error(stepAgentEvent(state, { type: "agentNote", agentRef: "a1", text: " " }))).toBe("the text cannot be empty")
  expect(error(stepAgentEvent(state, { type: "agentNote", agentRef: "nobody", text: "x" }))).toBe('agent "nobody" does not exist')
  const once = feed(state, { type: "agentNote", agentRef: "a1", text: "The turn was interrupted.", harnessId: "u7" })
  const twice = feed(once, { type: "agentNote", agentRef: "a1", text: "The turn was interrupted.", harnessId: "u7" })
  expect(conversationOf(twice, "n1").filter((message) => message.harnessId === "u7")).toEqual([{ from: "system", text: "The turn was interrupted.", harnessId: "u7" }])
})

test("a request's note goes on its message apart from the text; an empty note is refused", () => {
  const state = feed(act(start(), startAction).state, started)
  const asked = ok(stepAgentEvent(state, { type: "agentAsked", agentRef: "a1", requestId: "r1", kind: "permission", text: "Bash: touch a", note: "Create a" }))
  expect(conversationOf(asked.state, "n1").at(-1)).toEqual({ from: "agent", text: "Bash: touch a", request: { id: "r1", kind: "permission" }, note: "Create a" })
  expect(validateState(asked.state).ok).toBe(true)
  expect(error(stepAgentEvent(state, { type: "agentAsked", agentRef: "a1", requestId: "r2", kind: "permission", text: "Bash: ls", note: " " }))).toBe("the note cannot be empty")
})

test("a history message with an empty note is refused, like a stored one", () => {
  const state = feed(act(start(), startAction).state, started)
  expect(error(stepAgentEvent(state, { type: "agentHistory", agentRef: "a1", messages: [{ from: "agent", text: "Bash: ls", request: { id: "r1", kind: "permission" }, note: "" }], more: false }))).toBe("history[0]: note must be non-empty text")
})

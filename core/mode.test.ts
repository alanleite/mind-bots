import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, conversationOf, initialState, stepAction, stepAgentEvent, stepCommandFailure, tickSchedules, validateMap } from "./index"
import type { Agent, MindMap } from "./index"

const agent: Agent = { ref: "s1", provider: "p", model: "p/a", state: "idle", contextUsed: 0 }

const map = (extra: Partial<Agent> = {}): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ...agent, ...extra } },
    n2: { id: "n2", parent: "root", order: 1, title: "idea" },
  },
})

test("selectMode records the choice and asks the provider to apply it; repeating changes nothing", () => {
  expect(applyAction(map({ mode: "default" }), { type: "selectMode", id: "n1", mode: "acceptEdits" })).toEqual({
    ok: true,
    map: expect.anything(),
    events: [{ type: "nodeChanged", id: "n1", changes: { agent: { ...agent, mode: "default", modeChoice: "acceptEdits" } } }],
    commands: [{ type: "setMode", provider: "p", agentRef: "s1", mode: "acceptEdits" }],
  })
  expect(applyAction(map({ modeChoice: "plan" }), { type: "selectMode", id: "n1", mode: "plan" })).toMatchObject({ ok: true, events: [], commands: [] })
  expect(applyAction(map(), { type: "selectMode", id: "n2", mode: "plan" })).toEqual({ ok: false, error: 'node "n2" has no agent' })
  expect(applyAction(map(), { type: "selectMode", id: "n1", mode: "" })).toMatchObject({ ok: false })
  expect(applyAction(map(), { type: "selectMode", id: "n1", mode: 3 } as never)).toMatchObject({ ok: false })
})

test("the chosen mode goes with each message and each scheduled run; startAgent carries the requested mode", () => {
  expect(applyAction(map({ modeChoice: "acceptEdits" }), { type: "sendMessage", id: "n1", text: "hi" })).toMatchObject({
    commands: [{ type: "sendMessage", agentRef: "s1", text: "hi", mode: "acceptEdits" }],
  })
  const plain = applyAction(map({ mode: "plan" }), { type: "sendMessage", id: "n1", text: "hi" })
  expect(plain.ok && plain.commands[0]).not.toHaveProperty("mode")
  expect(applyAction(map(), { type: "startAgent", id: "n2", role: "lead", provider: "p", model: "p/a", mode: "plan" })).toMatchObject({
    commands: [{ type: "startAgent", nodeId: "n2", mode: "plan" }],
  })
  expect(applyAction(map(), { type: "startAgent", id: "n2", role: "lead", provider: "p", model: "p/a", mode: "" })).toMatchObject({ ok: false })
  const scheduled: MindMap = { ...map({ modeChoice: "dontAsk" }) }
  scheduled.nodes.n1 = { ...scheduled.nodes.n1!, schedule: { when: { kind: "at", at: 2000 }, task: { text: "check" }, next: 2000 } }
  expect(tickSchedules(scheduled, 2000)).toMatchObject({ commands: [{ type: "runSchedule", text: "check", mode: "dontAsk" }] })
})

test("agentStarted brings the mode in use and the choice; agentModeChanged follows the harness and keeps the choice", () => {
  const started = applyAgentEvent(map(), { type: "agentStarted", agentRef: "s2", nodeId: "n2", provider: "p", model: "p/a", mode: "default", modeChoice: "plan" })
  expect(started.ok && started.map.nodes.n2!.agent).toMatchObject({ mode: "default", modeChoice: "plan" })
  const chosen = map({ mode: "default", modeChoice: "acceptEdits" })
  const changed = applyAgentEvent(chosen, { type: "agentModeChanged", agentRef: "s1", mode: "acceptEdits" })
  expect(changed.ok && changed.map.nodes.n1!.agent).toEqual({ ...agent, mode: "acceptEdits", modeChoice: "acceptEdits" })
  expect(applyAgentEvent(chosen, { type: "agentModeChanged", agentRef: "s1", mode: "default" })).toMatchObject({ ok: true, events: [] })
  expect(applyAgentEvent(chosen, { type: "agentModeChanged", agentRef: "s1", mode: "" })).toMatchObject({ ok: false })
  expect(applyAgentEvent(chosen, { type: "agentModeChanged", agentRef: "zz", mode: "plan" })).toMatchObject({ ok: false })
})

test("a permission the harness can always allow accepts always; one it cannot refuses it before any command", () => {
  const asked = stepAgentEvent(initialState(map()), { type: "agentAsked", agentRef: "s1", requestId: "p1", kind: "permission", text: "Bash: ls", always: true })
  expect(asked.ok && asked.state.map.nodes.n1!.agent!.pending).toEqual([{ id: "p1", kind: "permission", always: true }])
  expect(asked.ok && conversationOf(asked.state, "n1").at(-1)).toEqual({ from: "agent", text: "Bash: ls", request: { id: "p1", kind: "permission", always: true } })
  const askedMap = asked.ok ? asked.state.map : map()
  expect(applyAction(askedMap, { type: "answerRequest", id: "n1", requestId: "p1", answer: "always" })).toMatchObject({
    ok: true,
    commands: [{ type: "answerRequest", requestId: "p1", kind: "permission", answer: "always" }],
  })
  const once = applyAgentEvent(map(), { type: "agentAsked", agentRef: "s1", requestId: "p2", kind: "permission", text: "Bash: ls" })
  expect(applyAction(once.ok ? once.map : map(), { type: "answerRequest", id: "n1", requestId: "p2", answer: "always" })).toEqual({
    ok: false,
    error: 'the harness does not offer always allowing request "p2"; allow it once or deny it',
  })
  expect(applyAgentEvent(map(), { type: "agentAsked", agentRef: "s1", requestId: "q1", kind: "question", text: "which?", always: true })).toMatchObject({ ok: false })
})

test("validateMap accepts the mode fields and the always mark, and refuses them malformed", () => {
  expect(validateMap(map({ mode: "default", modeChoice: "plan", pending: [{ id: "p1", kind: "permission", always: true }] })).ok).toBe(true)
  expect(validateMap(map({ mode: "", modeChoice: 3 as never }))).toEqual({ ok: false, errors: ['node "n1": agent.mode must be non-empty text', 'node "n1": agent.modeChoice must be non-empty text'] })
  expect(validateMap(map({ pending: [{ id: "q1", kind: "question", always: true }] })).ok).toBe(false)
})

test("a failed always answer gives the request back with its always mark", () => {
  const asked = stepAgentEvent(initialState(map({ state: "working" })), { type: "agentAsked", agentRef: "s1", requestId: "p1", kind: "permission", text: "Bash: ls", always: true })
  const answered = asked.ok ? stepAction(asked.state, { type: "answerRequest", id: "n1", requestId: "p1", answer: "always" }) : asked
  expect(answered.ok && answered.commands[0]).toMatchObject({ type: "answerRequest", always: true })
  const failed = answered.ok ? stepCommandFailure(answered.state, answered.commands[0]!, "pipe closed") : answered
  expect(failed.ok && failed.state.map.nodes.n1!.agent!.pending).toEqual([{ id: "p1", kind: "permission", always: true }])
})

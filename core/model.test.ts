import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, nextSelection, validateMap } from "./index"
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

test("selectModel records the choice on the agent, without a command and without touching the model in use; repeating changes nothing", () => {
  const result = applyAction(map(), { type: "selectModel", id: "n1", model: "p/b", reasoning: "high" })
  expect(result).toEqual({
    ok: true,
    map: expect.anything(),
    events: [{ type: "nodeChanged", id: "n1", changes: { agent: { ...agent, selection: { model: "p/b", reasoning: "high" } } } }],
    commands: [],
  })
  expect(applyAction(map({ selection: { model: "p/b", reasoning: "high" } }), { type: "selectModel", id: "n1", model: "p/b", reasoning: "high" })).toMatchObject({ ok: true, events: [] })
  expect(applyAction(map({ selection: { model: "p/b", reasoning: "high" } }), { type: "selectModel", id: "n1", model: "p/b" })).toMatchObject({
    events: [{ changes: { agent: { selection: { model: "p/b" } } } }],
  })
})

test("selectModel refuses a node without an agent, an empty model and an empty level", () => {
  expect(applyAction(map(), { type: "selectModel", id: "n2", model: "p/b" })).toEqual({ ok: false, error: 'node "n2" has no agent' })
  expect(applyAction(map(), { type: "selectModel", id: "x", model: "p/b" })).toEqual({ ok: false, error: 'node "x" does not exist' })
  expect(applyAction(map(), { type: "selectModel", id: "n1", model: "" })).toMatchObject({ ok: false })
  expect(applyAction(map(), { type: "selectModel", id: "n1", model: "p/b", reasoning: "" })).toMatchObject({ ok: false })
  expect(applyAction(map(), { type: "selectModel", id: "n1", model: 3 } as never)).toMatchObject({ ok: false })
})

test("sendMessage carries the session's choice in the command; without a choice, the command goes without it", () => {
  expect(applyAction(map({ selection: { model: "p/b", reasoning: "low" } }), { type: "sendMessage", id: "n1", text: "hi" })).toMatchObject({
    commands: [{ type: "sendMessage", provider: "p", agentRef: "s1", text: "hi", selection: { model: "p/b", reasoning: "low" } }],
  })
  const plain = applyAction(map(), { type: "sendMessage", id: "n1", text: "hi" })
  expect(plain.ok && plain.commands[0]).toEqual({ type: "sendMessage", provider: "p", agentRef: "s1", text: "hi" })
})

test("a choice without a level on the model in use keeps the level the session runs at; another model or no known level goes as chosen", () => {
  expect(applyAction(map({ reasoning: "medium", selection: { model: "p/a" } }), { type: "sendMessage", id: "n1", text: "hi" })).toMatchObject({
    commands: [{ type: "sendMessage", selection: { model: "p/a", reasoning: "medium" } }],
  })
  expect(nextSelection({ model: "p/a", reasoning: "medium", selection: { model: "p/b" } })).toEqual({ model: "p/b" })
  expect(nextSelection({ model: "p/a", selection: { model: "p/a" } })).toEqual({ model: "p/a" })
  expect(nextSelection({ model: "p/a", reasoning: "medium" })).toBeUndefined()
})

test("startAgent accepts the level and carries it in the command; an empty level is refused", () => {
  expect(applyAction(map(), { type: "startAgent", id: "n2", role: "lead", provider: "p", model: "p/b", reasoning: "max" })).toMatchObject({
    commands: [{ type: "startAgent", nodeId: "n2", model: "p/b", reasoning: "max" }],
  })
  expect(applyAction(map(), { type: "startAgent", id: "n2", role: "lead", provider: "p", model: "p/b", reasoning: "" })).toMatchObject({ ok: false })
})

test("agentStarted records the model in use, the level in use and the choice the edge set", () => {
  const result = applyAgentEvent(map(), { type: "agentStarted", agentRef: "s2", nodeId: "n2", provider: "p", model: "p/b", reasoning: "max", selection: { model: "p/b", reasoning: "max" } })
  expect(result.ok && result.map.nodes.n2!.agent).toMatchObject({ model: "p/b", reasoning: "max", selection: { model: "p/b", reasoning: "max" } })
})

test("agentModelChanged changes the fact and keeps the choice; without a level, the level in use is dropped; an equal one emits nothing", () => {
  const chosen = map({ reasoning: "low", selection: { model: "p/a", reasoning: "low" } })
  const changed = applyAgentEvent(chosen, { type: "agentModelChanged", agentRef: "s1", model: "p/c" })
  expect(changed.ok && changed.map.nodes.n1!.agent).toEqual({ ...agent, model: "p/c", selection: { model: "p/a", reasoning: "low" } })
  expect(applyAgentEvent(chosen, { type: "agentModelChanged", agentRef: "s1", model: "p/a", reasoning: "low" })).toMatchObject({ ok: true, events: [] })
  expect(applyAgentEvent(chosen, { type: "agentModelChanged", agentRef: "zz", model: "p/a" })).toMatchObject({ ok: false })
  expect(applyAgentEvent(chosen, { type: "agentModelChanged", agentRef: "s1", model: "" })).toMatchObject({ ok: false })
})

test("validateMap accepts a well-formed choice and level in use and refuses malformed ones", () => {
  expect(validateMap(map({ reasoning: "low", selection: { model: "p/b" } })).ok).toBe(true)
  const bad = validateMap(map({ reasoning: "", selection: { reasoning: "x" } as never }))
  expect(bad).toEqual({ ok: false, errors: ['node "n1": agent.reasoning must be non-empty text', 'node "n1": agent.selection.model must be non-empty text'] })
})

test("moveAgent carries the choice along with the session", () => {
  const result = applyAction(map({ selection: { model: "p/b" } }), { type: "moveAgent", id: "n1", to: "n2" })
  expect(result.ok && result.map.nodes.n2!.agent!.selection).toEqual({ model: "p/b" })
})

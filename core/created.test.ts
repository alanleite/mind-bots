import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, applyMapEvents, validateMap } from "./index"
import type { Action, AgentEvent, HarnessFacts, MindMap } from "./index"

const empty = (): MindMap => ({ rootId: "r", nodes: { r: { id: "r", parent: null, order: 0, title: "r" } } })

const step = (map: MindMap, change: Action | AgentEvent): MindMap => {
  const result = "agentRef" in change ? applyAgentEvent(map, change) : applyAction(map, change as Action)
  if (!result.ok) throw new Error(result.error)
  return result.map
}

const session = (ref: string, parent: string, harness: HarnessFacts): (Action | AgentEvent)[] => [
  { type: "createNode", id: `agent:${ref}`, parent, title: ref },
  { type: "agentStarted", agentRef: ref, nodeId: `agent:${ref}`, provider: "p", model: "m", harness },
]

const by = (ref: string): HarnessFacts => ({ createdBy: { kind: "session", ref }, interaction: { human: false } })

const tree = () =>
  [...session("leader", "r", {}), ...session("daughter", "agent:leader", by("leader")), ...session("granddaughter", "agent:daughter", by("daughter")), ...session("another", "agent:leader", by("leader"))].reduce(step, empty())

test("untrack of a session created by another that stays on the map remembers the session on the creator's node, without repeating; those created by one that also leaves are not remembered", () => {
  const result = applyAction(tree(), { type: "untrack", id: "agent:daughter" })
  if (!result.ok) throw new Error(result.error)
  expect(result.events).toEqual([
    { type: "nodeRemoved", id: "agent:daughter" },
    { type: "nodeChanged", id: "agent:leader", changes: { dismissedSessions: ["daughter"] } },
  ])
  expect(result.map.nodes["agent:leader"]!.dismissedSessions).toEqual(["daughter"])
  expect(applyMapEvents(tree(), result.events)).toEqual(result.map)
  const both = step(result.map, { type: "untrack", id: "agent:another" })
  expect(both.nodes["agent:leader"]!.dismissedSessions).toEqual(["daughter", "another"])
  expect(validateMap(both)).toMatchObject({ ok: true })
  expect(step(tree(), { type: "untrack", id: "agent:leader" }).nodes).toEqual(empty().nodes)
})

test("the memory follows the session in moveAgent and is validated", () => {
  const dismissed = step(step(tree(), { type: "untrack", id: "agent:daughter" }), { type: "createNode", id: "my", parent: "r", title: "my" })
  const moved = step(dismissed, { type: "moveAgent", id: "agent:leader", to: "my" })
  expect(moved.nodes["agent:leader"]!.dismissedSessions).toBeUndefined()
  expect(moved.nodes.my!.dismissedSessions).toEqual(["daughter"])
  const broken = { ...moved, nodes: { ...moved.nodes, my: { ...moved.nodes.my!, dismissedSessions: ["daughter", "daughter"] } } }
  expect(validateMap(broken)).toMatchObject({ ok: false })
})


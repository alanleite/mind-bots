import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, applyMapEvents, lighterSide, sideOf, validateMap, withSides } from "./index"
import type { Action, MindMap } from "./index"

const empty = (): MindMap => ({ rootId: "r", nodes: { r: { id: "r", parent: null, order: 0, title: "r" } } })

const run = (map: MindMap, actions: Action[]): MindMap =>
  actions.reduce((current, action) => {
    const result = applyAction(current, action)
    if (!result.ok) throw new Error(result.error)
    return result.map
  }, map)

const branch = (id: string, side?: "left" | "right"): Action => ({ type: "createNode", id, parent: "r", title: id, ...(side ? { side } : {}) })

test("new first-level branches go to the lighter side and alternate on a map built from scratch", () => {
  const map = run(empty(), [branch("a"), branch("b"), branch("c"), branch("d")])
  expect(["a", "b", "c", "d"].map((id) => map.nodes[id].side)).toEqual(["right", "left", "right", "left"])
})

test("the lighter side counts the whole subtree, and the side requested by the interface prevails", () => {
  const map = run(empty(), [branch("a"), { type: "createNode", id: "a1", parent: "a", title: "" }, branch("b")])
  expect(map.nodes.b.side).toBe("left")
  expect(run(map, [branch("c")]).nodes.c.side).toBe("left")
  expect(run(map, [branch("c", "right")]).nodes.c.side).toBe("right")
  expect(map.nodes.a1.side).toBeUndefined()
})

test("moving within the root keeps the side; moving and requesting the other side switches it; leaving the root loses the side; entering the root gets the lighter one", () => {
  const map = run(empty(), [branch("a"), branch("b"), branch("c")])
  expect(run(map, [{ type: "moveNode", id: "c", parent: "r" }]).nodes.c.side).toBe("right")
  expect(run(map, [{ type: "moveNode", id: "c", parent: "r", side: "left" }]).nodes.c.side).toBe("left")
  const nested = run(map, [{ type: "moveNode", id: "c", parent: "a" }])
  expect(nested.nodes.c.side).toBeUndefined()
  expect(run(nested, [{ type: "moveNode", id: "c", parent: "r" }]).nodes.c.side).toBe("right")
})

test("the move event carries the side and whoever follows through events ends up equal to the core", () => {
  const map = run(empty(), [branch("a"), branch("b")])
  const moved = applyAction(map, { type: "moveNode", id: "b", parent: "r", side: "right" })
  if (!moved.ok) throw new Error(moved.error)
  expect(moved.events).toEqual([{ type: "nodeMoved", id: "b", parent: "r", order: 1, side: "right" }])
  expect(applyMapEvents(map, moved.events)).toEqual(moved.map)
  const out = applyAction(map, { type: "moveNode", id: "b", parent: "a" })
  if (!out.ok) throw new Error(out.error)
  expect(applyMapEvents(map, out.events).nodes.b).toEqual({ id: "b", parent: "a", order: 0, title: "b" })
})

test("an agent without a parent is born at the root already with a side", () => {
  const result = applyAgentEvent(run(empty(), [branch("a")]), {
    type: "agentStarted",
    agentRef: "s1",
    role: "lead",
    provider: "p",
    model: "m",
  })
  if (!result.ok) throw new Error(result.error)
  expect(result.map.nodes["agent:s1"].side).toBe("left")
})

test("an invalid side is refused in the action and in validation, and only applies to children of the root", () => {
  const bad = applyAction(empty(), { type: "createNode", id: "a", parent: "r", title: "", side: "up" as never })
  expect(bad.ok).toBe(false)
  const map = run(empty(), [branch("a"), { type: "createNode", id: "a1", parent: "a", title: "" }])
  expect(validateMap(map).ok).toBe(true)
  expect(validateMap({ ...map, nodes: { ...map.nodes, a1: { ...map.nodes.a1, side: "left" } } }).ok).toBe(false)
  expect(validateMap({ ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, side: "meio" } } }).ok).toBe(false)
})

test("a map without sides opens balanced by subtree size, without changing the rest", () => {
  const map = run(empty(), [branch("a"), branch("b"), branch("c"), { type: "createNode", id: "a1", parent: "a", title: "" }])
  const bare: MindMap = {
    ...map,
    nodes: Object.fromEntries(Object.entries(map.nodes).map(([id, { side: _side, ...node }]) => [id, node])),
  }
  const sided = withSides(bare)
  expect(["a", "b", "c"].map((id) => sided.nodes[id].side)).toEqual(["right", "left", "left"])
  expect(sideOf(bare, "a1")).toBe("right")
  expect(lighterSide(bare)).toBe("right")
  expect(withSides(map)).toBe(map)
})

test("a side outside the root is refused and promoting a nested node does not count its own weight in the source branch", () => {
  const base: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "R" },
      a: { id: "a", parent: "root", order: 0, title: "A", side: "right" },
      b: { id: "b", parent: "root", order: 1, title: "B", side: "left" },
      a1: { id: "a1", parent: "a", order: 0, title: "A1" },
      a2: { id: "a2", parent: "a", order: 1, title: "A2" },
    },
  }
  expect(applyAction(base, { type: "createNode", id: "x", parent: "a", title: "X", side: "left" }).ok).toBe(false)
  expect(applyAction(base, { type: "moveNode", id: "b", parent: "a", side: "left" }).ok).toBe(false)
  const promoted = applyAction(base, { type: "moveNode", id: "a2", parent: "root" })
  if (!promoted.ok) throw new Error(promoted.error)
  expect(promoted.map.nodes.a2.side).toBe("left")
  const tie = applyAction({ ...base, nodes: { ...base.nodes, b1: { id: "b1", parent: "b", order: 0, title: "B1" } } }, { type: "moveNode", id: "a2", parent: "root" })
  if (!tie.ok) throw new Error(tie.error)
  expect(tie.map.nodes.a2.side).toBe("right")
})

import { expect, test } from "bun:test"
import { validateMap, type MindMap } from "./core"
import { belowBySide, buildView, nearestVisible, quietBranches } from "./view-tree"
import { sampleMap } from "./sample"

const real = (() => {
  const result = validateMap(sampleMap)
  if (!result.ok) throw new Error("invalid map")
  return result.map
})()

test("references do not become nodes on the map: no group, no little box, not deleted ones, not outside ones", () => {
  const map = {
    ...real,
    nodes: {
      ...real.nodes,
      sync: { ...real.nodes.sync, moreReferences: 4, dismissedReferences: ["https://exemplo.com/a/", "docs/velho.md"] },
      hourly: { ...real.nodes.hourly, references: [], dismissedReferences: ["https://x.dev"] },
    },
  }
  const view = buildView(map, new Set(), new Set(["sync", "hourly"]))
  expect(Object.keys(view.map.nodes).sort()).toEqual(Object.keys(map.nodes).sort())
  expect(Object.keys(view.virtual)).toEqual([])
  expect(view.expandable.has("hourly")).toBe(false)
})

test("a collapsed branch hides only the children and counts only nodes, without references", () => {
  const view = buildView(real, new Set(["sync"]), new Set())
  expect(view.map.nodes.orch).toBeUndefined()
  expect(view.hidden.sync).toBe(3)
  expect(view.expandable.has("sync")).toBe(true)
})

test("a node without children is not expandable, even with references; nearestVisible climbs to a visible node", () => {
  const map = { ...real, nodes: { ...real.nodes, hourly: { ...real.nodes.hourly, references: [{ kind: "file" as const, title: "a.md", target: "/a.md" }], moreReferences: 2 } } }
  const view = buildView(map, new Set(["sync"]), new Set())
  expect(view.expandable.has("hourly")).toBe(false)
  expect(view.hidden.hourly).toBeUndefined()
  expect(nearestVisible(view, map, "sync-tests")).toBe("sync")
  expect(nearestVisible(view, map, "hourly")).toBe("hourly")
})

test("opening: collapses branches with nothing happening and keeps open those with an agent working, waiting or failed", () => {
  const map = real
  expect(quietBranches(map).sort()).toEqual(["forecast", "visual"])
  const idle = {
    ...map,
    nodes: Object.fromEntries(
      Object.entries(map.nodes).map(([id, node]) => [id, node.agent ? { ...node, agent: { ...node.agent, state: "idle" as const } } : node]),
    ),
  }
  expect(quietBranches(idle).sort()).toEqual(["forecast", "orch", "stations", "sync", "visual"])
})

test("below the root, counts per side what each dot hides, and the total matches the collapsed", () => {
  const sideOf = (id: string) => real.nodes[id].side ?? "right"
  const count = belowBySide(real, real.rootId, sideOf)
  expect(count.left).toBeGreaterThan(0)
  expect(count.right).toBeGreaterThan(0)
  expect(count.left + count.right).toBe(buildView(real, new Set([real.rootId]), new Set()).hidden[real.rootId])
})

test("the root's own references do not count on any side", () => {
  const map = { rootId: "r", nodes: { r: { id: "r", parent: null, order: 0, title: "R", references: [{ kind: "link" as const, title: "a", target: "https://a" }] }, e: { id: "e", parent: "r", order: 0, title: "E", side: "left" as const } } }
  expect(belowBySide(map, "r", (id) => map.nodes[id as "e"].side ?? "right")).toEqual({ left: 1, right: 0 })
})

test("a root with one side closed hides only the branches of that side and counts only what it hides", () => {
  const sideOf = (id: string) => real.nodes[id].side ?? "right"
  const count = belowBySide(real, real.rootId, sideOf)
  const left = buildView(real, new Set(), new Set(), new Set(["left"]), sideOf)
  const kids = Object.values(left.map.nodes).filter((node) => node.parent === real.rootId)
  expect(kids.length).toBeGreaterThan(0)
  expect(kids.every((node) => sideOf(node.id) === "right")).toBe(true)
  expect(left.hidden[real.rootId]).toBe(count.left)
  const both = buildView(real, new Set(), new Set(), new Set(["left", "right"]), sideOf)
  expect(Object.values(both.map.nodes).filter((node) => node.parent === real.rootId)).toEqual([])
  expect(both.hidden[real.rootId]).toBe(count.left + count.right)
  expect(both.expandable.has(real.rootId)).toBe(true)
})

test("automatic collapse spares the branch someone marks as alive; nearestVisible follows the visible parent", () => {
  const tree: MindMap = {
    rootId: "r",
    nodes: {
      r: { id: "r", parent: null, order: 0, title: "r" },
      a: { id: "a", parent: "r", order: 0, title: "a" },
      dono: { id: "dono", parent: "a", order: 0, title: "dono" },
      nota: { id: "nota", parent: "dono", order: 0, title: "nota" },
      b: { id: "b", parent: "r", order: 1, title: "b" },
      filha: { id: "filha", parent: "b", order: 0, title: "filha" },
    },
  }
  expect(quietBranches(tree)).toContain("a")
  expect(quietBranches(tree, (id) => id === "dono")).not.toContain("a")
  expect(quietBranches(tree, (id) => id === "dono")).not.toContain("dono")
  expect(belowBySide({ ...tree, nodes: { r: tree.nodes.r, "subs:x": { id: "subs:x", parent: "r", order: 0, title: "nota" } } }, "r", () => "right")).toEqual({ left: 0, right: 1 })
  const odd: MindMap = { ...tree, nodes: { r: tree.nodes.r, constructor: { id: "constructor", parent: "r", order: 0, title: "nota" } } }
  expect(belowBySide(odd, "r", () => "right")).toEqual({ left: 0, right: 1 })
  expect(buildView(odd, new Set(), new Set()).virtual.constructor).toBeUndefined()
  const shown: MindMap = { ...tree, nodes: { ...tree.nodes, "subs:dono": { id: "subs:dono", parent: "dono", order: 1, title: "Subagents" }, filha: { ...tree.nodes.filha, parent: "subs:dono" } } }
  const view = buildView(shown, new Set(["subs:dono"]), new Set())
  expect(nearestVisible(view, tree, "filha", (id) => shown.nodes[id]?.parent)).toBe("subs:dono")
  const off = buildView(tree, new Set(), new Set())
  expect(nearestVisible({ ...off, map: { ...off.map, nodes: Object.fromEntries(Object.entries(off.map.nodes).filter(([id]) => id !== "filha")) } }, tree, "filha", (id) => (id === "filha" ? "dono" : undefined))).toBe("dono")
  expect(nearestVisible(view, tree, "filha")).toBe("b")
})

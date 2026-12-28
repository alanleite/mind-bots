import { expect, test } from "bun:test"
import { validateMap } from "./core"
import { bends, branchPath, branchShape, layout, layoutSides, type Size } from "./layout"
import { navigate } from "./navigation"
import { dropActions, findDrop } from "./drop"
import { applyAction } from "./core"
import { buildView } from "./view-tree"
import { sampleMap } from "./sample"

const real = (() => {
  const result = validateMap(sampleMap)
  if (!result.ok) throw new Error("invalid map")
  return result.map
})()
const view = buildView(real, new Set(), new Set())
const sizeOf = (node: { id: string; parent: string | null }): Size =>
  node.parent !== "root" ? { w: 160, h: 40, line: 38, filled: false } : { w: 100, h: 40, line: 20, filled: true }
const boxes = layout(view.map, (node) => sizeOf(node))

test("the branch ends at the height of the node's line and continues along it to the end", () => {
  const box = boxes.hourly
  const parent = boxes.forecast
  const d = branchPath(parent, box)
  expect(d.startsWith(`M${parent.x + parent.w} ${parent.y + parent.line} `)).toBe(true)
  expect(d.endsWith(`${box.x} ${box.y + box.line} L${box.x + box.w} ${box.y + box.line}`)).toBe(true)
  const filled = branchPath(boxes.root, boxes.forecast)
  expect(filled.endsWith(`${boxes.forecast.x} ${boxes.forecast.y + 20}`)).toBe(true)
  expect(filled.includes(" L")).toBe(false)
})

test("arrows: parent, nearest child, sibling above and below", () => {
  expect(navigate(view.map, boxes, "hourly", "left")).toBe("forecast")
  expect(navigate(view.map, boxes, "root", "left")).toBe(null)
  expect(navigate(view.map, boxes, "forecast", "right")).toBe("alerts")
  expect(navigate(view.map, boxes, "hourly", "down")).toBe("alerts")
  expect(navigate(view.map, boxes, "alerts", "up")).toBe("hourly")
  expect(navigate(view.map, boxes, "hourly", "right")).toBe(null)
})

test("drag target: middle becomes a child, edges insert between siblings, own subtree is invalid", () => {
  const b = boxes.alerts
  expect(findDrop(view, boxes, "hourly", b.x + 20, b.y + b.h / 2)).toEqual({ kind: "into", id: "alerts" })
  expect(findDrop(view, boxes, "hourly", b.x + 20, b.y + 2)).toEqual({ kind: "before", id: "alerts" })
  expect(findDrop(view, boxes, "hourly", b.x + 20, b.y + b.h - 2)).toEqual({ kind: "after", id: "alerts" })
  expect(findDrop(view, boxes, "hourly", b.x + 20, b.y + 2, new Set(["alerts"]))).toEqual({ kind: "into", id: "alerts" })
  const own = boxes.sync
  expect(findDrop(view, boxes, "sync", own.x + 5, own.y + 5)).toBe(null)
  expect(findDrop(view, boxes, "hourly", -500, -500)).toBe(null)
})

const apply = (actions: ReturnType<typeof dropActions>) => {
  let map = real
  for (const action of actions) {
    const result = applyAction(map, action)
    if (!result.ok) throw new Error(result.error)
    map = result.map
  }
  return map
}
const order = (map: typeof real, parent: string) =>
  Object.values(map.nodes).filter((n) => n.parent === parent).sort((a, b) => a.order - b.order).map((n) => n.id)

test("dropping onto another node moves it inside, at the end", () => {
  const map = apply(dropActions(real, "hourly", { kind: "into", id: "sync" }))
  expect(map.nodes.hourly.parent).toBe("sync")
  expect(order(map, "sync").at(-1)).toBe("hourly")
})

test("dropping before the first sibling, in the middle and after the last reorders", () => {
  const first = apply(dropActions(real, "visual", { kind: "before", id: "forecast" }))
  expect(order(first, "root")).toEqual(["visual", "forecast", "sync"])
  const middle = apply(dropActions(real, "visual", { kind: "before", id: "sync" }))
  expect(order(middle, "root")).toEqual(["forecast", "visual", "sync"])
  const last = apply(dropActions(real, "forecast", { kind: "after", id: "visual" }))
  expect(order(last, "root")).toEqual(["sync", "visual", "forecast"])
  expect(dropActions(real, "hourly", { kind: "before", id: "alerts" })).toEqual([])
})

test("dropping next to a branch on the other side moves it to that side; dropping on the root uses the cursor's half", () => {
  const across = apply(dropActions(real, "forecast", { kind: "before", id: "sync" }))
  expect(across.nodes.forecast.side).toBe("left")
  expect(order(across, "root")).toEqual(["forecast", "sync", "visual"])
  const into = apply(dropActions(real, "hourly", { kind: "into", id: "root", side: "left" }))
  expect(into.nodes.hourly.side).toBe("left")
  const same = apply(dropActions(real, "visual", { kind: "after", id: "forecast" }))
  expect(same.nodes.visual.side).toBe("right")
  const root = boxes.root
  expect(findDrop(view, boxes, "hourly", root.x + 4, root.y + root.h / 2)).toEqual({ kind: "into", id: "root", side: "left" })
  expect(findDrop(view, boxes, "hourly", root.x + root.w - 4, root.y + root.h / 2)).toEqual({ kind: "into", id: "root", side: "right" })
})

test("tall fan: siblings on the same side fold staggered, the farthest first; a low fan stays symmetric", () => {
  expect(bends([-40, 0, 60])).toEqual([0.5, 0.5, 0.5])
  expect(bends([-300, 0, 120])).toEqual([0.5, 0.5, 0.5])
  expect(bends([0, 82, 114]).map((v) => Math.round(v * 100) / 100)).toEqual([0.5, 0.65, 0.15])
  expect(bends([-92, -46, 0, 46, 92])).toEqual([0.5, 0.5, 0.5, 0.5, 0.5])
  expect(bends([-900, -500, -100, 0, 400]).map((v) => Math.round(v * 100) / 100)).toEqual([0.15, 0.4, 0.65, 0.5, 0.5])
  expect(bends([250, 290]).map((v) => Math.round(v * 100) / 100)).toEqual([0.65, 0.15])
  const parent = { x: 0, y: 0, w: 100, h: 40, line: 20, filled: true }
  const box = { x: 200, y: 500, w: 80, h: 40, line: 20, filled: true }
  expect(branchPath(parent, box, 0.2)).toBe("M100 20 C120 20 120 520 200 520")
})

test("branch shape: starts at the parent's width, tapers to the child's and follows the underline to the end", () => {
  const parent = { x: 0, y: 0, w: 100, h: 40, line: 20, filled: true }
  const box = { x: 200, y: 100, w: 80, h: 30, line: 28, filled: false }
  const d = branchShape(parent, box, 0.5, 6, 2, 20)
  expect(d.startsWith("M80 17 A3 3 0 0 0 80 23")).toBe(true)
  expect(d.includes("M200 127 L280 127 A1 1 0 0 1 280 129 L200 129 Z")).toBe(true)
  expect(branchShape(parent, { ...box, filled: true }, 0.5, 6, 2).includes("L280")).toBe(false)
})

test("the larger gap between root branches still accepts drops across the whole band", () => {
  const small = validateMap({
    rootId: "r",
    nodes: {
      r: { id: "r", parent: null, order: 0, title: "r" },
      a: { id: "a", parent: "r", order: 0, title: "a" },
      b: { id: "b", parent: "r", order: 1, title: "b" },
    },
  })
  if (!small.ok) throw new Error("invalid map")
  const smallView = buildView(small.map, new Set(), new Set())
  const placed = layout(smallView.map, (node) => sizeOf(node))
  const middle = (placed.a.y + placed.a.h + placed.b.y) / 2
  expect(placed.b.y - (placed.a.y + placed.a.h)).toBe(32)
  expect(findDrop(smallView, placed, "a", placed.b.x + 20, middle)).not.toBe(null)
})

test("two sides: branches split by the stored side, the left mirrors the right and the root stays in the center", () => {
  const placed = layoutSides(view.map, (node) => sizeOf(node), (id) => (real.nodes[id]?.side ?? "right"))
  const b = placed.boxes
  expect(placed.sides.sync).toBe("left")
  expect(placed.sides.stations).toBe("left")
  expect(placed.sides.hourly).toBe("right")
  expect(b.sync.x + b.sync.w).toBeLessThan(b.root.x)
  expect(b.forecast.x).toBeGreaterThan(b.root.x + b.root.w)
  expect(b.root.x + b.root.w - (b.sync.x + b.sync.w)).toBe(b.forecast.x - b.root.x)
  expect(b.orch.x + b.orch.w).toBeLessThan(b.sync.x)
  expect(b.root.y + b.root.line).toBe(0)
})

test("two sides: arrows follow the drawing — on the left side, left goes to the children and right goes back to the parent", () => {
  const { boxes: b } = layoutSides(view.map, (node) => sizeOf(node), (id) => (real.nodes[id]?.side ?? "right"))
  expect(view.map.nodes[navigate(view.map, b, "sync", "left")!].parent).toBe("sync")
  expect(navigate(view.map, b, "sync", "right")).toBe("root")
  expect(navigate(view.map, b, "root", "left")).toBe("sync")
  expect(navigate(view.map, b, "root", "right")).not.toBe("sync")
  expect(navigate(view.map, b, "forecast", "down")).toBe("visual")
  expect(navigate(view.map, b, "sync", "down")).toBe(null)
})

test("two sides: the curve and underline of a left node arrive at the right end and continue to the left", () => {
  const parent = { x: 0, y: 0, w: 100, h: 40, line: 20, filled: true }
  const box = { x: -200, y: 100, w: 80, h: 30, line: 28, filled: false }
  expect(branchPath(parent, box, 0.5, true)).toBe("M0 20 C-60 20 -60 128 -120 128 L-200 128")
  const d = branchShape(parent, box, 0.5, 6, 2, 20, true)
  expect(d.startsWith("M20 17 A3 3 0 0 1 20 23")).toBe(true)
  expect(d.includes("M-120 127 L-200 127 A1 1 0 0 0 -200 129 L-120 129 Z")).toBe(true)
})

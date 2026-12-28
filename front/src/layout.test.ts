import { expect, test } from "bun:test"
import { applyAction, validateMap } from "./core"
import { agentHeight, balancedRoom, breakLines, layout, strokeOf, type Size } from "./layout"
import { sampleMap } from "./sample"

const plain = (): Size => ({ w: 100, h: 30, line: 28, filled: false })

test("space reserved below a node pushes siblings apart and pushes the children down without changing the node size", () => {
  const map = loaded()
  const before = layout(map, plain)
  const after = layout(map, (node) => (node.id === "hourly" ? { ...plain(), below: { w: 300, h: 200 } } : plain()))
  expect(after.hourly.h).toBe(30)
  expect(after.hourly.w).toBe(100)
  expect(after.alerts.y - after.hourly.y).toBe(before.alerts.y - before.hourly.y + 200)
  const wide = layout(map, (node) => (node.id === "orch" ? { ...plain(), below: { w: 300, h: 10 } } : plain()))
  expect(wide.stations.x - wide.orch.x).toBe(300 + 56)
})

test("the root gap grows with the number of branches to open the fan", () => {
  const map = loaded()
  const boxes = layout(map, plain)
  expect(boxes.forecast.x - (boxes.root.x + boxes.root.w)).toBe(56)
  expect(boxes.hourly.x - (boxes.forecast.x + boxes.forecast.w)).toBe(56)
  const many = Array.from({ length: 7 }, (_, i) => i).reduce((current, i) => {
    const result = applyAction(current, { type: "createNode", id: `extra${i}`, parent: "root", title: "" })
    if (!result.ok) throw new Error(result.error)
    return result.map
  }, map)
  const wide = layout(many, plain)
  expect(wide.forecast.x - (wide.root.x + wide.root.w)).toBe(112)
})

test("a parent with many children gets more horizontal gap so the fan can open", () => {
  const map = loaded()
  const many = Array.from({ length: 10 }, (_, i) => i).reduce((current, i) => {
    const result = applyAction(current, { type: "createNode", id: `k${i}`, parent: "palette", title: "" })
    if (!result.ok) throw new Error(result.error)
    return result.map
  }, map)
  const boxes = layout(many, plain)
  expect(boxes.k0.x - (boxes.palette.x + boxes.palette.w)).toBe(56 + 16)
  expect(boxes.hourly.x - (boxes.forecast.x + boxes.forecast.w)).toBe(56)
})

test("the stroke thins with depth", () => {
  expect([strokeOf(0), strokeOf(1), strokeOf(2), strokeOf(3), strokeOf(6)]).toEqual([6, 4.5, 3, 2, 2])
})

const lineOf = (box: { y: number; line: number }): number => box.y + box.line

test("an only child stays in a straight line with the parent and the parent sits in the middle of the children's lines", () => {
  const map = loaded()
  const boxes = layout(map, (node) => (node.agent ? { w: 100, h: 90, line: 28, filled: false } : plain()))
  expect(lineOf(boxes.stations)).toBe(lineOf(boxes.orch))
  expect(lineOf(boxes["sync-tests"])).toBe(lineOf(boxes.stations))
  expect(lineOf(boxes.forecast)).toBe((lineOf(boxes.hourly) + lineOf(boxes.alerts)) / 2)
  expect(lineOf(boxes.root)).toBe((lineOf(boxes.forecast) + lineOf(boxes.visual)) / 2)
})

test("root branches sit farther apart than ordinary siblings", () => {
  const boxes = layout(loaded(), plain)
  expect(boxes.visual.y - (boxes.sync.y + 30)).toBeGreaterThanOrEqual(32)
  expect(boxes.alerts.y - (boxes.hourly.y + boxes.hourly.h)).toBe(14)
})

test("the agent card only has the lines that exist", () => {
  const base = { ref: "a", role: "lead", provider: "p", model: "m", state: "idle", contextUsed: 0 } as const
  expect(agentHeight(base)).toBe(40)
  expect(agentHeight({ ...base, activity: "lendo" })).toBe(54)
  expect(agentHeight({ ...base, activity: "lendo", tasks: [{ title: "t", status: "done" }] })).toBe(68)
  expect(agentHeight({ ...base, state: "working", activity: "", activityKind: "web" })).toBe(54)
  expect(agentHeight({ ...base, activity: "searching", activityKind: "web" })).toBe(40)
})

const loaded = () => {
  const result = validateMap(sampleMap)
  if (!result.ok) throw new Error("invalid map")
  return result.map
}

test("a pill without an icon reserves the handle room on both sides so its title stays centered", () => {
  expect(balancedRoom({ left: 0, right: 9 })).toEqual({ left: 9, right: 9 })
  expect(balancedRoom({ left: 11, right: 9 })).toEqual({ left: 11, right: 11 })
  expect(balancedRoom({ left: 0, right: 0 })).toEqual({ left: 0, right: 0 })
})

test("a title is cut into the lines its measurement found: a new top starts a line, trailing spaces at a break go, a line break stays", () => {
  const at = (text: string, top: number | null) => ({ text, top })
  expect(breakLines([at("L", 0), at("o", 0), at("c", 0)])).toEqual(["Loc"])
  expect(breakLines([at("a", 0), at("b", 0), at(" ", 0), at("c", 20), at("d", 20)])).toEqual(["ab", "cd"])
  expect(breakLines([at("a", 0), at("\n", null), at("b", 20)])).toEqual(["a", "b"])
  expect(breakLines([at("a", 0), at("\n", null), at("\n", null), at("b", 40)])).toEqual(["a", "", "b"])
  expect(breakLines([at("x", 0.4), at("y", 0.9)])).toEqual(["xy"])
})

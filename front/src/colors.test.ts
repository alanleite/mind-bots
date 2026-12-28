import { expect, test } from "bun:test"
import { applyAction, type Action, type MindMap } from "./core"
import { colorable, dotShown, projectColors, projectOf, toneOf } from "./colors"

const base: MindMap = { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Mapa" } } }

const build = (actions: Action[], from = base): MindMap =>
  actions.reduce((map, action) => {
    const result = applyAction(map, action)
    if (!result.ok) throw new Error(result.error)
    return result.map
  }, from)

const project = (id: string, parent: string): Action => ({ type: "createNode", id, parent, title: id })
const text = (id: string, parent: string): Action => ({ type: "createNode", id, parent, title: id })

const world = build([project("p-alfa", "root"), project("p-beta", "root"), text("solto", "root"), text("agrupa", "root"), project("p-dentro", "agrupa"), text("tarefa", "p-alfa"), project("p-filho", "p-alfa"), text("fundo", "p-filho")])

test("a node's project is its first-level ancestor; the root is not a project", () => {
  expect(projectOf(world, "tarefa")).toBe("p-alfa")
  expect(projectOf(world, "p-alfa")).toBe("p-alfa")
  expect(projectOf(world, "fundo")).toBe("p-alfa")
  expect(projectOf(world, "solto")).toBe("solto")
  expect(projectOf(world, "p-dentro")).toBe("agrupa")
  expect(projectOf(world, "root")).toBeNull()
})

test("automatic color only at the first level; neighbors differ", () => {
  const colors = projectColors(world, 6)
  expect(Object.keys(colors).sort()).toEqual(["agrupa", "p-alfa", "p-beta", "solto"])
  expect(new Set(Object.values(colors)).size).toBe(4)
})

test("the color does not change when creating, moving, collapsing or importing other nodes that do not compete for the same color under the same parent", () => {
  const before = projectColors(world, 6)
  const after = projectColors(build([project("p-novo", "agrupa"), text("mais", "p-beta"), { type: "moveNode", id: "solto", parent: "p-beta" }, project("project:/grupo/importado", "p-beta")], world), 6)
  for (const id of Object.keys(before).filter((id) => id !== "solto")) expect(after[id]).toBe(before[id])
  expect(after.solto).toBeUndefined()
})

test("the same color in any copy of the map, regardless of sibling order", () => {
  const swapped = build([{ type: "moveNode", id: "p-beta", parent: "root" }], world)
  expect(projectColors(swapped, 6)).toEqual(projectColors(world, 6))
})

test("with more projects than colors under the same parent, all of them still get a palette color", () => {
  const crowded = build(Array.from({ length: 9 }, (_, index) => project(`p${index}`, "root")))
  const colors = projectColors(crowded, 6)
  expect(Object.values(colors).every((color) => color >= 0 && color < 6)).toBe(true)
  expect(new Set(Object.values(colors)).size).toBe(6)
})

test("large map: ten thousand chained nodes compute fast", () => {
  const nodes: MindMap["nodes"] = { root: base.nodes.root }
  for (let index = 0; index < 10000; index += 1) nodes[`n${index}`] = { id: `n${index}`, parent: index ? `n${index - 1}` : "root", order: 0, title: "" }
  const started = performance.now()
  projectColors({ rootId: "root", nodes }, 6)
  expect(performance.now() - started).toBeLessThan(200)
})

test("where the color changes: a new sibling whose id sorts first and wants the same color gets it", () => {
  const alone = build([project("p-m", "root")])
  const wanted = projectColors(alone, 6)["p-m"]
  const rival = Array.from({ length: 200 }, (_, index) => `p-a${index}`).find((id) => projectColors(build([project(id, "root")]), 6)[id] === wanted)!
  const crowded = projectColors(build([project(rival, "root")], alone), 6)
  expect(crowded[rival]).toBe(wanted)
  expect(crowded["p-m"]).not.toBe(wanted)
})

test("a node with a chosen color uses the theme tone for it; without one, the first-level automatic color; the root, none", () => {
  const groups = { red: "#r", orange: "#o", yellow: "#y", green: "#g", teal: "#t", blue: "#b", purple: "#p", pink: "#k" }
  const painted = build([{ type: "createNode", id: "project:/a", parent: "root", title: "a", folder: "/a", followed: true }, { type: "setGroupColor", id: "project:/a", color: "teal" }], world)
  const auto = projectColors(painted, 6)
  expect(toneOf(painted, "project:/a", auto, ["#0", "#1", "#2", "#3", "#4", "#5"], groups)).toBe("#t")
  expect(toneOf(painted, "p-alfa", auto, ["#0", "#1", "#2", "#3", "#4", "#5"], groups)).toBe(["#0", "#1", "#2", "#3", "#4", "#5"][auto["p-alfa"]])
  expect(toneOf(painted, "root", auto, ["#0"], groups)).toBeNull()
})

test("the tone applies to the project and everything under it, including a nested project without a color; the nearest chosen color above wins over the automatic one", () => {
  const groups = { red: "#r", orange: "#o", yellow: "#y", green: "#g", teal: "#t", blue: "#b", purple: "#p", pink: "#k" }
  const painted = build([{ type: "createNode", id: "project:/a", parent: "root", title: "a" }, text("dentro", "project:/a"), project("p-sub", "project:/a"), { type: "setGroupColor", id: "project:/a", color: "pink" }], world)
  const auto = projectColors(painted, 6)
  const palette = ["#0", "#1", "#2", "#3", "#4", "#5"]
  expect(toneOf(painted, "dentro", auto, palette, groups)).toBe("#k")
  expect(toneOf(painted, "p-sub", auto, palette, groups)).toBe("#k")
  expect(toneOf(painted, "p-alfa", auto, palette, groups)).toBe(palette[auto["p-alfa"]])
})

test("dot shown at the first level, including on a session; on others only with their own color; never on the root", () => {
  const map = build([{ type: "createNode", id: "project:/a", parent: "root", title: "a" }, text("ramo", "root"), project("p-mao", "ramo"), text("fundo", "ramo")], base)
  const painted = { ...map, nodes: { ...map.nodes, fundo: { ...map.nodes.fundo, color: "teal" as const } } }
  const session = { ...map, nodes: { ...map.nodes, ramo: { ...map.nodes.ramo, agent: { ref: "s", provider: "p", model: "m", state: "idle" as const, contextUsed: 0 } } } }
  expect(dotShown(map, "project:/a")).toBe(true)
  expect(dotShown(map, "ramo")).toBe(true)
  expect(dotShown(map, "p-mao")).toBe(false)
  expect(dotShown(map, "fundo")).toBe(false)
  expect(dotShown(painted, "fundo")).toBe(true)
  expect(colorable(map, "fundo")).toBe(true)
  expect(dotShown(session, "ramo")).toBe(true)
  expect(colorable(session, "ramo")).toBe(true)
  expect(colorable(map, "root")).toBe(false)
})

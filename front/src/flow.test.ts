import { expect, test } from "bun:test"
import type { Agent, MapNode, MindMap } from "./core"
import { flowEdges } from "./flow"

const agent = (state: Agent["state"]): Agent => ({ ref: `r-${state}`, role: "lead", provider: "p", model: "m", state, contextUsed: 0 })
const node = (id: string, parent: string | null, extra: Partial<MapNode> = {}): MapNode => ({ id, parent, order: 0, title: id, ...extra })
const real: MindMap = {
  rootId: "root",
  nodes: {
    root: node("root", null, {}),
    proj: node("proj", "root", {}),
    a: node("a", "proj", { agent: agent("working") }),
    b: node("b", "proj", { agent: agent("working") }),
    fundo: node("fundo", "b"),
    escondido: node("escondido", "fundo", { agent: agent("working") }),
    parado: node("parado", "proj", { agent: agent("waiting_user") }),
    solto: node("solto", "root"),
  },
}
const without = (map: MindMap, ...ids: string[]): MindMap => ({ ...map, nodes: Object.fromEntries(Object.entries(map.nodes).filter(([id]) => !ids.includes(id))) })

test("the path animates from the root to each working agent, and shared stretches count once", () => {
  expect([...flowEdges(real, real)].sort()).toEqual(["a", "b", "escondido", "fundo", "proj"])
})

test("hidden agent: the path goes up to the last visible node above it", () => {
  expect([...flowEdges(real, without(real, "escondido"))].sort()).toEqual(["a", "b", "fundo", "proj"])
  expect([...flowEdges(real, without(real, "fundo", "escondido"))].sort()).toEqual(["a", "b", "proj"])
})

test("waiting, idle or no agent do not animate", () => {
  const calm: MindMap = { ...real, nodes: { ...real.nodes, a: node("a", "proj"), b: node("b", "proj"), escondido: node("escondido", "fundo") } }
  expect(flowEdges(calm, calm).size).toBe(0)
})

test("agent inside a collapsed section: the path goes to the section, not to the owning session", () => {
  const shown: MindMap = { ...real, nodes: { ...real.nodes, "subs:b": node("subs:b", "b", {}), escondido: node("escondido", "subs:b", { agent: agent("working") }) } }
  const visible = without(shown, "escondido")
  const via = (map: MindMap, donos: Record<string, string> = {}) => (id: string) => map.nodes[id]?.parent ?? donos[id] ?? real.nodes[id]?.parent ?? null
  expect([...flowEdges(real, visible, via(shown))].sort()).toEqual(["a", "b", "proj", "subs:b"])
  expect([...flowEdges(real, without(visible, "subs:b"), via(without(shown, "subs:b", "escondido")))].sort()).toEqual(["a", "b", "fundo", "proj"])
  const quiet: MindMap = { ...real, nodes: { ...real.nodes, a: node("a", "proj"), b: node("b", "proj") } }
  const offShown = without(quiet, "escondido")
  expect([...flowEdges(quiet, without(quiet, "escondido"), via(offShown, { escondido: "a" }))].sort()).toEqual(["a", "proj"])
  expect([...flowEdges(quiet, without(quiet, "escondido"), via(offShown))].sort()).toEqual(["b", "fundo", "proj"])
})

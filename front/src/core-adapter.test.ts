import { expect, test } from "bun:test"
import { createCore } from "./core-adapter"
import { applyMapEvent, type MapEvent, type MindMap } from "./core"
import { sampleMap } from "./sample"

const watch = (initial: unknown) => {
  const core = createCore(initial)
  const seen: MapEvent[] = []
  let view: MindMap | null = null
  core.subscribe((events) =>
    events.forEach((event) => {
      seen.push(event)
      view = event.type === "snapshot" ? event.map : applyMapEvent(view!, event)
    }),
  )
  return { core, seen, view: () => view! }
}

test("the sample map is validated by the core and arrives as a snapshot", () => {
  const { seen, view } = watch(sampleMap)
  expect(seen[0].type).toBe("snapshot")
  expect(Object.keys(view().nodes).length).toBe(Object.keys(sampleMap.nodes).length)
})

test("an invalid map is refused on load", () => {
  expect(() => createCore({ rootId: "x", nodes: {} })).toThrow()
})

test("createNode with an interface id emits nodeAdded and then editTitle emits nodeChanged", () => {
  const { core, seen, view } = watch(sampleMap)
  core.dispatch({ type: "createNode", id: "novo", parent: "forecast", after: "hourly", title: "" })
  core.dispatch({ type: "editTitle", id: "novo", title: "Cores" })
  expect(seen.slice(1).map((event) => event.type)).toEqual(["nodeAdded", "nodeChanged"])
  expect(view().nodes.novo).toMatchObject({ parent: "forecast", title: "Cores" })
  expect(view().nodes.novo.order).toBeGreaterThan(view().nodes.hourly.order)
  expect(view().nodes.novo.order).toBeLessThan(view().nodes.alerts.order)
})

test("an action refused by the core emits no events", () => {
  const { core, seen } = watch(sampleMap)
  core.dispatch({ type: "createNode", id: "root", parent: "root", title: "" })
  core.dispatch({ type: "removeNode", id: "root" })
  expect(seen.length).toBe(1)
})

test("removeNode emits a single nodeRemoved and the view loses the subtree", () => {
  const { core, seen, view } = watch(sampleMap)
  core.dispatch({ type: "removeNode", id: "forecast" })
  expect(seen.slice(1)).toEqual([{ type: "nodeRemoved", id: "forecast" }])
  expect(view().nodes.hourly).toBeUndefined()
  expect(view().nodes.alerts).toBeUndefined()
})

test("the sample map has only plain nodes, without kind, with a node of 6 references or more", () => {
  const nodes = Object.values(sampleMap.nodes)
  expect(nodes.every((node) => !("kind" in node))).toBe(true)
  expect(Math.max(...nodes.map((node) => node.references?.length ?? 0))).toBeGreaterThanOrEqual(6)
})

test("addReference reaches the view as nodeChanged", () => {
  const { core, seen, view } = watch(sampleMap)
  core.dispatch({ type: "addReference", id: "hourly", reference: { kind: "file", title: "a.md", target: "a.md" } })
  expect(seen[1].type).toBe("nodeChanged")
  expect(view().nodes.hourly.references).toEqual([{ kind: "file", title: "a.md", target: "a.md", origin: "user" }])
})

test("undo and redo return snapshots; a new edit clears redo", () => {
  const { core, seen, view } = watch(sampleMap)
  core.dispatch({ type: "removeNode", id: "visual" })
  expect(view().nodes.visual).toBeUndefined()
  expect(core.undo()).toBe(true)
  expect(seen[seen.length - 1].type).toBe("snapshot")
  expect(view().nodes.palette).toBeDefined()
  expect(core.redo()).toBe(true)
  expect(view().nodes.visual).toBeUndefined()
  core.undo()
  core.dispatch({ type: "editTitle", id: "hourly", title: "X" })
  expect(core.redo()).toBe(false)
  expect(core.undo()).toBe(true)
  expect(view().nodes.hourly.title).toBe("Hourly forecast view")
})

test("batch and merge form a single undo step; a failing batch changes nothing", () => {
  const { core, view } = watch(sampleMap)
  core.dispatch({ type: "createNode", id: "a", parent: "root", title: "" })
  core.dispatch({ type: "editTitle", id: "a", title: "Novo" }, true)
  core.undo()
  expect(view().nodes.a).toBeUndefined()
  expect(core.dispatch([{ type: "editTitle", id: "hourly", title: "Y" }, { type: "removeNode", id: "nada" }])).toBe(false)
  expect(view().nodes.hourly.title).toBe("Hourly forecast view")
})

test("icon goes through the core, through undo and disappears on removal", () => {
  const { core, view } = watch(sampleMap)
  core.dispatch({ type: "setIcon", id: "hourly", icon: "🎯" })
  expect(view().nodes.hourly.icon).toBe("🎯")
  core.dispatch({ type: "removeIcon", id: "hourly" })
  expect("icon" in view().nodes.hourly).toBe(false)
  core.undo()
  expect(view().nodes.hourly.icon).toBe("🎯")
})

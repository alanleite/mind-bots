import { expect, test } from "bun:test"
import { archivedNodes, validateMap, type Agent, type MapNode, type MindMap } from "./core"
import { createCore } from "./core-adapter"
import { applyFilters, defaultFilters, withoutArchived } from "./filters"
import { callsOutside, pathTo, resolveFocus } from "./focus"
import { entryOf, planRedo, planUndo } from "./history"
import { buildView, originOf, shelfId, shelvedId, whatOf } from "./view-tree"

const agent = (ref: string, state: Agent["state"], extra: Partial<Agent> = {}): Agent => ({ ref, role: "orchestrator", provider: "sim", model: "m", state, contextUsed: 0, ...extra })

const node = (id: string, parent: string | null, order: number, extra: Partial<MapNode> = {}): MapNode => ({ id, parent, order, title: id, ...extra })

const base = (): MindMap => {
  const checked = validateMap({
    rootId: "root",
    nodes: {
      root: node("root", null, 0),
      a: node("a", "root", 0, { side: "right", color: "teal" }),
      a1: node("a1", "a", 0, { agent: agent("ses_a", "waiting_user", { pending: [{ id: "p1", kind: "permission" }] }) }),
      a2: node("a2", "a", 1, { agent: agent("ses_b", "working") }),
      b: node("b", "root", 1, { side: "left", color: "pink", folder: "b" }),
      b1: node("b1", "b", 0, { agent: agent("ses_c", "idle", { harness: { lastActivity: 1 } }) }),
      note: node("note", "root", 2, { side: "left" }),
    },
  })
  if (!checked.ok) throw new Error(checked.errors.join())
  return checked.map
}

const archived = (map: MindMap, ...ids: string[]): MindMap => ({ ...map, nodes: Object.fromEntries(Object.entries(map.nodes).map(([id, each]) => [id, ids.includes(id) ? { ...each, archived: true as const } : each])) })

const none = { old: new Map<string, boolean>() }

test("withoutArchived removes the archived project with everything under it and returns the same map when nothing is archived", () => {
  const map = base()
  expect(withoutArchived(map)).toBe(map)
  expect(Object.keys(withoutArchived(archived(map, "a")).nodes).sort()).toEqual(["b", "b1", "note", "root"])
  expect(Object.keys(withoutArchived(archived(map, "a", "b1")).nodes).sort()).toEqual(["b", "note", "root"])
})

test("archived nodes are left out of what the map shows and of the counts: no alert, working, hidden or pending", () => {
  const shown = applyFilters(base(), defaultFilters, 1e12, none)
  expect(shown.map.nodes.a1).toBeDefined()
  const result = applyFilters(archived(base(), "a"), defaultFilters, 1e12, none)
  for (const gone of ["a", "a1", "a2"]) expect(result.map.nodes[gone]).toBeUndefined()
  expect(result.map.nodes.b1).toBeDefined()
  expect(result.alerts.a).toBeUndefined()
  expect(Object.values(result.alerts).every((tally) => tally.working + tally.needs === 0)).toBe(true)
  expect(result.hidden).toEqual(shown.hidden)
})

test("an old archived session does not count as old: nothing archived is counted", () => {
  const old = base()
  old.nodes.b1 = { ...old.nodes.b1, agent: agent("ses_c", "idle", { harness: { lastActivity: 1, group: { key: "b", title: "b" } } }) }
  expect(applyFilters(old, defaultFilters, 1e12, none).hidden.old).toBeGreaterThan(0)
  expect(applyFilters(archived(old, "b"), defaultFilters, 1e12, none).hidden.old).toBe(0)
})

test("the Archived shelf appears at the root with the count, collapsed by default, and when open lists each project with what it holds", () => {
  const map = archived(base(), "a", "note")
  const live = withoutArchived(map)
  const shelved = archivedNodes(map).map((each) => ({ node: each, inside: 2, from: "", what: "project" }))
  const closed = buildView(live, new Set(), new Set(), new Set(), () => "right", {}, shelved)
  expect(closed.map.nodes[shelfId]).toMatchObject({ parent: "root", title: "Archived" })
  expect(closed.virtual[shelfId]).toEqual({ type: "shelf", count: 2 })
  expect(closed.hidden[shelfId]).toBe(2)
  expect(closed.expandable.has(shelfId)).toBe(true)
  expect(closed.map.nodes[shelvedId("a")]).toBeUndefined()
  const open = buildView(live, new Set(), new Set([shelfId]), new Set(), () => "right", {}, shelved)
  expect(open.hidden[shelfId]).toBeUndefined()
  expect(open.virtual[shelvedId("a")]).toEqual({ type: "shelved", id: "a", inside: 2, from: "", what: "project" })
  expect(open.map.nodes[shelvedId("note")].parent).toBe(shelfId)
  expect(buildView(live, new Set(), new Set()).map.nodes[shelfId]).toBeUndefined()
  expect(buildView(live, new Set(), new Set(), new Set(["right"]), () => "right", {}, shelved).map.nodes[shelfId]).toBeUndefined()
})

test("focus on an archived node (or inside one) goes back to the ancestor still in view", () => {
  const map = archived(base(), "a")
  const live = withoutArchived(map)
  expect(resolveFocus(live, pathTo(map, "a1"))).toBeNull()
  const deep = archived(base(), "a1")
  expect(resolveFocus(withoutArchived(deep), pathTo(deep, "a1"))).toBe("a")
  expect(resolveFocus(withoutArchived(base()), pathTo(base(), "a1"))).toBe("a1")
})

test("archiving and restoring in the editor without a server: it disappears, comes back the same, and undo brings it back", () => {
  const core = createCore(base())
  let seen: MindMap | null = null
  core.subscribe((events) => {
    for (const event of events) if (event.type === "snapshot") seen = event.map
  })
  expect(core.dispatch({ type: "archiveNode", id: "a" })).toBe(true)
  expect(core.undo()).toBe(true)
  expect(seen!.nodes.a.archived).toBeUndefined()
  expect(core.redo()).toBe(true)
  expect(seen!.nodes.a.archived).toBe(true)
})

test("history undoes and redoes archiving and restoring through the actions, without touching the rest", () => {
  const map = base()
  const entry = entryOf(map, [{ type: "archiveNode", id: "a" }])!
  const gone = archived(map, "a")
  expect(planUndo(gone, entry)).toEqual([{ type: "restoreNode", id: "a" }])
  expect(planUndo(map, entry)).toEqual([])
  expect(planRedo(map, entry)).toEqual([{ type: "archiveNode", id: "a" }])
  const back = entryOf(gone, [{ type: "restoreNode", id: "a" }])!
  expect(planUndo(map, back)).toEqual([{ type: "archiveNode", id: "a" }])
  expect(entryOf(map, [{ type: "restoreNode", id: "a" }])).toBeNull()
})

test("an archived session waiting for the user does not show: no alert, no count, no call outside the focus", () => {
  const map = archived(base(), "a1")
  const shown = applyFilters(map, defaultFilters, 1e12, none)
  expect(shown.map.nodes.a1).toBeUndefined()
  expect(shown.map.nodes.a2).toBeDefined()
  expect(shown.alerts.a?.needs ?? 0).toBe(0)
  expect(Object.values(shown.alerts).reduce((sum, tally) => sum + tally.needs, 0)).toBe(0)
  expect(callsOutside(shown.map, "b")).toEqual({ waiting: 0, failed: 0 })
  expect(callsOutside(applyFilters(base(), defaultFilters, 1e12, none).map, "b")).toEqual({ waiting: 1, failed: 0 })
})

test("what it is and where it came from: node type and the path of parents without the root, shortened to the last two", () => {
  const deep = validateMap({
    rootId: "root",
    nodes: {
      root: node("root", null, 0),
      p: node("p", "root", 0, { side: "right", title: "Project" }),
      i: node("i", "p", 0, { title: "Idea" }),
      j: node("j", "i", 0, { title: " " }),
      k: node("k", "j", 0, { title: "Fundo" }),
      "project:/x": node("project:/x", "root", 1, { side: "left" }),
      s: node("s", "project:/x", 0, { agent: agent("ses_s", "idle") }),
      sub: node("sub", "s", 0, { agent: agent("ses_sub", "idle", { owner: "ses_s" }) }),
    },
  })
  if (!deep.ok) throw new Error(deep.errors.join())
  expect(originOf(deep.map, "p")).toBe("")
  expect(originOf(deep.map, "i")).toBe("Project")
  expect(originOf(deep.map, "k")).toBe("… › Idea › Untitled")
  expect(originOf(deep.map, "k", 3)).toBe("Project › Idea › Untitled")
  expect(originOf(deep.map, "sub")).toBe("project:/x › s")
  expect(["p", "i", "project:/x", "s", "sub"].map((id) => whatOf(deep.map, deep.map.nodes[id]))).toEqual(["project", "idea", "project", "session", "subagent"])
})

test("several archived nodes from different places come out in map order, each with its origin, and restoring one leaves the others alone", () => {
  const map = archived(base(), "a2", "b", "note")
  const live = withoutArchived(map)
  const shelved = archivedNodes(map).map((each) => ({ node: each, inside: 0, from: originOf(map, each.id), what: whatOf(map, each) }))
  expect(shelved.map((item) => [item.node.id, item.from, item.what])).toEqual([["a2", "a", "session"], ["b", "", "project"], ["note", "", "project"]])
  const open = buildView(live, new Set(), new Set([shelfId]), new Set(), () => "right", {}, shelved)
  expect(Object.keys(open.map.nodes).filter((id) => id.startsWith("shelved:"))).toEqual(["shelved:a2", "shelved:b", "shelved:note"])
  expect(open.virtual[shelvedId("a2")]).toMatchObject({ from: "a", what: "session" })
})

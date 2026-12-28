import { expect, test } from "bun:test"
import { applyAction, childrenOf, validateMap, type Action, type MindMap } from "./core"
import { dropActions } from "./drop"
import { confirmSide, entryOf, planRedo, planUndo } from "./history"
import { sampleMap } from "./sample"

const base = (() => {
  const result = validateMap(sampleMap)
  if (!result.ok) throw new Error("invalid map")
  return result.map
})()

const apply = (map: MindMap, actions: Action[]): MindMap =>
  actions.reduce((current, action) => {
    const result = applyAction(current, action)
    if (!result.ok) throw new Error(result.error)
    return result.map
  }, map)

const outline = (map: MindMap, id = map.rootId): unknown => {
  const { order: _order, ...rest } = map.nodes[id]
  return { ...rest, children: childrenOf(map, id).map((child) => outline(map, child.id)) }
}

const roundTrip = (map: MindMap, actions: Action[]) => {
  const entry = entryOf(map, actions)
  if (!entry) throw new Error("sem entrada")
  const changed = apply(map, actions)
  const undone = apply(changed, planUndo(changed, entry))
  return { entry, changed, undone }
}

test("creating, editing title and icon return to what they were", () => {
  const create: Action[] = [{ type: "createNode", id: "x", parent: "forecast", after: "hourly", title: "" }]
  expect(outline(roundTrip(base, create).undone)).toEqual(outline(base))
  expect(outline(roundTrip(base, [{ type: "editTitle", id: "hourly", title: "Novo" }]).undone)).toEqual(outline(base))
  expect(outline(roundTrip(base, [{ type: "setIcon", id: "alerts", icon: "🎯" }]).undone)).toEqual(outline(base))
  expect(outline(roundTrip(base, [{ type: "removeIcon", id: "hourly" }]).undone)).toEqual(outline(base))
})

test("adding, changing and removing a node's link undo back to what it was, the title untouched", () => {
  const added = roundTrip(base, [{ type: "setLink", id: "alerts", link: "https://example.org/rules" }])
  expect(added.changed.nodes.alerts!.link).toBe("https://example.org/rules")
  expect(outline(added.undone)).toEqual(outline(base))
  const linked = apply(base, [{ type: "setLink", id: "alerts", link: "docs/rules.md" }])
  expect(outline(roundTrip(linked, [{ type: "setLink", id: "alerts", link: "https://example.org" }]).undone)).toEqual(outline(linked))
  expect(outline(roundTrip(linked, [{ type: "removeLink", id: "alerts" }]).undone)).toEqual(outline(linked))
  expect(outline(roundTrip(linked, [{ type: "removeNode", id: "alerts" }]).undone)).toEqual(outline(linked))
})

test("renaming the node created for a session is a request to the harness and leaves no undo step", () => {
  const session: MindMap = {
    ...base,
    nodes: { ...base.nodes, "agent:ses_1": { id: "agent:ses_1", parent: "root", order: 99, title: "Imported", side: "right", agent: { ref: "ses_1", provider: "opencode", model: "m", state: "idle", contextUsed: 0 } } },
  }
  expect(entryOf(session, [{ type: "editTitle", id: "agent:ses_1", title: "New name" }])).toBeNull()
  expect(entryOf(session, [{ type: "editTitle", id: "hourly", title: "New name" }])).not.toBeNull()
})

test("creating and editing the title form one entry that undoes the creation", () => {
  const entry = entryOf(base, [{ type: "createNode", id: "x", parent: "root", title: "" }])!
  const merged = { undo: entry.undo, redo: [...entry.redo, { type: "editTitle" as const, id: "x", title: "Oi" }] }
  const changed = apply(base, merged.redo)
  expect(outline(apply(changed, planUndo(changed, merged)))).toEqual(outline(base))
})

test("moving a node into another and between siblings restores parents and order, including to the first position", () => {
  const into = roundTrip(base, dropActions(base, "hourly", { kind: "into", id: "sync" }))
  expect(into.changed.nodes.hourly.parent).toBe("sync")
  expect(outline(into.undone)).toEqual(outline(base))
  const first = roundTrip(base, dropActions(base, "visual", { kind: "before", id: "forecast" }))
  expect(childrenOf(first.changed, "root")[0].id).toBe("visual")
  expect(outline(first.undone)).toEqual(outline(base))
})

test("deleting a branch with icon and references comes back with everything, in the same position", () => {
  const { undone, changed } = roundTrip(base, [{ type: "removeNode", id: "forecast" }])
  expect(changed.nodes.forecast).toBeUndefined()
  const inside = (id: string): string[] => [id, ...childrenOf(base, id).flatMap((child) => inside(child.id))]
  const moved = new Set(inside("forecast"))
  const restored: MindMap = {
    ...base,
    nodes: Object.fromEntries(
      Object.entries(base.nodes).map(([id, node]) => [id, node.references && moved.has(id) ? { ...node, references: node.references.map((reference) => ({ ...reference, origin: "user" as const })) } : node]),
    ),
  }
  expect(outline(undone)).toEqual(outline(restored))
  const firstChild = roundTrip(base, [{ type: "removeNode", id: "hourly" }])
  expect(outline(firstChild.undone)).toEqual(outline(base))
  const lastChild = roundTrip(base, [{ type: "removeNode", id: "alerts" }])
  expect(outline(lastChild.undone)).toEqual(outline(base))
})

test("deleting a node with an agent does not enter undo", () => {
  expect(entryOf(base, [{ type: "removeNode", id: "orch" }])).toBe(null)
  expect(entryOf(base, [{ type: "removeNode", id: "sync" }])).toBe(null)
  expect(entryOf(base, [{ type: "sendMessage", id: "orch", text: "oi" }])).toBe(null)
})

test("undo does not touch what changed outside: node already removed or title already changed by another", () => {
  const entry = entryOf(base, [{ type: "createNode", id: "x", parent: "root", title: "" }])!
  expect(planUndo(base, entry)).toEqual([])
  const edit = entryOf(base, [{ type: "editTitle", id: "hourly", title: "A" }])!
  const gone = apply(base, [{ type: "removeNode", id: "hourly" }])
  expect(planUndo(gone, edit)).toEqual([])
})

test("undo reorders without touching siblings that arrived later", () => {
  const actions = dropActions(base, "visual", { kind: "before", id: "forecast" })
  const entry = entryOf(base, actions)!
  const changed = apply(base, actions)
  const withNew = apply(changed, [{ type: "createNode", id: "de-fora", parent: "root", title: "agente" }])
  const undone = apply(withNew, planUndo(withNew, entry))
  expect(childrenOf(undone, "root").map((node) => node.id)).toEqual(["de-fora", "forecast", "sync", "visual"])
})

test("undo does not overwrite what another tab changed afterwards", () => {
  const entry = entryOf(base, [{ type: "editTitle", id: "hourly", title: "Meu" }])!
  const mine = apply(base, [{ type: "editTitle", id: "hourly", title: "Meu" }])
  const theirs = apply(mine, [{ type: "editTitle", id: "hourly", title: "Do outro" }])
  expect(planUndo(theirs, entry)).toEqual([])
  const iconEntry = entryOf(base, [{ type: "setIcon", id: "alerts", icon: "🎯" }])!
  const iconTheirs = apply(base, [{ type: "setIcon", id: "alerts", icon: "🔥" }])
  expect(planUndo(iconTheirs, iconEntry)).toEqual([])
  const moveActions = dropActions(base, "hourly", { kind: "into", id: "sync" })
  const moveEntry = entryOf(base, moveActions)!
  const moved = apply(base, moveActions)
  const movedAgain = apply(moved, [{ type: "moveNode", id: "hourly", parent: "visual" }])
  expect(planUndo(movedAgain, moveEntry).some((action) => action.type === "moveNode" && action.id === "hourly")).toBe(false)
})

test("undoing the creation does not delete children another tab attached; redoing the deletion neither", () => {
  const entry = entryOf(base, [{ type: "createNode", id: "x", parent: "root", title: "" }])!
  const created = apply(base, entry.redo)
  const withChild = apply(created, [{ type: "createNode", id: "de-fora", parent: "x", title: "filho alheio" }])
  expect(planUndo(withChild, entry)).toEqual([])
  const removal = entryOf(base, [{ type: "removeNode", id: "forecast" }])!
  const grown = apply(base, [{ type: "createNode", id: "extra", parent: "forecast", title: "novo" }])
  expect(planRedo(grown, removal)).toEqual([])
  expect(planRedo(base, removal)).toEqual(removal.redo)
})

test("undoing the reorder does not move siblings that arrived later", () => {
  const actions = dropActions(base, "visual", { kind: "before", id: "forecast" })
  const entry = entryOf(base, actions)!
  const changed = apply(base, actions)
  const withNew = apply(changed, [{ type: "createNode", id: "de-fora", parent: "root", title: "x" }])
  expect(planUndo(withNew, entry).every((action) => action.type === "moveNode" && action.id !== "de-fora")).toBe(true)
})

test("two sides: undoing the side change returns the branch; a change made by another tab is not undone; redoing a creation repeats the side", () => {
  const swap = roundTrip(base, dropActions(base, "visual", { kind: "before", id: "sync" }))
  expect(swap.changed.nodes.visual.side).toBe("left")
  expect(swap.undone.nodes.visual.side).toBe("right")
  expect(outline(swap.undone)).toEqual(outline(base))
  const reorder = roundTrip(base, dropActions(base, "visual", { kind: "before", id: "forecast" }))
  expect(reorder.changed.nodes.visual.side).toBe("right")
  const elsewhere = apply(reorder.changed, [{ type: "moveNode", id: "visual", parent: "root", side: "left" }])
  expect(apply(elsewhere, planUndo(elsewhere, reorder.entry)).nodes.visual.side).toBe("left")
  const entry = entryOf(base, [{ type: "createNode", id: "novo", parent: "root", title: "Novo" }])!
  const side = apply(base, entry.redo).nodes.novo.side
  const heavier = apply(base, [{ type: "createNode", id: "peso", parent: "sync", title: "P" }, { type: "createNode", id: "peso2", parent: "sync", title: "P" }])
  expect(apply(heavier, planRedo(heavier, entry)).nodes.novo.side).toBe(side)
})

test("two sides: redoing a reorder does not force the side; undoing a promotion respects a change made in another tab", () => {
  const reorder = dropActions(base, "visual", { kind: "before", id: "forecast" })
  expect(reorder.every((action) => action.type !== "moveNode" || action.side === undefined)).toBe(true)
  const entry = entryOf(base, reorder)!
  expect(entry.redo.every((action) => action.type !== "moveNode" || action.side === undefined)).toBe(true)
  const promote = roundTrip(base, dropActions(base, "hourly", { kind: "into", id: "root", side: "left" }))
  expect(promote.changed.nodes.hourly.side).toBe("left")
  expect(promote.undone.nodes.hourly.parent).toBe("forecast")
  const elsewhere = apply(promote.changed, [{ type: "moveNode", id: "hourly", parent: "root", side: "right" }])
  expect(apply(elsewhere, planUndo(elsewhere, promote.entry)).nodes.hourly.parent).toBe("root")
})

test("two sides: a confirmed side different from the predicted one also applies to undoing the promotion", () => {
  const entry = entryOf(base, [{ type: "moveNode", id: "hourly", parent: "root" }])!
  const predicted = apply(base, [{ type: "moveNode", id: "hourly", parent: "root" }]).nodes.hourly.side!
  const other = predicted === "left" ? "right" : "left"
  const actual = apply(base, [{ type: "moveNode", id: "hourly", parent: "root", side: other }])
  expect(planUndo(actual, entry)).toEqual([])
  const fixed = confirmSide(entry, "hourly", other)
  expect(apply(actual, planUndo(actual, fixed)).nodes.hourly.parent).toBe("forecast")
  expect(fixed.redo).toEqual([{ type: "moveNode", id: "hourly", parent: "root", side: other }])
})

test("choosing, changing and removing the project color are undone; deleting and undoing returns the project with the color and the follow", () => {
  const withGroup = apply(base, [{ type: "createNode", id: "project:/a", parent: "root", title: "a", folder: "/a", followed: true }])
  const painted = apply(withGroup, [{ type: "setGroupColor", id: "project:/a", color: "teal" }])
  expect(roundTrip(withGroup, [{ type: "setGroupColor", id: "project:/a", color: "teal" }]).undone.nodes["project:/a"].color).toBeUndefined()
  expect(roundTrip(painted, [{ type: "setGroupColor", id: "project:/a", color: "pink" }]).undone.nodes["project:/a"].color).toBe("teal")
  expect(roundTrip(painted, [{ type: "removeGroupColor", id: "project:/a" }]).undone.nodes["project:/a"].color).toBe("teal")
  const back = roundTrip(painted, [{ type: "removeNode", id: "project:/a" }]).undone.nodes["project:/a"]
  expect(back).toMatchObject({ color: "teal", folder: "/a", followed: true })
  const theirs = apply(painted, [{ type: "setGroupColor", id: "project:/a", color: "red" }])
  const entry = entryOf(withGroup, [{ type: "setGroupColor", id: "project:/a", color: "teal" }])!
  expect(planUndo(theirs, entry)).toEqual([])
})

test("following and unfollowing are undone, without undoing what another already changed", () => {
  const place = apply(base, [{ type: "createNode", id: "project:/a", parent: "root", title: "a", folder: "/a" }])
  expect(roundTrip(place, [{ type: "followFolder", id: "project:/a" }]).undone.nodes["project:/a"].followed).toBeUndefined()
  const followed = apply(place, [{ type: "followFolder", id: "project:/a" }])
  expect(roundTrip(followed, [{ type: "unfollowFolder", id: "project:/a" }]).undone.nodes["project:/a"].followed).toBe(true)
  const entry = entryOf(place, [{ type: "followFolder", id: "project:/a" }])!
  expect(planUndo(place, entry)).toEqual([])
})

test("linking hand-made references: undo removes the added ones, redo brings them back", () => {
  const add: Action[] = [
    { type: "addReference", id: "hourly", reference: { kind: "file", title: "a.md", target: "/x/a.md" } },
    { type: "addReference", id: "hourly", reference: { kind: "link", title: "x.com", target: "https://x.com" } },
  ]
  const { entry, changed, undone } = roundTrip(base, add)
  expect(changed.nodes.hourly.references?.map((reference) => reference.target)).toEqual(["/x/a.md", "https://x.com"])
  expect(undone.nodes.hourly.references ?? []).toEqual([])
  expect(planRedo(undone, entry)).toEqual(add)
  expect(apply(undone, planRedo(undone, entry)).nodes.hourly.references).toEqual(changed.nodes.hourly.references)
})

test("deleting a hand-made reference: undo brings it back; the recognized one does not enter the history", () => {
  const withRefs = apply(base, [
    { type: "addReference", id: "hourly", reference: { kind: "file", title: "a.md", target: "/x/a.md" } },
    { type: "addReference", id: "hourly", reference: { kind: "link", title: "x.com", target: "https://x.com" } },
  ])
  const remove: Action[] = [{ type: "removeReference", id: "hourly", index: 0, target: "/x/a.md" }]
  const { changed, undone } = roundTrip(withRefs, remove)
  expect(changed.nodes.hourly.references?.map((reference) => reference.target)).toEqual(["https://x.com"])
  expect(undone.nodes.hourly.references?.map((reference) => [reference.target, reference.origin])).toEqual([
    ["https://x.com", "user"],
    ["/x/a.md", "user"],
  ])
  expect(undone.nodes.hourly.dismissedReferences ?? []).toEqual([])
})

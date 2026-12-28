import { describe, expect, test } from "bun:test"
import { applyAction, applyAgentEvent, applyMapEvents, archivedNodes, validateMap, validateState } from "./index"
import type { Action, MindMap } from "./index"

const node = (id: string, parent: string | null, order: number, extra: object = {}) => ({ id, parent, order, title: id, ...extra })

const base = (): MindMap => {
  const checked = validateMap({
    rootId: "root",
    nodes: {
      root: node("root", null, 0),
      "project:/a": node("project:/a", "root", 0, { side: "right", color: "teal", followed: true }),
      s: node("s", "project:/a", 0, { agent: { ref: "ses_1", provider: "sim", model: "m", state: "idle", contextUsed: 0, harness: { group: { key: "/a", title: "a" } } } }),
      idea: node("idea", "root", 1, { side: "left", color: "pink" }),
      sub: node("sub", "idea", 0),
      leaf: node("leaf", "sub", 0, {}),
    },
  })
  if (!checked.ok) throw new Error(checked.errors.join())
  return checked.map
}

const run = (map: MindMap, action: Action) => {
  const result = applyAction(map, action)
  if (!result.ok) throw new Error(result.error)
  return result
}

const refused = (map: MindMap, action: Action) => {
  const result = applyAction(map, action)
  if (result.ok) throw new Error("should have refused")
  return result.error
}

describe("archive any node", () => {
  test("archiving marks the node, only it, without a command", () => {
    const result = run(base(), { type: "archiveNode", id: "project:/a" })
    expect(result.events).toEqual([{ type: "nodeChanged", id: "project:/a", changes: { archived: true } }])
    expect(result.commands).toEqual([])
    expect(result.map.nodes["project:/a"]).toEqual({ ...base().nodes["project:/a"], archived: true })
    expect(result.map.nodes.s).toEqual(base().nodes.s)
  })

  test("archiving again changes nothing", () => {
    const once = run(base(), { type: "archiveNode", id: "project:/a" }).map
    expect(run(once, { type: "archiveNode", id: "project:/a" }).events).toEqual([])
  })

  test("restoring returns the same node, with side, order, color and children", () => {
    const archived = run(base(), { type: "archiveNode", id: "idea" })
    const restored = run(archived.map, { type: "restoreNode", id: "idea" })
    expect(restored.events).toEqual([{ type: "nodeChanged", id: "idea", changes: { archived: null } }])
    expect(restored.map).toEqual(base())
  })

  test("restoring what is not archived changes nothing", () => {
    expect(run(base(), { type: "restoreNode", id: "idea" }).events).toEqual([])
  })

  test("any node except the root can be archived: deep idea, group, session and leaf", () => {
    for (const id of ["idea", "sub", "leaf", "project:/a", "s"]) {
      const archived = run(base(), { type: "archiveNode", id })
      expect(archived.events).toEqual([{ type: "nodeChanged", id, changes: { archived: true } }])
      expect(archived.commands).toEqual([])
      expect(run(archived.map, { type: "restoreNode", id }).map).toEqual(base())
    }
  })

  test("the root and a nonexistent node are refused", () => {
    expect(refused(base(), { type: "archiveNode", id: "root" })).toBe("the root cannot be archived")
    expect(refused(base(), { type: "archiveNode", id: "x" })).toBe('node "x" does not exist')
    expect(refused(base(), { type: "restoreNode", id: "x" })).toBe('node "x" does not exist')
  })

  test("archivedNodes lists only the outermost ones, in order", () => {
    let map = run(base(), { type: "archiveNode", id: "sub" }).map
    map = run(map, { type: "archiveNode", id: "s" }).map
    map = run(map, { type: "archiveNode", id: "project:/a" }).map
    map = run(map, { type: "archiveNode", id: "idea" }).map
    expect(archivedNodes(map).map((each) => each.id)).toEqual(["project:/a", "idea"])
    expect(archivedNodes(base())).toEqual([])
  })

  test("validateMap and validateState accept archived on any node and refuse it on the root and with a wrong value", () => {
    const map = run(base(), { type: "archiveNode", id: "project:/a" }).map
    expect(validateMap(map).ok).toBe(true)
    expect(validateState({ map, conversations: {} }).ok).toBe(true)
    const mutate = (id: string, archived: unknown) => validateMap({ ...map, nodes: { ...map.nodes, [id]: { ...map.nodes[id], archived } } })
    expect(mutate("root", true).ok).toBe(false)
    expect(mutate("s", true).ok).toBe(true)
    expect(mutate("leaf", true).ok).toBe(true)
    expect(mutate("idea", false).ok).toBe(false)
  })

  test("what is underneath keeps being maintained: harness events change the session and the project stays archived", () => {
    let map = run(base(), { type: "archiveNode", id: "project:/a" }).map
    const changed = applyAgentEvent(map, { type: "agentStateChanged", agentRef: "ses_1", state: "working" })
    if (!changed.ok) throw new Error(changed.error)
    map = changed.map
    const moved = applyAgentEvent(map, { type: "agentHarnessChanged", agentRef: "ses_1", harness: { group: { key: "/a", title: "a" }, lastActivity: 5 } })
    if (!moved.ok) throw new Error(moved.error)
    map = moved.map
    const born = applyAgentEvent(map, { type: "agentStarted", agentRef: "ses_2", nodeId: undefined, parentAgentRef: "ses_1", owner: "ses_1", provider: "sim", model: "m", role: "subagent" })
    if (!born.ok) throw new Error(born.error)
    expect(born.map.nodes["project:/a"].archived).toBe(true)
    expect(born.map.nodes["agent:ses_2"].parent).toBe("s")
    expect(born.map.nodes.s.agent?.state).toBe("working")
    expect(born.map.nodes.s.agent?.harness?.lastActivity).toBe(5)
  })

  test("following, color and moving the archived group do not unarchive", () => {
    let map = run(base(), { type: "archiveNode", id: "project:/a" }).map
    for (const action of [
      { type: "unfollowFolder", id: "project:/a" },
      { type: "setGroupColor", id: "project:/a", color: "blue" },
      { type: "setIcon", id: "project:/a", icon: "🗂" },
      { type: "editTitle", id: "project:/a", title: "new" },
      { type: "moveNode", id: "project:/a", parent: "root", side: "left" },
    ] as Action[])
      map = run(map, action).map
    expect(map.nodes["project:/a"].archived).toBe(true)
    expect(archivedNodes(map).map((each) => each.id)).toEqual(["project:/a"])
  })

  test("nodeChanged with archived null removes, true sets, and is total over a nonexistent node", () => {
    const map = applyMapEvents(base(), [{ type: "nodeChanged", id: "idea", changes: { archived: true } }, { type: "nodeChanged", id: "nothing", changes: { archived: true } }])
    expect(map.nodes.idea.archived).toBe(true)
    expect(applyMapEvents(map, [{ type: "nodeChanged", id: "idea", changes: { archived: null } }])).toEqual(base())
  })

  test("an action field with the wrong type is refused", () => {
    expect(refused(base(), { type: "archiveNode", id: 3 } as never)).toContain("must be text")
  })

  test("an archived session stays maintained: what is born from it enters under it, hidden along with it, and nothing unarchives", () => {
    let map = run(base(), { type: "archiveNode", id: "s" }).map
    const steps = [
      { type: "agentStateChanged", agentRef: "ses_1", state: "working" },
      { type: "agentHarnessChanged", agentRef: "ses_1", harness: { group: { key: "/a", title: "a" }, lastActivity: 7 } },
      { type: "agentStarted", agentRef: "ses_2", parentAgentRef: "ses_1", owner: "ses_1", provider: "sim", model: "m", role: "subagent" },
      { type: "agentStarted", agentRef: "ses_3", parentAgentRef: "ses_1", provider: "sim", model: "m" },
      { type: "agentStateChanged", agentRef: "ses_2", state: "waiting_user" },
      { type: "agentFinished", agentRef: "ses_3" },
    ] as const
    for (const event of steps) {
      const applied = applyAgentEvent(map, event)
      if (!applied.ok) throw new Error(applied.error)
      map = applied.map
    }
    expect(map.nodes.s.archived).toBe(true)
    expect(map.nodes.s.agent?.state).toBe("working")
    expect(map.nodes["agent:ses_2"].parent).toBe("s")
    expect(map.nodes["agent:ses_3"].parent).toBe("s")
    expect(Object.values(map.nodes).filter((each) => each.archived).map((each) => each.id)).toEqual(["s"])
    expect(archivedNodes(map).map((each) => each.id)).toEqual(["s"])
  })

  test("a subagent archived on its own stays standing; moving the owner session takes the archived subagent along and it stays archived", () => {
    const born = applyAgentEvent(base(), { type: "agentStarted", agentRef: "ses_2", parentAgentRef: "ses_1", owner: "ses_1", provider: "sim", model: "m", role: "subagent" })
    if (!born.ok) throw new Error(born.error)
    let map = run(born.map, { type: "archiveNode", id: "agent:ses_2" }).map
    expect(refused(map, { type: "moveNode", id: "agent:ses_2", parent: "idea" })).toContain("subagent")
    map = run(map, { type: "moveNode", id: "leaf", parent: "project:/a" }).map
    map = run(map, { type: "moveAgent", id: "s", to: "leaf" }).map
    expect(map.nodes["agent:ses_2"].parent).toBe("leaf")
    expect(map.nodes["agent:ses_2"].archived).toBe(true)
    expect(map.nodes.leaf.agent?.ref).toBe("ses_1")
    expect(archivedNodes(map).map((each) => each.id)).toEqual(["agent:ses_2"])
  })

  test("the archived one goes and comes back with the parent that moves; restoring with the original parent deleted: the node disappears along with it", () => {
    let map = run(base(), { type: "archiveNode", id: "leaf" }).map
    map = run(map, { type: "moveNode", id: "sub", parent: "project:/a" }).map
    expect(map.nodes.leaf.parent).toBe("sub")
    expect(run(map, { type: "restoreNode", id: "leaf" }).map.nodes.leaf).toEqual({ ...base().nodes.leaf })
    const removed = run(map, { type: "removeNode", id: "sub" }).map
    expect(removed.nodes.leaf).toBeUndefined()
    expect(archivedNodes(removed)).toEqual([])
  })

  test("deleting a parent with an archived session underneath is still refused", () => {
    const map = run(base(), { type: "archiveNode", id: "s" }).map
    expect(refused(map, { type: "removeNode", id: "project:/a" })).toContain("session")
  })
})

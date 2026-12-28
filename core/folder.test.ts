import { expect, test } from "bun:test"
import { applyMapEvents, folderHome, folderOf, initialState, sessionFollower, stepAction, stepAgentEvent, validateMap } from "./index"
import type { Action, AgentEvent, CoreState, Stepped } from "./index"

const ok = (result: Stepped): Extract<Stepped, { ok: true }> => {
  if (!result.ok) throw new Error(result.error)
  return result
}
const error = (result: Stepped) => (result.ok ? "" : result.error)

const base = (): CoreState => {
  const empty = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      free: { id: "free", parent: "root", order: 0, title: "loose task" },
      a: { id: "a", parent: "root", order: 1, title: "a", folder: "/a", followed: true },
      inside: { id: "inside", parent: "a", order: 0, title: "task in a", folder: "/a" },
      sa: { id: "sa", parent: "a", order: 1, title: "session of a" },
      sl: { id: "sl", parent: "root", order: 2, title: "loose session" },
      b: { id: "b", parent: "root", order: 3, title: "b", folder: "/b" },
    },
  })
  const events: AgentEvent[] = [
    { type: "agentStarted", agentRef: "ses_a", nodeId: "sa", provider: "p", model: "m", harness: { group: { key: "/a", title: "a" }, folder: "/a" } },
    { type: "agentStarted", agentRef: "ses_l", nodeId: "sl", provider: "p", model: "m", harness: { group: { key: "/z", title: "z" }, folder: "/z" } },
    { type: "agentStarted", agentRef: "ses_f", parentAgentRef: "ses_a", owner: "ses_a", role: "subagent", provider: "p", model: "m", harness: { group: { key: "/a", title: "a" }, parent: "ses_a", fixed: true } },
  ]
  return events.reduce((state, event) => ok(stepAgentEvent(state, event)).state, empty)
}

const run = (state: CoreState, ...actions: Action[]) => actions.reduce((current, action) => ok(stepAction(current, action)).state, state)

const start = (id: string, extra: Partial<Extract<Action, { type: "startAgent" }>> = {}): Action => ({ type: "startAgent", id, role: "lead", provider: "p", model: "m", ...extra })

test("a new node copies the parent's folder at creation time (child and sibling); with no folder on the parent, it is born without; from the session, it copies the folder it runs in", () => {
  const state = run(
    base(),
    { type: "createNode", id: "child", parent: "a", title: "child" },
    { type: "createNode", id: "sibling", parent: "a", after: "child", title: "sibling" },
    { type: "createNode", id: "loose", parent: "root", title: "loose" },
    { type: "createNode", id: "under-session", parent: "sl", title: "note" },
    { type: "createNode", id: "chosen", parent: "a", title: "another", folder: "/c" },
  )
  expect(state.map.nodes.child!.folder).toBe("/a")
  expect(state.map.nodes.sibling!.folder).toBe("/a")
  expect(state.map.nodes.loose!.folder).toBeUndefined()
  expect(state.map.nodes["under-session"]!.folder).toBe("/z")
  expect(state.map.nodes.chosen!.folder).toBe("/c")
  expect(state.map.nodes.child!.followed).toBeUndefined()
})

test("moving does not change the folder; editing by hand changes it, and it only changes again if edited again; the parent afterwards does not change the child", () => {
  const created = run(base(), { type: "createNode", id: "child", parent: "a", title: "child" })
  const moved = run(created, { type: "moveNode", id: "child", parent: "b" })
  expect(moved.map.nodes.child).toMatchObject({ parent: "b", folder: "/a" })
  const edited = ok(stepAction(moved, { type: "changeFolder", id: "child", folder: "/my/path" }))
  expect(edited.events).toEqual([{ type: "nodeChanged", id: "child", changes: { folder: "/my/path" } }])
  expect(edited.commands).toEqual([])
  expect(ok(stepAction(edited.state, { type: "changeFolder", id: "child", folder: "/my/path" })).events).toEqual([])
  const parentEdited = run(edited.state, { type: "changeFolder", id: "b", folder: "/b2" }, { type: "moveNode", id: "child", parent: "a" })
  expect(parentEdited.map.nodes.child!.folder).toBe("/my/path")
  expect(applyMapEvents(moved.map, edited.events)).toEqual(edited.state.map)
})

test("editing the folder of a node with a session becomes a request to the harness (regroupAgent with the folder); the node only shows the new folder when the harness confirms", () => {
  const state = base()
  const asked = ok(stepAction(state, { type: "changeFolder", id: "sl", folder: "/any/thing", group: "/any/thing" }))
  expect(asked.commands).toEqual([{ type: "regroupAgent", provider: "p", agentRef: "ses_l", group: "/any/thing", folder: "/any/thing" }])
  expect(folderOf(asked.state.map.nodes.sl)).toBe("/z")
  expect(asked.state.map.nodes.sl!.agent!.harness).toMatchObject({ folder: "/z", interaction: { human: true } })
  const confirmed = ok(stepAgentEvent(asked.state, { type: "agentHarnessChanged", agentRef: "ses_l", harness: { group: { key: "/any/thing", title: "thing" }, folder: "/any/thing" } }))
  expect(folderOf(confirmed.state.map.nodes.sl)).toBe("/any/thing")
  expect(confirmed.state.map.nodes.sl!.parent).toBe("root")
})

test("changeFolder refused: subagent, same folder, empty folder, session folder without the verified group, wrong type", () => {
  const state = base()
  expect(error(stepAction(state, { type: "changeFolder", id: "agent:ses_f", folder: "/a/sub", group: "/a" }))).toContain("runs in the owner session's folder")
  expect(error(stepAction(state, { type: "changeFolder", id: "sa", folder: "/a", group: "/a" }))).toContain("already runs in /a")
  expect(error(stepAction(state, { type: "changeFolder", id: "free", folder: "" }))).toContain("folder")
  expect(error(stepAction(state, { type: "changeFolder", id: "sa", folder: "/a/sub" }))).toContain("verified by the harness")
  expect(error(stepAction(state, { type: "changeFolder", id: "sa", folder: 3 } as unknown as Action))).toContain("must be text")
})

test("a session started on a node runs in the node's folder; the folder given in the action applies; without the group verified by the harness it is refused", () => {
  const state = base()
  expect(ok(stepAction(state, start("inside", { group: "/a" }))).commands).toEqual([
    { type: "startAgent", nodeId: "inside", request: "task in a", role: "lead", provider: "p", model: "m", group: "/a", folder: "/a" },
  ])
  expect(ok(stepAction(state, start("free", { folder: "/never/seen", group: "/never/seen" }))).commands[0]).toMatchObject({ group: "/never/seen", folder: "/never/seen" })
  expect(ok(stepAction(state, start("free"))).commands[0]).not.toHaveProperty("folder")
  expect(error(stepAction(state, start("inside")))).toContain("verified by the harness")
  expect(error(stepAction(state, start("free", { folder: "", group: "/x" })))).toContain("folder")
})

test("no boundary: the session goes under any node, even from another folder, without a request to the harness and without refusal; the harness changing the group does not move the node", () => {
  const state = base()
  const moved = ok(stepAction(state, { type: "moveNode", id: "sa", parent: "b" }))
  expect(moved.commands).toEqual([])
  expect(moved.state.map.nodes.sa!.parent).toBe("b")
  const out = ok(stepAction(state, { type: "moveNode", id: "sa", parent: "root" }))
  expect(out.state.map.nodes.sa!.parent).toBe("root")
  expect(ok(stepAction(state, { type: "moveNode", id: "a", parent: "sl" })).state.map.nodes.a!.parent).toBe("sl")
  expect(ok(stepAction(state, { type: "moveAgent", id: "sa", to: "b" })).state.map.nodes.b!.agent!.ref).toBe("ses_a")
  const regrouped = ok(stepAgentEvent(state, { type: "agentHarnessChanged", agentRef: "ses_l", harness: { group: { key: "/a", title: "a" }, folder: "/a" } }))
  expect(regrouped.events.filter((event) => event.type === "nodeMoved")).toEqual([])
  expect(regrouped.state.map.nodes.sl!.parent).toBe("root")
})

test("follow: only on a node with a folder; one node per folder, following on another moves the follow; unfollowing removes only the field", () => {
  const state = base()
  expect(error(stepAction(state, { type: "followFolder", id: "free" }))).toContain("has no folder")
  const moved = ok(stepAction(state, { type: "followFolder", id: "inside" }))
  expect(moved.events).toEqual([
    { type: "nodeChanged", id: "a", changes: { followed: null } },
    { type: "nodeChanged", id: "inside", changes: { followed: true } },
  ])
  expect(moved.state.map.nodes.a!.followed).toBeUndefined()
  expect(ok(stepAction(moved.state, { type: "followFolder", id: "inside" })).events).toEqual([])
  const off = ok(stepAction(moved.state, { type: "unfollowFolder", id: "inside" }))
  expect(off.events).toEqual([{ type: "nodeChanged", id: "inside", changes: { followed: null } }])
  expect(ok(stepAction(off.state, { type: "unfollowFolder", id: "inside" })).events).toEqual([])
  const created = ok(stepAction(state, { type: "createNode", id: "new", parent: "root", title: "a again", folder: "/a", followed: true }))
  expect(created.state.map.nodes.a!.followed).toBeUndefined()
  expect(created.state.map.nodes.new!.followed).toBe(true)
  expect(error(stepAction(state, { type: "createNode", id: "none", parent: "root", title: "x", followed: true }))).toContain("has no folder")
  const edited = ok(stepAction(created.state, { type: "changeFolder", id: "a", folder: "/b" }))
  expect(edited.state.map.nodes.a!.followed).toBeUndefined()
  const stolen = run(created.state, { type: "followFolder", id: "b" }, { type: "changeFolder", id: "b", folder: "/a" })
  expect(stolen.map.nodes.new!.followed).toBeUndefined()
  expect(stolen.map.nodes.b).toMatchObject({ folder: "/a", followed: true })
})

test("who follows the session: the node that follows its folder, otherwise the one that follows the group; a folder's place is whoever follows it, otherwise the first node without a session that has it", () => {
  const state = run(base(), { type: "createNode", id: "sub", parent: "a", title: "sub", folder: "/a/sub", followed: true })
  expect(sessionFollower(state.map, { group: { key: "/a", title: "a" }, folder: "/a/sub" })?.id).toBe("sub")
  expect(sessionFollower(state.map, { group: { key: "/a", title: "a" }, folder: "/a/other" })?.id).toBe("a")
  expect(sessionFollower(state.map, { group: { key: "/b", title: "b" } })).toBeUndefined()
  expect(folderHome(state.map, "/b")?.id).toBe("b")
  expect(folderHome(state.map, "/a")?.id).toBe("a")
  expect(folderHome(state.map, "/none")).toBeUndefined()
})

test("untrack refuses the session that the node following its folder would bring back; removing the follower together passes; unfollowing releases", () => {
  const state = base()
  expect(error(stepAction(state, { type: "untrack", id: "sa" }))).toContain('followed by node "a"')
  expect(ok(stepAction(state, { type: "untrack", id: "a" })).state.map.nodes.sa).toBeUndefined()
  const free = run(state, { type: "unfollowFolder", id: "a" }, { type: "untrack", id: "sa" })
  expect(free.map.nodes.a).toMatchObject({ folder: "/a" })
  expect(free.map.nodes.sa).toBeUndefined()
})

test("old map loads: a group node becomes a plain node with the folder and the follow it had (same id); a node linked to a group becomes a node with a folder; kind disappears", () => {
  const old = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, kind: "structure", title: "Map" },
      "project:/dev/acme": { id: "project:/dev/acme", parent: "root", order: 0, kind: "structure", title: "Acme", color: "teal" },
      "project:/dev/ai": { id: "project:/dev/ai", parent: "root", order: 1, kind: "structure", title: "AI", followed: false },
      "project:/dev/x": { id: "project:/dev/x", parent: "root", order: 2, kind: "structure", title: "x", followed: true },
      my: { id: "my", parent: "root", order: 3, kind: "structure", title: "my", harnessGroup: "/dev/site" },
      idea: { id: "idea", parent: "project:/dev/acme", order: 0, kind: "text", title: "idea" },
    },
  }
  const loaded = validateMap(old)
  if (!loaded.ok) throw new Error(loaded.errors.join("; "))
  expect(loaded.map.nodes["project:/dev/acme"]).toEqual({ id: "project:/dev/acme", parent: "root", order: 0, title: "Acme", color: "teal", folder: "/dev/acme", followed: true })
  expect(loaded.map.nodes["project:/dev/ai"]).toEqual({ id: "project:/dev/ai", parent: "root", order: 1, title: "AI", folder: "/dev/ai" })
  expect(loaded.map.nodes["project:/dev/x"]).toMatchObject({ folder: "/dev/x", followed: true })
  expect(loaded.map.nodes.my).toEqual({ id: "my", parent: "root", order: 3, title: "my", folder: "/dev/site" })
  expect(loaded.map.nodes.idea).toEqual({ id: "idea", parent: "project:/dev/acme", order: 0, title: "idea" })
  expect(validateMap(loaded.map)).toEqual(loaded)
  const edited = { ...loaded.map, nodes: { ...loaded.map.nodes, "project:/dev/acme": { ...loaded.map.nodes["project:/dev/acme"]!, folder: "/other" } } }
  const again = validateMap(edited)
  expect(again.ok && again.map.nodes["project:/dev/acme"]!.folder).toBe("/other")
})

test("validateMap: followed only true and only on a node with a folder; empty folder refused", () => {
  const map = (extra: object) => ({ rootId: "r", nodes: { r: { id: "r", parent: null, order: 0, title: "r" }, n: { id: "n", parent: "r", order: 0, title: "n", ...extra } } })
  expect(validateMap(map({ folder: "/a", followed: true })).ok).toBe(true)
  expect(validateMap(map({ followed: true })).ok).toBe(false)
  expect(validateMap(map({ folder: "" })).ok).toBe(false)
  expect(validateMap(map({ folder: "/a", followed: "yes" })).ok).toBe(false)
  const off = validateMap(map({ folder: "/a", followed: false }))
  expect(off.ok && off.map.nodes.n!.followed).toBeUndefined()
})

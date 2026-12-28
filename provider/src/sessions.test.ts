import { expect, test } from "bun:test"
import type { MindMap } from "../../core/index"
import { placeSession, type SessionHint } from "./sessions"

const root: MindMap = { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } }

const proj = { key: "/a/b/proj", title: "proj" }

const hint = (ref: string, extra: Partial<SessionHint> = {}): SessionHint => ({ ref, title: `title ${ref}`, model: "claude-agent/sonnet", group: proj, ...extra })

test("a new session creates the group node, the session node and links the agent", () => {
  const placed = placeSession(root, hint("ses_1"), false, "opencode")
  expect(placed.actions).toEqual([
    { type: "createNode", id: "project:/a/b/proj", parent: "root", title: "proj", folder: "/a/b/proj", followed: true },
    { type: "createNode", id: "agent:ses_1", parent: "project:/a/b/proj", title: "title ses_1" },
  ])
  expect(placed.events).toEqual([
    {
      type: "agentStarted",
      agentRef: "ses_1",
      nodeId: "agent:ses_1",
      title: "title ses_1",
      provider: "opencode",
      model: "claude-agent/sonnet",
      harness: { group: proj },
    },
    { type: "agentStateChanged", agentRef: "ses_1", state: "idle" },
  ])
})

test("without a group hint, the sessions enter under a single node with the provider's name", () => {
  const first = placeSession(root, hint("s1", { group: undefined, model: undefined, title: undefined }), true, "other-harness")
  expect(first.actions).toEqual([
    { type: "createNode", id: "provider:other-harness", parent: "root", title: "other-harness" },
    { type: "createNode", id: "agent:s1", parent: "provider:other-harness", title: "s1" },
  ])
  expect(first.events).toEqual([
    { type: "agentStarted", agentRef: "s1", nodeId: "agent:s1", harness: {}, title: "s1", provider: "other-harness", model: "unknown" },
  ])
  const withGroup: MindMap = {
    rootId: "root",
    nodes: { ...root.nodes, "provider:other-harness": { id: "provider:other-harness", parent: "root", order: 1, title: "other-harness" } },
  }
  expect(placeSession(withGroup, hint("s2", { group: undefined }), true, "other-harness").actions).toEqual([
    { type: "createNode", id: "agent:s2", parent: "provider:other-harness", title: "title s2" },
  ])
})

test("a running session does not get the idle state and a child goes under the node of the parent session", () => {
  const withParent: MindMap = {
    rootId: "root",
    nodes: {
      ...root.nodes,
      "agent:ses_1": { id: "agent:ses_1", parent: "root", order: 1, title: "parent" },
    },
  }
  const placed = placeSession(withParent, hint("ses_2", { parentRef: "ses_1" }), true, "opencode")
  expect(placed.actions).toEqual([{ type: "createNode", id: "agent:ses_2", parent: "agent:ses_1", title: "title ses_2" }])
  expect(placed.events).toHaveLength(1)
  expect(placed.events[0]).toMatchObject({ type: "agentStarted", role: "subagent" })
  expect(placed.parentRef).toBe("ses_1")
})

test("a child whose parent is not on the map stays under the group", () => {
  const placed = placeSession(root, hint("ses_2", { parentRef: "ses_fora" }), true, "opencode")
  expect(placed.actions.at(-1)).toMatchObject({ parent: "project:/a/b/proj" })
  expect(placed.parentRef).toBeNull()
})

const imported = (parent: string, state: "working" | "idle" | "done"): MindMap => ({
  rootId: "root",
  nodes: {
    ...root.nodes,
    "project:/a/b/proj": { id: "project:/a/b/proj", parent: "root", order: 1, title: "proj", folder: "/a/b/proj" },
    move: { id: "move", parent: "project:/a/b/proj", order: 2, title: "move" },
    "agent:ses_1": {
      id: "agent:ses_1",
      parent,
      order: 1,
      title: "title ses_1",
      agent: { ref: "ses_1", provider: "opencode", model: "claude-agent/sonnet", state, contextUsed: 0, harness: { group: proj } },
    },
  },
})

test("importing again creates nothing and does not touch the place the node received", () => {
  const placed = placeSession(imported("move", "idle"), hint("ses_1"), false, "opencode")
  expect(placed).toEqual({ actions: [], events: [], parentRef: null })
})

test("importing again a session placed outside its folder's node asks for no correction: the place is User's", () => {
  expect(placeSession(imported("root", "idle"), hint("ses_1"), false, "opencode")).toEqual({ actions: [], events: [], parentRef: null })
})

test("importing a session on purpose puts it on its folder's node, wherever it is; without a folder, on the target", () => {
  const withGroup: MindMap = { ...root, nodes: { ...root.nodes, "project:/a/b/proj": { id: "project:/a/b/proj", parent: "root", order: 1, title: "proj", folder: "/a/b/proj" }, other: { id: "other", parent: "root", order: 2, title: "other" } } }
  expect(placeSession(withGroup, hint("ses_9"), false, "opencode", "other", true).actions).toEqual([{ type: "createNode", id: "agent:ses_9", parent: "project:/a/b/proj", title: "title ses_9" }])
  expect(placeSession(withGroup, hint("ses_8", { group: undefined }), false, "opencode", "other", true).actions).toEqual([{ type: "createNode", id: "agent:ses_8", parent: "other", title: "title ses_8" }])
})

test("a new session enters under the node that follows its folder; with nobody following, on the first node with the folder; the new id does not collide", () => {
  const map: MindMap = {
    ...root,
    nodes: {
      ...root.nodes,
      place: { id: "place", parent: "root", order: 1, title: "place", folder: "/a/b/proj" },
      idea: { id: "idea", parent: "place", order: 0, title: "idea", folder: "/a/b/proj" },
      follower: { id: "follower", parent: "root", order: 2, title: "who follows", folder: "/a/b/proj/sub", followed: true },
      "project:/a/b/proj": { id: "project:/a/b/proj", parent: "root", order: 3, title: "other folder", folder: "/z" },
    },
  }
  expect(placeSession(map, hint("s1", { folder: "/a/b/proj/sub" }), false, "opencode").actions).toEqual([{ type: "createNode", id: "agent:s1", parent: "follower", title: "title s1" }])
  expect(placeSession(map, hint("s2", { folder: "/a/b/proj" }), false, "opencode").actions).toEqual([{ type: "createNode", id: "agent:s2", parent: "place", title: "title s2" }])
  const { place: _l, idea: _i, ...rest } = map.nodes
  expect(placeSession({ ...map, nodes: rest }, hint("s3", { folder: "/a/b/proj" }), false, "opencode").actions[0]).toEqual({ type: "createNode", id: "project:/a/b/proj#2", parent: "root", title: "proj", folder: "/a/b/proj", followed: true })
})

test("importing again only fixes the old state", () => {
  expect(placeSession(imported("move", "working"), hint("ses_1"), false, "opencode").events).toEqual([
    { type: "agentStateChanged", agentRef: "ses_1", state: "idle" },
  ])
  expect(placeSession(imported("move", "done"), hint("ses_1"), true, "opencode").events).toEqual([
    { type: "agentStateChanged", agentRef: "ses_1", state: "working" },
  ])
})

test("a node created without an agent (interrupted import) only receives the agent", () => {
  const half: MindMap = {
    rootId: "root",
    nodes: {
      ...root.nodes,
      "project:/a/b/proj": { id: "project:/a/b/proj", parent: "root", order: 1, title: "proj" },
      "agent:ses_1": { id: "agent:ses_1", parent: "project:/a/b/proj", order: 1, title: "title ses_1" },
    },
  }
  const placed = placeSession(half, hint("ses_1"), true, "opencode")
  expect(placed.actions).toEqual([])
  expect(placed.events[0]).toMatchObject({ type: "agentStarted", nodeId: "agent:ses_1" })
})

test("reimporting with the session's title changed fixes the title of the node created for it, as a harness fact", () => {
  const placed = placeSession(imported("move", "idle"), hint("ses_1", { title: "new title" }), false, "opencode")
  expect(placed.actions).toEqual([])
  expect(placed.events[0]).toEqual({ type: "agentTitleChanged", agentRef: "ses_1", title: "new title" })
})

test("a session that moved to one of User's nodes: the reimport finds the node by the agent, does not recreate the old one nor change the title", () => {
  const moved: MindMap = {
    rootId: "root",
    nodes: {
      ...root.nodes,
      "agent:ses_1": { id: "agent:ses_1", parent: "root", order: 1, title: "title ses_1" },
      mine: {
        id: "mine",
        parent: "root",
        order: 2,
        title: "My project",
        agent: { ref: "ses_1", provider: "opencode", model: "claude-agent/sonnet", state: "idle", contextUsed: 0, harness: { group: proj } },
      },
    },
  }
  expect(placeSession(moved, hint("ses_1", { title: "other" }), false, "opencode")).toEqual({ actions: [], events: [], parentRef: null })
})

test("a fixed-parent hint becomes owner only when the session is under the parent's node", () => {
  const withParent: MindMap = { rootId: "root", nodes: { ...root.nodes, "agent:p": { id: "agent:p", parent: "root", order: 1, title: "parent" } } }
  expect(placeSession(withParent, hint("f", { parentRef: "p", parentFixed: true }), true, "x").events[0]).toMatchObject({ owner: "p" })
  expect(placeSession(withParent, hint("f", { parentRef: "p" }), true, "x").events[0]).not.toHaveProperty("owner")
  expect(placeSession(root, hint("f", { parentRef: "p", parentFixed: true }), true, "x").events[0]).not.toHaveProperty("owner")
})

test("harness facts: the group and the parent go along with the link; a change in the harness updates the facts without touching the position", () => {
  const moved = placeSession(imported("move", "idle"), hint("ses_1", { group: { key: "/c/other", title: "other" } }), false, "opencode")
  expect(moved.actions).toEqual([])
  expect(moved.events).toEqual([{ type: "agentHarnessChanged", agentRef: "ses_1", harness: { group: { key: "/c/other", title: "other" } } }])
  const old: MindMap = { ...imported("move", "idle") }
  old.nodes = { ...old.nodes, "agent:ses_1": { ...old.nodes["agent:ses_1"]!, agent: { ...old.nodes["agent:ses_1"]!.agent!, harness: undefined } } }
  expect(placeSession(old, hint("ses_1"), false, "opencode").events).toEqual([{ type: "agentHarnessChanged", agentRef: "ses_1", harness: { group: proj } }])
})

test("a subagent already on the map without an owner (old map or a child imported before its parent) gets the fixed relation on reimport", () => {
  const map: MindMap = {
    rootId: "root",
    nodes: {
      ...root.nodes,
      "agent:p": { id: "agent:p", parent: "root", order: 1, title: "parent", agent: { ref: "p", provider: "x", model: "claude-agent/sonnet", state: "idle", contextUsed: 0 } },
      "agent:f": { id: "agent:f", parent: "root", order: 2, title: "title f", agent: { ref: "f", role: "subagent", provider: "x", model: "claude-agent/sonnet", state: "idle", contextUsed: 0, harness: { group: proj, parent: "p", fixed: true } } },
    },
  }
  expect(placeSession(map, hint("f", { parentRef: "p", parentFixed: true }), false, "x").events).toEqual([
    { type: "agentHarnessChanged", agentRef: "f", harness: { group: proj, parent: "p", fixed: true } },
  ])
})

test("a change only in the group's name in the harness also updates the facts, without calling the position decision", () => {
  const renamed = placeSession(imported("move", "idle"), hint("ses_1", { group: { key: "/a/b/proj", title: "new name" } }), false, "opencode")
  expect(renamed).toEqual({ actions: [], events: [{ type: "agentHarnessChanged", agentRef: "ses_1", harness: { group: { key: "/a/b/proj", title: "new name" } } }], parentRef: null })
})

test("catalog: a group made only of children of sessions from another group appears, with them as sessions", async () => {
  const { catalogPage } = await import("./provider")
  const page = catalogPage(
    [
      { ref: "parent", title: "parent", group: { key: "/a", title: "a" }, state: "idle", lastActivity: 2 },
      { ref: "child", title: "child", group: { key: "/b", title: "b" }, parent: "parent", state: "idle", lastActivity: 1 },
      { ref: "grandchild", title: "grandchild", group: { key: "/b", title: "b" }, parent: "child", state: "idle", lastActivity: 1 },
    ],
    {},
  )
  expect(page.groups!.map((group) => [group.key, group.sessions])).toEqual([["/a", 1], ["/b", 1]])
  expect(page.sessions.map((session) => session.ref)).toEqual(["parent", "child"])
})

test("catalog: groups the harness knows without sessions also appear, for the choice when starting", async () => {
  const { catalogPage } = await import("./provider")
  const page = catalogPage([{ ref: "s", title: "s", group: { key: "/a", title: "a" }, state: "idle", lastActivity: 1 }], {}, [{ key: "/a", title: "a" }, { key: "/empty", title: "empty" }])
  expect(page.groups!.map((group) => [group.key, group.sessions])).toEqual([["/a", 1], ["/empty", 0]])
})

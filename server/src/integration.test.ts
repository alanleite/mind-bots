import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { initialState, stepAction, stepAgentEvent, validateState, withSides } from "../../core/index"
import type { AgentEvent, CoreState, Stepped } from "../../core/index"
import { createSqliteStore } from "./sqlite-store"
import { createFileStore } from "./store"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-integration-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const ok = (result: Stepped): CoreState => {
  if (!result.ok) throw new Error(result.error)
  return result.state
}

const both = (): CoreState => {
  const start = initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })
  const group = ok(stepAction(start, { type: "createNode", id: "project:/a", parent: "root", title: "a", side: "left", folder: "/a", followed: true }))
  const sessionState = ok(stepAction(group, { type: "createNode", id: "agent:ses_1", parent: "project:/a", title: "session" }))
  const events: AgentEvent[] = [
    { type: "agentStarted", agentRef: "ses_1", nodeId: "agent:ses_1", harness: { group: { key: "/a", title: "a" } }, role: "orchestrator", provider: "opencode", model: "m" },
    { type: "agentStarted", agentRef: "sub_1", parentAgentRef: "ses_1", owner: "ses_1", harness: { parent: "ses_1", fixed: true }, role: "subagent", provider: "opencode", model: "m" },
    { type: "agentSaid", agentRef: "ses_1", text: "hello" },
  ]
  const live = events.reduce((current, event) => ok(stepAgentEvent(current, event)), sessionState)
  const loose = ok(stepAction(live, { type: "createNode", id: "loose", parent: "root", title: "loose", side: "right" }))
  return ok(stepAction(loose, { type: "createNode", id: "target", parent: "project:/a", title: "target in the group" }))
}

test("the state with the fields of both sides (side; owner, harness and conversation) is valid", () => {
  const state = both()
  expect(state.map.nodes["project:/a"]!.side).toBe("left")
  expect(state.map.nodes.loose!.side).toBe("right")
  expect(state.map.nodes["agent:sub_1"]!.agent).toMatchObject({ owner: "ses_1", harness: { parent: "ses_1", fixed: true } })
  expect(validateState(JSON.parse(JSON.stringify(state)))).toEqual({ ok: true, state })
})

for (const [name, make] of [
  ["JSON file", (path: string) => createFileStore(`${path}.json`)],
  ["SQLite", (path: string) => createSqliteStore(`${path}.db`)],
] as const)
  test(`${name}: saves and returns side, owner, harness and conversation together, and moving the session to another node also comes back equal`, async () => {
    const path = join(dir, "map")
    const state = both()
    await make(path).save(state)
    expect(validateState(await make(path).load())).toEqual({ ok: true, state })
    const moved = ok(stepAction(state, { type: "moveAgent", id: "agent:ses_1", to: "target" }))
    expect(moved.map.nodes["agent:sub_1"]!.parent).toBe("target")
    const store = make(path)
    await store.load()
    await store.save(moved)
    expect(validateState(await make(path).load())).toEqual({ ok: true, state: moved })
  })

test("an old map without side and with agents gets the sides on load without losing the link", () => {
  const state = both()
  const old = { ...state, map: { ...state.map, nodes: Object.fromEntries(Object.entries(state.map.nodes).map(([id, node]) => { const { side: _, ...rest } = node; return [id, rest] })) } }
  const loaded = withSides(old.map)
  expect(Object.values(loaded.nodes).filter((node) => node.parent === "root").every((node) => node.side === "left" || node.side === "right")).toBe(true)
  expect(loaded.nodes["agent:sub_1"]!.agent!.owner).toBe("ses_1")
})

test("protocol: catalog as a query, import group and session as an action, unfollow, empty map at the start", async () => {
  const { createBorder } = await import("../../provider/src/border")
  const { createSimulatedProvider } = await import("../../provider/src/simulated")
  const { startServer } = await import("./server")
  const sim = createSimulatedProvider(() => Promise.resolve(), "t")
  const border = createBorder({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } }, { simulated: sim })
  await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  const server = await startServer({ border, store: createFileStore(join(dir, "m.json")), port: 0, provider: "simulated" })
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`)
  const messages: any[] = []
  const waiters: (() => void)[] = []
  socket.onmessage = (raw) => {
    messages.push(JSON.parse(String(raw.data)))
    waiters.splice(0).forEach((wake) => wake())
  }
  const until = (predicate: () => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => (predicate() ? resolve() : waiters.push(check))
      check()
    })
  await new Promise<void>((resolve) => (socket.onopen = () => resolve()))
  const reply = async (message: unknown, id: string) => {
    socket.send(JSON.stringify(message))
    await until(() => messages.some((m) => m.id === id))
    return messages.find((m) => m.id === id)
  }
  await until(() => messages.length > 0)
  expect(messages[0]).toMatchObject({ type: "state", map: { nodes: { root: expect.any(Object) } } })
  expect(Object.keys(messages[0].map.nodes)).toEqual(["root"])
  const catalog = await reply({ type: "catalog", id: "c1", request: { limit: 8, all: true } }, "c1")
  expect(catalog).toMatchObject({ type: "catalog", id: "c1", provider: "simulated", page: { groups: [{ key: "/simulated/demo-project", sessions: 3 }, { key: "/simulated/other", sessions: 0 }, { key: "/simulated/new", sessions: 0 }] } })
  expect(catalog.page.sessions.map((session: { ref: string }) => session.ref)).toEqual(["existing-permission", "existing-conversation", "existing-no-group", "existing-idle"])
  const search = await reply({ type: "catalog", id: "c2", request: { search: "without a project", limit: 8, all: true } }, "c2")
  expect(search.page).toEqual({ sessions: [expect.objectContaining({ ref: "existing-no-group" })], groups: [], hidden: 0 })
  expect(await reply({ type: "catalog", id: "c3", provider: "nothing" }, "c3")).toMatchObject({ type: "refused", error: "unknown provider: nothing" })
  expect(await reply({ type: "action", id: "a1", action: { type: "importGroup", provider: "simulated", key: "/simulated/demo-project" } }, "a1")).toMatchObject({ type: "applied" })
  expect(await reply({ type: "action", id: "a2", action: { type: "importSession", provider: "simulated", ref: "existing-no-group" } }, "a2")).toMatchObject({ type: "applied" })
  expect(Object.keys(border.state().map.nodes).sort()).toEqual([
    "agent:existing-conversation",
    "agent:existing-idle",
    "agent:existing-no-group",
    "agent:existing-permission",
    "project:/simulated/demo-project",
    "root",
  ])
  expect(await reply({ type: "action", id: "a3", action: { type: "removeNode", id: "project:/simulated/demo-project" } }, "a3")).toMatchObject({ type: "refused" })
  expect(await reply({ type: "action", id: "g1", action: { type: "createNode", id: "loose", parent: "root", title: "do it" } }, "g1")).toMatchObject({ type: "applied" })
  expect(await reply({ type: "action", id: "g2", action: { type: "startAgent", id: "loose", role: "lead", provider: "simulated", model: "simulated/large" } }, "g2")).toEqual({
    type: "refused",
    id: "g2",
    code: "group-required",
    error: expect.stringContaining("choose the folder"),
  })
  expect(await reply({ type: "action", id: "g3", action: { type: "removeNode", id: "loose" } }, "g3")).toMatchObject({ type: "applied" })
  expect(await reply({ type: "check", id: "k1" }, "k1")).toEqual({ type: "check", id: "k1", reason: "request", report: { fixed: [], issues: [] } })
  expect(messages.some((m) => m.type === "check" && m.reason === "import")).toBe(true)
  expect(await reply({ type: "action", id: "a5", action: { type: "importSession", provider: "simulated", ref: "does-not-exist" } }, "a5")).toMatchObject({
    type: "refused",
    error: expect.stringContaining("unknown session in the simulated provider"),
  })
  expect(await reply({ type: "action", id: "a6", action: { type: "createNode", id: "project:no-folder", parent: "root", title: "No folder" } }, "a6")).toMatchObject({ type: "applied" })
  expect(await reply({ type: "action", id: "a7", action: { type: "moveNode", id: "agent:existing-idle", parent: "project:no-folder" } }, "a7")).toMatchObject({ type: "applied" })
  expect(border.state().map.nodes["agent:existing-idle"]!.parent).toBe("project:no-folder")
  expect(await reply({ type: "action", id: "a4", action: { type: "untrack", id: "project:/simulated/demo-project" } }, "a4")).toMatchObject({ type: "applied" })
  expect(Object.keys(border.state().map.nodes).sort()).toEqual(["agent:existing-idle", "agent:existing-no-group", "project:no-folder", "root"])
  const after = await reply({ type: "catalog", id: "c4", request: { limit: 8, all: true } }, "c4")
  expect(after.page.sessions.map((session: { ref: string }) => session.ref)).toEqual(["existing-permission", "existing-conversation"])
  socket.close()
  await server.stop()
})

for (const [name, make] of [
  ["JSON file", (path: string) => createFileStore(`${path}.json`)],
  ["SQLite", (path: string) => createSqliteStore(`${path}.db`)],
] as const)
  test(`${name}: the archived project stays archived after saving and reopening, and restoring brings it back as it was`, async () => {
    const path = join(dir, "archived")
    const state = both()
    const archived = ok(stepAction(state, { type: "archiveNode", id: "project:/a" }))
    expect(archived.map.nodes["project:/a"]!.archived).toBe(true)
    await make(path).save(archived)
    const loaded = validateState(await make(path).load())
    expect(loaded).toEqual({ ok: true, state: archived })
    const restored = ok(stepAction(archived, { type: "restoreNode", id: "project:/a" }))
    expect(restored).toEqual(state)
    const store = make(path)
    await store.load()
    await store.save(restored)
    expect(validateState(await make(path).load())).toEqual({ ok: true, state })
  })

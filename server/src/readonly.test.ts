import { expect, test } from "bun:test"
import type { MindMap } from "../../core/index"
import { readOnlyRefusal, titleRefusal } from "./readonly"

const map: MindMap = {
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    proj: { id: "proj", parent: "root", order: 1, title: "proj" },
    free: { id: "free", parent: "root", order: 2, title: "free" },
    "agent:ses_1": {
      id: "agent:ses_1",
      parent: "proj",
      order: 1,
      title: "session",
      agent: { ref: "ses_1", role: "orchestrator", provider: "opencode", model: "m", state: "idle", contextUsed: 0 },
    },
  },
}

test("commands are refused with a clear message", () => {
  for (const type of ["startAgent", "sendMessage", "answerRequest", "interruptAgent", "loadConversation"])
    expect(readOnlyRefusal(map, { type, id: "agent:ses_1" })).toContain(`read-only mode: ${type}`)
})

test("removing a node tied to a session is refused by the core in any mode, not by this rule", () => {
  expect(readOnlyRefusal(map, { type: "removeNode", id: "agent:ses_1" })).toBeUndefined()
})

test("editing the title of a node tied to a session is refused; a common node's and a group's pass", () => {
  expect(readOnlyRefusal(map, { type: "editTitle", id: "agent:ses_1" })).toContain("the title of a node created for a session comes from the harness")
  expect(readOnlyRefusal(map, { type: "editTitle", id: "free" })).toBeUndefined()
  expect(readOnlyRefusal(map, { type: "editTitle", id: "proj" })).toBeUndefined()
})

test("in control mode only the title of a session node is refused; commands and removal pass", () => {
  expect(titleRefusal(map, { type: "editTitle", id: "agent:ses_1" })).toContain("the title of a node created for a session comes from the harness")
  expect(titleRefusal(map, { type: "editTitle", id: "free" })).toBeUndefined()
  for (const type of ["startAgent", "sendMessage", "answerRequest", "interruptAgent", "loadConversation", "removeNode"])
    expect(titleRefusal(map, { type, id: "agent:ses_1" })).toBeUndefined()
})

test("a common node that received the session through moveAgent has a free title in both modes", () => {
  const moved: MindMap = { ...map, nodes: { ...map.nodes, free: { ...map.nodes.free!, agent: { ...map.nodes["agent:ses_1"]!.agent!, ref: "ses_2" } } } }
  expect(readOnlyRefusal(moved, { type: "editTitle", id: "free" })).toBeUndefined()
  expect(titleRefusal(moved, { type: "editTitle", id: "free" })).toBeUndefined()
  expect(readOnlyRefusal(moved, { type: "moveAgent", id: "agent:ses_1" })).toBeUndefined()
})

test("common map actions pass, including moving a session node and removing a node without a session", () => {
  expect(readOnlyRefusal(map, { type: "moveNode", id: "agent:ses_1" })).toBeUndefined()
  expect(readOnlyRefusal(map, { type: "removeNode", id: "free" })).toBeUndefined()
  expect(readOnlyRefusal(map, { type: "removeNode", id: 5 })).toBeUndefined()
  expect(readOnlyRefusal(map, {})).toBeUndefined()
})

test("the server refuses through the protocol and neither changes the map nor calls the provider", async () => {
  const { createBorder } = await import("../../provider/src/border")
  const { createSimulatedProvider } = await import("../../provider/src/simulated")
  const { startServer } = await import("./server")
  const { createFileStore } = await import("./store")
  const { mkdtemp, rm } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = await mkdtemp(join(tmpdir(), "mv-ro-"))
  const border = createBorder(map, { simulated: createSimulatedProvider(() => Promise.resolve()) })
  const server = startServer({ border, store: createFileStore(join(dir, "m.json")), port: 0, refuse: readOnlyRefusal })
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`)
  const messages: any[] = []
  let refusedAll: () => void = () => {}
  const allRefused = new Promise<void>((resolve) => (refusedAll = resolve))
  socket.onmessage = (raw) => {
    messages.push(JSON.parse(String(raw.data)))
    if (messages.filter((m) => m.type === "refused").length === 7) refusedAll()
  }
  await new Promise<void>((resolve) => (socket.onopen = () => resolve()))
  const before = JSON.stringify(border.state())
  for (const action of [
    { type: "startAgent", id: "free", role: "lead", provider: "simulated", model: "m", group: "/simulated/new" },
    { type: "sendMessage", id: "agent:ses_1", text: "hi" },
    { type: "answerRequest", id: "agent:ses_1", requestId: "x", answer: "allow" },
    { type: "removeNode", id: "agent:ses_1" },
    { type: "editTitle", id: "agent:ses_1", title: "x" },
    { type: "interruptAgent", id: "agent:ses_1" },
    { type: "loadConversation", id: "agent:ses_1" },
  ])
    socket.send(JSON.stringify({ type: "action", id: action.type, action }))
  await allRefused
  expect(messages.filter((m) => m.type === "refused").map((m) => m.id)).toEqual(["startAgent", "sendMessage", "answerRequest", "removeNode", "editTitle", "interruptAgent", "loadConversation"])
  expect(JSON.stringify(border.state())).toBe(before)
  socket.close()
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

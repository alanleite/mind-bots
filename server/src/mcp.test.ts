import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBorder } from "../../provider/src/border"
import { readOnly, type Provider } from "../../provider/src/provider"
import { createSimulatedProvider, simulatedMcps } from "../../provider/src/simulated"
import type { ServerMessage } from "./protocol"
import { startServer, type RunningServer } from "./server"
import { createFileStore } from "./store"

const instant = () => Promise.resolve()
const node = "agent:existing-idle"
const emptyMap = () => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

let dir = ""
let running: RunningServer[] = []
let sockets: WebSocket[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-mcp-"))
})
afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.close())
  await Promise.all(running.map((server) => server.stop()))
  running = []
  await rm(dir, { recursive: true, force: true })
})

const boot = async (provider: Provider & Required<Pick<Provider, "observe">>, name: string) => {
  const border = createBorder(emptyMap(), { simulated: provider })
  const server = await startServer({ border, store: createFileStore(join(dir, `${name}.json`)), port: 0, provider: "simulated" })
  running.push(server)
  await provider.observe({ act: border.act, map: () => border.state().map }, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`)
  sockets.push(socket)
  const messages: ServerMessage[] = []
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
  await until(() => messages.length > 0)
  const ask = async (id: string, value: Record<string, unknown>) => {
    socket.send(JSON.stringify({ ...value, id }))
    await until(() => messages.some((message) => "id" in message && message.id === id))
    return messages.find((message) => "id" in message && message.id === id)!
  }
  return { ask, state: messages[0] as Extract<ServerMessage, { type: "state" }> }
}

test("the mcps query returns the MCP servers of the node's session, with name, kind, state and short error; a node without a session is refused", async () => {
  const { ask, state } = await boot(createSimulatedProvider(instant), "sim")
  expect(state.capabilities.simulated).toContain("mcp")
  expect(await ask("P-1", { type: "mcps", node })).toEqual({ type: "mcps", id: "P-1", node, provider: "simulated", servers: simulatedMcps })
  expect(new Set(simulatedMcps.map((server) => server.state))).toEqual(new Set(["connected", "pending", "failed", "needs_auth", "disabled"]))
  expect(await ask("P-2", { type: "mcps", node: "root" })).toEqual({ type: "refused", id: "P-2", error: 'node "root" has no session' })
  expect(await ask("P-3", { type: "mcps" })).toEqual({ type: "refused", id: "P-3", error: "mcps: provide the node (node)" })
})

test("a provider without mcps: the capability disappears from the state and the query returns mcp-unsupported; read-only does not have it either", async () => {
  const { mcps: _mcps, ...bare } = createSimulatedProvider(instant)
  const { ask, state } = await boot(bare, "without")
  expect(state.capabilities.simulated).not.toContain("mcp")
  expect(await ask("P-1", { type: "mcps", node })).toEqual({ type: "refused", id: "P-1", code: "mcp-unsupported", error: "provider simulated does not report MCP servers" })
  const reading = readOnly(createSimulatedProvider(instant))
  expect(reading.mcps).toBeUndefined()
})

test("a harness failure reading the MCP servers comes back as a readable refusal, without a code", async () => {
  const sim = createSimulatedProvider(instant)
  const { ask } = await boot({ ...sim, mcps: async () => Promise.reject(new Error("OpenCode responded 500")) }, "failure")
  expect(await ask("P-1", { type: "mcps", node })).toEqual({ type: "refused", id: "P-1", error: "OpenCode responded 500" })
})

test("the folder query checks the folder through the provider: it returns the folder and its group; a nonexistent one returns folder-unknown; without the capability, folder-unsupported and the state does not list it", async () => {
  const { ask, state } = await boot(createSimulatedProvider(instant), "folder")
  expect(state.capabilities.simulated).toContain("folder")
  expect(await ask("F-1", { type: "folder", folder: "/simulated/demo-project/docs" })).toEqual({
    type: "folder",
    id: "F-1",
    provider: "simulated",
    place: { folder: "/simulated/demo-project/docs", group: { key: "/simulated/demo-project", title: "demo-project" } },
  })
  expect(await ask("F-2", { type: "folder", provider: "simulated", folder: "/simulated/does-not-exist" })).toEqual({ type: "refused", id: "F-2", code: "folder-unknown", error: "folder /simulated/does-not-exist does not exist in the simulated provider" })
  expect(await ask("F-3", { type: "folder" })).toEqual({ type: "refused", id: "F-3", error: "folder: provide the folder (folder)" })
  const { locate: _, ...bare } = createSimulatedProvider(instant)
  const withoutFolder = await boot(bare, "without-folder")
  expect(withoutFolder.state.capabilities.simulated).not.toContain("folder")
  expect(await withoutFolder.ask("F-4", { type: "folder", folder: "/simulated/other" })).toMatchObject({ type: "refused", id: "F-4", code: "folder-unsupported" })
  expect(readOnly(createSimulatedProvider(instant)).locate).toBeUndefined()
})

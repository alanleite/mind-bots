import { expect, test } from "bun:test"
import type { CoreState, MindMap } from "../../core/index"
import { createBorder } from "./border"
import { createSimulatedProvider } from "./simulated"

const fast = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / 100))

const emptyMap = (): MindMap => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

const until = (border: { state: () => CoreState; subscribe: (listener: () => void) => () => void }, predicate: (state: CoreState) => boolean) =>
  new Promise<void>((resolve) => {
    if (predicate(border.state())) return resolve()
    const stop = border.subscribe(() => {
      if (!predicate(border.state())) return
      stop()
      resolve()
    })
  })

const fresh = async (prefix: string) => {
  const sim = createSimulatedProvider(fast, prefix)
  const border = createBorder(emptyMap(), { simulated: sim })
  await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  return { sim, border }
}

const start = (id: string, folder: string) => ({ type: "startAgent" as const, id, role: "lead" as const, provider: "simulated", model: "simulated/large", folder })

test("simulated locate: a group's folder, a group's subfolder, a never-seen folder becomes its own group; nonexistent and relative are refused", async () => {
  const { border } = await fresh("loc")
  expect(await border.locate("simulated", "/simulated/demo-project/docs/")).toEqual({ folder: "/simulated/demo-project/docs", group: { key: "/simulated/demo-project", title: "demo-project" } })
  expect(await border.locate("simulated", "/simulated/loose")).toEqual({ folder: "/simulated/loose", group: { key: "/simulated/loose", title: "loose" } })
  await expect(border.locate("simulated", "/simulated/does-not-exist")).rejects.toMatchObject({ code: "folder-unknown", message: "folder /simulated/does-not-exist does not exist in the simulated provider" })
  await expect(border.locate("simulated", "relative")).rejects.toMatchObject({ code: "folder-unknown" })
  const { locate: _, ...bare } = createSimulatedProvider(fast, "without")
  await expect(createBorder(emptyMap(), { simulated: bare }).locate("simulated", "/simulated/other")).rejects.toMatchObject({ code: "folder-unsupported" })
})

test("starting with a folder: the listed one, the never-seen one and the subfolder run in the chosen folder and in the group the provider gave; nonexistent is refused without creating a session", async () => {
  const { border } = await fresh("start")
  for (const id of ["list", "new", "sub", "missing"]) await border.act({ type: "createNode", id, parent: "root", title: `do ${id}` })
  expect(await border.act(start("missing", "/simulated/does-not-exist"))).toMatchObject({ ok: false, code: "folder-unknown", error: "folder /simulated/does-not-exist does not exist in the simulated provider" })
  expect(border.state().map.nodes.missing!.agent).toBeUndefined()
  expect(border.state().map.nodes).not.toHaveProperty("agent:start-1")
  expect(await border.act(start("list", "/simulated/other"))).toMatchObject({ ok: true })
  expect(await border.act(start("new", "/simulated/loose"))).toMatchObject({ ok: true })
  expect(await border.act(start("sub", "/simulated/demo-project/src"))).toMatchObject({ ok: true })
  await until(border, (state) => ["list", "new", "sub"].every((id) => state.map.nodes[id]!.agent?.harness?.folder !== undefined))
  const harness = (id: string) => border.state().map.nodes[id]!.agent!.harness
  expect(harness("list")).toMatchObject({ group: { key: "/simulated/other" }, folder: "/simulated/other" })
  expect(harness("new")).toMatchObject({ group: { key: "/simulated/loose", title: "loose" }, folder: "/simulated/loose" })
  expect(harness("sub")).toMatchObject({ group: { key: "/simulated/demo-project" }, folder: "/simulated/demo-project/src" })
  expect(border.state().map.nodes.sub!.parent).toBe("root")
})

test("a node created under the imported folder copies the folder and the session started on it runs there; a folder edited by hand counts, with no boundary; without a folder it asks for the choice", async () => {
  const { border } = await fresh("fro")
  await border.act({ type: "importGroup", provider: "simulated", key: "/simulated/demo-project" })
  await border.act({ type: "createNode", id: "inside", parent: "project:/simulated/demo-project", title: "do em demo" })
  await border.act({ type: "createNode", id: "other", parent: "project:/simulated/demo-project", title: "do em other" })
  await border.act({ type: "createNode", id: "loose", parent: "root", title: "do loose" })
  expect(border.state().map.nodes.inside!.folder).toBe("/simulated/demo-project")
  expect(await border.act({ type: "changeFolder", id: "other", folder: "/simulated/other" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "startAgent", id: "loose", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: false, code: "group-required" })
  expect(await border.act({ type: "startAgent", id: "inside", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: true })
  expect(await border.act({ type: "startAgent", id: "other", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: true })
  await until(border, (state) => ["inside", "other"].every((id) => state.map.nodes[id]!.agent?.harness?.folder !== undefined))
  expect(border.state().map.nodes.inside!.agent!.harness).toMatchObject({ group: { key: "/simulated/demo-project" }, folder: "/simulated/demo-project" })
  expect(border.state().map.nodes.other!.agent!.harness).toMatchObject({ group: { key: "/simulated/other" }, folder: "/simulated/other" })
  expect(border.state().map.nodes.other!.parent).toBe("project:/simulated/demo-project")
  await border.act({ type: "createNode", id: "missing", parent: "root", title: "do" })
  await border.act({ type: "changeFolder", id: "missing", folder: "/simulated/does-not-exist" })
  expect(await border.act({ type: "startAgent", id: "missing", role: "lead", provider: "simulated", model: "simulated/large" })).toMatchObject({ ok: false, code: "folder-unknown" })
})

test("changing the folder: the map only changes when the harness confirms; a nonexistent folder and a provider without regroup are refused", async () => {
  const sim = createSimulatedProvider(fast, "mud")
  let confirm: () => void = () => {}
  const held = { ...sim, regroup: (agent: string, group: string, folder?: string) => new Promise<void>((resolve) => (confirm = () => resolve(sim.regroup(agent, group, folder)))) }
  const border = createBorder(emptyMap(), { simulated: held })
  await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  await border.act({ type: "createNode", id: "n", parent: "root", title: "do" })
  await border.act(start("n", "/simulated/other"))
  await until(border, (state) => state.map.nodes.n!.agent?.harness?.folder === "/simulated/other")
  expect(await border.act({ type: "changeFolder", id: "n", folder: "/simulated/does-not-exist" })).toMatchObject({ ok: false, code: "folder-unknown" })
  const asking = border.act({ type: "changeFolder", id: "n", folder: "/simulated/demo-project/docs" })
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  expect(border.state().map.nodes.n!.agent!.harness).toMatchObject({ group: { key: "/simulated/other" }, folder: "/simulated/other" })
  confirm()
  expect(await asking).toMatchObject({ ok: true })
  expect(border.state().map.nodes.n!.agent!.harness).toMatchObject({ group: { key: "/simulated/demo-project" }, folder: "/simulated/demo-project/docs" })
  const { regroup: _, ...fixed } = createSimulatedProvider(fast, "fixed")
  const still = createBorder(emptyMap(), { simulated: fixed })
  await still.act({ type: "createNode", id: "m", parent: "root", title: "do" })
  await still.act(start("m", "/simulated/other"))
  await until(still, (state) => state.map.nodes.m!.agent !== undefined)
  expect(await still.act({ type: "changeFolder", id: "m", folder: "/simulated/new" })).toEqual({ ok: false, error: "provider simulated does not support changing a session's folder; start a new session in that folder" })
})

test("changing the folder of an imported session to another folder works and the node stays where it is", async () => {
  const { border } = await fresh("grp")
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  const node = "agent:existing-idle"
  await until(border, (state) => state.map.nodes[node]?.agent !== undefined)
  expect(border.state().map.nodes[node]!.agent!.harness).toMatchObject({ folder: "/simulated/demo-project" })
  expect(await border.act({ type: "changeFolder", id: node, folder: "/simulated/other" })).toMatchObject({ ok: true })
  expect(border.state().map.nodes[node]!.agent!.harness).toMatchObject({ group: { key: "/simulated/other" }, folder: "/simulated/other" })
  expect(border.state().map.nodes[node]!.parent).toBe("project:/simulated/demo-project")
})

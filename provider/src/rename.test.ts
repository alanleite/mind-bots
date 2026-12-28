import { expect, test } from "bun:test"
import type { CoreState, MindMap } from "../../core/index"
import { createBorder } from "./border"
import { createSimulatedProvider } from "./simulated"
import type { Provider } from "./provider"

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

const imported = async (provider: Provider & { observe: NonNullable<Provider["observe"]> }) => {
  const border = createBorder(emptyMap(), { simulated: provider })
  await provider.observe({ act: border.act, map: () => border.state().map }, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  await until(border, (state) => state.map.nodes["agent:existing-idle"]?.agent !== undefined)
  return border
}

test("renaming the node created for a session asks the harness; the title only changes when the harness confirms", async () => {
  const sim = createSimulatedProvider(fast, "ren")
  let confirm: () => void = () => {}
  const asked: string[] = []
  const held = { ...sim, rename: (agent: string, title: string) => new Promise<void>((resolve) => (asked.push(title), (confirm = () => resolve(sim.rename(agent, title))))) }
  const border = await imported(held)
  const node = "agent:existing-idle"
  const before = border.state().map.nodes[node]!.title
  const asking = border.act({ type: "editTitle", id: node, title: "Renamed from the map" })
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  expect(asked).toEqual(["Renamed from the map"])
  expect(border.state().map.nodes[node]!.title).toBe(before)
  expect(border.state().map.nodes[node]!.agent!.harness?.interaction?.human).toBe(true)
  confirm()
  expect(await asking).toEqual({ ok: true, events: expect.any(Array), errors: [] })
  expect(border.state().map.nodes[node]!.title).toBe("Renamed from the map")
  expect((await sim.catalog({ all: true, search: "Renamed from the map" })).sessions.map((session) => session.ref)).toEqual(["existing-idle"])
  await border.check()
  expect(border.state().map.nodes[node]!.title).toBe("Renamed from the map")
})

test("a refusal of the harness comes back as an error and the title stays", async () => {
  const sim = createSimulatedProvider(fast, "nay")
  const border = await imported({ ...sim, rename: async () => Promise.reject(new Error("title rejected by the harness")) })
  const node = "agent:existing-idle"
  const before = border.state().map.nodes[node]!.title
  const result = await border.act({ type: "editTitle", id: node, title: "x" })
  expect(result).toMatchObject({ ok: true, errors: ["renameAgent: Error: title rejected by the harness"] })
  expect(border.state().map.nodes[node]!.title).toBe(before)
  expect(border.conversation(node).at(-1)).toEqual({ from: "system", text: "failure in renameAgent: Error: title rejected by the harness" })
})

test("a provider without rename refuses with a clear message, before anything changes", async () => {
  const { rename: _, ...fixed } = createSimulatedProvider(fast, "fix")
  const border = await imported(fixed)
  const node = "agent:existing-idle"
  const before = border.state().map.nodes[node]!
  expect(await border.act({ type: "editTitle", id: node, title: "x" })).toEqual({ ok: false, error: "provider simulated does not support renaming sessions" })
  expect(border.state().map.nodes[node]).toEqual(before)
})

test("the title of a user's node that holds a session stays ours: editing it does not ask the harness", async () => {
  const sim = createSimulatedProvider(fast, "own")
  const asked: string[] = []
  const border = createBorder(emptyMap(), { simulated: { ...sim, rename: async (_agent: string, title: string) => void asked.push(title) } })
  await border.act({ type: "createNode", id: "n", parent: "root", title: "do it" })
  await border.act({ type: "startAgent", id: "n", role: "lead", provider: "simulated", model: "simulated/large", folder: "/simulated/other" })
  await until(border, (state) => state.map.nodes.n!.agent !== undefined)
  expect(await border.act({ type: "editTitle", id: "n", title: "mine" })).toMatchObject({ ok: true })
  expect(border.state().map.nodes.n!.title).toBe("mine")
  expect(asked).toEqual([])
})

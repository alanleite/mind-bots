import { expect, test } from "bun:test"
import { applyConversationEvents } from "../../core/index"
import type { AgentEvent, ConversationEvent, MindMap, ModelSelection } from "../../core/index"
import { createBorder } from "./border"
import type { Provider } from "./provider"
import type { HarnessMessage } from "./contract"
import { createSimulatedProvider } from "./simulated"

const instant = () => Promise.resolve()
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const map = (): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    n1: { id: "n1", parent: "root", order: 0, title: "summarize the report" },
  },
})

const startAction = { type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" } as const

const simulated = () => createBorder(map(), { simulated: createSimulatedProvider(instant) })

test("the agent is linked to the existing text node, with the action's role and the requested model", async () => {
  const border = simulated()
  const result = await border.act(startAction)
  await settle()
  expect(result).toEqual({ ok: true, events: [], errors: [] })
  const nodes = border.state().map.nodes
  expect(Object.keys(nodes).filter((id) => id.startsWith("agent:")).sort()).toEqual(["agent:sim-1.a", "agent:sim-1.b"])
  expect(nodes["agent:sim-1.a"]!.parent).toBe("n1")
  const agent = border.state().map.nodes.n1!.agent!
  expect(agent).toMatchObject({ ref: "sim-1", role: "lead", provider: "simulated", model: "simulated/large" })
  expect(border.conversation("n1")[0]).toEqual({ from: "user", text: "summarize the report" })
  expect(border.rejected()).toEqual([])
})

test("full conversation: question, answer, follow-up message and the agent's answer", async () => {
  const border = simulated()
  await border.act(startAction)
  await settle()
  const pending = border.state().map.nodes.n1!.agent!.pending!
  expect(pending).toEqual([{ id: "sim-1.q", kind: "question" }])
  expect(border.conversation("n1").at(-1)).toEqual({
    from: "agent",
    text: "Do you want the short or the long summary?",
    request: { id: "sim-1.q", kind: "question" },
  })
  const answered = await border.act({ type: "answerRequest", id: "n1", requestId: "sim-1.q", answer: "short" })
  expect(answered).toMatchObject({ ok: true, errors: [] })
  await settle()
  const agent = border.state().map.nodes.n1!.agent!
  expect(agent.state).toBe("idle")
  expect("pending" in agent).toBe(false)
  const sent = await border.act({ type: "sendMessage", id: "n1", text: "one more thing" })
  expect(sent).toMatchObject({ ok: true, errors: [] })
  await settle()
  expect(border.conversation("n1").map((m) => `${m.from}: ${m.text}`)).toEqual([
    "user: summarize the report",
    "agent: I will research and draft: summarize the report",
    "agent: Do you want the short or the long summary?",
    "user: short",
    "agent: short summary ready.",
    "user: one more thing",
    "agent: Noted: one more thing",
  ])
  expect(border.rejected()).toEqual([])
})

test("an action refused by the core comes back as an error and does not run a command", async () => {
  const border = simulated()
  expect(await border.act({ type: "sendMessage", id: "n1", text: "hi" })).toEqual({ ok: false, error: 'node "n1" has no agent' })
  expect(border.state().conversations).toEqual({})
})

test("an unknown provider comes back in errors and the map gets no agent", async () => {
  const border = simulated()
  const result = await border.act({ ...startAction, provider: "other" })
  expect(result).toEqual({ ok: true, events: [], errors: ["startAgent: Error: unknown provider: other"] })
  expect(border.state().map.nodes.n1!.agent).toBeUndefined()
})

test("a provider failure when running a command comes back in errors and the queue continues", async () => {
  const { provider } = emittingInStart()
  const border = createBorder(map(), { fake: { ...provider, send: async () => Promise.reject(new Error("dropped")) } })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  const failed = await border.act({ type: "sendMessage", id: "n1", text: "hi" })
  expect(failed).toEqual({ ok: true, events: [], errors: ["sendMessage: Error: dropped"] })
  expect(border.conversation("n1").slice(-2)).toEqual([
    { from: "user", text: "hi" },
    { from: "system", text: "failure in sendMessage: Error: dropped" },
  ])
  const next = await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "allow" })
  expect(next).toMatchObject({ ok: true, errors: [] })
})

const startRequest = { from: "agent" as const, text: "shell ls docs", request: { id: "p1", kind: "permission" as const } }

const emittingInStart = (): { provider: Provider; stopped: string[]; emit: (event: AgentEvent) => void } => {
  const listeners = new Set<(event: AgentEvent) => void>()
  const stopped: string[] = []
  const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event))
  const provider: Provider = {
    start: async (request, model) => {
      emit({ type: "agentStarted", agentRef: "x1", role: "orchestrator", title: request, provider: "fake", model: model ?? "fake/m" })
      emit({ type: "agentAsked", agentRef: "x1", requestId: "p1", kind: "permission", text: "shell ls docs" })
      await settle()
      return "x1"
    },
    send: async () => {},
    reply: async () => {},
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop: async (agent) => {
      stopped.push(agent)
    },
  }
  return { provider, stopped, emit }
}

test("events emitted during start (as in OpenCode) also link to the node", async () => {
  const { provider } = emittingInStart()
  const border = createBorder(map(), { fake: provider })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  const nodes = border.state().map.nodes
  expect(Object.keys(nodes).sort()).toEqual(["n1", "root"])
  expect(nodes.n1!.agent).toMatchObject({ ref: "x1", role: "lead", pending: [{ id: "p1", kind: "permission" }] })
  expect(border.conversation("n1")).toEqual([
    { from: "user", text: "summarize the report" },
    { from: "agent", text: "shell ls docs", request: { id: "p1", kind: "permission" } },
  ])
})

test("deleting the agent's node is refused and never commands the harness", async () => {
  const { provider, stopped } = emittingInStart()
  const border = createBorder(map(), { fake: provider })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  const removed = await border.act({ type: "removeNode", id: "n1" })
  expect(removed).toMatchObject({ ok: false, error: expect.stringContaining("to stop a session use interrupt") })
  expect(stopped).toEqual([])
  expect(border.state().map.nodes.n1!.agent!.ref).toBe("x1")
})

test("whoever subscribes receives the events from the map, and stops after cancelling", async () => {
  const border = simulated()
  const seen: string[] = []
  const off = border.subscribe((events) => events.forEach((event) => seen.push(event.type)))
  await border.act({ type: "editTitle", id: "n1", title: "new" })
  off()
  await border.act({ type: "editTitle", id: "n1", title: "other" })
  expect(seen).toEqual(["nodeChanged"])
})

test("a second startAgent on the same node does not link another agent and the extra session is stopped", async () => {
  const stopped: string[] = []
  let counter = 0
  const listeners = new Set<(event: AgentEvent) => void>()
  const provider: Provider = {
    start: async (request) => {
      counter += 1
      const ref = `y${counter}`
      listeners.forEach((l) => l({ type: "agentStarted", agentRef: ref, role: "orchestrator", title: request, provider: "fake", model: "m" }))
      await settle()
      return ref
    },
    send: async () => {},
    reply: async () => {},
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop: async (agent) => {
      stopped.push(agent)
    },
  }
  const border = createBorder(map(), { fake: provider })
  const action = { ...startAction, provider: "fake", model: "m" }
  await Promise.all([border.act(action), border.act(action)])
  const nodes = border.state().map.nodes
  expect(Object.keys(nodes).sort()).toEqual(["n1", "root"])
  expect(nodes.n1!.agent!.ref).toBe("y1")
  expect(stopped).toEqual(["y2"])
  expect(border.rejected()).toEqual([])
})

test("a start that fails after emitting agentStarted does not leave a loose node", async () => {
  const { provider } = emittingInStart()
  const border = createBorder(map(), { fake: { ...provider, start: async (request) => {
    await provider.start!(request)
    throw new Error("prompt failed")
  } } })
  const result = await border.act({ ...startAction, provider: "fake", model: "m" })
  expect(result).toMatchObject({ ok: true, errors: ["startAgent: Error: prompt failed"] })
  expect(Object.keys(border.state().map.nodes).sort()).toEqual(["n1", "root"])
})

test("whoever subscribes to the conversation receives the events and, from the initial state, ends up equal to the core", async () => {
  const border = simulated()
  const events: ConversationEvent[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  await border.act(startAction)
  await settle()
  await border.act({ type: "answerRequest", id: "n1", requestId: "sim-1.q", answer: "short" })
  await settle()
  await border.act({ type: "sendMessage", id: "n1", text: "one more thing" })
  await settle()
  expect(events.length).toBeGreaterThan(6)
  expect(applyConversationEvents({}, events)).toEqual(border.state().conversations)
})

test("an answer that fails in the provider goes back to pending, appears as an event and can be repeated", async () => {
  const { provider } = emittingInStart()
  let broken = true
  const border = createBorder(map(), {
    fake: { ...provider, reply: async () => (broken ? Promise.reject(new Error("dropped")) : undefined) },
  })
  const events: ConversationEvent[] = []
  const mapEvents: string[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  await border.act({ ...startAction, provider: "fake", model: "m" })
  border.subscribe((batch) => batch.forEach((event) => mapEvents.push(event.type)))
  const failed = await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "allow" })
  expect(failed).toMatchObject({ ok: true, errors: ["answerRequest: Error: dropped"] })
  expect(border.state().map.nodes.n1!.agent!.pending).toEqual([{ id: "p1", kind: "permission" }])
  expect(events.at(-1)).toEqual({ type: "messageAdded", id: "n1", message: { from: "system", text: "failure in answerRequest: Error: dropped" } })
  expect(mapEvents).toEqual(["nodeChanged", "nodeChanged"])
  broken = false
  const again = await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "allow" })
  expect(again).toMatchObject({ ok: true, errors: [] })
  expect(border.state().map.nodes.n1!.agent!.pending).toBeUndefined()
  expect(applyConversationEvents({}, events)).toEqual(border.state().conversations)
})

test("an action fired by a subscriber enters after the current batch and the conversation stays in the core's order", async () => {
  const border = simulated()
  const events: ConversationEvent[] = []
  border.subscribeConversation((batch) => events.push(...batch))
  let answered = false
  border.subscribe(() => {
    const agent = border.state().map.nodes.n1?.agent
    if (answered || !agent?.pending) return
    answered = true
    void border.act({ type: "answerRequest", id: "n1", requestId: agent.pending[0]!.id, answer: "short" })
  })
  await border.act(startAction)
  await settle()
  await settle()
  expect(answered).toBe(true)
  expect(applyConversationEvents({}, events)).toEqual(border.state().conversations)
  const texts = border.conversation("n1").map((m) => m.text)
  expect(texts.indexOf("Do you want the short or the long summary?")).toBeLessThan(texts.indexOf("short"))
})

test("reading the conversation does not erase a message sent while the read was queued", async () => {
  const { provider } = emittingInStart()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const loading: Provider = { ...provider, load: async () => {
    await gate
    return { messages: [{ from: "user", text: "old" }, { from: "agent", text: "answer old" }], more: false }
  } }
  const border = createBorder(map(), { fake: loading })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  const load = border.act({ type: "loadConversation", id: "n1" })
  const send = border.act({ type: "sendMessage", id: "n1", text: "new" })
  release()
  await Promise.all([load, send])
  expect(border.conversation("n1")).toEqual([
    { from: "user", text: "old" },
    { from: "agent", text: "answer old" },
    startRequest,
    { from: "user", text: "new" },
  ])
})

test("the startAgent link does not overwrite the node the import indicates", async () => {
  const { provider, emit } = emittingInStart()
  const border = createBorder(map(), { fake: { ...provider, start: async () => "x1" } })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  await border.act({ type: "createNode", id: "agent:x1", parent: "root", title: "x1" })
  emit({ type: "agentStarted", agentRef: "x1", nodeId: "agent:x1", role: "orchestrator", provider: "fake", model: "fake/m" })
  expect(border.state().map.nodes["agent:x1"]!.agent!.ref).toBe("x1")
  expect(border.state().map.nodes.n1!.agent).toBeUndefined()
  expect(border.rejected()).toEqual([])
})

test("two queued reads do not duplicate messages", async () => {
  const { provider } = emittingInStart()
  const history = [{ from: "user" as const, text: "A" }, { from: "agent" as const, text: "B" }]
  const loading: Provider = { ...provider, load: async () => (await settle(), { messages: history, more: false }) }
  const border = createBorder(map(), { fake: loading })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  await Promise.all([border.act({ type: "loadConversation", id: "n1" }), border.act({ type: "loadConversation", id: "n1" })])
  expect(border.conversation("n1")).toEqual([...history, startRequest])
})

test("a request that arrives live during a read and also comes in the history enters only once", async () => {
  const { provider, emit } = emittingInStart()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const request = { from: "agent" as const, text: "shell ls", request: { id: "p9", kind: "permission" as const } }
  const loading: Provider = { ...provider, load: async () => (await gate, { messages: [{ from: "user", text: "A" }, request], more: false }) }
  const border = createBorder(map(), { fake: loading })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  const load = border.act({ type: "loadConversation", id: "n1" })
  emit({ type: "agentAsked", agentRef: "x1", requestId: "p9", kind: "permission", text: "shell ls" })
  release()
  await load
  expect(border.conversation("n1")).toEqual([{ from: "user", text: "A" }, request, startRequest])
})

test("reloading the conversation keeps the answered request, the answer and a note in their places", async () => {
  const { provider, emit } = emittingInStart()
  const history: { messages: HarnessMessage[]; more: boolean } = { messages: [], more: false }
  const loading: Provider = { ...provider, reply: async () => undefined, load: async () => history }
  const border = createBorder(map(), { fake: loading })
  await border.act({ ...startAction, provider: "fake", model: "fake/m" })
  await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "allow" })
  emit({ type: "agentSaid", agentRef: "x1", text: "done" })
  emit({ type: "agentNote", agentRef: "x1", text: "The turn was interrupted." })
  history.messages = [{ from: "user", text: border.conversation("n1")[0]!.text, harnessId: "u1" }, { from: "agent", text: "done" }]
  await border.act({ type: "loadConversation", id: "n1" })
  expect(border.conversation("n1").map((message) => [message.from, message.text])).toEqual([
    ["user", border.conversation("n1")[0]!.text],
    ["agent", "shell ls docs"],
    ["user", "allow"],
    ["agent", "done"],
    ["system", "The turn was interrupted."],
  ])
})

test("a node deleted during startAgent: the new session is not stopped (deleting never commands the harness)", async () => {
  const { provider, stopped } = emittingInStart()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const slow: Provider = { ...provider, start: async (request, model) => { await gate; return provider.start!(request, model) } }
  const border = createBorder(map(), { fake: slow })
  const starting = border.act({ ...startAction, provider: "fake", model: "fake/m" })
  expect(await border.act({ type: "removeNode", id: "n1" })).toMatchObject({ ok: true })
  release()
  await starting
  expect(stopped).toEqual([])
})

test("a session discarded by startAgent can be imported later through an explicit link", async () => {
  const { provider, emit } = emittingInStart()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  const slow: Provider = { ...provider, start: async (request, model) => { await gate; return provider.start!(request, model) } }
  const border = createBorder(map(), { fake: slow })
  const starting = border.act({ ...startAction, provider: "fake", model: "fake/m" })
  await border.act({ type: "removeNode", id: "n1" })
  release()
  await starting
  await border.act({ type: "createNode", id: "agent:x1", parent: "root", title: "x1" })
  emit({ type: "agentStarted", agentRef: "x1", nodeId: "agent:x1", role: "orchestrator", provider: "fake", model: "fake/m" })
  expect(border.state().map.nodes["agent:x1"]!.agent!.ref).toBe("x1")
})

test("streaming text at the border: the partial follows the session that changes node, disappears when it leaves the map, and only the message with the same messageId (or one without an id with text) clears it", async () => {
  const listeners = new Set<(event: any) => void>()
  const emit = (event: any) => listeners.forEach((listener) => listener(event))
  const fake = { subscribe: (listener: (event: any) => void) => (listeners.add(listener), () => listeners.delete(listener)) } as unknown as Provider
  const start: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ref: "s1", provider: "fake", model: "m", state: "working", contextUsed: 0 } },
      n2: { id: "n2", parent: "root", order: 1, title: "other" },
    },
  }
  const border = createBorder(start, { fake })
  const changes: string[] = []
  border.subscribePartial(({ id, partial }) => changes.push(`${id} ${partial ? partial.text : "cleared"}`))
  border.subscribe((events) => events.some((event) => event.type === "nodeChanged" && event.id === "n2" && event.changes.agent) && changes.push("n2 linked"))
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m1", text: "Hello" })
  expect(await border.act({ type: "moveAgent", id: "n1", to: "n2" })).toMatchObject({ ok: true })
  expect(border.partials()).toEqual({ n2: { messageId: "m1", text: "Hello" } })
  emit({ type: "agentSaid", agentRef: "s1", text: "", files: [] })
  emit({ type: "agentSaid", agentRef: "s1", text: "other", messageId: "m0" })
  expect(border.partials()).toEqual({ n2: { messageId: "m1", text: "Hello" } })
  emit({ type: "agentSaid", agentRef: "s1", text: "Hello!", messageId: "m1" })
  expect(border.partials()).toEqual({})
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m2", text: "From new" })
  expect(await border.act({ type: "untrack", id: "n2" })).toMatchObject({ ok: true })
  expect(border.partials()).toEqual({})
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m2", text: "From new, still" })
  expect(border.partials()).toEqual({})
  expect(changes).toEqual(["n1 Hello", "n1 cleared", "n2 linked", "n2 Hello", "n2 cleared", "n2 From new", "n2 cleared"])
})

test("streaming text at the border: if the complete message arrives while the new link is announced, the partial does not come back after it", async () => {
  const listeners = new Set<(event: any) => void>()
  const emit = (event: any) => listeners.forEach((listener) => listener(event))
  const fake = { subscribe: (listener: (event: any) => void) => (listeners.add(listener), () => listeners.delete(listener)) } as unknown as Provider
  const border = createBorder(
    {
      rootId: "root",
      nodes: {
        root: { id: "root", parent: null, order: 0, title: "Map" },
        n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ref: "s1", provider: "fake", model: "m", state: "working", contextUsed: 0 } },
        n2: { id: "n2", parent: "root", order: 1, title: "other" },
      },
    },
    { fake },
  )
  const changes: string[] = []
  border.subscribePartial(({ id, partial }) => changes.push(`${id} ${partial ? partial.text : "cleared"}`))
  border.subscribe((events) => {
    if (events.some((event) => event.type === "nodeChanged" && event.id === "n2" && event.changes.agent)) emit({ type: "agentSaid", agentRef: "s1", text: "Hello!", messageId: "m1" })
  })
  emit({ type: "agentTextPartial", agentRef: "s1", messageId: "m1", text: "Hello" })
  expect(await border.act({ type: "moveAgent", id: "n1", to: "n2" })).toMatchObject({ ok: true })
  expect(border.partials()).toEqual({})
  expect(changes).toEqual(["n1 Hello", "n1 cleared", "n2 cleared"])
  const again = createBorder(
    {
      rootId: "root",
      nodes: {
        root: { id: "root", parent: null, order: 0, title: "Map" },
        n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ref: "s2", provider: "fake", model: "m", state: "working", contextUsed: 0 } },
        n2: { id: "n2", parent: "root", order: 1, title: "other" },
      },
    },
    { fake },
  )
  again.subscribePartial(({ id, partial }) => {
    if (id === "n1" && partial === null) emit({ type: "agentSaid", agentRef: "s2", text: "Fim", messageId: "m9" })
  })
  emit({ type: "agentTextPartial", agentRef: "s2", messageId: "m9", text: "Fi" })
  expect(await again.act({ type: "moveAgent", id: "n1", to: "n2" })).toMatchObject({ ok: true })
  expect(again.partials()).toEqual({})
})

test("simulated: two models with different levels; starting with a level, changing the choice and the next send switches the model in use", async () => {
  const border = simulated()
  expect(await border.models("simulated", {})).toEqual({
    models: [
      { ref: "simulated/large", title: "Simulated large", reasoning: ["low", "medium", "high"] },
      { ref: "simulated/small", title: "Simulated small", reasoning: ["none", "max"] },
    ],
  })
  expect(await border.act({ ...startAction, model: "simulated/medio" })).toMatchObject({ ok: false, code: "model-unknown" })
  expect(await border.act({ ...startAction, reasoning: "max" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
  expect(await border.act({ ...startAction, model: "simulated/small", reasoning: "max" })).toMatchObject({ ok: true, errors: [] })
  await settle()
  const agent = () => border.state().map.nodes.n1!.agent!
  expect(agent()).toMatchObject({ model: "simulated/small", reasoning: "max", selection: { model: "simulated/small", reasoning: "max" } })
  expect(await border.act({ type: "selectModel", id: "n1", model: "simulated/large", reasoning: "none" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
  expect(await border.act({ type: "selectModel", id: "n1", model: "simulated/large", reasoning: "high" })).toMatchObject({ ok: true, errors: [] })
  expect(agent()).toMatchObject({ model: "simulated/small", reasoning: "max", selection: { model: "simulated/large", reasoning: "high" } })
  await border.act({ type: "answerRequest", id: "n1", requestId: agent().pending![0]!.id, answer: "short" })
  await border.act({ type: "sendMessage", id: "n1", text: "one more thing" })
  expect(agent()).toMatchObject({ model: "simulated/large", reasoning: "high", selection: { model: "simulated/large", reasoning: "high" } })
  expect(border.rejected()).toEqual([])
})

test("a provider without the capability: no list, no switch and no level on start, with models-unsupported; a free model still works", async () => {
  const { models: _, ...sim } = createSimulatedProvider(instant)
  const border = createBorder(map(), { simulated: sim })
  await expect(border.models("simulated", {})).rejects.toMatchObject({ code: "models-unsupported", message: "provider simulated does not support choosing the model" })
  expect(await border.act({ ...startAction, reasoning: "high" })).toEqual({ ok: false, code: "models-unsupported", error: "provider simulated does not support choosing the reasoning level" })
  expect(await border.act({ ...startAction, model: "any/one" })).toMatchObject({ ok: true, errors: [] })
  await settle()
  expect(border.state().map.nodes.n1!.agent).toMatchObject({ model: "any/one" })
  expect(border.state().map.nodes.n1!.agent!.selection).toBeUndefined()
  expect(await border.act({ type: "selectModel", id: "n1", model: "simulated/large" })).toEqual({ ok: false, code: "models-unsupported", error: "provider simulated does not support choosing the model" })
})

const gatedModels = () => {
  const sim = createSimulatedProvider(instant)
  const sent: { agent: string; selection: unknown }[] = []
  const waiting: (() => void)[] = []
  const entered: (() => void)[] = []
  let gated = false
  const provider: Provider = {
    ...sim,
    models: async () => {
      if (gated) {
        entered.splice(0).forEach((wake) => wake())
        await new Promise<void>((resolve) => waiting.push(resolve))
      }
      return sim.models()
    },
    send: (agent, text, selection) => (sent.push({ agent, selection }), sim.send(agent, text, selection)),
  }
  return {
    provider,
    sent,
    gate: () => (gated = true),
    entering: () => new Promise<void>((resolve) => entered.push(resolve)),
    release: () => {
      gated = false
      waiting.splice(0).forEach((wake) => wake())
    },
  }
}

const answered = async (border: ReturnType<typeof createBorder>, id: string) =>
  border.act({ type: "answerRequest", id, requestId: border.state().map.nodes[id]!.agent!.pending![0]!.id, answer: "short" })

test("a send right after changing the choice goes out with the new choice, even with the list check still pending", async () => {
  const gated = gatedModels()
  const border = createBorder(map(), { simulated: gated.provider })
  await border.act(startAction)
  await settle()
  await answered(border, "n1")
  gated.gate()
  const entered = gated.entering()
  const choosing = border.act({ type: "selectModel", id: "n1", model: "simulated/small", reasoning: "max" })
  const sending = border.act({ type: "sendMessage", id: "n1", text: "now" })
  await entered
  expect(gated.sent).toEqual([])
  gated.release()
  expect(await choosing).toMatchObject({ ok: true })
  expect(await sending).toMatchObject({ ok: true, errors: [] })
  expect(gated.sent).toEqual([{ agent: "sim-1", selection: { model: "simulated/small", reasoning: "max" } }])
})

test("if the node's session changes while the choice and the send wait for the check, both are refused and nothing goes to the other session", async () => {
  const gated = gatedModels()
  const twoNodes = map()
  twoNodes.nodes.n2 = { id: "n2", parent: "root", order: 1, title: "other" }
  twoNodes.nodes.empty = { id: "empty", parent: "root", order: 2, title: "empty" }
  const border = createBorder(twoNodes, { simulated: gated.provider })
  await border.act(startAction)
  await border.act({ ...startAction, id: "n2" })
  await settle()
  await answered(border, "n1")
  await answered(border, "n2")
  gated.gate()
  const entered = gated.entering()
  const choosing = border.act({ type: "selectModel", id: "n1", model: "simulated/small", reasoning: "max" })
  const sending = border.act({ type: "sendMessage", id: "n1", text: "for the session of n1" })
  await entered
  await border.act({ type: "moveAgent", id: "n1", to: "empty" })
  await border.act({ type: "moveAgent", id: "n2", to: "n1" })
  gated.release()
  expect(await choosing).toMatchObject({ ok: false, error: expect.stringContaining("the node's session changed") })
  expect(await sending).toMatchObject({ ok: false, error: expect.stringContaining("the node's session changed") })
  expect(gated.sent).toEqual([])
  expect(border.state().map.nodes.n1!.agent).toMatchObject({ ref: "sim-2", selection: { model: "simulated/large" } })
})

test("a stored choice that the provider no longer offers is refused on send, with the code, and stays stored", async () => {
  const sim = createSimulatedProvider(instant)
  let offered = sim.models
  const provider: Provider = { ...sim, models: () => offered() }
  const border = createBorder(map(), { simulated: provider })
  await border.act({ ...startAction, model: "simulated/small", reasoning: "max" })
  await settle()
  await answered(border, "n1")
  offered = async () => [{ ref: "simulated/small", title: "Simulated small", reasoning: ["none"] }]
  expect(await border.act({ type: "sendMessage", id: "n1", text: "hi" })).toMatchObject({ ok: false, code: "reasoning-unknown", error: expect.stringContaining("the session's model choice is no longer valid") })
  expect(border.state().map.nodes.n1!.agent!.selection).toEqual({ model: "simulated/small", reasoning: "max" })
  expect(border.conversation("n1").some((message) => message.text === "hi")).toBe(false)
})

test("a scheduled run checks the stored choice like a send: a level the session runs at but the catalog omits goes through", async () => {
  const sent: (ModelSelection | undefined)[] = []
  const provider: Provider = {
    ...createSimulatedProvider(instant),
    models: async () => [{ ref: "simulated/large", title: "Simulated large", reasoning: ["low"] }],
    send: async (_agent, _text, selection) => void sent.push(selection),
  }
  const t0 = 1_700_000_000_000
  const base = map()
  base.nodes.n1 = { ...base.nodes.n1!, agent: { ref: "s1", provider: "simulated", model: "simulated/large", reasoning: "medium", selection: { model: "simulated/large" }, state: "idle", contextUsed: 0 }, schedule: { when: { kind: "at", at: t0 + 1000 }, task: { text: "check" }, next: t0 + 1000 } }
  let now = t0
  const border = createBorder(base, { simulated: provider }, {}, undefined, () => now)
  now = t0 + 2000
  await border.tick()
  await settle()
  expect(sent).toEqual([{ model: "simulated/large", reasoning: "medium" }])
})

test("permission mode at the border: refused without the capability or for an unknown mode; the choice reaches setMode, each send and each scheduled run", async () => {
  const sent: (string | undefined)[] = []
  const set: string[] = []
  const modes = [{ ref: "ask", title: "Ask" }, { ref: "edits", title: "Edits" }]
  const provider: Provider = {
    ...createSimulatedProvider(instant),
    modes,
    setMode: async (_agent, mode) => void set.push(mode),
    send: async (_agent, _text, _selection, mode) => void sent.push(mode),
  }
  const t0 = 1_700_000_000_000
  const base = map()
  base.nodes.n1 = { ...base.nodes.n1!, agent: { ref: "s1", provider: "simulated", model: "simulated/large", state: "idle", contextUsed: 0 }, schedule: { when: { kind: "at", at: t0 + 1000 }, task: { text: "check" }, next: t0 + 1000 } }
  let now = t0
  const border = createBorder(base, { simulated: provider }, {}, undefined, () => now)
  expect(await border.act({ type: "selectMode", id: "n1", mode: "nope" })).toEqual({ ok: false, code: "mode-unknown", error: 'permission mode "nope" does not exist in provider simulated; it offers ask, edits' })
  expect(await border.act({ type: "selectMode", id: "n1", mode: "edits" })).toMatchObject({ ok: true, errors: [] })
  expect(set).toEqual(["edits"])
  expect(border.state().map.nodes.n1!.agent!.modeChoice).toBe("edits")
  await border.act({ type: "sendMessage", id: "n1", text: "hi" })
  now = t0 + 2000
  await border.tick()
  await settle()
  expect(sent).toEqual(["edits", "edits"])
  expect(border.modes()).toEqual({ simulated: modes })
  const plain = createBorder(base, { simulated: createSimulatedProvider(instant) })
  expect(plain.modes()).toEqual({})
  expect(await plain.act({ type: "selectMode", id: "n1", mode: "edits" })).toMatchObject({ ok: false, code: "modes-unsupported" })
})

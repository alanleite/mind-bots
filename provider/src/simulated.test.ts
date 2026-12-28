import { expect, test } from "bun:test"
import type { AgentEvent, ProviderEvent } from "./contract"
import { createSimulatedProvider, questionId } from "./simulated"

const instant = () => Promise.resolve()
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const run = async () => {
  const provider = createSimulatedProvider(instant, "sim", () => 0)
  const events: ProviderEvent[] = []
  provider.subscribe((event) => events.push(event))
  const root = await provider.start("request")
  await settle()
  return { provider, events, root }
}

const finished = async () => {
  const result = await run()
  await result.provider.reply(result.root, questionId(result.root), "question", "short")
  await settle()
  return result
}

test("the simulated agent creates subagents with a parent, changes state and ends idle", async () => {
  const { events, root } = await finished()
  expect(events[0]).toMatchObject({ type: "agentStarted", agentRef: root, provider: "simulated" })
  const children = events.filter((event) => event.type === "agentStarted" && event.parentAgentRef === root)
  expect(children).toHaveLength(2)
  const states = events.filter((event) => event.type === "agentStateChanged" && event.agentRef === root)
  expect(states.map((event) => (event as { state: string }).state)).toEqual(["working", "waiting_user", "working", "idle"])
  expect(events.filter((event) => event.type === "agentFinished").map((event) => event.agentRef)).toEqual(
    children.map((event) => event.agentRef),
  )
  expect(events.some((event) => event.type === "agentActivity")).toBe(true)
  const used = events.filter((event) => event.type === "agentContextChanged").map((event) => (event as { contextUsed: number }).contextUsed)
  expect(used.every((value) => value >= 0 && value <= 1)).toBe(true)
  expect(events.at(-1)).toEqual({ type: "agentStateChanged", agentRef: root, state: "idle" })
})

test("two runs produce exactly the same events", async () => {
  expect((await finished()).events).toEqual((await finished()).events)
})

test("the agent asks, stays in waiting_user and only continues after the answer", async () => {
  const { provider, events, root } = await run()
  expect(events.at(-1)).toMatchObject({ type: "agentAsked", agentRef: root, requestId: questionId(root), kind: "question" })
  expect(events.filter((event) => event.type === "agentStateChanged").at(-1)).toEqual({ type: "agentStateChanged", agentRef: root, state: "waiting_user" })
  const before = events.length
  await provider.reply(root, questionId(root), "question", "long")
  await settle()
  expect(events.slice(before).some((event) => event.type === "agentSaid" && event.text === "long summary ready.")).toBe(true)
  expect(events.at(-1)).toEqual({ type: "agentStateChanged", agentRef: root, state: "idle" })
})

test("a reply with an unknown or repeated request is refused", async () => {
  const { provider, root } = await run()
  await expect(provider.reply(root, "none", "question", "x")).rejects.toThrow("unknown request")
  await provider.reply(root, questionId(root), "question", "short")
  await expect(provider.reply(root, questionId(root), "question", "short")).rejects.toThrow("unknown request")
})

test("the model requested in start appears in agentStarted", async () => {
  const provider = createSimulatedProvider(instant)
  const events: ProviderEvent[] = []
  provider.subscribe((event) => events.push(event))
  await provider.start("x", "simulated/medio")
  await settle()
  expect(events[0]).toMatchObject({ type: "agentStarted", model: "simulated/medio" })
})

test("send makes a new turn on the same agent and the agent answers", async () => {
  const { provider, events, root } = await finished()
  const before = events.length
  await provider.send(root, "one more thing")
  await settle()
  expect(events.slice(before)[0]).toEqual({ type: "agentStateChanged", agentRef: root, state: "working" })
  expect(events.some((event) => event.type === "agentSaid" && event.text === "Noted: one more thing")).toBe(true)
  expect(events.at(-1)).toEqual({ type: "agentStateChanged", agentRef: root, state: "idle" })
})

test("stop ends the agent and its still-open subagents and interrupts the script", async () => {
  let release: () => void = () => {}
  let calls = 0
  const gate = () => {
    calls += 1
    return calls <= 5 ? Promise.resolve() : new Promise<void>((resolve) => (release = resolve))
  }
  const provider = createSimulatedProvider(gate)
  const events: ProviderEvent[] = []
  provider.subscribe((event) => events.push(event))
  const root = await provider.start("request")
  await settle()
  await provider.stop(root)
  const count = events.length
  release()
  await settle()
  const finished = events.filter((event) => event.type === "agentFinished").map((event) => event.agentRef)
  expect(finished.sort()).toEqual([root, `${root}.a`, `${root}.b`].sort())
  expect(events.length).toBe(count)
})

test("unsubscribe stops delivering events", async () => {
  const provider = createSimulatedProvider(instant)
  const events: ProviderEvent[] = []
  const off = provider.subscribe((event) => events.push(event))
  off()
  await provider.start("x")
  await settle()
  expect(events).toEqual([])
})

test("the activity list advances until everything is done", async () => {
  const { events, root } = await finished()
  const lists = events.filter((event) => event.type === "agentTasksChanged")
  const titles = ["read the request", "research", "draft", "review"]
  const expected = [
    ["in_progress", "pending", "pending", "pending"],
    ["done", "in_progress", "pending", "pending"],
    ["done", "done", "in_progress", "pending"],
    ["done", "done", "done", "in_progress"],
    ["done", "done", "done", "done"],
  ].map((statuses) => ({
    type: "agentTasksChanged",
    agentRef: root,
    tasks: titles.map((title, index) => ({ title, status: statuses[index] })),
  }))
  expect(lists as AgentEvent[]).toEqual(expected as AgentEvent[])
})

const toolsOf = (events: ProviderEvent[]) => events.flatMap((event) => (event.type === "agentTool" ? [event.tool] : []))

test("a run message emits the command call running and then done with description, output and exit 0, and the history keeps it once", async () => {
  const { provider, events, root } = await run()
  const before = events.length
  await provider.send(root, "run the health test")
  await settle()
  const calls = toolsOf(events.slice(before))
  expect(calls.map((call) => call.state)).toEqual(["running", "done"])
  expect(calls[0]!.id).toBe(calls[1]!.id)
  expect(calls[1]).toMatchObject({ kind: "command", summary: "curl -s http://localhost:4571/health", description: "Check the service health", output: '{"status":"ok"}', exit: 0 })
  const history = (await provider.load(root, 50))!.messages.filter((message) => message.from === "tool")
  expect(history).toHaveLength(1)
  expect(history[0]!.tool).toEqual(calls[1]!)
})

test("a write message emits the file call with its path", async () => {
  const { provider, events, root } = await run()
  const before = events.length
  await provider.send(root, "write notes/summary.md")
  await settle()
  expect(toolsOf(events.slice(before)).map((call) => [call.kind, call.name, call.summary, call.state])).toEqual([
    ["file", "write", "notes/summary.md", "running"],
    ["file", "write", "notes/summary.md", "done"],
  ])
})

test("'tools ' and 'ferramentas ' run the variety turn: every kind of call, one failing with exit 1, then the answer", async () => {
  for (const prefix of ["tools ", "ferramentas "]) {
    const { provider, events, root } = await run()
    const before = events.length
    await provider.send(root, `${prefix}show everything`)
    await settle()
    const calls = toolsOf(events.slice(before))
    const final = new Map(calls.map((call) => [call.id, call]))
    expect(calls).toHaveLength(14)
    expect([...final.values()].map((call) => [call.kind, call.name, call.state])).toEqual([
      ["command", "bash", "done"],
      ["command", "bash", "failed"],
      ["file", "read", "done"],
      ["file", "grep", "done"],
      ["web", "webfetch", "done"],
      ["delegating", "task", "done"],
      ["other", "mcp__browser__take_screenshot", "done"],
    ])
    const [shell, failing, read, grep, web, task, mcp] = [...final.values()]
    expect(shell).toMatchObject({ summary: "cd front bun test bun run build", detail: "cd front\nbun test\nbun run build", description: "Run the front tests and build", exit: 0 })
    expect(shell!.output).toContain("42 pass")
    expect(failing).toMatchObject({ exit: 1, output: "cat: config/missing.json: No such file or directory" })
    expect(read!.summary).toBe("/simulated/demo-project/src/main.ts")
    expect(grep!.summary).toBe("TODO · /simulated/demo-project/src")
    expect(web!.summary).toBe("https://bun.sh/docs/test/writing")
    expect(task!.summary).toBe("Check the changelog for breaking changes")
    expect(mcp!.summary).toBe("browser · take_screenshot")
    expect(events.at(-1)).toEqual({ type: "agentStateChanged", agentRef: root, state: "idle" })
    const history = (await provider.load(root, 50))!.messages
    expect(history.filter((message) => message.from === "tool").map((message) => message.tool)).toEqual([...final.values()])
    expect(history.at(-1)!.from).toBe("agent")
  }
})

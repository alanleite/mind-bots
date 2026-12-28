import { expect, test } from "bun:test"
import { applyConversationEvents, conversationOf, initialState, stepAction, stepAgentEvent, toolLimits, validateState } from "./index"
import type { AgentEvent, CoreState, Stepped, ToolCall } from "./index"

const ok = (result: Stepped): Extract<Stepped, { ok: true }> => {
  if (!result.ok) throw new Error(result.error)
  return result
}

const running = (): CoreState => {
  const state = initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" }, n1: { id: "n1", parent: "root", order: 0, title: "Run the tests" } } })
  const started = ok(stepAction(state, { type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large" })).state
  return ok(stepAgentEvent(started, { type: "agentStarted", agentRef: "a1", nodeId: "n1", role: "lead", provider: "simulated", model: "simulated/large" })).state
}

const call = (changes: Partial<ToolCall> = {}): ToolCall => ({ id: "t1", kind: "command", name: "bash", summary: "bun test", state: "running", ...changes })
const tool = (state: CoreState, changes: Partial<ToolCall>) => ok(stepAgentEvent(state, { type: "agentTool", agentRef: "a1", tool: call(changes) }))

test("a tool call enters the conversation once and is updated in place by its id", () => {
  const first = tool(running(), {})
  expect(first.events).toEqual([])
  expect(first.conversationEvents).toEqual([{ type: "toolChanged", id: "n1", tool: call() }])
  const done = tool(first.state, { state: "done", exit: 0, output: "3 pass" })
  const tools = conversationOf(done.state, "n1").filter((message) => message.from === "tool")
  expect(tools).toEqual([{ from: "tool", text: "bun test", tool: call({ state: "done", exit: 0, output: "3 pass" }) }])
  expect(applyConversationEvents({}, [...first.conversationEvents, ...done.conversationEvents])).toEqual({ n1: tools })
})

test("a second call with another id is a new entry after the first", () => {
  const state = tool(tool(running(), {}).state, { id: "t2", summary: "git status" }).state
  expect(conversationOf(state, "n1").filter((message) => message.tool).map((message) => message.tool!.id)).toEqual(["t1", "t2"])
})

test("long output is capped with more, and long texts are shortened", () => {
  const long = tool(running(), { output: "x".repeat(toolLimits.output + 10), detail: "y".repeat(toolLimits.detail + 10), summary: "z".repeat(500) })
  const stored = conversationOf(long.state, "n1").find((message) => message.tool)!.tool!
  expect(stored.output!.length).toBe(toolLimits.output)
  expect(stored.more).toBe(true)
  expect(stored.detail!.length).toBe(toolLimits.detail)
  expect(stored.summary.length).toBe(toolLimits.summary)
})

test("tool messages in a loaded history are capped the same way and validated in the state", () => {
  const history: AgentEvent = { type: "agentHistory", agentRef: "a1", more: false, messages: [{ from: "tool", text: "ls", tool: call({ id: "h1", summary: "ls", state: "done", output: "a".repeat(toolLimits.output + 1) }) }] }
  const state = ok(stepAgentEvent(running(), history)).state
  expect(conversationOf(state, "n1")[0]!.tool!.more).toBe(true)
  expect(validateState(state).ok).toBe(true)
  expect(validateState({ ...state, conversations: { n1: [{ from: "tool", text: "x" }] } }).ok).toBe(false)
})

test("malformed tool calls and unknown agents are refused", () => {
  const bad = (changes: Record<string, unknown>) => stepAgentEvent(running(), { type: "agentTool", agentRef: "a1", tool: { ...call(), ...changes } as ToolCall })
  expect(bad({ id: "" }).ok).toBe(false)
  expect(bad({ kind: "magic" }).ok).toBe(false)
  expect(bad({ state: "maybe" }).ok).toBe(false)
  expect(bad({ exit: 1.5 }).ok).toBe(false)
  expect(stepAgentEvent(running(), { type: "agentTool", agentRef: "nobody", tool: call() }).ok).toBe(false)
})

test("a replayed start never turns a finished call back to running", () => {
  const done = tool(tool(running(), {}).state, { state: "failed", exit: 2 }).state
  const replayed = tool(done, { state: "running" }).state
  expect(conversationOf(replayed, "n1").find((message) => message.tool)!.tool!.state).toBe("failed")
})

test("only the last calls keep their output, older ones keep the call and say more", () => {
  let state = running()
  for (let k = 0; k < toolLimits.outputs + 3; k += 1) state = tool(state, { id: `t${k}`, state: "done", output: `out ${k}` }).state
  const tools = conversationOf(state, "n1").filter((message) => message.tool).map((message) => message.tool!)
  expect(tools.filter((each) => each.output !== undefined)).toHaveLength(toolLimits.outputs)
  expect(tools[0]).toMatchObject({ id: "t0", more: true })
  expect(tools[0]!.output).toBeUndefined()
})

test("a loaded tool message gets the capped summary as its text", () => {
  const history: AgentEvent = { type: "agentHistory", agentRef: "a1", more: false, messages: [{ from: "tool", text: "x".repeat(900), tool: call({ summary: "x".repeat(900), state: "done" }) }] }
  const message = conversationOf(ok(stepAgentEvent(running(), history)).state, "n1")[0]!
  expect(message.text).toBe(message.tool!.summary)
  expect(message.text.length).toBe(toolLimits.summary)
})

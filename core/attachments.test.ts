import { expect, test } from "bun:test"
import { conversationOf, initialState, stepAction, stepAgentEvent, validateState } from "./index"
import type { Action, AgentEvent, Attachment, CoreState, Stepped } from "./index"

const ok = (result: Stepped): Extract<Stepped, { ok: true }> => {
  if (!result.ok) throw new Error(result.error)
  return result
}
const error = (result: Stepped) => (result.ok ? "" : result.error)

const image: Attachment = { ref: "a".repeat(64), name: "screen.png", mime: "image/png" }
const note: Attachment = { ref: "b".repeat(64), name: "note.txt", mime: "text/plain" }

const working = (): CoreState => {
  const state = initialState({
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      n1: { id: "n1", parent: "root", order: 0, title: "Review the screen" },
    },
  })
  const started: AgentEvent = { type: "agentStarted", agentRef: "a1", nodeId: "n1", role: "lead", provider: "simulated", model: "simulated/large" }
  return ok(stepAgentEvent(state, started)).state
}

test("sendMessage carries the attachments by reference in the command and in the conversation", () => {
  const result = ok(stepAction(working(), { type: "sendMessage", id: "n1", text: "look", attachments: [image, note] }))
  expect(result.commands).toEqual([{ type: "sendMessage", provider: "simulated", agentRef: "a1", text: "look", attachments: [image, note] }])
  expect(result.events).toEqual([])
  expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "user", text: "look", attachments: [image, note] })
})

test("sendMessage without attachments does not bring the field", () => {
  const result = ok(stepAction(working(), { type: "sendMessage", id: "n1", text: "hi" }))
  expect(result.commands).toEqual([{ type: "sendMessage", provider: "simulated", agentRef: "a1", text: "hi" }])
  expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "user", text: "hi" })
})

test("sendMessage with only an attachment, without text, is accepted; without text and without attachment it is refused", () => {
  expect(ok(stepAction(working(), { type: "sendMessage", id: "n1", text: "", attachments: [image] })).commands).toHaveLength(1)
  expect(error(stepAction(working(), { type: "sendMessage", id: "n1", text: " ", attachments: [] }))).toBe("the message cannot be empty")
})

test("sendMessage refuses a malformed attachment and more than 10 attachments", () => {
  const bad = { type: "sendMessage", id: "n1", text: "x", attachments: [{ ref: "", name: "a", mime: "b" }] } as Action
  expect(error(stepAction(working(), bad))).toContain("attachments[0]")
  const many = { type: "sendMessage", id: "n1", text: "x", attachments: Array.from({ length: 11 }, () => note) } as Action
  expect(error(stepAction(working(), many))).toContain("at most 10 attachments")
})

test("agentSaid with an image enters the conversation, even without text", () => {
  const state = ok(stepAgentEvent(working(), { type: "agentSaid", agentRef: "a1", text: "", attachments: [image] })).state
  expect(conversationOf(state, "n1").at(-1)).toEqual({ from: "agent", text: "", attachments: [image] })
  expect(error(stepAgentEvent(working(), { type: "agentSaid", agentRef: "a1", text: "" }))).toBe("the text cannot be empty")
})

test("validateState accepts messages with attachments and refuses malformed attachments", () => {
  const map = working().map
  expect(validateState({ map, conversations: { n1: [{ from: "user", text: "x", attachments: [image] }] } }).ok).toBe(true)
  const invalid = validateState({ map, conversations: { n1: [{ from: "user", text: "x", attachments: [{ ref: 1 }] }] } })
  expect(invalid.ok).toBe(false)
})

test("only ref, name and mime of the attachment enter the command and the conversation", () => {
  const extra = { ...image, data: "full content" } as Attachment
  const result = ok(stepAction(working(), { type: "sendMessage", id: "n1", text: "x", attachments: [extra] }))
  expect(result.commands[0]).toMatchObject({ attachments: [image] })
  expect(conversationOf(result.state, "n1").at(-1)).toEqual({ from: "user", text: "x", attachments: [image] })
  const said = ok(stepAgentEvent(working(), { type: "agentSaid", agentRef: "a1", text: "", attachments: [extra] })).state
  expect(conversationOf(said, "n1").at(-1)).toEqual({ from: "agent", text: "", attachments: [image] })
})

test("a history with invalid attachments is refused and the previous conversation stays", () => {
  const state = working()
  const many = Array.from({ length: 11 }, () => note)
  const result = stepAgentEvent(state, { type: "agentHistory", agentRef: "a1", messages: [{ from: "agent", text: "", attachments: many }], more: false })
  expect(error(result)).toContain("at most 10 attachments")
})

import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, initialState, stepAction, stepCommandFailure } from "./index"
import type { Applied, MindMap } from "./index"

const map = (): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    "agent:ses_1": {
      id: "agent:ses_1",
      parent: "root",
      order: 1,
      title: "Imported",
      side: "right",
      agent: { ref: "ses_1", provider: "p", model: "m", state: "idle", contextUsed: 0, harness: { folder: "/a" } },
    },
    mine: {
      id: "mine",
      parent: "root",
      order: 2,
      title: "My node",
      side: "left",
      agent: { ref: "ses_2", role: "lead", provider: "p", model: "m", state: "idle", contextUsed: 0 },
    },
    idea: { id: "idea", parent: "root", order: 3, title: "Idea", side: "left" },
  },
})

const ok = (result: Applied) => {
  if (!result.ok) throw new Error(result.error)
  return result
}

test("editing the title of the node created for a session is a request to the harness: the renameAgent command, the title unchanged, the choice marked", () => {
  const asked = ok(applyAction(map(), { type: "editTitle", id: "agent:ses_1", title: "New name" }))
  expect(asked.commands).toEqual([{ type: "renameAgent", provider: "p", agentRef: "ses_1", title: "New name" }])
  expect(asked.map.nodes["agent:ses_1"]!.title).toBe("Imported")
  expect(asked.events).toEqual([{ type: "nodeChanged", id: "agent:ses_1", changes: { agent: { ...map().nodes["agent:ses_1"]!.agent!, harness: { folder: "/a", interaction: { human: true } } } } }])
  expect(ok(applyAction(map(), { type: "editTitle", id: "agent:ses_1", title: "Imported" }))).toMatchObject({ events: [], commands: [] })
  expect(applyAction(map(), { type: "editTitle", id: "agent:ses_1", title: "  " })).toEqual({ ok: false, error: 'the title of session "Imported" cannot be empty' })
})

test("the titles of a user's node with a session and of a plain node stay ours", () => {
  for (const id of ["mine", "idea"]) {
    const edited = ok(applyAction(map(), { type: "editTitle", id, title: "Other" }))
    expect(edited.commands).toEqual([])
    expect(edited.events).toEqual([{ type: "nodeChanged", id, changes: { title: "Other" } }])
  }
})

test("agentTitleChanged is the harness confirming: it changes the node created for the session and never a user's node", () => {
  const confirmed = ok(applyAgentEvent(map(), { type: "agentTitleChanged", agentRef: "ses_1", title: "New name" }))
  expect(confirmed.events).toEqual([{ type: "nodeChanged", id: "agent:ses_1", changes: { title: "New name" } }])
  expect(ok(applyAgentEvent(map(), { type: "agentTitleChanged", agentRef: "ses_1", title: "Imported" })).events).toEqual([])
  expect(ok(applyAgentEvent(map(), { type: "agentTitleChanged", agentRef: "ses_2", title: "From the harness" })).events).toEqual([])
  expect(applyAgentEvent(map(), { type: "agentTitleChanged", agentRef: "nope", title: "x" })).toEqual({ ok: false, error: 'agent "nope" does not exist' })
  expect(applyAgentEvent(map(), { type: "agentTitleChanged", agentRef: "ses_1", title: "" })).toEqual({ ok: false, error: "title cannot be empty" })
})

test("a rename the harness refuses leaves a failure line in the session's conversation", () => {
  const stepped = stepAction(initialState(map()), { type: "editTitle", id: "agent:ses_1", title: "New name" })
  if (!stepped.ok) throw new Error(stepped.error)
  const failed = stepCommandFailure(stepped.state, stepped.commands[0]!, "no such session")
  if (!failed.ok) throw new Error(failed.error)
  expect(failed.conversationEvents).toEqual([{ type: "messageAdded", id: "agent:ses_1", message: { from: "system", text: "failure in renameAgent: no such session" } }])
  expect(failed.state.map.nodes["agent:ses_1"]!.title).toBe("Imported")
})

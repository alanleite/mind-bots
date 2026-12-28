import { expect, test } from "bun:test"
import { createObserver } from "./observer"

const part = (name: string, id: string, state: Record<string, unknown>) => ({
  type: "tool",
  id,
  name,
  executed: false,
  native: { sessionID: "ses_a", messageID: "msg_1" },
  time: { created: 1, ran: 2, completed: 3 },
  state,
})

const stored = [
  { id: "m1", type: "user", text: "run the tests and fix them", time: { created: 1 } },
  {
    id: "m2",
    type: "assistant",
    time: { created: 2 },
    content: [
      { type: "reasoning", text: "thinking" },
      part("shell", "toolu_1", {
        status: "completed",
        input: { command: "cd /home/user/projects/app &&\n  bun test", description: "Run the tests" },
        content: [{ type: "text", text: "1 fail\n" }],
        metadata: { status: "completed", truncated: false, exit: 1 },
      }),
      part("grep", "toolu_2", {
        status: "error",
        input: { pattern: "Message", path: "/home/user/projects/app/core/src" },
        error: { type: "tool.execution", message: "Search path does not exist: /home/user/projects/app/core/src" },
      }),
      part("subagent", "toolu_3", {
        status: "completed",
        input: { agent: "general", description: "Translate the modal", prompt: "long prompt" },
        content: [{ type: "text", text: "The subagent is working in the background" }],
        metadata: { sessionID: "ses_child", truncated: false },
      }),
      part("read", "toolu_4", { status: "running", input: { path: "/home/user/projects/app/src/a.ts" } }),
      { type: "text", text: "done" },
    ],
  },
  {
    id: "m3",
    type: "assistant",
    time: { created: 3 },
    content: [
      part("webfetch", "toolu_5", { status: "completed", input: { url: "https://example.com/docs" }, content: [{ type: "text", text: "page" }], metadata: { contentType: "text/html", truncated: false } }),
      part("shell", "toolu_6", { status: "completed", input: { command: "API_TOKEN=abc123 ls" }, content: [{ type: "text", text: "password: hunter2" }], metadata: { exit: 0 } }),
    ],
  },
]

const load = async (messages: unknown[], limit = 50) => {
  const answers: Record<string, unknown> = {
    "/api/session/ses_a/message": { data: [...messages].reverse(), cursor: { next: null } },
    "/api/session/ses_a/permission": { data: [] },
    "/api/session/ses_a/form": { data: [] },
  }
  const observer = createObserver({
    baseUrl: "http://opencode.invalid",
    contextWindow: 1000,
    fetch: (async (url: string) => {
      const found = answers[new URL(url).pathname]
      return found ? Response.json(found) : new Response("nope", { status: 404 })
    }) as unknown as typeof fetch,
  })
  return (await observer.load!("ses_a", limit))!.messages
}

test("history keeps tool calls in order between the user and agent messages, with final state, output and exit code", async () => {
  const messages = await load(stored)
  expect(messages.map((message) => [message.from, message.text])).toEqual([
    ["user", "run the tests and fix them"],
    ["tool", "cd /home/user/projects/app && bun test"],
    ["tool", "Message · /home/user/projects/app/core/src"],
    ["tool", "Translate the modal"],
    ["tool", "/home/user/projects/app/src/a.ts"],
    ["agent", "done"],
    ["tool", "https://example.com/docs"],
    ["tool", "API_TOKEN=*** ls"],
  ])
  const tools = messages.flatMap((message) => (message.tool ? [message.tool] : []))
  expect(tools[0]).toEqual({
    id: "toolu_1",
    kind: "command",
    name: "shell",
    summary: "cd /home/user/projects/app && bun test",
    description: "Run the tests",
    detail: "cd /home/user/projects/app &&\n  bun test",
    output: "1 fail\n",
    exit: 1,
    state: "failed",
  })
  expect(tools[1]).toEqual({
    id: "toolu_2",
    kind: "file",
    name: "grep",
    summary: "Message · /home/user/projects/app/core/src",
    output: "Search path does not exist: /home/user/projects/app/core/src",
    state: "failed",
  })
  expect(tools[2]).toMatchObject({ kind: "delegating", name: "subagent", summary: "Translate the modal", output: "The subagent is working in the background", state: "done" })
  expect(tools[3]).toEqual({ id: "toolu_4", kind: "file", name: "read", summary: "/home/user/projects/app/src/a.ts", state: "running" })
  expect(tools[4]).toEqual({ id: "toolu_5", kind: "web", name: "webfetch", summary: "https://example.com/docs", output: "page", state: "done" })
  expect(tools[5]).toMatchObject({ summary: "API_TOKEN=*** ls", output: "password: ***", exit: 0, state: "done" })
})

test("the history limit counts tool entries as messages and keeps the newest", async () => {
  const messages = await load(stored, 3)
  expect(messages.map((message) => message.from)).toEqual(["agent", "tool", "tool"])
})

import { expect, test } from "bun:test"
import { join } from "node:path"
import { parseLines } from "./claude-code-transcript"
import {
  codexModels,
  historyOf,
  itemTool,
  initialCodex,
  innerCommand,
  notLoggedIn,
  requestReply,
  statusState,
  threadParent,
  threadTitle,
  translateNotification,
  translateRequest,
  turnInput,
  userContent,
  writerElsewhere,
  type CodexState,
} from "./codex-protocol"
import type { ProviderEvent } from "./contract"

const fixtures = join(import.meta.dir, "..", "fixtures", "codex")
const A = "00000000-0000-4000-9000-000000000022"

const replay = async () => {
  let state: CodexState = initialCodex()
  const events: ProviderEvent[] = []
  const ended: string[] = []
  for (const message of parseLines(await Bun.file(join(fixtures, "turn.jsonl")).text())) {
    const result = message.id !== undefined ? translateRequest(state, message.id, message.method, message.params) : translateNotification(state, message.method, message.params, 1_000_000)
    state = result.state
    events.push(...result.events)
    if (result.ended) ended.push(result.ended)
  }
  return { state, events, ended }
}

test("Codex models: id, name and reasoning levels, without the hidden ones", async () => {
  const listed = codexModels((await Bun.file(join(fixtures, "models.json")).json()).data)
  expect(listed.map((model) => model.ref)).toEqual(["acme-large", "acme-small"])
  expect(listed[0]).toEqual({ ref: "acme-large", title: "Acme Large", reasoning: ["low", "medium", "high", "xhigh"] })
})

test("recorded real turn: streaming speech, complete speech, activity, permission request and the end of each turn", async () => {
  const { events, ended, state } = await replay()
  expect(events.every((event) => event.agentRef === A)).toBe(true)
  expect(events.filter((event) => event.type === "userSaid").map((event) => (event as { text: string }).text)).toEqual([
    "Say hello",
    "Run the shell command: touch fixture.txt. Then say finished.",
    "Write a long list of colors, twenty lines",
  ])
  expect(events.find((event) => event.type === "agentTextPartial")).toEqual({ type: "agentTextPartial", agentRef: A, messageId: "msg_Fixture0000000000000000000000001", text: "hello" })
  expect(events.filter((event) => event.type === "agentSaid")).toEqual([
    { type: "agentSaid", agentRef: A, text: "hello", messageId: "msg_Fixture0000000000000000000000001" },
    { type: "agentSaid", agentRef: A, text: "finished", messageId: "msg_Fixture0000000000000000000000002" },
  ])
  expect(events).toContainEqual({ type: "agentActivity", agentRef: A, kind: "thinking", activity: "thinking" })
  expect(events).toContainEqual({ type: "agentActivity", agentRef: A, kind: "command", activity: "touch fixture.txt" })
  expect(events).toContainEqual({ type: "agentAsked", agentRef: A, requestId: "call_Fixture0000000000000000000000002", kind: "permission", text: "command: touch fixture.txt\nShell permission to run a simple write command." })
  expect(events).toContainEqual({ type: "agentRequestClosed", agentRef: A, requestId: "call_Fixture0000000000000000000000002" })
  expect(events).toContainEqual({ type: "agentContextChanged", agentRef: A, contextUsed: 0.0455 })
  expect(events.filter((event) => event.type === "agentStateChanged").at(-1)).toEqual({ type: "agentStateChanged", agentRef: A, state: "idle" })
  expect(ended).toEqual([A, A, A])
  expect(state.requests).toEqual({})
  expect(state.turns).toEqual({})
  expect(state.texts).toEqual({})
})

test("a message the map itself sent does not come back as another client's message, and the same message does not enter twice", () => {
  const item = (id: string, clientId: string | null) => ({ type: "userMessage", id, clientId, content: [{ type: "text", text: "hello", text_elements: [] }] })
  const first = translateNotification(initialCodex(), "item/completed", { threadId: A, item: item("u1", "mv:123") }, 1)
  expect(first.events).toEqual([])
  const second = translateNotification(first.state, "item/completed", { threadId: A, item: item("u2", null) }, 1)
  expect(second.events).toEqual([{ type: "userSaid", agentRef: A, text: "hello", harnessId: "u2" }])
  expect(translateNotification(second.state, "item/completed", { threadId: A, item: item("u2", null) }, 1).events).toEqual([])
})

const png = (text: string) => ({ name: "shot.png", mime: "image/png", data: new Uint8Array(Buffer.from(text)) })

test("attachments become the turn input: images as data URL image items, other files as paths written in the text", () => {
  const notes = { name: "notes.txt", mime: "text/plain", data: new Uint8Array(Buffer.from("x")) }
  expect(turnInput("look", [png("img"), notes], ["/att/abc/notes.txt"])).toEqual([
    { type: "text", text: "look\n\nAttached files (open them from these paths):\n- /att/abc/notes.txt", text_elements: [] },
    { type: "image", url: `data:image/png;base64,${Buffer.from("img").toString("base64")}` },
  ])
  expect(turnInput("", [png("img")], [])).toEqual([{ type: "image", url: `data:image/png;base64,${Buffer.from("img").toString("base64")}` }])
  expect(turnInput("hi", [], [])).toEqual([{ type: "text", text: "hi", text_elements: [] }])
})

test("a user message brings back its images and the attached files still on disk, from the data folder or the old temp folder; only files inside those folders are read, the rest is marked unavailable", () => {
  const disk: Record<string, string> = { "/att/abc/notes.txt": "the line", "/old-tmp/def/earlier.txt": "sent before", "/att/../elsewhere/x.txt": "no", "/elsewhere/secret.txt": "no", "/pics/cat.png": "cat" }
  const read = (path: string) => (path in disk ? { name: path.split("/").at(-1)!, mime: path.endsWith(".png") ? "image/png" : "text/plain", data: new Uint8Array(Buffer.from(disk[path]!)) } : undefined)
  const local = { folders: ["/att", "/old-tmp"], read }
  const item = {
    type: "userMessage",
    id: "u1",
    content: [
      { type: "text", text: "look\n\nAttached files (open them from these paths):\n- /att/abc/notes.txt\n- /old-tmp/def/earlier.txt\n- /att/../elsewhere/x.txt\n- /elsewhere/secret.txt\n- /att/gone/old.txt", text_elements: [] },
      { type: "image", url: `data:image/png;base64,${Buffer.from("img").toString("base64")}` },
      { type: "localImage", path: "/pics/cat.png" },
      { type: "localImage", path: "/pics/missing.png" },
    ],
  }
  const { text, files } = userContent(item, local)
  expect(text).toBe("look\n[attachment unavailable: missing.png]\n[attachment unavailable: x.txt]\n[attachment unavailable: secret.txt]\n[attachment unavailable: old.txt]")
  expect(files.map((file) => [file.name, file.mime, Buffer.from(file.data).toString()])).toEqual([
    ["image.png", "image/png", "img"],
    ["cat.png", "image/png", "cat"],
    ["notes.txt", "text/plain", "the line"],
    ["earlier.txt", "text/plain", "sent before"],
  ])
  expect(historyOf([{ items: [item] }], local)[0]).toMatchObject({ from: "user", harnessId: "u1", text })
  expect(userContent({ type: "userMessage", content: [{ type: "text", text: "- not a list\nAttached files (open them from these paths): plain", text_elements: [] }] }, local).text).toBe("- not a list\nAttached files (open them from these paths): plain")
  const live = translateNotification(initialCodex(), "item/completed", { threadId: A, item: { ...item, content: item.content.slice(1, 2) } }, 1, local)
  expect(live.events).toEqual([{ type: "userSaid", agentRef: A, text: "", files: [{ name: "image.png", mime: "image/png", data: new Uint8Array(Buffer.from("img")) }], harnessId: "u1" }])
})

test("a failing turn leaves the reason in the activity; plan becomes a task list; model and title follow the session", () => {
  const failed = translateNotification(initialCodex(), "turn/completed", { threadId: A, turn: { id: "t1", status: "failed", error: { message: "unexpected status 401 Unauthorized" } } }, 1)
  expect(failed.events).toEqual([
    { type: "agentActivity", agentRef: A, activity: "turn failed: unexpected status 401 Unauthorized" },
    { type: "agentStateChanged", agentRef: A, state: "idle" },
  ])
  const plan = translateNotification(initialCodex(), "turn/plan/updated", { threadId: A, turnId: "t1", plan: [{ step: "Read", status: "completed" }, { step: "Write", status: "inProgress" }, { step: "Test", status: "pending" }] }, 1)
  expect(plan.events).toEqual([{ type: "agentTasksChanged", agentRef: A, tasks: [{ title: "Read", status: "done" }, { title: "Write", status: "in_progress" }, { title: "Test", status: "pending" }] }])
  expect(translateNotification(initialCodex(), "thread/settings/updated", { threadId: A, threadSettings: { model: "acme-small", effort: "high" } }, 1).events).toEqual([
    { type: "agentModelChanged", agentRef: A, model: "acme-small", reasoning: "high" },
  ])
  expect(translateNotification(initialCodex(), "thread/name/updated", { threadId: A, threadName: "Sea note" }, 1).title).toBe("Sea note")
})

test("question to the user and answers to each kind of request", () => {
  const asked = translateRequest(initialCodex(), 7, "item/tool/requestUserInput", {
    threadId: A,
    turnId: "t1",
    itemId: "q1",
    questions: [{ id: "unit", header: "Units", question: "Which units?", isOther: false, isSecret: false, options: [{ label: "metric", description: "" }] }],
  })
  expect(asked.events[0]).toEqual({ type: "agentAsked", agentRef: A, requestId: "q1", kind: "question", text: "Which units?\n- metric" })
  expect(requestReply(asked.state.requests.q1!, "metric")).toEqual({ answers: { unit: { answers: ["metric"] } } })
  const command = { ref: A, raw: 0, method: "item/commandExecution/requestApproval", params: {} }
  expect(requestReply(command, "allow")).toEqual({ decision: "accept" })
  expect(requestReply(command, "deny")).toEqual({ decision: "decline" })
  expect(requestReply({ ...command, method: "item/fileChange/requestApproval" }, "allow")).toEqual({ decision: "accept" })
  expect(requestReply({ ...command, method: "item/permissions/requestApproval", params: { permissions: { network: { enabled: true }, fileSystem: null } } }, "allow")).toEqual({
    permissions: { network: { enabled: true } },
    scope: "turn",
  })
  expect(requestReply({ ...command, method: "mcpServer/elicitation/request" }, "deny")).toEqual({ action: "decline", content: null, _meta: null })
  expect(translateRequest(initialCodex(), 8, "item/tool/call", { threadId: A }).events).toEqual([])
})

test("always allow in Codex: acceptForSession for commands that offer it and for file changes, session scope for extra permissions; refused where Codex has no session approval", () => {
  const offered = translateRequest(initialCodex(), 3, "item/commandExecution/requestApproval", { threadId: A, itemId: "c1", command: "ls", availableDecisions: ["accept", "acceptForSession", "decline"] })
  expect(offered.events[0]).toMatchObject({ type: "agentAsked", requestId: "c1", always: true })
  expect(requestReply(offered.state.requests.c1!, "always")).toEqual({ decision: "acceptForSession" })
  const narrow = translateRequest(initialCodex(), 4, "item/commandExecution/requestApproval", { threadId: A, itemId: "c2", command: "ls", availableDecisions: ["accept", "cancel"] })
  expect(narrow.events[0]).not.toHaveProperty("always")
  expect(() => requestReply(narrow.state.requests.c2!, "always")).toThrow("Codex offers no way to always allow this request")
  const files = { ref: A, raw: 5, method: "item/fileChange/requestApproval", params: {} }
  expect(requestReply(files, "always")).toEqual({ decision: "acceptForSession" })
  expect(requestReply({ ...files, method: "item/permissions/requestApproval", params: { permissions: { network: { enabled: true } } } }, "always")).toEqual({ permissions: { network: { enabled: true } }, scope: "session" })
  expect(() => requestReply({ ...files, method: "mcpServer/elicitation/request" }, "always")).toThrow()
  expect(requestReply({ ref: A, raw: 6, method: "item/tool/requestUserInput", params: { questions: [{ id: "w" }] } }, "always")).toEqual({ answers: { w: { answers: ["always"] } } })
})

test("conversation read from Codex: from oldest to newest, user and agent text with the shell calls between them", async () => {
  const turns = (await Bun.file(join(fixtures, "turns.json")).json()).data
  expect(historyOf(turns)).toEqual([
    { from: "user", text: "Say hello", harnessId: "00000000-0000-4000-9000-000000000024" },
    { from: "agent", text: "hello" },
    { from: "user", text: "Run the shell command: touch fixture.txt. Then say finished.", harnessId: "00000000-0000-4000-9000-000000000026" },
    { from: "tool", text: "touch fixture.txt", tool: { id: "call_Fixture0000000000000000000000001", kind: "command", name: "shell", summary: "touch fixture.txt", output: "Command denied by sandbox", exit: 1, state: "failed" } },
    { from: "tool", text: "touch fixture.txt", tool: { id: "call_Fixture0000000000000000000000002", kind: "command", name: "shell", summary: "touch fixture.txt", exit: 0, state: "done" } },
    { from: "agent", text: "finished" },
    { from: "user", text: "Write a long list of colors, twenty lines", harnessId: "00000000-0000-4000-9000-000000000028" },
  ])
})

test("session facts: title, parent session, state, command without the shell, login and session open in another process", async () => {
  const [thread] = (await Bun.file(join(fixtures, "list.json")).json()).data
  expect(threadTitle(thread)).toBe("Say hello")
  expect(threadTitle({ ...thread, name: "Given name" })).toBe("Given name")
  expect(threadTitle({ ...thread, parentThreadId: A, agentNickname: "Pascal" })).toBe("Pascal")
  expect(threadParent(thread)).toBeUndefined()
  expect(statusState({ type: "active", activeFlags: ["waitingOnApproval"] })).toBe("working")
  expect(statusState({ type: "notLoaded" })).toBe("idle")
  expect(innerCommand({ command: "/bin/zsh -lc 'ls -la'" })).toBe("ls -la")
  expect(notLoggedIn({ authMethod: null, requiresOpenaiAuth: true })).toBe(true)
  expect(notLoggedIn({ authMethod: null, requiresOpenaiAuth: false })).toBe(false)
  expect(notLoggedIn({ authMethod: "chatgpt", requiresOpenaiAuth: true })).toBe(false)
  expect(writerElsewhere(`thread ${A} already has an active writer`)).toBe(true)
})

const item = (fields: Record<string, unknown>) => ({ id: "item1", ...fields })

test("live shell call: running when it starts, done or failed with output and exit code when it ends, one entry per id", () => {
  const command = item({ type: "commandExecution", command: "/bin/zsh -lc 'bun test\nbun run build'", cwd: "/home/user/projects/app", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null })
  const started = translateNotification(initialCodex(), "item/started", { threadId: A, item: command }, 1)
  expect(started.events).toContainEqual({ type: "agentTool", agentRef: A, tool: { id: "item1", kind: "command", name: "shell", summary: "bun test bun run build", detail: "bun test\nbun run build", state: "running" } })
  expect(started.events.filter((event) => event.type === "agentActivity")).toHaveLength(1)
  const ended = translateNotification(started.state, "item/completed", { threadId: A, item: { ...command, status: "completed", aggregatedOutput: "3 pass\n0 fail", exitCode: 0 } }, 1)
  expect(ended.events).toEqual([{ type: "agentTool", agentRef: A, tool: { id: "item1", kind: "command", name: "shell", summary: "bun test bun run build", detail: "bun test\nbun run build", output: "3 pass\n0 fail", exit: 0, state: "done" } }])
  const failed = translateNotification(started.state, "item/completed", { threadId: A, item: { ...command, status: "failed", aggregatedOutput: "error: build failed", exitCode: 2 } }, 1)
  expect(failed.events[0]).toMatchObject({ type: "agentTool", tool: { id: "item1", exit: 2, output: "error: build failed", state: "failed" } })
  expect(itemTool({ ...command, status: "declined" })?.state).toBe("failed")
})

test("secrets in commands and output are masked in the tool call", () => {
  const tool = itemTool(item({ type: "commandExecution", command: "/bin/zsh -lc 'API_TOKEN=abc123 bun run deploy'", status: "completed", commandActions: [], aggregatedOutput: "token: s3cretvalue", exitCode: 0 }))!
  expect(tool.summary).toBe("API_TOKEN=*** bun run deploy")
  expect(tool.output).toBe("token: ***")
})

test("file change: the paths in the summary and the diff as output", () => {
  const tool = itemTool(
    item({ type: "fileChange", status: "completed", changes: [{ path: "/home/user/projects/app/src/main.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-a\n+b\n" }, { path: "/home/user/projects/app/src/new.ts", kind: { type: "add" }, diff: "x\n" }] }),
  )!
  expect(tool).toMatchObject({ kind: "file", name: "apply_patch", summary: "/home/user/projects/app/src/main.ts, /home/user/projects/app/src/new.ts", state: "done" })
  expect(tool.output).toBe("update /home/user/projects/app/src/main.ts\n@@ -1 +1 @@\n-a\n+b\n\nadd /home/user/projects/app/src/new.ts\nx")
  expect(itemTool(item({ type: "fileChange", status: "declined", changes: [] }))?.state).toBe("failed")
})

test("web search: query while it runs, page url for an opened page", () => {
  expect(itemTool(item({ type: "webSearch", query: "bun test timeout", action: { type: "search", query: "bun test timeout" } }), false)).toEqual({ id: "item1", kind: "web", name: "web_search", summary: "bun test timeout", state: "running" })
  expect(itemTool(item({ type: "webSearch", query: "", action: { type: "openPage", url: "https://example.com/docs" } }))).toMatchObject({ summary: "https://example.com/docs", state: "done" })
})

test("MCP call: server and tool in the summary, text result or error as output", () => {
  const call = { type: "mcpToolCall", server: "browser", tool: "take_screenshot", arguments: { pageId: 1 }, status: "completed", result: { content: [{ type: "text", text: "saved" }] }, error: null }
  expect(itemTool(item(call))).toEqual({ id: "item1", kind: "other", name: "mcp__browser__take_screenshot", summary: "browser · take_screenshot", output: "saved", state: "done" })
  expect(itemTool(item({ ...call, status: "failed", result: null, error: { message: "page closed" } }))).toMatchObject({ output: "page closed", state: "failed" })
  expect(itemTool(item({ ...call, status: "inProgress", result: null }), false)?.state).toBe("running")
})

test("subagent call: the first line of the prompt describes it", () => {
  expect(itemTool(item({ type: "collabAgentToolCall", tool: "spawnAgent", status: "inProgress", prompt: "Review the parser\nand report", receiverThreadIds: [], agentsStates: {} }), false)).toEqual({
    id: "item1",
    kind: "delegating",
    name: "spawnAgent",
    summary: "Review the parser",
    state: "running",
  })
})

test("dynamic tool call and non-tool items", () => {
  expect(itemTool(item({ type: "dynamicToolCall", namespace: "ns", tool: "lookup", arguments: { name: "x" }, status: "completed", success: false, contentItems: [{ type: "inputText", text: "nothing" }] }))).toMatchObject({ name: "ns__lookup", output: "nothing", state: "failed" })
  expect(itemTool(item({ type: "reasoning" }))).toBeUndefined()
  expect(itemTool({ type: "commandExecution" })).toBeUndefined()
})

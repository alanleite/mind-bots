import { expect, test } from "bun:test"
import { join } from "node:path"
import {
  claudeModels,
  endsIn,
  entryOf,
  grantArgs,
  grantsOf,
  historyOf,
  initialStream,
  initialTail,
  laterEnds,
  lastReply,
  mentionsOf,
  parseLines,
  permissionReply,
  requestNote,
  requestText,
  projectDir,
  registryOf,
  grantable,
  grantSettings,
  sessionPermissions,
  splitRef,
  stopEvents,
  taskNote,
  subagentRef,
  summarize,
  translateLines,
  translateStream,
  type Line,
} from "./claude-code-transcript"
import type { ProviderEvent } from "./contract"

const fixtures = join(import.meta.dir, "..", "fixtures", "claude-code")
const lines = async (name: string) => parseLines(await Bun.file(join(fixtures, name)).text())

test("summary of a real sanitized session: the title given by User beats the AI one; folder, client and model come from the transcript", async () => {
  const summary = summarize(await lines("real-title.jsonl"), [])
  expect(summary).toMatchObject({ title: "User's title", cwd: "/example/workspace/app", via: "opencode" })
  expect(summary.model).toStartWith("example-")
  expect(summary.created).toBeLessThanOrEqual(summary.updated!)
})

test("summary without a title given by User uses the AI one; with neither, the user's first message, shortened", async () => {
  expect(summarize(await lines("real-queue.jsonl"), []).title).toBe("AI title")
  expect(summarize(await lines("permission.jsonl"), [])).toMatchObject({ title: "Run the bash command: touch fixture.txt", via: "sdk-cli", model: "example-small-1", reasoning: "medium" })
})

test("a message sent in the middle of the turn (queued_command) counts as a user message, without repeating", async () => {
  const history = historyOf(await lines("real-queue.jsonl"))
  const users = history.filter((message) => message.from === "user")
  expect(users.length).toBeGreaterThan(1)
  expect(new Set(users.map((message) => message.harnessId)).size).toBe(users.length)
  expect(history.filter((message) => message.from !== "tool").every((message) => message.text.startsWith("text "))).toBe(true)
})

test("loaded conversation: user and agent text and the tool call with its result; reasoning is left out and the interruption becomes a note", async () => {
  const history = historyOf(await lines("permission.jsonl"))
  expect(history.map((message) => message.from)).toEqual(["user", "tool", "agent", "user", "agent", "system"])
  expect(history[0]!.text).toBe("Run the bash command: touch fixture.txt")
  expect(history.at(-1)).toEqual({ from: "system", text: "The turn was interrupted.", harnessId: "00000000-0000-4000-8000-000000000012" })
  expect(history.some((message) => message.text.includes("[Request interrupted"))).toBe(false)
})

test("live from the transcript: user message, model in use with its level, tool activity, agent speech with a stable id and end of turn", async () => {
  const result = translateLines(initialTail(), "s1", await lines("permission.jsonl"), 1_000_000)
  const types = result.events.map((event) => event.type)
  expect(types[0]).toBe("userSaid")
  expect(result.events).toContainEqual({ type: "agentModelChanged", agentRef: "s1", model: "example-small-1", reasoning: "medium" })
  expect(result.events).toContainEqual({ type: "agentActivity", agentRef: "s1", activity: "touch fixture.txt", kind: "command" })
  expect(result.events).toContainEqual(expect.objectContaining({ type: "agentSaid", messageId: "msg_01Fixture000000000000002:0" }))
  expect(result.events.filter((event) => event.type === "agentModelChanged")).toHaveLength(1)
  expect(result.ended).toBe(true)
  const again = translateLines(result.state, "s1", await lines("permission.jsonl"), 1_000_000)
  expect(again.events.filter((event) => event.type === "userSaid")).toHaveLength(0)
})

test("a new AI title arrives live, but does not override the title given by User", () => {
  const ai: Line = { type: "ai-title", aiTitle: "AI name" }
  const custom: Line = { type: "custom-title", customTitle: "User's name" }
  expect(translateLines(initialTail(), "s1", [ai], 1).title).toBe("AI name")
  const named = translateLines(initialTail(), "s1", [custom], 1)
  expect(named.title).toBe("User's name")
  expect(translateLines(named.state, "s1", [ai], 1).title).toBeUndefined()
})

test("task list (TodoWrite) becomes the node's activity list; an MCP tool shows the tool name", () => {
  const line: Line = {
    type: "assistant",
    message: {
      id: "m1",
      content: [
        { type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "read", status: "completed" }, { content: "test", status: "in_progress" }] } },
        { type: "tool_use", name: "mcp__opencode__shell", input: { command: "bun test" } },
      ],
    },
  }
  const events = translateLines(initialTail(), "s1", [line], 1).events
  expect(events).toContainEqual({ type: "agentTasksChanged", agentRef: "s1", tasks: [{ title: "read", status: "done" }, { title: "test", status: "in_progress" }] })
  expect(events).toContainEqual({ type: "agentActivity", agentRef: "s1", activity: "bun test", kind: "command" })
})

test("CLI stream (stream-json) recorded in a test session: streaming text with the same id as the speech in the transcript, permission request and interruption", async () => {
  let state = initialStream()
  const events: ProviderEvent[] = []
  for (const message of await lines("permission-flow.jsonl")) {
    const result = translateStream(state, "s1", message)
    state = result.state
    events.push(...result.events)
  }
  const asked = events.find((event) => event.type === "agentAsked")
  expect(asked).toMatchObject({ kind: "permission", text: "Bash: touch fixture.txt" })
  expect(events).toContainEqual(expect.objectContaining({ type: "agentActivity", kind: "waiting", activity: "waiting for permission: Bash" }))
  const partials = events.filter((event) => event.type === "agentTextPartial")
  const said = translateLines(initialTail(), "s1", await lines("permission.jsonl"), 1).events.flatMap((event) => (event.type === "agentSaid" ? [event.messageId] : []))
  expect(partials.length).toBeGreaterThan(5)
  expect(said).toContain((partials.find((event) => event.messageId.startsWith("msg_01Fixture000000000000002")) as { messageId: string }).messageId)
  const first = partials.filter((event) => event.messageId === "msg_01Fixture000000000000002:0").at(-1) as { text: string }
  const final = (await lines("permission.jsonl")).find((line) => line.message?.id === "msg_01Fixture000000000000002" && line.message.content[0].type === "text")!
  expect(first.text).toBe(final.message.content[0].text)
  expect(state.requests[(asked as { requestId: string }).requestId]).toMatchObject({ tool: "Bash" })
})

test("reply to the request: allow returns the input; deny carries the reason; question answers each question", () => {
  const request = { tool: "Bash", input: { command: "touch x" } }
  expect(permissionReply(request, "permission", "allow")).toEqual({ behavior: "allow", updatedInput: { command: "touch x" } })
  expect(permissionReply(request, "permission", "deny")).toMatchObject({ behavior: "deny" })
  expect(permissionReply({ tool: "AskUserQuestion", input: { questions: [{ question: "Which?" }] } }, "question", "blue")).toEqual({
    behavior: "allow",
    updatedInput: { questions: [{ question: "Which?" }], answers: { "Which?": "blue" } },
  })
})

test("models from the CLI initialize: one per resolved model, with the effort levels; the default shortcut is dropped", async () => {
  const models = claudeModels(await Bun.file(join(fixtures, "models.json")).json())
  expect(models.map((model) => model.ref)).not.toContain("default")
  expect(new Set(models.map((model) => model.ref)).size).toBe(models.length)
  expect(models).toContainEqual({ ref: "example-small-1", title: "Example Small 1", reasoning: ["low", "medium", "high"] })
  expect(models.find((model) => model.ref === "example-legacy-0")?.reasoning).toEqual([])
})

test("process registry: only live processes count; state and client come from the file", async () => {
  const entry = await Bun.file(join(fixtures, "registry.json")).json()
  expect(registryOf([entry, { ...entry, pid: 1, sessionId: "dead" }], (pid) => pid === 4242)).toEqual(new Map([[entry.sessionId, { pid: 4242, status: "busy", via: "opencode", startedAt: 1773666000000 }]]))
})

test("project folder and subagent refs", () => {
  expect(projectDir("/Users/a/.config/x_y")).toBe("-Users-a--config-x-y")
  expect(splitRef(subagentRef("s1", "a2"))).toEqual({ session: "s1", agent: "a2" })
  expect(splitRef("s1")).toEqual({ session: "s1" })
})

const toolEvents = async () => translateLines(initialTail(), "s1", await lines("tools.jsonl"), 1_000_000).events.flatMap((event) => (event.type === "agentTool" ? [event.tool] : []))

test("live tool calls: one running entry per call and one ending entry with the same id, output and exit code", async () => {
  const tools = await toolEvents()
  const first = tools.filter((tool) => tool.id === "toolu_b1")
  expect(first.map((tool) => tool.state)).toEqual(["running", "done"])
  expect(first[1]).toMatchObject({ kind: "command", name: "Bash", description: "Run the tests", output: "M src/app.ts\n3 pass", exit: 0 })
  expect(first[0]!.summary).toBe("git status --short bun test src/app.test.ts curl -H \"Authorization: Bearer ***\" https://api.example.com")
  expect(first[0]!.detail).toContain("git status --short\nbun test src/app.test.ts\n")
  expect(first[0]!.detail).not.toContain("abcdef123456789")
})

test("a failed command carries its exit code and the output without the prefix", async () => {
  const failed = (await toolEvents()).filter((tool) => tool.id === "toolu_b2" && tool.state === "failed")
  expect(failed).toEqual([expect.objectContaining({ exit: 1, output: "(eval):1: no matches found: *.txt", summary: "ls *.txt" })])
})

test("file, search, web, subagent and MCP calls get their summary; the todo list is not a tool entry", async () => {
  const tools = await toolEvents()
  const summary = (id: string) => tools.find((tool) => tool.id === id)!
  expect(summary("toolu_r1")).toMatchObject({ kind: "file", summary: "/home/user/projects/app/src/app.ts" })
  expect(tools.find((tool) => tool.id === "toolu_r1" && tool.state === "done")!.output).toBe("1: export const app = 1")
  expect(summary("toolu_e1").kind).toBe("file")
  expect(summary("toolu_g1").summary).toBe("app · /home/user/projects/app/src")
  expect(summary("toolu_w1")).toMatchObject({ kind: "web", summary: "https://example.com/docs" })
  expect(summary("toolu_t1")).toMatchObject({ kind: "delegating", summary: "Review the change" })
  expect(summary("toolu_m1")).toMatchObject({ kind: "other", summary: "docs · search_pages" })
  expect(tools.some((tool) => tool.id === "toolu_d1")).toBe(false)
})

test("a result that arrives in a later batch still ends the call", async () => {
  const all = await lines("tools.jsonl")
  const first = translateLines(initialTail(), "s1", all.slice(0, 2), 1)
  expect(first.state.tools).toHaveProperty("toolu_b1")
  const second = translateLines(first.state, "s1", all.slice(2, 3), 1)
  expect(second.events).toEqual([expect.objectContaining({ type: "agentTool", tool: expect.objectContaining({ id: "toolu_b1", state: "done" }) })])
  expect(second.state.tools).toEqual({})
})

test("history keeps tool calls in order between the messages, with final state; a call without a result stays running", async () => {
  const history = historyOf(await lines("tools.jsonl"))
  expect(history.map((message) => message.from)).toEqual(["user", ...Array(9).fill("tool"), "agent"])
  const tools = history.flatMap((message) => (message.tool ? [message.tool] : []))
  expect(tools.map((tool) => tool.state)).toEqual(["done", "failed", "done", "done", "done", "done", "done", "done", "running"])
  expect(tools[1]).toMatchObject({ exit: 1 })
  expect(history[1]!.text).toBe(tools[0]!.summary)
})

test("a permission request from a subagent goes to the subagent's ref (its agent_id); cancelling it closes it there", () => {
  const asked = translateStream(initialStream(), "s1", { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, description: "List", agent_id: "a9" } })
  expect(asked.events).toEqual([
    { type: "agentAsked", agentRef: "s1:a9", requestId: "p1", kind: "permission", text: "Bash: ls", note: "List" },
    { type: "agentStateChanged", agentRef: "s1:a9", state: "waiting_user" },
    { type: "agentActivity", agentRef: "s1:a9", activity: "waiting for permission: Bash", kind: "waiting" },
  ])
  expect(asked.state.requests.p1).toEqual({ tool: "Bash", input: { command: "ls" }, agent: "s1:a9", text: "Bash: ls", note: "List" })
  const mine = translateStream(asked.state, "s1", { type: "control_request", request_id: "p2", request: { subtype: "can_use_tool", tool_name: "Write", input: {} } })
  expect(mine.state.requests.p2!.agent).toBe("s1")
  expect(translateStream(mine.state, "s1", { type: "control_cancel_request", request_id: "p1" }).events).toEqual([
    { type: "agentRequestClosed", agentRef: "s1:a9", requestId: "p1" },
    { type: "agentStateChanged", agentRef: "s1:a9", state: "working" },
  ])
})

test("permission mode in the transcript: the summary takes the last prompt's mode and the tail reports each change once", () => {
  const prompt = (mode: string, text: string) => ({ type: "user", permissionMode: mode, message: { role: "user", content: text } })
  expect(summarize([prompt("default", "a"), prompt("acceptEdits", "b")], []).mode).toBe("acceptEdits")
  const result = translateLines(initialTail({ mode: "default" }), "s1", [prompt("default", "a"), prompt("plan", "b"), prompt("plan", "c")], 200_000)
  expect(result.events.filter((event) => event.type === "agentModeChanged")).toEqual([{ type: "agentModeChanged", agentRef: "s1", mode: "plan" }])
  expect(translateStream(initialStream(), "s1", { type: "system", subtype: "status", status: null, permissionMode: "acceptEdits" }).events).toEqual([{ type: "agentModeChanged", agentRef: "s1", mode: "acceptEdits" }])
})

test("always allow keeps only the rules of that exact action to the session, never a mode change; the grants become settings for the running process and flags for the next one", () => {
  const suggestions = [
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch t1.txt" }, { toolName: "WebFetch" }], behavior: "allow", destination: "localSettings" },
    { type: "addDirectories", directories: ["/example/extra"], destination: "session" },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm *" }], behavior: "deny", destination: "session" },
  ]
  const kept = grantable(suggestions)
  expect(kept).toEqual([suggestions[0]])
  const updates = sessionPermissions(kept)
  expect(updates).toEqual([{ ...suggestions[0], destination: "session" }])
  const grants = grantsOf(updates, { rules: ["Bash(mkdir -p d1)"], dirs: [] })
  expect(grants).toEqual({ rules: ["Bash(mkdir -p d1)", "Bash(touch t1.txt)", "WebFetch"], dirs: [] })
  expect(grantSettings(grants)).toEqual({ permissions: { allow: ["Bash(mkdir -p d1)", "Bash(touch t1.txt)", "WebFetch"], additionalDirectories: [] } })
  expect(grantArgs(grants)).toEqual(["--allowedTools", "Bash(mkdir -p d1)", "Bash(touch t1.txt)", "WebFetch"])
  expect(grantArgs(undefined)).toEqual([])
  expect(permissionReply({ tool: "Bash", input: { command: "ls" }, suggestions: kept }, "permission", "always")).toEqual({ behavior: "allow", updatedInput: { command: "ls" }, updatedPermissions: updates })
  for (const literal of ['echo "a && rm -rf build"', "echo a \\; rm -rf build", "echo $(rm x) && ls", "cat <<EOF | sh", "ls # x && rm -rf build", "if true; then rm -rf build; fi", "ls &&", "touch a\nrm -rf build"])
    expect(grantable([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: literal }], behavior: "allow", destination: "localSettings" }])[0]!.rules).toEqual([{ toolName: "Bash", ruleContent: literal }])
  expect(grantable([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch a1.txt && ls" }], behavior: "allow", destination: "localSettings" }])[0]!.rules).toEqual([
    { toolName: "Bash", ruleContent: "touch a1.txt && ls" },
    { toolName: "Bash", ruleContent: "touch a1.txt" },
    { toolName: "Bash", ruleContent: "ls" },
  ])
  const folder = grantable([{ type: "addDirectories", directories: ["/example/extra"], destination: "session" }, { type: "setMode", mode: "acceptEdits", destination: "session" }])
  expect(grantsOf(sessionPermissions(folder))).toEqual({ rules: [], dirs: ["/example/extra"] })
})

test("a request whose only suggestion is a mode change has no always", () => {
  expect(grantable([{ type: "setMode", mode: "bypassPermissions", destination: "session" }, { type: "setMode", mode: "acceptEdits", destination: "session" }, null, "x"])).toEqual([])
  const asked = translateStream(initialStream(), "s1", { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] } })
  expect(asked.events[0]).not.toHaveProperty("always")
  expect(asked.state.requests.p1).not.toHaveProperty("suggestions")
  expect(permissionReply({ tool: "AskUserQuestion", input: { questions: [{ question: "Word?" }] } }, "question", "always")).toEqual({ behavior: "allow", updatedInput: { questions: [{ question: "Word?" }], answers: { "Word?": "always" } } })
})

test("a permission request shows the real command, file, address or MCP arguments, with the model's description apart", () => {
  expect(requestText({ tool_name: "Bash", input: { command: "touch r.txt && ls", description: "Create r.txt" }, description: "Create r.txt" })).toBe("Bash: touch r.txt && ls")
  expect(requestNote({ tool_name: "Bash", input: { command: "touch r.txt && ls", description: "Create r.txt" }, description: "Create r.txt" })).toBe("Create r.txt")
  expect(requestNote({ tool_name: "Bash", input: { command: "ls" } })).toBeUndefined()
  expect(requestText({ tool_name: "Read", input: { file_path: "/etc/hosts" } })).toBe("Read: /etc/hosts")
  expect(requestText({ tool_name: "WebFetch", input: { url: "https://example.com", prompt: "title" } })).toBe("WebFetch: https://example.com")
  expect(requestText({ tool_name: "Grep", input: { pattern: "TODO", path: "/src" } })).toBe("Grep: TODO in /src")
  expect(requestText({ tool_name: "mcp__qa__shout", display_name: "Shout", input: { text: "hi", times: 2 } })).toBe('Shout (MCP qa): {"text":"hi","times":2}')
  expect(requestText({ tool_name: "mcp__qa__ping", input: {} })).toBe("ping (MCP qa)")
  expect(requestText({ tool_name: "Bash", input: { command: "x".repeat(700) } })).toBe(`Bash: ${"x".repeat(599)}…`)
})

test("the CLI's own filler after an interruption is left out, and the interruption becomes a note live and in the history", () => {
  const lines = [
    { type: "assistant", message: { id: "m-1", model: "example-small-1", content: [{ type: "text", text: "Once upon a ti" }] } },
    { type: "user", uuid: "u-int", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } },
    { type: "assistant", message: { id: "m-2", model: "<synthetic>", content: [{ type: "text", text: "No response requested." }], stop_reason: "stop_sequence" } },
  ]
  const live = translateLines(initialTail(), "s1", lines, 200_000).events
  expect(live.filter((event) => event.type === "agentSaid" || event.type === "agentNote").map((event) => [event.type, (event as { text: string }).text])).toEqual([
    ["agentSaid", "Once upon a ti"],
    ["agentNote", "The turn was interrupted."],
  ])
  expect(historyOf(lines)).toEqual([{ from: "agent", text: "Once upon a ti" }, { from: "system", text: "The turn was interrupted.", harnessId: "u-int" }])
})

test("stopping the server: a note on each open request (on the owner when the asking subagent is not on the map), one on a cut turn, and idle for all of them", () => {
  const requests = {
    p1: { tool: "Bash", input: {}, agent: "s1:a1", text: "Bash: touch a\nmore" },
    p2: { tool: "Bash", input: {}, agent: "s1:gone", text: "Bash: touch b" },
  }
  const events = stopEvents("s1", requests, true, ["s1:a2"], (agent) => agent !== "s1:gone")
  const stopped = "The map's server stopped, which also stopped Claude Code (and any subagent still running)."
  expect(events).toEqual([
    { type: "agentRequestClosed", agentRef: "s1:a1", requestId: "p1" },
    { type: "agentNote", agentRef: "s1:a1", text: `${stopped} This request was waiting for you and was closed without an answer: Bash: touch a` },
    { type: "agentRequestClosed", agentRef: "s1", requestId: "p2" },
    { type: "agentNote", agentRef: "s1", text: `${stopped} This request was waiting for you and was closed without an answer: Bash: touch b` },
    { type: "agentNote", agentRef: "s1", text: `${stopped} The turn did not finish and the reply in progress was lost; send a message to continue.` },
    { type: "agentStateChanged", agentRef: "s1:a1", state: "idle" },
    { type: "agentStateChanged", agentRef: "s1", state: "idle" },
    { type: "agentStateChanged", agentRef: "s1:a2", state: "idle" },
  ])
  expect(stopEvents("s1", {}, false, [], () => true)).toEqual([{ type: "agentStateChanged", agentRef: "s1", state: "idle" }])
})

test("CLI-injected turns: a task notification becomes a short note, live and in the history, and never a user message", async () => {
  const transcript = await lines("injected.jsonl")
  const history = historyOf(transcript)
  expect(history.filter((message) => message.from === "system").map((message) => message.text)).toEqual([
    "Set model to opus (example-large-1)",
    "M src/viability.tsx\n?? notes.md",
    'Background command "Render the preview thumbnails" failed with exit code 144',
    'Subagent "R2 rewrite Viability tab" finished · 10 tools · 7m 9s',
    'Subagent "Lint the repo" was stopped · 1 tool · 1m',
    'Monitor "wait for the download" stream ended',
    'Background command "while pgrep -f "sync" >/dev/null; do sleep 5; done" completed (exit code 0)',
    "The conversation was compacted automatically.",
    "The turn was interrupted.",
  ])
  expect(history.find((message) => message.text.startsWith("Background command \"Render"))!.harnessId).toBe("00000000-0000-4000-8000-0000000002a1")
  const live = translateLines(initialTail(), "s1", transcript, 1_000_000)
  const notes = live.events.flatMap((event) => (event.type === "agentNote" ? [{ text: event.text, harnessId: event.harnessId }] : []))
  expect(notes).toEqual(history.flatMap((message) => (message.from === "system" ? [{ text: message.text, harnessId: message.harnessId }] : [])))
  const said = live.events.flatMap((event) => (event.type === "userSaid" ? [event.text] : []))
  expect(said).toEqual(history.flatMap((message) => (message.from === "user" ? [message.text] : [])))
  expect(said.filter((text) => /<(task-notification|system-reminder|command-name|local-command|bash-)/.test(text))).toEqual([history.find((message) => message.text.startsWith("Rewrite"))!.text])
})

test("CLI-injected turns: real user text stays, angle brackets included; commands keep what was typed; reminders, caveats, meta lines and the compact summary stay out", async () => {
  const history = historyOf(await lines("injected.jsonl"))
  expect(history.filter((message) => message.from === "user").map((message) => message.text)).toEqual([
    "/model opus",
    "Rewrite the viability tab and keep <Tabs> as the wrapper; the <task-notification> parser lives in notify.ts",
    "!git status --short",
    "also check the empty state",
  ])
  expect(history.some((message) => /Caveat|being continued|Plan mode|\[Image|Compacted while idle|recaps/.test(message.text))).toBe(false)
  expect(entryOf({ type: "user", message: { role: "user", content: "see <task-notification>\n<status>completed</status>\n</task-notification> above, why is it raw?" } })).toEqual({
    from: "user",
    text: "see <task-notification>\n<status>completed</status>\n</task-notification> above, why is it raw?",
  })
  expect(entryOf({ type: "user", message: { role: "user", content: "<b>bold</b> is not a wrapper" } })).toEqual({ from: "user", text: "<b>bold</b> is not a wrapper" })
})

test("CLI-injected turns: the session title skips commands and notes, commands enter no references, and each task's last ending is kept by its id", async () => {
  const transcript = await lines("injected.jsonl")
  expect(summarize(transcript, []).title).toStartWith("Rewrite the viability tab")
  expect(mentionsOf([{ type: "user", message: { role: "user", content: "<command-name>/open</command-name><command-args>notes.md</command-args>" } }, { type: "user", message: { role: "user", content: "<bash-input>cat notes.md</bash-input>" } }], "/example/workspace/app")).toEqual([])
  expect(endsIn(transcript)).toMatchObject({
    b0000001: { id: "b0000001", status: "failed", at: Date.parse("2026-12-20T10:00:09.000Z") },
    a0000000000000c01: { id: "a0000000000000c01", status: "completed", at: Date.parse("2026-12-20T10:00:11.000Z") },
    a0000000000000c02: { id: "a0000000000000c02", status: "killed", at: Date.parse("2026-12-20T10:00:13.000Z") },
    b0000002: { id: "b0000002", status: "completed", at: Date.parse("2026-12-20T10:00:14.000Z") },
    b0000003: { id: "b0000003", status: "completed", at: Date.parse("2026-12-20T10:00:15.000Z") },
  })
  const queued: Line = { type: "attachment", timestamp: "2026-12-20T10:00:30.000Z", attachment: { type: "queued_command", commandMode: "task-notification", timestamp: "not a date", source_uuid: "q-1", prompt: "<task-notification><task-id>a9</task-id><status>completed</status></task-notification>" } }
  expect(endsIn([queued]).a9!.at).toBe(Date.parse("2026-12-20T10:00:30.000Z"))
  expect(endsIn([{ type: "user", message: { role: "user", content: "<task-notification><task-id>a8</task-id><status>running</status></task-notification>" } }])).toEqual({})
})

test("turns the harness injects show as a short note: host notices, peer messages and markup-only turns nobody typed; a person's own markup stays theirs", () => {
  expect(entryOf({ type: "user", promptSource: "sdk", turnOrigin: "host_synthetic", message: { role: "user", content: '<system-reminder>\nThe session "Build" you started finished a turn.\nMore detail.\n</system-reminder>\n\n<side-sessions-event>None is working.</side-sessions-event>' } })).toEqual({
    from: "system",
    text: 'The session "Build" you started finished a turn.',
  })
  expect(entryOf({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, origin: { kind: "peer" }, prompt: '<agent-message from="a1">\n[Subagent hand-back] Report follows.\n</agent-message>' } })).toEqual({ from: "system", text: "[Subagent hand-back] Report follows." })
  expect(entryOf({ type: "user", promptSource: "sdk", turnOrigin: "sdk", message: { role: "user", content: "<ci-monitor-event>Auto-fix is watching <b>PR 1</b>.</ci-monitor-event>" } })).toEqual({ from: "system", text: "Auto-fix is watching PR 1." })
  expect(entryOf({ type: "user", promptSource: "sdk", turnOrigin: "sdk", message: { role: "user", content: "<b>bold</b> and plain" } })).toEqual({ from: "user", text: "<b>bold</b> and plain" })
  expect(entryOf({ type: "user", origin: { kind: "human" }, turnOrigin: "human", message: { role: "user", content: '<pasted_content id="1">log</pasted_content>' } })).toEqual({ from: "user", text: '<pasted_content id="1">log</pasted_content>' })
})

test("task notification note: failed and unknown endings, no summary, no usage", () => {
  expect(taskNote('<task-notification><task-id>a1</task-id><status>failed</status><summary>Agent "Fix it" failed: boom "x"</summary><usage><tool_uses>0</tool_uses><duration_ms>3600000</duration_ms></usage></task-notification>')).toEqual({
    text: 'Subagent "Fix it" failed · 0 tools · 1h',
    task: { id: "a1", status: "failed", at: Number.NaN },
  })
  expect(taskNote("<task-notification><task-id>b1</task-id><status>killed</status></task-notification>")).toEqual({ text: "Background task was stopped", task: { id: "b1", status: "killed", at: Number.NaN } })
  expect(taskNote('<task-notification><task-id>c1</task-id><status>stopped</status><summary>Background agent "Restore" didn\'t finish before the previous session ended</summary></task-notification>')).toEqual({
    text: 'Background agent "Restore" didn\'t finish before the previous session ended',
    task: { id: "c1", status: "stopped", at: Number.NaN },
  })
  expect(taskNote("<task-notification></task-notification>")).toEqual({ text: "Background task finished" })
  expect(taskNote("<task-notification><summary>Background command \"a &amp;&amp; b &lt; c\" completed</summary></task-notification>").text).toBe('Background command "a && b < c" completed')
})

test("wrappers: text between two wrappers is the user's and stays, a person's pasted notification or command stays as typed, an empty command shows nothing, and many wrappers parse in linear time", () => {
  const sandwich = "<system-reminder>a</system-reminder> please keep this <system-reminder>b</system-reminder>"
  expect(entryOf({ type: "user", message: { role: "user", content: sandwich } })).toEqual({ from: "user", text: sandwich })
  const pasted = "<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>"
  expect(entryOf({ type: "user", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: pasted } })).toEqual({ from: "user", text: pasted })
  expect(entryOf({ type: "user", origin: { kind: "human" }, promptSource: "typed", message: { role: "user", content: "<command-name>/model</command-name>" } })).toEqual({ from: "user", text: "<command-name>/model</command-name>" })
  expect(entryOf({ type: "user", origin: { kind: "human" }, turnOrigin: "human", message: { role: "user", content: "<command-message>lead</command-message>\n<command-name>/lead</command-name>\n<command-args>go</command-args>" } })).toEqual({ from: "user", text: "/lead go", command: true })
  expect(entryOf({ type: "user", turnOrigin: "human", message: { role: "user", content: "<bash-stdout></bash-stdout><bash-stderr>retired</bash-stderr>" } })).toEqual({ from: "system", text: "retired" })
  expect(entryOf({ type: "user", turnOrigin: "human", message: { role: "user", content: "<bash-input>ls</bash-input><bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>" } })).toEqual({ from: "user", text: "!ls", command: true })
  expect(entryOf({ type: "user", turnOrigin: "human", message: { role: "user", content: [{ type: "text", text: "<system-reminder>only a pasted reminder</system-reminder>" }] } })).toEqual({ from: "user", text: "<system-reminder>only a pasted reminder</system-reminder>" })
  expect(entryOf({ type: "user", turnOrigin: "human", message: { role: "user", content: [{ type: "text", text: "<system-reminder>r</system-reminder>" }, { type: "text", text: "typed" }] } })).toEqual({ from: "user", text: "typed" })
  expect(entryOf({ type: "user", message: { role: "user", content: "<command-name></command-name><command-args>x</command-args>" } })).toBeUndefined()
  expect(entryOf({ type: "user", message: { role: "user", content: "<bash-input></bash-input>" } })).toBeUndefined()
  const many = `${"<system-reminder>x</system-reminder>".repeat(20000)} tail`
  const started = performance.now()
  expect(entryOf({ type: "user", message: { role: "user", content: many } })).toEqual({ from: "user", text: many })
  expect(performance.now() - started).toBeLessThan(1000)
})

test("a notification delivered queued and then persisted with the same id is one note, live and in the history", () => {
  const prompt = "<task-notification><task-id>a7</task-id><status>completed</status><summary>Agent \"Once\" finished</summary></task-notification>"
  const both: Line[] = [
    { type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", source_uuid: "same", prompt } },
    { type: "user", uuid: "same", turnOrigin: "task_notification", message: { role: "user", content: prompt } },
  ]
  expect(historyOf(both)).toEqual([{ from: "system", text: 'Subagent "Once" finished', harnessId: "same" }])
  expect(translateLines(initialTail(), "s1", both, 1).events).toEqual([{ type: "agentNote", agentRef: "s1", text: 'Subagent "Once" finished', harnessId: "same" }])
})

test("task endings: an older or timeless notice never replaces a newer one, two quoted notifications with text between them stay a user message, an unknown status is no ending, and literal entities in a command survive", () => {
  const notice = (status: string, at: string) => ({ type: "user", timestamp: at, turnOrigin: "task_notification", message: { role: "user", content: `<task-notification><task-id>a5</task-id><status>${status}</status></task-notification>` } })
  expect(endsIn([notice("completed", "2026-12-20T10:00:10.000Z"), notice("failed", "2026-12-20T10:00:05.000Z")]).a5!.status).toBe("completed")
  expect(endsIn([notice("failed", "2026-12-20T10:00:05.000Z"), notice("completed", "not a date")]).a5!.status).toBe("failed")
  expect(laterEnds({ a5: { id: "a5", status: "failed", at: 20 } }, { a5: { id: "a5", status: "completed", at: 10 } }).a5!.status).toBe("failed")
  expect(laterEnds({ a5: { id: "a5", status: "failed", at: 10 } }, { a5: { id: "a5", status: "completed", at: 20 } }).a5!.status).toBe("completed")
  const compare = "<task-notification><task-id>a1</task-id><status>failed</status></task-notification>\nCompare these\n<task-notification><task-id>a2</task-id><status>completed</status></task-notification>"
  expect(entryOf({ type: "user", message: { role: "user", content: compare } })).toEqual({ from: "user", text: compare })
  expect(taskNote("<task-notification><task-id>a3</task-id><status>toString</status></task-notification>")).toEqual({ text: "Background task toString" })
  expect(entryOf({ type: "user", message: { role: "user", content: "<bash-input>echo a &amp;&amp; b</bash-input>" } })).toEqual({ from: "user", text: "!echo a &amp;&amp; b", command: true })
})

test("a background command a subagent started reports in the subagent's transcript as a meta entry, and shows as a note there", () => {
  const line: Line = {
    type: "user",
    isSidechain: true,
    isMeta: true,
    origin: { kind: "task-notification", producer: "session-task" },
    uuid: "meta-1",
    timestamp: "2026-12-20T10:00:40.000Z",
    message: { role: "user", content: "[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n<task-notification>\n<task-id>b8</task-id>\n<status>completed</status>\n<summary>Background command \"Sleep 25 seconds then echo counted, in background\" completed (exit code 0)</summary>\n</task-notification>" },
  }
  expect(historyOf([line])).toEqual([{ from: "system", text: 'Background command "Sleep 25 seconds then echo counted, in background" completed (exit code 0)', harnessId: "meta-1" }])
  expect(entryOf({ ...line, origin: undefined })).toBeUndefined()
})

test("the same notice read twice under one entry id keeps its first time, and the latest real reply of a transcript is found", () => {
  const prompt = "<task-notification><task-id>a6</task-id><status>completed</status></task-notification>"
  const queued: Line = { type: "attachment", timestamp: "2026-12-20T10:00:01.000Z", attachment: { type: "queued_command", commandMode: "task-notification", source_uuid: "same", prompt } }
  const persisted: Line = { type: "user", uuid: "same", timestamp: "2026-12-20T10:00:09.000Z", turnOrigin: "task_notification", message: { role: "user", content: prompt } }
  expect(endsIn([queued, persisted]).a6).toEqual({ id: "a6", status: "completed", at: Date.parse("2026-12-20T10:00:01.000Z"), key: "same" })
  expect(laterEnds(endsIn([queued]), endsIn([persisted])).a6!.at).toBe(Date.parse("2026-12-20T10:00:01.000Z"))
  const reply = (at: string, model = "example-small-1"): Line => ({ type: "assistant", timestamp: at, message: { model, content: [] } })
  expect(lastReply([reply("2026-12-20T10:00:05.000Z"), reply("2026-12-20T10:00:03.000Z"), reply("2026-12-20T10:00:09.000Z", "<synthetic>"), persisted])).toBe(Date.parse("2026-12-20T10:00:05.000Z"))
  expect(lastReply([persisted])).toBeUndefined()
})

test("the CLI starting to compact becomes the compacting activity, and the status that ends it adds nothing", () => {
  expect(translateStream(initialStream(), "s1", { type: "system", subtype: "status", status: "compacting", session_id: "s1" }).events).toEqual([{ type: "agentActivity", agentRef: "s1", activity: "compacting the conversation", kind: "compacting" }])
  expect(translateStream(initialStream(), "s1", { type: "system", subtype: "status", status: null, compact_result: "success", session_id: "s1" }).events).toEqual([])
})

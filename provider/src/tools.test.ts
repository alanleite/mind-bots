import { expect, test } from "bun:test"
import { keepMapMessages, maskInput, mcpName, mergeTools, redact, toolCall, toolSummary } from "./tools"
import { toolLimits, type Message, type ToolCall } from "../../core"

test("secrets in commands and output are masked, the rest stays readable", () => {
  expect(redact("curl -s -u opencode:hunter2 http://127.0.0.1:4096/api")).toBe("curl -s -u *** http://127.0.0.1:4096/api")
  expect(redact("API_TOKEN=abc123 bun run deploy")).toBe("API_TOKEN=*** bun run deploy")
  expect(redact('curl -H "Authorization: Bearer abc.def.ghi" https://example.com')).toBe('curl -H "Authorization: Bearer ***" https://example.com')
  expect(redact("git clone https://user:pass@example.com/app.git")).toBe("git clone https://***@example.com/app.git")
  expect(redact('{"password": "s3cret", "user": "a"}')).toBe('{"password": "***", "user": "a"}')
  const fake = (prefix: string) => `${prefix}${"x".repeat(20)}`
  expect(redact(`key ${fake("sk-")} and ${fake("ghp_")}`)).toBe("key *** and ***")
  expect(redact('for f in *.ts; do echo "$f"; done && cd front && env | grep MV_')).toBe('for f in *.ts; do echo "$f"; done && cd front && env | grep MV_')
})

test("a shell call keeps the whole command, one line in the summary and in full in the detail", () => {
  const call = toolCall({ id: "c1", kind: "command", name: "bash", input: { command: "cd front &&\n  bun test", description: "Run the front tests" }, state: "done", exit: 0, output: "3 pass" })
  expect(call).toEqual({ id: "c1", kind: "command", name: "bash", summary: "cd front && bun test", description: "Run the front tests", detail: "cd front &&\n  bun test", output: "3 pass", exit: 0, state: "done" })
  expect(toolCall({ id: "c2", kind: "command", name: "bash", input: { command: "ls" }, state: "running" })).toEqual({ id: "c2", kind: "command", name: "bash", summary: "ls", state: "running" })
})

test("summaries per kind: file path, pattern and path, URL, subagent description, MCP server and tool", () => {
  expect(toolSummary("file", "read", { filePath: "/home/user/app/src/main.ts" })).toBe("/home/user/app/src/main.ts")
  expect(toolSummary("file", "grep", { pattern: "TODO", path: "/home/user/app" })).toBe("TODO · /home/user/app")
  expect(toolSummary("file", "Glob", { pattern: "**/*.ts" })).toBe("**/*.ts")
  expect(toolSummary("web", "webfetch", { url: "https://example.com/docs" })).toBe("https://example.com/docs")
  expect(toolSummary("delegating", "task", { description: "Translate modal.ts", prompt: "long" })).toBe("Translate modal.ts")
  expect(toolSummary("other", "mcp__browser__take_screenshot", { pageId: 1 })).toBe("browser · take_screenshot")
  expect(mcpName("mcp__chrome_devtools__click")).toEqual({ server: "chrome_devtools", tool: "click" })
  expect(mcpName("bash")).toBeNull()
})

test("secrets in named arguments, URLs, flags and JSON keys never reach any displayed field", () => {
  expect(redact('{"access_token": "abc", "refresh_token": "def"}')).toBe('{"access_token": "***", "refresh_token": "***"}')
  expect(redact("login --password hunter2 --user a")).toBe("login --password *** --user a")
  expect(toolSummary("other", "login", { password: "hunter2" })).toBe("password: ***")
  expect(toolSummary("web", "webfetch", { url: "https://example.com/cb?token=abc123" })).toBe("https://example.com/cb?token=***")
  expect(toolSummary("file", "read", { filePath: "/home/user/app/.env", api_key: "zzz" })).toBe("/home/user/app/.env")
  expect(toolSummary("delegating", "task", { description: "deploy with API_TOKEN=abc" })).toBe("deploy with API_TOKEN=***")
  expect(maskInput({ nested: { secret: "x", plain: "y" } })).toEqual({ nested: { secret: "***", plain: "y" } })
  expect(toolCall({ id: "c", kind: "command", name: "bash", input: { command: "ls", description: "use TOKEN=abc" }, state: "done" }).description).toBe("use TOKEN=***")
})

test("a long single-line command keeps its full text in the detail", () => {
  const long = `echo ${"a".repeat(toolLimits.summary + 50)}`
  expect(toolCall({ id: "c", kind: "command", name: "bash", input: { command: long }, state: "done" }).detail).toBe(long)
})

test("tool changes seen while a history loads are merged into it by call id, never moving a finished call back", () => {
  const msg = (id: string, state: ToolCall["state"], output?: string): Message => ({ from: "tool", text: id, tool: { id, kind: "command", name: "bash", summary: id, state, ...(output ? { output } : {}) } })
  const loaded: Message[] = [{ from: "user", text: "go" }, msg("a", "running"), msg("b", "done", "ok")]
  const fresh: Message[] = [msg("a", "running"), msg("a", "done", "fine"), msg("b", "running"), msg("c", "running"), { from: "agent", text: "next" }]
  expect(mergeTools(loaded, fresh)).toEqual([{ from: "user", text: "go" }, msg("a", "done", "fine"), msg("b", "done", "ok"), msg("c", "running"), { from: "agent", text: "next" }])
})

test("a reloaded history keeps the requests, answers and notes only the map knows, each before the message that followed it", () => {
  const bash = toolCall({ id: "t1", kind: "command", name: "Bash", input: { command: "touch a" }, state: "done", exit: 0, output: "" })
  const asked: Message = { from: "agent", text: "Bash: touch a", request: { id: "r1", kind: "permission" } }
  const answer: Message = { from: "user", text: "allow", answerTo: "r1" }
  const note: Message = { from: "system", text: "The turn was interrupted." }
  const pending: Message = { from: "agent", text: "Bash: rm b", request: { id: "r2", kind: "permission" } }
  const stored: Message[] = [{ from: "user", text: "go" }, asked, answer, { from: "tool", text: bash.summary, tool: bash }, { from: "agent", text: "OK" }, note, { from: "user", text: "again" }, pending]
  const loaded: Message[] = [{ from: "user", text: "go", harnessId: "u1" }, { from: "tool", text: bash.summary, tool: bash }, { from: "agent", text: "OK" }, { from: "user", text: "again", harnessId: "u2" }, pending]
  expect(keepMapMessages(stored, loaded)).toEqual([loaded[0]!, asked, answer, loaded[1]!, loaded[2]!, note, loaded[3]!, pending])
})

test("a note the history already has is not repeated, and a note with nothing after it goes to the end", () => {
  const note: Message = { from: "system", text: "The turn was interrupted." }
  const stored: Message[] = [{ from: "agent", text: "A" }, note, { from: "agent", text: "B" }, note]
  const loaded: Message[] = [{ from: "agent", text: "A" }, note, { from: "agent", text: "B" }]
  expect(keepMapMessages(stored, loaded)).toEqual([...loaded, note])
  expect(keepMapMessages([], loaded)).toEqual(loaded)
})

test("a completed approval stays before the open request that followed it, and a note the history has by id is neither repeated nor misplaced", () => {
  const done: Message = { from: "agent", text: "Bash: touch a", request: { id: "r1", kind: "permission" } }
  const answer: Message = { from: "user", text: "allow", answerTo: "r1" }
  const open: Message = { from: "agent", text: "Bash: touch b", request: { id: "r2", kind: "permission" } }
  const note: Message = { from: "system", text: "The turn was interrupted.", harnessId: "u9" }
  const stored: Message[] = [{ from: "user", text: "go" }, done, answer, open, note, { from: "agent", text: "after" }]
  const loaded: Message[] = [{ from: "user", text: "go", harnessId: "u1" }, note, { from: "agent", text: "after" }, open]
  expect(keepMapMessages(stored, loaded)).toEqual([loaded[0]!, done, answer, note, loaded[2]!, open])
})

test("a note the history has by id is recognized wherever the history puts it", () => {
  const note: Message = { from: "system", text: "The turn was interrupted.", harnessId: "u9" }
  const stored: Message[] = [{ from: "agent", text: "partial" }, { from: "agent", text: "reply" }, note]
  const loaded: Message[] = [{ from: "agent", text: "partial" }, note, { from: "agent", text: "reply" }]
  expect(keepMapMessages(stored, loaded)).toEqual(loaded)
})

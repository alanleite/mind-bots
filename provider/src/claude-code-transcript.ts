import type { ActivityKind, AgentTask, ToolCall } from "../../core/index"
import type { FileData, HarnessMessage, ProviderEvent, RequestKind } from "./contract"
import { listedFiles, noFiles, withMissing, withPaths, type LocalFiles } from "./local-files"
import type { ModeInfo, ModelInfo } from "./provider"
import { textMentions, type Mention } from "./references"
import { toolCall } from "./tools"
import { toolKind, toolLabel } from "./translate"

export type Line = Record<string, any>

export type SessionSummary = {
  cwd?: string
  via?: string
  created?: number
  updated?: number
  title?: string
  model?: string
  reasoning?: string
  mode?: string
  tokens?: number
}

export type PendingTool = { name: string; kind: ActivityKind; input: Record<string, any> }

export type TailState = {
  customTitle: boolean
  texts: Record<string, number>
  users: string[]
  tools: Record<string, PendingTool>
  model?: string
  reasoning?: string
  mode?: string
}

export type StreamRequest = { tool: string; input: Record<string, any>; agent: string; text: string; note?: string; suggestions?: Line[] }

export const bypass = "bypassPermissions"

export const claudeModes: ModeInfo[] = [
  { ref: "default", title: "Ask before actions", description: "Asks before each tool that needs permission" },
  { ref: "acceptEdits", title: "Accept edits", description: "Edits files in the working folders without asking; still asks before other tools" },
  { ref: "plan", title: "Plan", description: "Reads and plans without changing anything" },
  { ref: "auto", title: "Auto", description: "Claude Code decides which actions are safe to run without asking and blocks risky ones" },
  { ref: "dontAsk", title: "Don't ask", description: "Never asks: anything not already allowed is denied" },
  { ref: bypass, title: "Bypass permissions", description: "Runs every tool without asking, including commands and edits outside the folder", danger: true },
]

const shellWords = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "time", "!", "{", "}", "[[", "coproc"])

const simpleCommand = (part: string) => /^[A-Za-z0-9_./:=,@%+-]+( [A-Za-z0-9_./:=,@%+-]+)*$/.test(part) && !shellWords.has(part.split(" ")[0]!)

const commandParts = (rule: Line): Line[] => {
  if (rule?.toolName !== "Bash" || typeof rule.ruleContent !== "string") return [rule]
  const parts = rule.ruleContent.trim().split(/ *(?:&&|\|\||;|\|) */)
  return parts.length > 1 && parts.every(simpleCommand) ? [rule, ...parts.map((part: string) => ({ toolName: "Bash", ruleContent: part }))] : [rule]
}

export const grantable = (raw: unknown): Line[] => {
  const all = (Array.isArray(raw) ? raw : []).filter((item: unknown): item is Line => item !== null && typeof item === "object")
  const rules = all
    .filter((item) => item.type === "addRules" && item.behavior === "allow" && Array.isArray(item.rules) && item.rules.length > 0)
    .map((item) => ({ ...item, rules: item.rules.flatMap(commandParts) }))
  return rules.length > 0 ? rules : all.filter((item) => item.type === "addDirectories" && Array.isArray(item.directories) && item.directories.length > 0)
}


export const openFor = (state: StreamState, agent: string): boolean => Object.values(state.requests).some((request) => request.agent === agent)

export type StreamState = {
  message?: string
  blocks: Record<number, string>
  ordinals: Record<string, number>
  texts: Record<string, string>
  requests: Record<string, StreamRequest>
  background: number
}

export const parseLines = (text: string): Line[] =>
  text.split("\n").flatMap((line) => {
    if (line.trim() === "") return []
    try {
      const value = JSON.parse(line)
      return value !== null && typeof value === "object" && !Array.isArray(value) ? [value as Line] : []
    } catch {
      return []
    }
  })

export const projectDir = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-")

export const subagentRef = (session: string, agent: string) => `${session}:${agent}`

export const splitRef = (ref: string): { session: string; agent?: string } => {
  const at = ref.indexOf(":")
  return at < 0 ? { session: ref } : { session: ref.slice(0, at), agent: ref.slice(at + 1) }
}

const modeOf = (line: Line): string | undefined => (line.type === "user" && typeof line.permissionMode === "string" && line.permissionMode !== "" ? line.permissionMode : undefined)

const timeOf = (line: Line) => (typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN)

const interruption = /^\[Request interrupted by user/

export const interruptedNote = "The turn was interrupted."

const filler = (line: Line, text: string) => line.message?.model === "<synthetic>" && text.trim() === "No response requested."

const blocks = (content: unknown): Line[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.filter((block) => block !== null && typeof block === "object") : []

const joined = (content: unknown) =>
  blocks(content)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")

export const userText = (line: Line): string | undefined => {
  if (line.type === "attachment") {
    if (line.attachment?.type !== "queued_command") return undefined
    const text = joined(line.attachment.prompt)
    return text.trim() === "" ? undefined : text
  }
  if (!plainUser(line)) return undefined
  const text = joined(line.message?.content)
  return text.trim() === "" || interruption.test(text.trim()) ? undefined : text
}

const plainUser = (line: Line) =>
  line.type === "user" &&
  line.isMeta !== true &&
  line.turnOrigin !== "task_notification" &&
  line.promptSource !== "system" &&
  !blocks(line.message?.content).some((block) => block.type === "tool_result")

const claudeImages = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

const pdf = "application/pdf"

export const inlineFile = (file: FileData) => claudeImages.has(file.mime) || file.mime === pdf

const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64")

export const userContent = (text: string, files: FileData[], paths: string[]) => {
  if (files.length === 0) return text
  const said = withPaths(text, paths)
  return [
    ...(said !== "" ? [{ type: "text", text: said }] : []),
    ...files.flatMap((file) =>
      claudeImages.has(file.mime)
        ? [{ type: "image", source: { type: "base64", media_type: file.mime, data: base64(file.data) } }]
        : file.mime === pdf
          ? [{ type: "document", source: { type: "base64", media_type: pdf, data: base64(file.data) }, title: file.name }]
          : [],
    ),
  ]
}

const mediaFile = (block: Line): (FileData | string)[] => {
  const source = block.source
  if ((block.type !== "image" && block.type !== "document") || source?.type !== "base64" || typeof source.data !== "string") return []
  const mime = String(source.media_type ?? "")
  const name = block.type === "document" ? (typeof block.title === "string" && block.title !== "" ? block.title : "document.pdf") : `image.${mime.split("/")[1] ?? "png"}`
  if (block.type === "image" ? !claudeImages.has(mime) : mime !== pdf) return [name]
  return [{ name, mime, data: new Uint8Array(Buffer.from(source.data, "base64")) }]
}

export const userMessage = (line: Line, local: LocalFiles = noFiles): { text: string; files: FileData[] } | undefined => {
  const raw = userText(line)
  const media = plainUser(line) ? blocks(line.message?.content).flatMap(mediaFile) : []
  if (raw === undefined && media.length === 0) return undefined
  const listed = listedFiles(raw ?? "", local)
  return withMissing(listed.text, [...media, ...listed.files])
}

const userId = (line: Line): string | undefined =>
  line.type === "attachment" ? (typeof line.attachment?.source_uuid === "string" ? line.attachment.source_uuid : undefined) : typeof line.uuid === "string" ? line.uuid : undefined

const tokensOf = (usage: Line | undefined) =>
  usage ? (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.output_tokens ?? 0) : undefined

const shortTitle = (text: string) => {
  const line = text.trim().split("\n")[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

export const summarize = (head: Line[], tail: Line[]): SessionSummary => {
  const all = [...head, ...tail]
  const last = <T>(pick: (line: Line) => T | undefined): T | undefined => {
    for (let index = all.length - 1; index >= 0; index--) {
      const value = pick(all[index]!)
      if (value !== undefined) return value
    }
    return undefined
  }
  const first = <T>(pick: (line: Line) => T | undefined): T | undefined => {
    for (const line of all) {
      const value = pick(line)
      if (value !== undefined) return value
    }
    return undefined
  }
  const custom = last((line) => (line.type === "custom-title" && typeof line.customTitle === "string" && line.customTitle.trim() !== "" ? line.customTitle.trim() : undefined))
  const ai = last((line) => (line.type === "ai-title" && typeof line.aiTitle === "string" && line.aiTitle.trim() !== "" ? line.aiTitle.trim() : undefined))
  const prompt = first((line) => userText(line))
  const assistant = last((line) => (line.type === "assistant" && typeof line.message?.model === "string" && line.message.model !== "<synthetic>" ? line : undefined))
  const created = first((line) => (Number.isNaN(timeOf(line)) ? undefined : timeOf(line)))
  const updated = last((line) => (Number.isNaN(timeOf(line)) ? undefined : timeOf(line)))
  const title = custom ?? ai ?? (prompt !== undefined ? shortTitle(prompt) : undefined)
  const cwd = first((line) => (typeof line.cwd === "string" ? line.cwd : undefined))
  const via = first((line) => (typeof line.entrypoint === "string" ? line.entrypoint : undefined))
  const mode = last(modeOf)
  return {
    ...(cwd !== undefined ? { cwd } : {}),
    ...(via !== undefined ? { via } : {}),
    ...(created !== undefined ? { created } : {}),
    ...(updated !== undefined ? { updated } : {}),
    ...(title !== undefined && title !== "" ? { title } : {}),
    ...(assistant ? { model: assistant.message.model as string } : {}),
    ...(assistant && typeof assistant.effort === "string" ? { reasoning: assistant.effort as string } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(assistant && tokensOf(assistant.message.usage) !== undefined ? { tokens: tokensOf(assistant.message.usage) } : {}),
  }
}

export const tailOf = (text: string, fromStart: boolean): Line[] => parseLines(fromStart ? text : text.slice(text.indexOf("\n") + 1))

export const contextOf = (tokens: number, window: number) => Math.min(1, Math.round((tokens / window) * 10000) / 10000)

const toolName = (name: string) => (name.startsWith("mcp__") ? (name.split("__").at(-1) ?? name) : name)

export const toolActivity = (name: string, input: Record<string, any> | undefined): { kind: ActivityKind; activity: string } => {
  const plain = toolName(name)
  const lower = plain.toLowerCase()
  const kind = lower === "askuserquestion" ? "waiting" : lower === "todowrite" ? "other" : toolKind(lower)
  return { kind, activity: toolLabel(kind, input) ?? `using ${plain}` }
}

const taskStatus = (status: unknown): AgentTask["status"] => (status === "completed" ? "done" : status === "in_progress" ? "in_progress" : "pending")

export const todosOf = (input: Record<string, any> | undefined): AgentTask[] | undefined =>
  Array.isArray(input?.todos)
    ? input!.todos.flatMap((todo: Line) => (typeof todo?.content === "string" && todo.content.trim() !== "" ? [{ title: todo.content.trim(), status: taskStatus(todo.status) }] : []))
    : undefined

const resultText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((block) => block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string")
          .map((block) => block.text as string)
          .join("\n")
      : ""

const exitPrefix = /^Exit code (-?\d+)\n?/

const finished = (id: string, pending: PendingTool, result: Line): ToolCall => {
  const failed = result.is_error === true
  const raw = resultText(result.content)
  const exit = pending.kind === "command" ? exitPrefix.exec(raw) : null
  const output = exit ? raw.slice(exit[0].length) : raw
  return toolCall({
    id,
    kind: pending.kind,
    name: pending.name,
    input: pending.input,
    state: failed ? "failed" : "done",
    output,
    ...(exit ? { exit: Number(exit[1]) } : pending.kind === "command" && !failed ? { exit: 0 } : {}),
  })
}

const started = (id: string, pending: PendingTool): ToolCall => toolCall({ id, kind: pending.kind, name: pending.name, input: pending.input, state: "running" })

const isTodo = (name: string) => toolName(name) === "TodoWrite"

export const initialTail = (summary: SessionSummary = {}): TailState => ({
  customTitle: false,
  texts: {},
  users: [],
  tools: {},
  ...(summary.model !== undefined ? { model: summary.model } : {}),
  ...(summary.reasoning !== undefined ? { reasoning: summary.reasoning } : {}),
  ...(summary.mode !== undefined ? { mode: summary.mode } : {}),
})

export type TailResult = { state: TailState; events: ProviderEvent[]; title?: string; ended: boolean }

export const translateLines = (state: TailState, ref: string, lines: Line[], window: number, local: LocalFiles = noFiles): TailResult => {
  let current = state
  let title: string | undefined
  let ended = false
  const events: ProviderEvent[] = []
  for (const line of lines) {
    const mode = modeOf(line)
    if (mode !== undefined && mode !== current.mode) {
      current = { ...current, mode }
      events.push({ type: "agentModeChanged", agentRef: ref, mode })
    }
    if (line.type === "custom-title" && typeof line.customTitle === "string" && line.customTitle.trim() !== "") {
      current = { ...current, customTitle: true }
      title = line.customTitle.trim()
      continue
    }
    if (line.type === "ai-title" && typeof line.aiTitle === "string" && line.aiTitle.trim() !== "" && !current.customTitle) {
      title = line.aiTitle.trim()
      continue
    }
    const said = userMessage(line, local)
    if (said !== undefined) {
      const id = userId(line)
      if (id !== undefined && current.users.includes(id)) continue
      current = { ...current, users: id === undefined ? current.users : [...current.users.slice(-199), id] }
      events.push({ type: "userSaid", agentRef: ref, text: said.text, ...(said.files.length > 0 ? { files: said.files } : {}), ...(id !== undefined ? { harnessId: id } : {}) })
      continue
    }
    if (line.type === "user" && joined(line.message?.content).trim().match(interruption)) {
      ended = true
      events.push({ type: "agentNote", agentRef: ref, text: interruptedNote, ...(typeof line.uuid === "string" ? { harnessId: line.uuid } : {}) })
    }
    if (line.type === "user") {
      for (const block of blocks(line.message?.content)) {
        if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue
        const pending = current.tools[block.tool_use_id]
        if (!pending) continue
        const { [block.tool_use_id]: _, ...rest } = current.tools
        current = { ...current, tools: rest }
        events.push({ type: "agentTool", agentRef: ref, tool: finished(block.tool_use_id, pending, block) })
      }
    }
    if (line.type !== "assistant" || typeof line.message !== "object" || line.message === null) continue
    const message = line.message
    if (typeof message.model === "string" && message.model !== "<synthetic>") {
      const reasoning = typeof line.effort === "string" ? line.effort : undefined
      if (message.model !== current.model || reasoning !== current.reasoning) {
        const { reasoning: _, ...rest } = current
        current = { ...rest, model: message.model, ...(reasoning !== undefined ? { reasoning } : {}) }
        events.push({ type: "agentModelChanged", agentRef: ref, model: message.model, ...(reasoning !== undefined ? { reasoning } : {}) })
      }
    }
    const tokens = tokensOf(message.usage)
    if (tokens !== undefined && tokens > 0) events.push({ type: "agentContextChanged", agentRef: ref, contextUsed: contextOf(tokens, window) })
    for (const block of blocks(message.content)) {
      if (block.type === "thinking" || block.type === "redacted_thinking") events.push({ type: "agentActivity", agentRef: ref, activity: "thinking", kind: "thinking" })
      if (block.type === "text" && typeof block.text === "string") {
        const id = typeof message.id === "string" ? message.id : String(line.uuid ?? "")
        const ordinal = current.texts[id] ?? 0
        current = { ...current, texts: { ...Object.fromEntries(Object.entries(current.texts).slice(-50)), [id]: ordinal + 1 } }
        if (block.text.trim() !== "" && !filler(line, block.text)) events.push({ type: "agentSaid", agentRef: ref, text: block.text, messageId: `${id}:${ordinal}` })
      }
      if (block.type === "tool_use" && typeof block.name === "string") {
        const tasks = toolName(block.name) === "TodoWrite" ? todosOf(block.input) : undefined
        if (tasks) events.push({ type: "agentTasksChanged", agentRef: ref, tasks })
        else events.push({ type: "agentActivity", agentRef: ref, ...toolActivity(block.name, block.input) })
        if (!isTodo(block.name) && typeof block.id === "string") {
          const pending: PendingTool = { name: block.name, kind: toolActivity(block.name, block.input).kind, input: block.input !== null && typeof block.input === "object" ? block.input : {} }
          current = { ...current, tools: { ...Object.fromEntries(Object.entries(current.tools).slice(-99)), [block.id]: pending } }
          events.push({ type: "agentTool", agentRef: ref, tool: started(block.id, pending) })
        }
      }
    }
    if (message.stop_reason === "end_turn") ended = true
  }
  return { state: current, events, ...(title !== undefined ? { title } : {}), ended }
}

export const historyOf = (lines: Line[], local: LocalFiles = noFiles): HarnessMessage[] => {
  const users = new Set<string>()
  const messages: HarnessMessage[] = []
  const pending = new Map<string, { at: number; call: PendingTool }>()
  for (const line of lines) {
    const said = userMessage(line, local)
    if (said !== undefined) {
      const id = userId(line)
      if (id !== undefined && users.has(id)) continue
      if (id !== undefined) users.add(id)
      messages.push({ from: "user", text: said.text, ...(said.files.length > 0 ? { files: said.files } : {}), ...(id !== undefined ? { harnessId: id } : {}) })
      continue
    }
    if (line.type === "user") {
      if (joined(line.message?.content).trim().match(interruption)) messages.push({ from: "system", text: interruptedNote, ...(typeof line.uuid === "string" ? { harnessId: line.uuid } : {}) })
      for (const block of blocks(line.message?.content)) {
        if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue
        const found = pending.get(block.tool_use_id)
        if (!found) continue
        pending.delete(block.tool_use_id)
        const tool = finished(block.tool_use_id, found.call, block)
        messages[found.at] = { from: "tool", text: tool.summary, tool }
      }
      continue
    }
    if (line.type !== "assistant") continue
    for (const block of blocks(line.message?.content)) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "" && !filler(line, block.text)) messages.push({ from: "agent", text: block.text })
      if (block.type === "tool_use" && typeof block.name === "string" && typeof block.id === "string" && !isTodo(block.name)) {
        const call: PendingTool = { name: block.name, kind: toolActivity(block.name, block.input).kind, input: block.input !== null && typeof block.input === "object" ? block.input : {} }
        const tool = started(block.id, call)
        pending.set(block.id, { at: messages.length, call })
        messages.push({ from: "tool", text: tool.summary, tool })
      }
    }
  }
  return messages
}

export const mentionsOf = (lines: Line[], directory: string): Mention[] =>
  lines.flatMap((line, at): Mention[] => {
    const said = userText(line)
    if (said !== undefined) return textMentions(listedFiles(said, noFiles).text, at, directory)
    if (line.type !== "assistant") return []
    return blocks(line.message?.content).flatMap((block) => (block.type === "text" && typeof block.text === "string" ? textMentions(block.text, at, directory) : []))
  })

export const initialStream = (): StreamState => ({ blocks: {}, ordinals: {}, texts: {}, requests: {}, background: 0 })

const argumentLimit = 600

const clipped = (text: string) => (text.length > argumentLimit ? `${text.slice(0, argumentLimit - 1)}…` : text)

const textField = (input: Line, keys: string[]) => keys.map((key) => input[key]).find((value): value is string => typeof value === "string" && value.trim() !== "")

const argumentsOf = (input: Line, skip: string[]) => {
  const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !skip.includes(key)))
  return Object.keys(rest).length === 0 ? "" : JSON.stringify(rest)
}

const requestTarget = (tool: string, input: Line): string => {
  if (tool.startsWith("mcp__")) return argumentsOf(input, [])
  const pattern = textField(input, ["pattern"])
  const folder = textField(input, ["path"])
  if (pattern !== undefined) return folder !== undefined ? `${pattern} in ${folder}` : pattern
  return textField(input, ["command", "file_path", "notebook_path", "url", "query", "path", "prompt"]) ?? argumentsOf(input, ["description"])
}

const toolTitle = (request: Line) => {
  const name = String(request.tool_name ?? "")
  const shown = String(request.display_name ?? (name !== "" ? toolName(name) : "tool"))
  const server = name.startsWith("mcp__") ? name.split("__")[1] : undefined
  return server !== undefined && server !== "" ? `${shown} (MCP ${server})` : shown
}

export const requestText = (request: Line) => {
  if (request.tool_name === "AskUserQuestion" && Array.isArray(request.input?.questions))
    return request.input.questions
      .map((question: Line) => [String(question.question ?? ""), ...(Array.isArray(question.options) ? question.options.map((option: Line) => `- ${String(option.label ?? "")}`) : [])].join("\n"))
      .join("\n\n")
  const input: Line = request.input !== null && typeof request.input === "object" ? request.input : {}
  const target = clipped(requestTarget(String(request.tool_name ?? ""), input))
  return target === "" ? toolTitle(request) : `${toolTitle(request)}: ${target}`
}

export const requestNote = (request: Line): string | undefined => {
  if (request.tool_name === "AskUserQuestion") return undefined
  const description = typeof request.description === "string" ? request.description.trim() : ""
  const input: Line = request.input !== null && typeof request.input === "object" ? request.input : {}
  return description === "" || description === clipped(requestTarget(String(request.tool_name ?? ""), input)) ? undefined : description
}

export const requestKind = (tool: string): RequestKind => (tool === "AskUserQuestion" ? "question" : "permission")

export const translateStream = (state: StreamState, ref: string, message: Line): { state: StreamState; events: ProviderEvent[] } => {
  if (message.type === "stream_event" && message.parent_tool_use_id == null) {
    const event = message.event ?? {}
    if (event.type === "message_start" && typeof event.message?.id === "string") return { state: { ...state, message: event.message.id, blocks: {} }, events: [] }
    if (event.type === "content_block_start" && state.message !== undefined) {
      const type = event.content_block?.type
      if (type === "text") {
        const ordinal = state.ordinals[state.message] ?? 0
        const id = `${state.message}:${ordinal}`
        return {
          state: { ...state, blocks: { ...state.blocks, [event.index]: id }, ordinals: { ...state.ordinals, [state.message]: ordinal + 1 }, texts: { ...state.texts, [id]: "" } },
          events: [{ type: "agentActivity", agentRef: ref, activity: "responding", kind: "writing" }],
        }
      }
      if (type === "thinking" || type === "redacted_thinking") return { state, events: [{ type: "agentActivity", agentRef: ref, activity: "thinking", kind: "thinking" }] }
      return { state, events: [] }
    }
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string") {
      const id = state.blocks[event.index]
      if (id === undefined) return { state, events: [] }
      const text = (state.texts[id] ?? "") + event.delta.text
      return { state: { ...state, texts: { ...state.texts, [id]: text } }, events: [{ type: "agentTextPartial", agentRef: ref, messageId: id, text }] }
    }
    if (event.type === "content_block_stop") {
      const id = state.blocks[event.index]
      if (id === undefined) return { state, events: [] }
      const { [id]: _, ...texts } = state.texts
      return { state: { ...state, texts }, events: [] }
    }
    return { state, events: [] }
  }
  if (message.type === "control_request" && message.request?.subtype === "can_use_tool" && typeof message.request_id === "string") {
    const request = message.request
    const tool = String(request.tool_name ?? "")
    const agent = typeof request.agent_id === "string" && request.agent_id !== "" ? subagentRef(ref, request.agent_id) : ref
    const suggestions = grantable(request.permission_suggestions)
    const always = requestKind(tool) === "permission" && suggestions.length > 0
    const note = requestNote(request)
    return {
      state: { ...state, requests: { ...state.requests, [message.request_id]: { tool, input: request.input ?? {}, agent, text: requestText(request), ...(note ? { note } : {}), ...(always ? { suggestions } : {}) } } },
      events: [
        { type: "agentAsked", agentRef: agent, requestId: message.request_id, kind: requestKind(tool), text: requestText(request), ...(always ? { always: true as const } : {}), ...(note ? { note } : {}) },
        { type: "agentStateChanged", agentRef: agent, state: "waiting_user" },
        { type: "agentActivity", agentRef: agent, activity: tool === "AskUserQuestion" ? "waiting for an answer" : `waiting for permission: ${String(request.display_name ?? tool)}`, kind: "waiting" },
      ],
    }
  }
  if (message.type === "control_cancel_request" && typeof message.request_id === "string" && message.request_id in state.requests) {
    const { [message.request_id]: closed, ...requests } = state.requests
    const next = { ...state, requests }
    return {
      state: next,
      events: [{ type: "agentRequestClosed", agentRef: closed!.agent, requestId: message.request_id }, ...(openFor(next, closed!.agent) ? [] : [{ type: "agentStateChanged" as const, agentRef: closed!.agent, state: "working" as const }])],
    }
  }
  if (message.type === "system" && (message.subtype === "init" || message.subtype === "status") && typeof message.permissionMode === "string" && message.permissionMode !== "")
    return { state, events: [{ type: "agentModeChanged", agentRef: ref, mode: message.permissionMode }] }
  if (message.type === "system" && message.subtype === "background_tasks_changed" && Array.isArray(message.tasks)) return { state: { ...state, background: message.tasks.length }, events: [] }
  if (message.type === "assistant" && message.parent_tool_use_id == null && typeof message.message?.id === "string") return { state: { ...state, message: message.message.id }, events: [] }
  return { state, events: [] }
}

const stoppedNote = "The map's server stopped, which also stopped Claude Code (and any subagent still running)."

export const stopEvents = (ref: string, requests: Record<string, StreamRequest>, cut: boolean, active: string[], onMap: (agent: string) => boolean): ProviderEvent[] => {
  const open = Object.entries(requests).map(([requestId, request]): [string, string, string] => [requestId, onMap(request.agent) ? request.agent : ref, request.text.split("\n")[0]!])
  return [
    ...open.flatMap(([requestId, agent, text]): ProviderEvent[] => [
      { type: "agentRequestClosed", agentRef: agent, requestId },
      { type: "agentNote", agentRef: agent, text: `${stoppedNote} This request was waiting for you and was closed without an answer: ${text}` },
    ]),
    ...(cut ? [{ type: "agentNote" as const, agentRef: ref, text: `${stoppedNote} The turn did not finish and the reply in progress was lost; send a message to continue.` }] : []),
    ...[...new Set([...open.map(([, agent]) => agent), ...active, ref])].map((agentRef): ProviderEvent => ({ type: "agentStateChanged", agentRef, state: "idle" })),
  ]
}

export const sessionPermissions = (suggestions: Line[] = []): Line[] => suggestions.map((suggestion) => ({ ...suggestion, destination: "session" }))

export type Grants = { rules: string[]; dirs: string[] }

export const grantsOf = (updates: Line[], known: Grants = { rules: [], dirs: [] }): Grants =>
  updates.reduce<Grants>((grants, update) => {
    if (update.type === "addRules" && update.behavior === "allow" && Array.isArray(update.rules)) {
      const rules = update.rules.flatMap((rule: Line) =>
        typeof rule?.toolName === "string" && rule.toolName !== "" ? [typeof rule.ruleContent === "string" && rule.ruleContent !== "" ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName] : [],
      )
      return { ...grants, rules: [...new Set([...grants.rules, ...rules])] }
    }
    if (update.type === "addDirectories" && Array.isArray(update.directories))
      return { ...grants, dirs: [...new Set([...grants.dirs, ...update.directories.filter((dir: unknown) => typeof dir === "string" && dir !== "")])] }
    return grants
  }, known)

export const grantSettings = (grants: Grants) => ({ permissions: { allow: grants.rules, additionalDirectories: grants.dirs } })

export const grantArgs = (grants: Grants | undefined): string[] => [...(grants && grants.rules.length > 0 ? ["--allowedTools", ...grants.rules] : []), ...(grants?.dirs ?? []).flatMap((dir) => ["--add-dir", dir])]

export const permissionReply = (request: { tool: string; input: Record<string, any>; suggestions?: Line[] }, kind: RequestKind, answer: string): Record<string, unknown> => {
  if (kind === "question") {
    const questions: Line[] = Array.isArray(request.input.questions) ? request.input.questions : []
    return { behavior: "allow", updatedInput: { ...request.input, answers: Object.fromEntries(questions.map((question) => [String(question.question ?? ""), answer])) } }
  }
  if (answer === "always") return { behavior: "allow", updatedInput: request.input, updatedPermissions: sessionPermissions(request.suggestions) }
  return answer === "allow" ? { behavior: "allow", updatedInput: request.input } : { behavior: "deny", message: "denied by User on the map" }
}

export const claudeModels = (response: Line | undefined): ModelInfo[] => {
  const seen = new Set<string>()
  return (Array.isArray(response?.models) ? response!.models : []).flatMap((entry: Line): ModelInfo[] => {
    const ref = typeof entry.resolvedModel === "string" ? entry.resolvedModel : typeof entry.value === "string" ? entry.value : undefined
    if (ref === undefined || entry.value === "default" || seen.has(ref)) return []
    seen.add(ref)
    return [{ ref, title: typeof entry.displayName === "string" ? entry.displayName : ref, reasoning: Array.isArray(entry.supportedEffortLevels) ? entry.supportedEffortLevels.filter((level: unknown) => typeof level === "string") : [] }]
  })
}

export type Running = { pid: number; status: string; via?: string }

export const registryOf = (entries: Line[], alive: (pid: number) => boolean): Map<string, Running> =>
  new Map(
    entries.flatMap((entry): [string, Running][] =>
      typeof entry.sessionId === "string" && typeof entry.pid === "number" && alive(entry.pid)
        ? [[entry.sessionId, { pid: entry.pid, status: typeof entry.status === "string" ? entry.status : "busy", ...(typeof entry.entrypoint === "string" ? { via: entry.entrypoint } : {}) }]]
        : [],
    ),
  )

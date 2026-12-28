import type { ActivityKind, AgentState, AgentTask, ToolCall, ToolState } from "../../core/index"
import { contextOf, type Line } from "./claude-code-transcript"
import type { FileData, HarnessMessage, ProviderEvent, RequestKind } from "./contract"
import type { ModelInfo } from "./provider"
import { toolCall } from "./tools"
import { toolLabel } from "./translate"

export const mapClient = "mv:"

export const sourceKinds = ["cli", "vscode", "exec", "appServer", "unknown", "subAgentThreadSpawn"]

const shortTitle = (text: string) => {
  const line = text.trim().split("\n")[0]!.trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

export const threadParent = (thread: Line): string | undefined => (typeof thread.parentThreadId === "string" && thread.parentThreadId !== "" ? thread.parentThreadId : undefined)

export const threadTitle = (thread: Line): string | undefined => {
  const named = typeof thread.name === "string" ? thread.name.trim() : ""
  if (named !== "") return named
  const nickname = typeof thread.agentNickname === "string" ? thread.agentNickname.trim() : ""
  if (threadParent(thread) !== undefined && nickname !== "") return nickname
  const preview = typeof thread.preview === "string" ? shortTitle(thread.preview) : ""
  return preview === "" ? undefined : preview
}

export const threadVia = (thread: Line): string | undefined => (typeof thread.source === "string" ? thread.source : undefined)

export const threadLoaded = (thread: Line): boolean => typeof thread.status?.type === "string" && thread.status.type !== "notLoaded"

export const statusState = (status: Line | undefined): AgentState => (status?.type === "active" ? "working" : "idle")

export const threadTime = (thread: Line): number | undefined => {
  const seconds = typeof thread.updatedAt === "number" ? thread.updatedAt : typeof thread.createdAt === "number" ? thread.createdAt : undefined
  return seconds === undefined ? undefined : seconds * 1000
}

export const threadCreated = (thread: Line): number | undefined => (typeof thread.createdAt === "number" ? thread.createdAt * 1000 : undefined)

export const codexModels = (entries: Line[]): ModelInfo[] => {
  const seen = new Set<string>()
  return entries.flatMap((entry): ModelInfo[] => {
    if (typeof entry.id !== "string" || entry.hidden === true || seen.has(entry.id)) return []
    seen.add(entry.id)
    const levels: Line[] = Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : []
    return [
      {
        ref: entry.id,
        title: typeof entry.displayName === "string" && entry.displayName !== "" ? entry.displayName : entry.id,
        reasoning: levels.flatMap((level) => (typeof level?.reasoningEffort === "string" ? [level.reasoningEffort] : [])),
      },
    ]
  })
}

const userText = (item: Line): string =>
  (Array.isArray(item.content) ? item.content : [])
    .filter((part: Line) => part?.type === "text" && typeof part.text === "string")
    .map((part: Line) => part.text as string)
    .join("\n")

export const attachedHeader = "Attached files (open them from these paths):"

const codexImages = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export const imageInput = (file: FileData) => codexImages.has(file.mime)

export const turnInput = (text: string, files: FileData[], paths: string[]) => {
  const said = [text, paths.length > 0 ? [attachedHeader, ...paths.map((path) => `- ${path}`)].join("\n") : ""].filter((part) => part.trim() !== "").join("\n\n")
  return [
    ...(said !== "" ? [{ type: "text", text: said, text_elements: [] }] : []),
    ...files.filter(imageInput).map((file) => ({ type: "image", url: `data:${file.mime};base64,${Buffer.from(file.data).toString("base64")}` })),
  ]
}

export type LocalFiles = { folders: string[]; read: (path: string) => FileData | undefined }

const noFiles: LocalFiles = { folders: [], read: () => undefined }

const baseName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

const dataImage = (url: string): FileData | undefined => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  if (!match || !codexImages.has(match[1]!)) return undefined
  return { name: `image.${match[1]!.split("/")[1]}`, mime: match[1]!, data: new Uint8Array(Buffer.from(match[2]!, "base64")) }
}

export const userContent = (item: Line, local: LocalFiles = noFiles): { text: string; files: FileData[] } => {
  const raw = userText(item)
  const at = raw.lastIndexOf(attachedHeader)
  const tail = at < 0 ? [] : raw.slice(at + attachedHeader.length).split("\n").filter((line) => line.trim() !== "")
  const listed = tail.length > 0 && tail.every((line) => line.startsWith("- ")) ? tail.map((line) => line.slice(2)) : []
  const text = listed.length > 0 ? raw.slice(0, at).trimEnd() : raw
  const images = (Array.isArray(item.content) ? item.content : []).flatMap((part: Line): (FileData | string)[] => {
    if (part?.type === "image" && typeof part.url === "string") return [dataImage(part.url) ?? "image"]
    if (part?.type === "localImage" && typeof part.path === "string") {
      const file = /\.(png|jpe?g|gif|webp)$/i.test(part.path) ? local.read(part.path) : undefined
      return [file && imageInput(file) ? file : baseName(part.path)]
    }
    return []
  })
  const attached = listed.map((path) => (local.folders.some((folder) => folder !== "" && path.startsWith(`${folder}/`)) && !path.includes("/../") ? local.read(path) : undefined) ?? baseName(path))
  const all = [...images, ...attached]
  const missing = all.flatMap((entry) => (typeof entry === "string" ? [`[attachment unavailable: ${entry}]`] : []))
  return { text: [text, ...missing].filter((part) => part.trim() !== "").join("\n"), files: all.flatMap((entry) => (typeof entry === "string" ? [] : [entry])) }
}

export const innerCommand = (item: Line): string => {
  const action = Array.isArray(item.commandActions) ? item.commandActions.find((entry: Line) => typeof entry?.command === "string" && entry.command !== "") : undefined
  if (action) return action.command
  const command = typeof item.command === "string" ? item.command : ""
  return command.match(/^\S*\/(?:zsh|bash|sh) -l?c '([\s\S]*)'$/)?.[1] ?? command
}

const shortPath = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/") || path

export const itemActivity = (item: Line): { kind: ActivityKind; activity: string } | undefined => {
  switch (item.type) {
    case "reasoning":
      return { kind: "thinking", activity: "thinking" }
    case "agentMessage":
      return { kind: "writing", activity: "responding" }
    case "commandExecution":
      return { kind: "command", activity: toolLabel("command", { command: innerCommand(item) }) ?? "command" }
    case "fileChange": {
      const path = Array.isArray(item.changes) ? item.changes.find((change: Line) => typeof change?.path === "string")?.path : undefined
      return { kind: "file", activity: path ? shortPath(path) : "editing files" }
    }
    case "imageView":
      return { kind: "file", activity: typeof item.path === "string" ? shortPath(item.path) : "viewing image" }
    case "webSearch":
      return { kind: "web", activity: toolLabel("web", { query: item.query ?? undefined, ...(typeof item.action?.url === "string" ? { url: item.action.url } : {}) }) ?? "searching the web" }
    case "collabAgentToolCall":
      return { kind: "delegating", activity: "subagent" }
    case "mcpToolCall":
    case "dynamicToolCall":
      return { kind: "other", activity: `using ${String(item.tool ?? "tool")}` }
    case "contextCompaction":
      return { kind: "other", activity: "compacting the conversation" }
    default:
      return undefined
  }
}

const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined)

const toolState = (item: Line, completed: boolean, failed = false): ToolState => (item.status === "inProgress" || (item.status === undefined && !completed) ? "running" : failed || item.status === "failed" || item.status === "declined" ? "failed" : "done")

const contentText = (content: unknown): string | undefined => {
  if (!Array.isArray(content)) return undefined
  const parts = content.flatMap((part: Line) => (typeof part?.text === "string" ? [part.text] : part === undefined || part === null ? [] : [JSON.stringify(part)]))
  return parts.length > 0 ? parts.join("\n") : undefined
}

const firstLine = (text: string | undefined) => text?.trim().split("\n")[0]?.trim()

export const itemTool = (item: Line, completed = true): ToolCall | undefined => {
  const id = nonEmpty(item?.id)
  if (id === undefined) return undefined
  switch (item.type) {
    case "commandExecution": {
      const exit = Number.isInteger(item.exitCode) ? (item.exitCode as number) : undefined
      return toolCall({
        id,
        kind: "command",
        name: "shell",
        input: { command: innerCommand(item) },
        state: toolState(item, completed, exit !== undefined && exit !== 0),
        ...(nonEmpty(item.aggregatedOutput) ? { output: item.aggregatedOutput } : {}),
        ...(exit !== undefined ? { exit } : {}),
      })
    }
    case "fileChange": {
      const changes: Line[] = Array.isArray(item.changes) ? item.changes.filter((change: Line) => typeof change?.path === "string") : []
      const output = changes.map((change) => [`${String(change.kind?.type ?? "update")} ${change.path}`, ...(nonEmpty(change.diff) ? [change.diff.trimEnd()] : [])].join("\n")).join("\n\n")
      return toolCall({ id, kind: "file", name: "apply_patch", input: { path: changes.map((change) => change.path).join(", ") }, state: toolState(item, completed), ...(output !== "" ? { output } : {}) })
    }
    case "imageView":
      return toolCall({ id, kind: "file", name: "view_image", input: { path: nonEmpty(item.path) }, state: toolState(item, completed) })
    case "webSearch": {
      const action: Line = item.action ?? {}
      const url = action.type === "openPage" || action.type === "findInPage" ? nonEmpty(action.url) : undefined
      return toolCall({
        id,
        kind: "web",
        name: "web_search",
        input: { ...(url ? { url } : {}), ...(nonEmpty(item.query) ? { query: item.query } : {}), ...(nonEmpty(action.pattern) ? { pattern: action.pattern } : {}) },
        state: toolState(item, completed),
      })
    }
    case "mcpToolCall": {
      const error = nonEmpty(item.error?.message)
      const output = error ?? contentText(item.result?.content)
      return toolCall({
        id,
        kind: "other",
        name: `mcp__${String(item.server ?? "mcp")}__${String(item.tool ?? "tool")}`,
        input: item.arguments && typeof item.arguments === "object" ? item.arguments : {},
        state: toolState(item, completed, error !== undefined),
        ...(output !== undefined ? { output } : {}),
      })
    }
    case "dynamicToolCall": {
      const output = contentText(item.contentItems)
      return toolCall({
        id,
        kind: "other",
        name: [nonEmpty(item.namespace), String(item.tool ?? "tool")].filter(Boolean).join("__"),
        input: item.arguments && typeof item.arguments === "object" ? item.arguments : {},
        state: toolState(item, completed, item.success === false),
        ...(output !== undefined ? { output } : {}),
      })
    }
    case "collabAgentToolCall": {
      const description = firstLine(nonEmpty(item.prompt))
      return toolCall({ id, kind: "delegating", name: String(item.tool ?? "agent"), input: { ...(description ? { description } : {}) }, state: toolState(item, completed) })
    }
    default:
      return undefined
  }
}

const planStatus = (status: unknown): AgentTask["status"] => (status === "completed" ? "done" : status === "inProgress" ? "in_progress" : "pending")

export type PendingRequest = { ref: string; raw: number | string; method: string; params: Line }

export type CodexState = { texts: Record<string, string>; users: string[]; turns: Record<string, string>; requests: Record<string, PendingRequest> }

export const initialCodex = (): CodexState => ({ texts: {}, users: [], turns: {}, requests: {} })

export type Translated = { state: CodexState; events: ProviderEvent[]; title?: string; ended?: string }

const textKey = (ref: string, item: string) => `${ref}\u0000${item}`

const withoutThread = (texts: Record<string, string>, ref: string) => Object.fromEntries(Object.entries(texts).filter(([key]) => !key.startsWith(`${ref}\u0000`)))

export const userSaid = (state: CodexState, ref: string, item: Line, local: LocalFiles = noFiles): Translated => {
  const id = typeof item.id === "string" ? item.id : undefined
  const ours = typeof item.clientId === "string" && item.clientId.startsWith(mapClient)
  const { text, files } = ours ? { text: userText(item), files: [] } : userContent(item, local)
  if ((text.trim() === "" && files.length === 0 && !ours) || (id !== undefined && state.users.includes(id))) return { state, events: [] }
  const users = id === undefined ? state.users : [...state.users.slice(-499), id]
  if (ours) return { state: { ...state, users }, events: [] }
  return { state: { ...state, users }, events: [{ type: "userSaid", agentRef: ref, text, ...(files.length > 0 ? { files } : {}), ...(id !== undefined ? { harnessId: id } : {}) }] }
}

export const translateNotification = (state: CodexState, method: string, params: Line, window: number, local: LocalFiles = noFiles): Translated => {
  const ref = typeof params?.threadId === "string" ? params.threadId : undefined
  if (ref === undefined) return { state, events: [] }
  switch (method) {
    case "thread/status/changed":
      return { state, events: [{ type: "agentStateChanged", agentRef: ref, state: statusState(params.status) }] }
    case "turn/started":
      return typeof params.turn?.id === "string" ? { state: { ...state, turns: { ...state.turns, [ref]: params.turn.id } }, events: [{ type: "agentStateChanged", agentRef: ref, state: "working" }] } : { state, events: [] }
    case "turn/completed": {
      const { [ref]: _, ...turns } = state.turns
      const error = params.turn?.status === "failed" ? String(params.turn?.error?.message ?? "error") : undefined
      return {
        state: { ...state, turns, texts: withoutThread(state.texts, ref) },
        events: [...(error !== undefined ? [{ type: "agentActivity" as const, agentRef: ref, activity: `turn failed: ${error}` }] : []), { type: "agentStateChanged", agentRef: ref, state: "idle" }],
        ended: ref,
      }
    }
    case "item/started": {
      const activity = params.item ? itemActivity(params.item) : undefined
      const tool = params.item ? itemTool(params.item, false) : undefined
      return { state, events: [...(activity ? [{ type: "agentActivity" as const, agentRef: ref, ...activity }] : []), ...(tool ? [{ type: "agentTool" as const, agentRef: ref, tool }] : [])] }
    }
    case "item/agentMessage/delta": {
      if (typeof params.itemId !== "string" || typeof params.delta !== "string") return { state, events: [] }
      const key = textKey(ref, params.itemId)
      const text = (state.texts[key] ?? "") + params.delta
      return { state: { ...state, texts: { ...state.texts, [key]: text } }, events: [{ type: "agentTextPartial", agentRef: ref, messageId: params.itemId, text }] }
    }
    case "item/completed": {
      const item: Line = params.item ?? {}
      if (item.type === "userMessage") return userSaid(state, ref, item, local)
      const tool = itemTool(item)
      if (tool) return { state, events: [{ type: "agentTool", agentRef: ref, tool }] }
      if (item.type !== "agentMessage" || typeof item.id !== "string") return { state, events: [] }
      const { [textKey(ref, item.id)]: _, ...texts } = state.texts
      const text = typeof item.text === "string" ? item.text : ""
      return { state: { ...state, texts }, events: text.trim() === "" ? [] : [{ type: "agentSaid", agentRef: ref, text, messageId: item.id }] }
    }
    case "turn/plan/updated": {
      const plan: Line[] = Array.isArray(params.plan) ? params.plan : []
      const tasks = plan.flatMap((step) => (typeof step?.step === "string" && step.step.trim() !== "" ? [{ title: step.step.trim(), status: planStatus(step.status) }] : []))
      return { state, events: [{ type: "agentTasksChanged", agentRef: ref, tasks }] }
    }
    case "thread/tokenUsage/updated": {
      const usage = params.tokenUsage
      const tokens = usage?.last?.totalTokens
      const limit = typeof usage?.modelContextWindow === "number" && usage.modelContextWindow > 0 ? usage.modelContextWindow : window
      return typeof tokens === "number" && tokens > 0 ? { state, events: [{ type: "agentContextChanged", agentRef: ref, contextUsed: contextOf(tokens, limit) }] } : { state, events: [] }
    }
    case "thread/settings/updated": {
      const settings = params.threadSettings
      if (typeof settings?.model !== "string" || settings.model === "") return { state, events: [] }
      return { state, events: [{ type: "agentModelChanged", agentRef: ref, model: settings.model, ...(typeof settings.effort === "string" && settings.effort !== "" ? { reasoning: settings.effort } : {}) }] }
    }
    case "thread/name/updated":
      return typeof params.threadName === "string" && params.threadName.trim() !== "" ? { state, events: [], title: params.threadName.trim() } : { state, events: [] }
    case "serverRequest/resolved": {
      const entry = Object.entries(state.requests).find(([, request]) => request.ref === ref && request.raw === params.requestId)
      return entry ? closeRequest(state, entry[0]) : { state, events: [] }
    }
    default:
      return { state, events: [] }
  }
}

export const closeRequest = (state: CodexState, id: string): Translated => {
  const request = state.requests[id]
  if (!request) return { state, events: [] }
  const { [id]: _, ...requests } = state.requests
  const left = Object.values(requests).some((other) => other.ref === request.ref)
  return {
    state: { ...state, requests },
    events: [{ type: "agentRequestClosed", agentRef: request.ref, requestId: id }, ...(left ? [] : [{ type: "agentStateChanged" as const, agentRef: request.ref, state: "working" as const }])],
  }
}

const requestMethods: Record<string, RequestKind> = {
  "item/commandExecution/requestApproval": "permission",
  "item/fileChange/requestApproval": "permission",
  "item/permissions/requestApproval": "permission",
  "mcpServer/elicitation/request": "permission",
  "item/tool/requestUserInput": "question",
}

export const requestKind = (method: string): RequestKind | undefined => requestMethods[method]

const withReason = (text: string, params: Line) => (typeof params.reason === "string" && params.reason.trim() !== "" ? `${text}\n${params.reason.trim()}` : text)

export const requestText = (method: string, params: Line): string => {
  if (method === "item/commandExecution/requestApproval") return withReason(`command: ${innerCommand(params)}`, params)
  if (method === "item/fileChange/requestApproval") return withReason(typeof params.grantRoot === "string" ? `change files in ${params.grantRoot}` : "change files", params)
  if (method === "item/permissions/requestApproval") return withReason("extra network or file permissions", params)
  if (method === "mcpServer/elicitation/request") return [`${String(params.serverName ?? "MCP server")}: ${String(params.message ?? "")}`, ...(typeof params.url === "string" ? [params.url] : [])].join("\n")
  const questions: Line[] = Array.isArray(params.questions) ? params.questions : []
  return questions
    .map((question) => [String(question.question ?? question.header ?? ""), ...(Array.isArray(question.options) ? question.options.map((option: Line) => `- ${String(option?.label ?? "")}`) : [])].join("\n"))
    .join("\n\n")
}

const requestLabel = (method: string) =>
  method === "item/tool/requestUserInput" ? "waiting for an answer" : method === "item/commandExecution/requestApproval" ? "waiting for permission: command" : method === "item/fileChange/requestApproval" ? "waiting for permission: files" : "waiting for permission"

export const requestId = (method: string, raw: number | string, params: Line) =>
  typeof params.itemId === "string" ? `${params.itemId}${typeof params.approvalId === "string" ? `:${params.approvalId}` : ""}` : `${method.split("/")[0]}:${String(raw)}`

export const translateRequest = (state: CodexState, raw: number | string, method: string, params: Line): Translated => {
  const kind = requestKind(method)
  const ref = typeof params?.threadId === "string" ? params.threadId : undefined
  if (kind === undefined || ref === undefined) return { state, events: [] }
  const id = requestId(method, raw, params)
  return {
    state: { ...state, requests: { ...state.requests, [id]: { ref, raw, method, params } } },
    events: [
      { type: "agentAsked", agentRef: ref, requestId: id, kind, text: requestText(method, params) || requestLabel(method) },
      { type: "agentStateChanged", agentRef: ref, state: "waiting_user" },
      { type: "agentActivity", agentRef: ref, activity: requestLabel(method), kind: "waiting" },
    ],
  }
}

export const requestReply = (request: PendingRequest, answer: string): Record<string, unknown> => {
  const allow = answer === "allow"
  if (request.method === "item/commandExecution/requestApproval" || request.method === "item/fileChange/requestApproval") return { decision: allow ? "accept" : "decline" }
  if (request.method === "item/permissions/requestApproval")
    return {
      permissions: allow ? Object.fromEntries(Object.entries(request.params.permissions ?? {}).filter(([, value]) => value !== null && value !== undefined)) : {},
      scope: "turn",
    }
  if (request.method === "mcpServer/elicitation/request") return { action: allow ? "accept" : "decline", content: null, _meta: null }
  const questions: Line[] = Array.isArray(request.params.questions) ? request.params.questions : []
  return { answers: Object.fromEntries(questions.map((question) => [String(question.id ?? ""), { answers: [answer] }])) }
}

export const pendingMessages = (state: CodexState, ref: string): HarnessMessage[] =>
  Object.entries(state.requests)
    .filter(([, request]) => request.ref === ref)
    .map(([id, request]) => ({ from: "agent" as const, text: requestText(request.method, request.params) || requestLabel(request.method), request: { id, kind: requestKind(request.method)! } }))

export const historyOf = (turns: Line[], local: LocalFiles = noFiles): HarnessMessage[] =>
  [...turns].reverse().flatMap((turn) =>
    (Array.isArray(turn?.items) ? turn.items : []).flatMap((item: Line): HarnessMessage[] => {
      if (item?.type === "userMessage") {
        const { text, files } = userContent(item, local)
        return text.trim() === "" && files.length === 0 ? [] : [{ from: "user", text, ...(files.length > 0 ? { files } : {}), ...(typeof item.id === "string" ? { harnessId: item.id } : {}) }]
      }
      const tool = item?.type === "agentMessage" ? undefined : itemTool(item)
      if (tool) return [{ from: "tool", text: tool.summary, tool }]
      return item?.type === "agentMessage" && typeof item.text === "string" && item.text.trim() !== "" ? [{ from: "agent", text: item.text }] : []
    }),
  )

export const writerElsewhere = (message: string) => /already has an active writer/i.test(message)

export const notLoggedIn = (status: Line | undefined) => status?.requiresOpenaiAuth === true && (status.authMethod === null || status.authMethod === undefined)

import type { ActivityKind, ToolCall, ToolState } from "../../core/index"
import type { AgentEvent, AgentRef, AgentState, ProviderEvent, TaskStatus } from "./contract"
import { toolImages, userMessage } from "./opencode-files"
import { toolPaths } from "./opencode-sessions"
import { toolCall } from "./tools"

export type RawEvent = { type: string; created?: number; data?: Record<string, any> }

export type TranslateState = {
  agents: Record<AgentRef, AgentRef | null>
  contextWindow: number
  todoTools: Record<string, true>
  forms: Record<string, string[]>
  windows: Record<AgentRef, number>
  inbox: Record<string, { agentRef: AgentRef; text: string; files: unknown; at: number }>
  mapInbox: Record<string, number>
  texts: Record<string, string>
  tools: Record<string, string>
  calls: Record<string, { name: string; input: Record<string, string> }>
}

export type Translation = { state: TranslateState; events: ProviderEvent[] }

export const initialState = (contextWindow: number): TranslateState => ({ agents: {}, contextWindow, todoTools: {}, forms: {}, windows: {}, inbox: {}, mapInbox: {}, texts: {}, tools: {}, calls: {} })

export const mapOrigin = { mindBots: "map" }
export const fromMap = (metadata: { mindBots?: unknown } | undefined): boolean => metadata?.mindBots === "map"

export const permissionDecision = (answer: string) => (answer === "always" ? "always" : answer === "allow" ? "once" : "reject")

const inboxTtlMs = 15 * 60_000
const inboxLimit = 200

const expired = (state: TranslateState, now: number): TranslateState => {
  if (now === 0) return state
  const fresh = <T extends { at: number } | number>(entries: Record<string, T>) =>
    Object.fromEntries(Object.entries(entries).filter(([, value]) => {
      const at = typeof value === "number" ? value : value.at
      return at === 0 || now - at < inboxTtlMs
    }).slice(-inboxLimit))
  return { ...state, inbox: fresh(state.inbox), mapInbox: fresh(state.mapInbox) }
}

export const forgetInbox = (state: TranslateState, agentRef: AgentRef): TranslateState => ({
  ...state,
  inbox: Object.fromEntries(Object.entries(state.inbox).filter(([, entry]) => entry.agentRef !== agentRef)),
})

export const clearInbox = (state: TranslateState): TranslateState => ({ ...state, inbox: {}, mapInbox: {} })

export const loseStreams = (state: TranslateState): TranslateState => ({ ...state, texts: {}, tools: {}, calls: {} })

export const forgetStreams = (state: TranslateState, agentRef: AgentRef): TranslateState => {
  const other = ([key]: [string, unknown]) => !key.startsWith(`${agentRef}:`)
  return { ...state, texts: Object.fromEntries(Object.entries(state.texts).filter(other)), tools: Object.fromEntries(Object.entries(state.tools).filter(other)), calls: Object.fromEntries(Object.entries(state.calls).filter(other)) }
}

export const unseenDelivery = (state: TranslateState, raw: RawEvent): boolean => {
  const inboxID = raw.data?.inboxID
  if (raw.type !== "session.inbox.delivered" || typeof inboxID !== "string") return false
  const current = expired(state, typeof raw.created === "number" ? raw.created : 0)
  return !(inboxID in current.inbox) && !isMapInbox(current, inboxID)
}

export const isMapInbox = (state: TranslateState, inboxID: string) => inboxID in state.mapInbox


const inboxEvents = (current: TranslateState, raw: RawEvent): Translation | undefined => {
  const data = raw.data ?? {}
  if (!raw.type.startsWith("session.inbox.")) return undefined
  const at = typeof raw.created === "number" ? raw.created : 0
  const state = expired(current, at)
  if (raw.type === "session.inbox.enqueued") {
    const item = data.item ?? {}
    if (item.type !== "user" || typeof data.inboxID !== "string") return none(state)
    if (fromMap(item.payload?.metadata)) return none({ ...state, mapInbox: { ...state.mapInbox, [data.inboxID]: at } })
    const kept = Object.entries(state.inbox).slice(-(inboxLimit - 1))
    return none({ ...state, inbox: { ...Object.fromEntries(kept), [data.inboxID]: { agentRef: data.sessionID, text: typeof item.payload?.text === "string" ? item.payload.text : "", files: item.payload?.files, at } } })
  }
  if (raw.type !== "session.inbox.delivered" && raw.type !== "session.inbox.cancelled") return none(state)
  const { [data.inboxID]: __, ...mapInbox } = state.mapInbox
  const entry = state.inbox[data.inboxID]
  if (!entry) return none({ ...state, mapInbox })
  const { [data.inboxID]: _, ...inbox } = state.inbox
  const message = userMessage(entry.text, entry.files)
  const said: ProviderEvent[] =
    raw.type === "session.inbox.delivered" && entry.agentRef in state.agents && (message.text.trim() !== "" || message.files.length > 0)
      ? [{ type: "userSaid", agentRef: entry.agentRef, text: message.text, harnessId: data.inboxID, ...(message.files.length > 0 ? { files: message.files } : {}) }]
      : []
  return { state: { ...state, inbox, mapInbox }, events: said }
}

const none = (state: TranslateState): Translation => ({ state, events: [] })

const started = (state: TranslateState, event: Extract<AgentEvent, { type: "agentStarted" }>): Translation => ({
  state: { ...state, agents: { ...state.agents, [event.agentRef]: event.parentAgentRef ?? null } },
  events: [event],
})

export const register = (state: TranslateState, agentRef: AgentRef, parent: AgentRef | null, window: number): TranslateState => ({
  ...state,
  agents: { ...state.agents, [agentRef]: parent },
  windows: { ...state.windows, [agentRef]: window },
})

export const startRoot = (state: TranslateState, agentRef: AgentRef, model: string, title: string): Translation =>
  started(state, { type: "agentStarted", agentRef, title, provider: "opencode", model })

const modelName = (model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`

export type HarnessModel = { providerID: string; id: string; variant?: string }

export const modelInUse = (model: HarnessModel): { model: string; reasoning?: string } => ({
  model: modelName(model),
  ...(typeof model.variant === "string" && model.variant !== "" && model.variant !== "default" ? { reasoning: model.variant } : {}),
})

export const modelRef = (model: string, reasoning?: string): HarnessModel => {
  const [providerID, ...rest] = model.split("/")
  if (!providerID || rest.length === 0) throw new Error(`invalid model: "${model}"`)
  return { providerID, id: rest.join("/"), ...(reasoning !== undefined ? { variant: reasoning } : {}) }
}

export type HarnessModelEntry = { providerID: string; id?: string; modelID: string; name?: string; type?: string; enabled?: boolean; variants?: { id: string }[]; limit?: { context?: number } }

export const entryRef = (entry: HarnessModelEntry): string => `${entry.providerID}/${entry.id ?? entry.modelID}`

export const modelList = (entries: HarnessModelEntry[]): { ref: string; title: string; reasoning: string[] }[] => {
  const seen = new Set<string>()
  return entries
    .filter((entry) => (entry.type === undefined || entry.type === "chat") && entry.enabled !== false)
    .filter((entry) => !seen.has(entryRef(entry)) && seen.add(entryRef(entry)))
    .map((entry) => ({ ref: entryRef(entry), title: entry.name || entry.id || entry.modelID, reasoning: (entry.variants ?? []).map((variant) => variant.id) }))
}

const stateChanged = (agentRef: AgentRef, state: AgentState): AgentEvent => ({ type: "agentStateChanged", agentRef, state })

const activity = (agentRef: AgentRef, text: string, kind?: ActivityKind): AgentEvent => ({ type: "agentActivity", agentRef, activity: text, ...(kind ? { kind } : {}) })

const toolKinds: Record<string, ActivityKind> = {
  shell: "command",
  bash: "command",
  read: "file",
  write: "file",
  edit: "file",
  multiedit: "file",
  patch: "file",
  apply_patch: "file",
  glob: "file",
  grep: "file",
  list: "file",
  ls: "file",
  webfetch: "web",
  websearch: "web",
  fetch: "web",
  codesearch: "web",
  task: "delegating",
  subagent: "delegating",
  agent: "delegating",
  question: "waiting",
}

export const toolKind = (name: unknown): ActivityKind => (typeof name === "string" && name in toolKinds ? toolKinds[name]! : "other")

const sensitive = /(pass(word)?|passwd|pwd|token|secret|credential|auth|bearer|api[_-]?key|cookie|private|\s-u\s?\S|--user|\s-p\S|:\/\/|[A-Za-z0-9_+/=-]{32,})/i

const program = (command: string) => {
  const first = command.split(" ")[0] ?? ""
  return /^[\w./-]+$/.test(first) && !first.includes("=") ? (first.split("/").pop() || "command").slice(0, 40) : "command"
}

const shortPath = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/") || path

export const toolLabel = (kind: ActivityKind, input: Record<string, any> | undefined): string | undefined => {
  if (!input || typeof input !== "object") return undefined
  if (kind === "command" && typeof input.command === "string") {
    const command = input.command.trim().replace(/\s+/g, " ")
    if (sensitive.test(command) || /[=?@]/.test(command)) return program(command)
    return command.length > 80 ? `${command.slice(0, 79)}…` : command
  }
  if (kind === "file") {
    const path = toolPaths(input)[0] ?? (typeof input.pattern === "string" ? input.pattern : undefined)
    return path ? shortPath(path) : undefined
  }
  if (kind === "web") {
    if (typeof input.url === "string") {
      try {
        const url = new URL(input.url)
        return `${url.host}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 80)
      } catch {
        return undefined
      }
    }
    return typeof input.query === "string" ? input.query.slice(0, 80) : undefined
  }
  if (kind === "delegating") {
    const name = input.description ?? input.subagent_type ?? input.agent
    return typeof name === "string" ? name.slice(0, 80) : undefined
  }
  return undefined
}

const inputLimit = 20_000

const keptInput = (input: unknown): Record<string, string> =>
  input && typeof input === "object"
    ? Object.fromEntries(Object.entries(input).flatMap(([key, value]) => (typeof value === "string" ? [[key, value.slice(0, inputLimit)]] : [])))
    : {}

const outputText = (content: unknown): string =>
  Array.isArray(content) ? content.flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n") : ""

const errorText = (error: unknown): string =>
  typeof error === "string" ? error : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : error === undefined ? "" : "tool failed"

export const runningTool = (id: string, name: string, input: unknown): ToolCall => toolCall({ id, kind: toolKind(name), name, input: keptInput(input), state: "running" })

export const finishedTool = (id: string, name: string, input: unknown, outcome: { content?: unknown; metadata?: unknown; error?: unknown; failed?: boolean }): ToolCall => {
  const metadata = outcome.metadata && typeof outcome.metadata === "object" ? (outcome.metadata as Record<string, unknown>) : {}
  const exit = typeof metadata.exit === "number" && Number.isInteger(metadata.exit) ? metadata.exit : undefined
  const failed = outcome.failed === true || outcome.error !== undefined || (exit !== undefined && exit !== 0)
  const output = outcome.error !== undefined ? errorText(outcome.error) : outputText(outcome.content)
  return toolCall({ id, kind: toolKind(name), name, input: keptInput(input), state: failed ? "failed" : "done", output, ...(exit !== undefined ? { exit } : {}) })
}

export const storedTool = (part: Record<string, any>): ToolCall | undefined => {
  if (typeof part.id !== "string" || part.id === "" || typeof part.name !== "string" || part.name === "") return undefined
  const state = part.state ?? {}
  if (state.status === "completed") return finishedTool(part.id, part.name, state.input, { content: state.content, metadata: state.metadata })
  if (state.status === "error") return finishedTool(part.id, part.name, state.input, { error: state.error ?? "tool failed", metadata: state.metadata })
  return runningTool(part.id, part.name, state.input)
}

const toolKey = (data: Record<string, any>) => `${data.sessionID}:${data.id}`

const textKey = (data: Record<string, any>) => `${data.sessionID}:${data.assistantMessageID}:${data.ordinal ?? 0}`

const turnEnds = new Set(["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed"])

const progressed = (state: TranslateState, raw: RawEvent, events: ProviderEvent[]): TranslateState => {
  const data = raw.data ?? {}
  const partial = events.find((event) => event.type === "agentTextPartial")
  if (partial) return { ...state, texts: { ...state.texts, [partial.messageId]: partial.text } }
  if (raw.type === "session.text.started") return { ...state, texts: { ...state.texts, [textKey(data)]: "" } }
  if (raw.type === "session.text.ended") {
    const { [textKey(data)]: _, ...texts } = state.texts
    return { ...state, texts }
  }
  if (raw.type === "session.tool.input.started" && typeof data.id === "string") return { ...state, tools: { ...state.tools, [toolKey(data)]: String(data.name) } }
  if (raw.type === "session.tool.called" && toolKey(data) in state.tools) return { ...state, calls: { ...state.calls, [toolKey(data)]: { name: state.tools[toolKey(data)]!, input: keptInput(data.input) } } }
  if (raw.type === "session.tool.success" || raw.type === "session.tool.failed") {
    const { [toolKey(data)]: _, ...tools } = state.tools
    const { [toolKey(data)]: __, ...calls } = state.calls
    return { ...state, tools, calls }
  }
  return turnEnds.has(raw.type) ? forgetStreams(state, data.sessionID) : state
}

const contextUsed = (tokens: any, window: number) =>
  Math.min(1, Math.round(((tokens.input + tokens.output + tokens.cache.read + tokens.cache.write) / window) * 10000) / 10000)

const requestClosed = (agentRef: AgentRef, requestId: string): AgentEvent => ({ type: "agentRequestClosed", agentRef, requestId })

export const failure = (error: { type?: string; message?: string }) =>
  [error.type, error.message].filter(Boolean).join(": ")

const taskStatus = (status: string): TaskStatus =>
  status === "completed" ? "done" : status === "in_progress" ? "in_progress" : "pending"

const validTodos = (todos: unknown) =>
  Array.isArray(todos) && todos.every((todo) => typeof todo?.content === "string" && todo.content !== "")

const questionText = (fields: any[]) =>
  fields
    .map((field) => {
      const options = Array.isArray(field.options) && field.options.length > 0 ? ` (${field.options.map((o: any) => o.label).join(" / ")})` : ""
      return `${field.description ?? field.title ?? field.key}${options}`
    })
    .join("\n")

export const formAnswer = (keys: string[], text: string): Record<string, string> => {
  if (keys.length === 1) return { [keys[0]!]: text }
  const lines = text.split("\n")
  return Object.fromEntries(keys.map((key, index) => [key, lines[index] ?? ""]))
}

const formAsked = (state: TranslateState, form: Record<string, any>): Translation => {
  const fields = form.fields
  if (form.metadata?.kind !== "question" || !(form.sessionID in state.agents) || !Array.isArray(fields) || fields.length === 0)
    return none(state)
  return {
    state: { ...state, forms: { ...state.forms, [form.id]: fields.map((field) => field.key) } },
    events: [
      stateChanged(form.sessionID, "waiting_user"),
      activity(form.sessionID, "waiting for an answer", "waiting"),
      { type: "agentAsked", agentRef: form.sessionID, requestId: form.id, kind: "question", text: questionText(fields) },
    ],
  }
}

const sessionEvents = (state: TranslateState, raw: RawEvent, ref: AgentRef): ProviderEvent[] => {
  const data = raw.data ?? {}
  switch (raw.type) {
    case "session.execution.started":
      return [stateChanged(ref, "working")]
    case "session.execution.succeeded":
    case "session.execution.interrupted":
      return [stateChanged(ref, "idle")]
    case "session.execution.failed":
      return [{ type: "agentFailed", agentRef: ref, reason: failure(data.error) }]
    case "session.model.selected":
      return data.model?.providerID && data.model?.id ? [{ type: "agentModelChanged", agentRef: ref, ...modelInUse(data.model) }] : []
    case "session.step.started":
    case "session.reasoning.started":
      return [activity(ref, "thinking", "thinking")]
    case "session.text.started":
      return [activity(ref, "responding", "writing")]
    case "session.text.delta":
      return typeof data.delta === "string" && data.delta !== "" && textKey(data) in state.texts
        ? [{ type: "agentTextPartial", agentRef: ref, messageId: textKey(data), text: state.texts[textKey(data)] + data.delta }]
        : []
    case "session.text.ended":
      return typeof data.text === "string" && data.text.trim() !== "" ? [{ type: "agentSaid", agentRef: ref, text: data.text, messageId: textKey(data) }] : []
    case "session.tool.input.started":
      return [activity(ref, `using ${data.name}`, toolKind(data.name))]
    case "session.tool.called": {
      const kind = toolKind(state.tools[toolKey(data)])
      const label = toolLabel(kind, data.input)
      const doing = label ? [activity(ref, label, kind)] : []
      const name = state.tools[toolKey(data)]
      const tool: ProviderEvent[] = typeof data.id === "string" && name ? [{ type: "agentTool", agentRef: ref, tool: runningTool(data.id, name, data.input) }] : []
      return [...doing, ...tool, ...calledTasks(state, data, ref)]
    }
    case "session.tool.success":
    case "session.tool.failed": {
      const call = state.calls[toolKey(data)]
      const tool: ProviderEvent[] = call
        ? [
            {
              type: "agentTool",
              agentRef: ref,
              tool: finishedTool(data.id, call.name, call.input, {
                content: data.content,
                metadata: data.metadata,
                ...(raw.type === "session.tool.failed" ? { error: data.error ?? "tool failed" } : {}),
              }),
            },
          ]
        : []
      const files = toolImages(data.content)
      return [...tool, ...(files.length > 0 ? [{ type: "agentSaid" as const, agentRef: ref, text: "", files }] : [])]
    }
    case "session.step.ended":
      return [{ type: "agentContextChanged", agentRef: ref, contextUsed: contextUsed(data.tokens, state.windows[ref] ?? state.contextWindow) }]
    case "permission.asked":
      return [
        stateChanged(ref, "waiting_user"),
        activity(ref, `waiting for permission: ${String(data.action).slice(0, 40)}`, "waiting"),
        { type: "agentAsked", agentRef: ref, requestId: data.id, kind: "permission", text: `${data.action} ${data.resources.join(" ")}`, ...(Array.isArray(data.save) && data.save.length > 0 ? { always: true as const } : {}) },
      ]
    case "permission.replied":
      return [requestClosed(ref, data.requestID), stateChanged(ref, "working")]
    case "form.replied":
      return data.id in state.forms ? [requestClosed(ref, data.id), stateChanged(ref, "working")] : []
    case "form.cancelled":
      return data.id in state.forms ? [requestClosed(ref, data.id)] : []
    default:
      return []
  }
}

const calledTasks = (state: TranslateState, data: Record<string, any>, ref: AgentRef): ProviderEvent[] =>
  data.id in state.todoTools && validTodos(data.input?.todos)
    ? [
        {
          type: "agentTasksChanged",
          agentRef: ref,
          tasks: data.input.todos.map((todo: any) => ({ title: todo.content, status: taskStatus(todo.status) })),
        },
      ]
    : []

const jobEvents = (info: Record<string, any>): AgentEvent[] => {
  switch (info.status) {
    case "completed":
      return [{ type: "agentFinished", agentRef: info.childSessionID }]
    case "error":
    case "cancelled":
      return [{ type: "agentFailed", agentRef: info.childSessionID, reason: info.status }]
    default:
      return []
  }
}

export const translate = (state: TranslateState, raw: RawEvent): Translation => {
  const data = raw.data ?? {}
  if (raw.type === "session.created") {
    return data.parentID in state.agents && !(data.sessionID in state.agents)
      ? started(state, {
          type: "agentStarted",
          agentRef: data.sessionID,
          parentAgentRef: data.parentID,
          owner: data.parentID,
          harness: { parent: data.parentID, fixed: true },
          role: "subagent",
          title: data.title,
          provider: "opencode",
          ...(data.model ? modelInUse(data.model) : { model: "unknown" }),
        })
      : none(state)
  }
  if (raw.type === "experimental.job.updated") {
    const info = data.info ?? {}
    if (info.kind !== "subagent" || !(info.childSessionID in state.agents)) return none(state)
    const events = jobEvents(info)
    if (events.length === 0) return none(state)
    const { [info.childSessionID]: _, ...agents } = state.agents
    return { state: forgetStreams({ ...state, agents }, info.childSessionID), events }
  }
  if (raw.type === "form.created") return formAsked(state, data.form ?? {})
  if (!(data.sessionID in state.agents)) return none(state)
  const inboxed = inboxEvents(state, raw)
  if (inboxed) return inboxed
  const tracked =
    raw.type === "session.tool.input.started" && data.name === "todowrite"
      ? { ...state, todoTools: { ...state.todoTools, [data.id]: true as const } }
      : state
  const events = sessionEvents(tracked, raw, data.sessionID)
  const failed = events.filter((event) => event.type === "agentFailed").map((event) => event.agentRef)
  const agents = Object.fromEntries(Object.entries(tracked.agents).filter(([ref]) => !failed.includes(ref)))
  return { state: progressed({ ...tracked, agents }, raw, events), events }
}

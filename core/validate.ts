import { folderOf, getNode, isSide } from "./map"
import { scheduleError } from "./schedule"
import type { Attachment, Conversations, MapNode, MindMap, StateValidation, Validation } from "./types"

export const ACTIVITY_KINDS = ["thinking", "writing", "command", "file", "web", "delegating", "waiting", "compacting", "other"] as const
export const isActivityKind = (value: unknown): boolean => ACTIVITY_KINDS.includes(value as (typeof ACTIVITY_KINDS)[number])

export const GROUP_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const
export const isGroupColor = (value: unknown): boolean => GROUP_COLORS.includes(value as (typeof GROUP_COLORS)[number])

export const isEmoji = (value: unknown): boolean => {
  if (typeof value !== "string" || value === "") return false
  if ([...new Intl.Segmenter().segment(value)].length !== 1) return false
  if (/^\u200D|\u200D$|\u200D\u200D/u.test(value)) return false
  if (/^[0-9#*]\uFE0F?\u20E3$/u.test(value)) return true
  const core = value.replace(/[\uFE0F\u200D\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/gu, "")
  return core !== "" && /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})+$/u.test(core)
}

const REFERENCE_KINDS = ["file", "link"]
const REFERENCE_ORIGINS = ["harness", "user"]
const ROLES = ["orchestrator", "lead", "subagent"]
const STATES = ["working", "waiting_user", "idle", "done", "failed"]
const REQUEST_KINDS = ["permission", "question"]
export const isAgentRole = (role: unknown): boolean => ROLES.includes(role as string)
export const isRequestKind = (kind: unknown): boolean => REQUEST_KINDS.includes(kind as string)

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const isString = (v: unknown): v is string => typeof v === "string"

export const maxAttachments = 10

export const validateAttachments = (where: string, attachments: unknown): string[] => {
  if (attachments === undefined) return []
  if (!Array.isArray(attachments)) return [`${where}: attachments must be a list`]
  if (attachments.length > maxAttachments) return [`${where}: at most ${maxAttachments} attachments per message`]
  return attachments.flatMap((attachment, index) =>
    isObject(attachment) && ["ref", "name", "mime"].every((key) => isString(attachment[key]) && attachment[key] !== "")
      ? []
      : [`${where}: attachments[${index}] must have ref, name and mime as non-empty text`],
  )
}

export const onlyAttachments = (attachments: Attachment[] | undefined): Attachment[] =>
  (attachments ?? []).map(({ ref, name, mime }) => ({ ref, name, mime }))

export const validateReference = (where: string, reference: unknown, index?: number): string[] => {
  const label = index === undefined ? `${where}: reference` : `${where}: references[${index}]`
  if (!isObject(reference)) return [`${label} must be an object`]
  const errors: string[] = []
  if (!REFERENCE_KINDS.includes(reference.kind as string)) errors.push(`${label}.kind invalid`)
  for (const key of ["title", "target"])
    if (!isString(reference[key]) || reference[key] === "") errors.push(`${label}.${key} must be non-empty text`)
  if (reference.origin !== undefined && !REFERENCE_ORIGINS.includes(reference.origin as string)) errors.push(`${label}.origin must be "harness" or "user"`)
  return errors
}

export const validateTargets = (where: string, targets: unknown): string[] => {
  if (!Array.isArray(targets)) return [`${where} must be a list`]
  if (targets.some((target) => !isString(target) || target === "")) return [`${where} must have only non-empty texts`]
  return new Set(targets).size === targets.length ? [] : [`${where} has a repeated target`]
}

const TASK_STATUSES = ["pending", "in_progress", "done"]

export const validateTasks = (where: string, tasks: unknown): string[] => {
  if (!Array.isArray(tasks)) return [`${where}: agent.tasks must be a list`]
  const errors: string[] = []
  Array.from(tasks).forEach((task, index) => {
    if (!isObject(task)) return void errors.push(`${where}: agent.tasks[${index}] must be an object`)
    if (!isString(task.title) || task.title === "")
      errors.push(`${where}: agent.tasks[${index}].title must be non-empty text`)
    if (!TASK_STATUSES.includes(task.status as string))
      errors.push(`${where}: agent.tasks[${index}].status invalid`)
  })
  return errors
}

export const validateHarness = (where: string, harness: unknown): string[] => {
  if (!isObject(harness)) return [`${where}: agent.harness must be an object`]
  const errors: string[] = []
  if (harness.group !== undefined && (!isObject(harness.group) || !isString(harness.group.key) || !isString(harness.group.title)))
    errors.push(`${where}: agent.harness.group must have key and title as text`)
  if (harness.folder !== undefined && (!isString(harness.folder) || harness.folder === "")) errors.push(`${where}: agent.harness.folder must be non-empty text`)
  if (harness.parent !== undefined && (!isString(harness.parent) || harness.parent === "")) errors.push(`${where}: agent.harness.parent must be non-empty text`)
  if (harness.fixed !== undefined && typeof harness.fixed !== "boolean") errors.push(`${where}: agent.harness.fixed must be a boolean`)
  if (harness.lastActivity !== undefined && !(typeof harness.lastActivity === "number" && Number.isFinite(harness.lastActivity) && harness.lastActivity >= 0))
    errors.push(`${where}: agent.harness.lastActivity must be an instant in milliseconds`)
  const instant = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0
  const created = harness.createdBy
  if (created !== undefined && (!isObject(created) || (created.kind !== "session" && created.kind !== "automation") || (created.ref !== undefined && (!isString(created.ref) || created.ref === ""))))
    errors.push(`${where}: agent.harness.createdBy must have kind "session" or "automation" and an optional text ref`)
  const interaction = harness.interaction
  if (interaction !== undefined) {
    if (!isObject(interaction) || typeof interaction.human !== "boolean") errors.push(`${where}: agent.harness.interaction must have a boolean human`)
    else {
      if (interaction.viewedAt !== undefined && !instant(interaction.viewedAt)) errors.push(`${where}: agent.harness.interaction.viewedAt must be an instant in milliseconds`)
      if (interaction.lastUserMessageAt !== undefined && !instant(interaction.lastUserMessageAt)) errors.push(`${where}: agent.harness.interaction.lastUserMessageAt must be an instant in milliseconds`)
      if (interaction.userMessages !== undefined && !(Number.isInteger(interaction.userMessages) && (interaction.userMessages as number) >= 0))
        errors.push(`${where}: agent.harness.interaction.userMessages must be a non-negative integer`)
    }
  }
  return errors
}

const validatePending = (where: string, pending: unknown): string[] => {
  if (!Array.isArray(pending)) return [`${where}: agent.pending must be a list`]
  const errors: string[] = []
  const seen = new Set<unknown>()
  Array.from(pending).forEach((request, index) => {
    if (!isObject(request)) return void errors.push(`${where}: agent.pending[${index}] must be an object`)
    if (!isString(request.id) || request.id === "")
      errors.push(`${where}: agent.pending[${index}].id must be non-empty text`)
    if (!isRequestKind(request.kind)) errors.push(`${where}: agent.pending[${index}].kind invalid`)
    if (request.always !== undefined && (request.always !== true || request.kind !== "permission")) errors.push(`${where}: agent.pending[${index}].always only applies to a permission, as true`)
    if (seen.has(request.id)) errors.push(`${where}: agent.pending[${index}].id repeated`)
    seen.add(request.id)
  })
  return errors
}

const validateAgent = (where: string, agent: unknown): string[] => {
  if (!isObject(agent)) return [`${where}: agent must be an object`]
  const errors: string[] = []
  for (const key of ["ref", "provider", "model"])
    if (!isString(agent[key]) || agent[key] === "") errors.push(`${where}: agent.${key} must be non-empty text`)
  if (agent.role !== undefined && !ROLES.includes(agent.role as string)) errors.push(`${where}: agent.role invalid`)
  if (!STATES.includes(agent.state as string)) errors.push(`${where}: agent.state invalid`)
  const used = agent.contextUsed
  if (typeof used !== "number" || !(used >= 0 && used <= 1))
    errors.push(`${where}: agent.contextUsed must be a number between 0 and 1`)
  if (agent.activity !== undefined && !isString(agent.activity))
    errors.push(`${where}: agent.activity must be text`)
  if (agent.tasks !== undefined) errors.push(...validateTasks(where, agent.tasks))
  if (agent.pending !== undefined) errors.push(...validatePending(where, agent.pending))
  if (agent.owner !== undefined && (!isString(agent.owner) || agent.owner === "")) errors.push(`${where}: agent.owner must be non-empty text`)
  if (agent.harness !== undefined) errors.push(...validateHarness(where, agent.harness))
  if (agent.activityKind !== undefined && !isActivityKind(agent.activityKind)) errors.push(`${where}: agent.activityKind invalid`)
  if (agent.reasoning !== undefined && (!isString(agent.reasoning) || agent.reasoning === "")) errors.push(`${where}: agent.reasoning must be non-empty text`)
  if (agent.selection !== undefined) errors.push(...validateSelection(`${where}: agent.selection`, agent.selection))
  for (const key of ["mode", "modeChoice"])
    if (agent[key] !== undefined && (!isString(agent[key]) || agent[key] === "")) errors.push(`${where}: agent.${key} must be non-empty text`)
  return errors
}

export const validateSelection = (where: string, selection: unknown): string[] => {
  if (!isObject(selection)) return [`${where} must be an object`]
  const errors: string[] = []
  if (!isString(selection.model) || selection.model === "") errors.push(`${where}.model must be non-empty text`)
  if (selection.reasoning !== undefined && (!isString(selection.reasoning) || selection.reasoning === "")) errors.push(`${where}.reasoning must be non-empty text`)
  return errors
}

const validateNode = (id: string, node: unknown): string[] => {
  const where = `node "${id}"`
  if (!isObject(node)) return [`${where}: must be an object`]
  const errors: string[] = []
  if (node.id !== id) errors.push(`${where}: id field differs from the key`)
  if (node.parent !== null && !isString(node.parent)) errors.push(`${where}: parent must be an id or null`)
  if (typeof node.order !== "number" || !Number.isFinite(node.order))
    errors.push(`${where}: order must be a finite number`)
  if (!isString(node.title)) errors.push(`${where}: title must be text`)
  if (node.icon !== undefined && !isEmoji(node.icon)) errors.push(`${where}: icon must be a single emoji`)
  if (node.link !== undefined && !isLink(node.link)) errors.push(`${where}: link must be one line of text, up to ${linkLimit} characters`)
  if (node.side !== undefined && !isSide(node.side)) errors.push(`${where}: side must be "left" or "right"`)
  if (node.folder !== undefined && (!isString(node.folder) || node.folder === "")) errors.push(`${where}: folder must be non-empty text`)
  if (node.followed !== undefined && node.followed !== true) errors.push(`${where}: followed must be true`)
  if (node.followed === true && folderOf(node as MapNode) === undefined) errors.push(`${where}: followed only applies to a node with a folder`)
  if (node.color !== undefined && !isGroupColor(node.color)) errors.push(`${where}: color must be one of ${GROUP_COLORS.join(", ")}`)
  if (node.archived !== undefined && node.archived !== true) errors.push(`${where}: archived must be true`)
  if (node.references !== undefined) {
    if (!Array.isArray(node.references)) errors.push(`${where}: references must be a list`)
    else Array.from(node.references).forEach((reference, index) => errors.push(...validateReference(where, reference, index)))
  }
  if (node.dismissedReferences !== undefined) errors.push(...validateTargets(`${where}: dismissedReferences`, node.dismissedReferences))
  if (node.dismissedSessions !== undefined) errors.push(...validateTargets(`${where}: dismissedSessions`, node.dismissedSessions))
  if (node.moreReferences !== undefined && !(Number.isInteger(node.moreReferences) && (node.moreReferences as number) > 0))
    errors.push(`${where}: moreReferences must be a positive integer`)
  if (node.schedule !== undefined) {
    if (node.agent === undefined) errors.push(`${where}: schedule only applies to a node with a session`)
    errors.push(...scheduleError(node.schedule).map((error) => `${where}: ${error}`))
  }
  if (node.agent !== undefined) errors.push(...validateAgent(where, node.agent))
  return errors
}

const oldGroupPrefix = "project:"

const upgraded = (id: string, node: unknown): unknown => {
  if (!isObject(node)) return node
  const { kind: _, harnessGroup, followed, ...rest } = node
  const oldGroup = id.startsWith(oldGroupPrefix) && rest.folder === undefined && id.length > oldGroupPrefix.length
  const linked = isString(harnessGroup) && harnessGroup !== "" ? harnessGroup : undefined
  const folder = rest.folder ?? (oldGroup ? id.slice(oldGroupPrefix.length) : linked)
  const follow = oldGroup ? (followed === false ? undefined : true) : followed === false ? undefined : followed
  return { ...rest, ...(folder !== undefined ? { folder } : {}), ...(follow === undefined ? {} : { followed: follow }) }
}

export const validateMap = (input: unknown): Validation => {
  if (!isObject(input)) return { ok: false, errors: ["the map must be an object"] }
  const errors: string[] = []
  if (!isString(input.rootId)) errors.push("rootId must be text")
  if (!isObject(input.nodes)) errors.push("nodes must be an object")
  if (errors.length > 0 || !isObject(input.nodes) || !isString(input.rootId))
    return { ok: false, errors }

  const nodes = Object.fromEntries(Object.entries(input.nodes).map(([id, node]) => [id, upgraded(id, node)]))
  for (const [id, node] of Object.entries(nodes)) errors.push(...validateNode(id, node))
  if (errors.length > 0) return { ok: false, errors }

  const typed = nodes as MindMap["nodes"]
  const root = getNode(typed, input.rootId)
  if (!root) return { ok: false, errors: [`rootId "${input.rootId}" does not exist in nodes`] }
  if (root.parent !== null) errors.push("the root must have parent null")

  const refs = new Map<string, string>()
  for (const node of Object.values(typed)) {
    if (node.id !== input.rootId && node.parent === null)
      errors.push(`node "${node.id}": only the root can have parent null`)
    if (node.parent !== null && !getNode(typed, node.parent))
      errors.push(`node "${node.id}": parent "${node.parent}" does not exist`)
    if (node.agent?.owner !== undefined) {
      const owner = Object.values(typed).find((candidate) => candidate.agent?.ref === node.agent!.owner)
      if (owner && node.parent !== owner.id) errors.push(`node "${node.id}": subagent with owner "${node.agent.owner}" outside the owner session's node`)
    }
    if (node.archived !== undefined && node.id === input.rootId)
      errors.push(`node "${node.id}": archived does not apply to the root`)
    if (node.side !== undefined && node.parent !== input.rootId)
      errors.push(`node "${node.id}": side only applies to children of the root`)
    if (node.agent) {
      const other = refs.get(node.agent.ref)
      if (other) errors.push(`node "${node.id}": agent.ref "${node.agent.ref}" repeated in "${other}"`)
      refs.set(node.agent.ref, node.id)
    }
  }
  if (errors.length > 0) return { ok: false, errors }

  for (const node of Object.values(typed)) {
    const seen = new Set<string>()
    let current: string | null = node.id
    while (current !== null && !seen.has(current)) {
      seen.add(current)
      current = getNode(typed, current)!.parent
    }
    if (current !== null) errors.push(`node "${node.id}": cycle in the hierarchy`)
    else if (!seen.has(input.rootId)) errors.push(`node "${node.id}": does not reach the root`)
  }
  if (errors.length > 0) return { ok: false, errors }

  return { ok: true, map: { rootId: input.rootId, nodes: typed } }
}

const MESSAGE_SOURCES = ["user", "agent", "system", "tool"]
const TOOL_STATES = ["running", "done", "failed"]

export const toolLimits = { summary: 300, description: 300, detail: 8000, output: 20000, outputs: 50 }

const settled = (state: unknown) => state === "done" || state === "failed"

export const newerTool = <T extends { state: string }>(old: T | undefined, incoming: T): T => (old && settled(old.state) && !settled(incoming.state) ? old : incoming)

export const boundOutputs = <M extends { tool?: { output?: string; more?: boolean } }>(messages: M[]): M[] => {
  let kept = 0
  const bounded = [...messages]
  for (let index = bounded.length - 1; index >= 0; index -= 1) {
    const tool = bounded[index]!.tool
    if (!tool || tool.output === undefined) continue
    kept += 1
    if (kept <= toolLimits.outputs) continue
    const { output: _, ...rest } = tool
    bounded[index] = { ...bounded[index]!, tool: { ...rest, more: true } }
  }
  return bounded
}

export const validateTool = (where: string, tool: unknown): string[] => {
  if (!isObject(tool)) return [`${where}: tool must be an object`]
  const errors: string[] = []
  if (!isString(tool.id) || tool.id === "") errors.push(`${where}: tool id must be non-empty text`)
  if (!isActivityKind(tool.kind)) errors.push(`${where}: tool kind invalid`)
  if (!isString(tool.name) || tool.name === "") errors.push(`${where}: tool name must be non-empty text`)
  if (!isString(tool.summary)) errors.push(`${where}: tool summary must be text`)
  if (!TOOL_STATES.includes(tool.state as string)) errors.push(`${where}: tool state invalid`)
  for (const field of ["description", "detail", "output"]) if (tool[field] !== undefined && !isString(tool[field])) errors.push(`${where}: tool ${field} must be text`)
  if (tool.more !== undefined && typeof tool.more !== "boolean") errors.push(`${where}: tool more must be true or false`)
  if (tool.exit !== undefined && !Number.isInteger(tool.exit)) errors.push(`${where}: tool exit must be an integer`)
  return errors
}

const cut = (text: string | undefined, limit: number): string | undefined => (text === undefined || text.length <= limit ? text : `${text.slice(0, limit - 1)}…`)

export const clampTool = <T extends { summary: string; description?: string; detail?: string; output?: string; more?: boolean }>(tool: T): T => {
  const long = tool.output !== undefined && tool.output.length > toolLimits.output
  return {
    ...tool,
    summary: cut(tool.summary, toolLimits.summary)!,
    ...(tool.description !== undefined ? { description: cut(tool.description, toolLimits.description) } : {}),
    ...(tool.detail !== undefined ? { detail: cut(tool.detail, toolLimits.detail) } : {}),
    ...(tool.output !== undefined ? { output: long ? tool.output.slice(0, toolLimits.output) : tool.output } : {}),
    ...(long || tool.more ? { more: true } : {}),
  }
}

const validateMessage = (where: string, message: unknown): string[] => {
  if (!isObject(message)) return [`${where}: must be an object`]
  const errors: string[] = []
  if (!MESSAGE_SOURCES.includes(message.from as string)) errors.push(`${where}: from invalid`)
  if (!isString(message.text)) errors.push(`${where}: text must be text`)
  if (message.answerTo !== undefined && !isString(message.answerTo)) errors.push(`${where}: answerTo must be text`)
  if (message.note !== undefined && (!isString(message.note) || message.note === "")) errors.push(`${where}: note must be non-empty text`)
  if (message.harnessId !== undefined && (!isString(message.harnessId) || message.harnessId === "")) errors.push(`${where}: harnessId must be non-empty text`)
  errors.push(...validateAttachments(where, message.attachments))
  if (message.tool !== undefined) errors.push(...validateTool(where, message.tool))
  if (message.from === "tool" && message.tool === undefined) errors.push(`${where}: a tool message needs the tool`)
  if (message.request !== undefined) {
    const request = message.request
    if (!isObject(request) || !isString(request.id) || request.id === "" || !isRequestKind(request.kind) || (request.always !== undefined && (request.always !== true || request.kind !== "permission")))
      errors.push(`${where}: request invalid`)
  }
  return errors
}

export const validateState = (input: unknown): StateValidation => {
  if (!isObject(input)) return { ok: false, errors: ["the state must be an object"] }
  const validated = validateMap(input.map)
  if (!validated.ok) return validated
  if (!isObject(input.conversations)) return { ok: false, errors: ["conversations must be an object"] }
  const errors: string[] = []
  for (const [id, messages] of Object.entries(input.conversations)) {
    const where = `conversation of "${id}"`
    if (!getNode(validated.map.nodes, id)) errors.push(`${where}: the node does not exist`)
    if (!Array.isArray(messages)) errors.push(`${where}: must be a list`)
    else Array.from(messages).forEach((message, index) => errors.push(...validateMessage(`${where}[${index}]`, message)))
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, state: { map: validated.map, conversations: input.conversations as Conversations } }
}

export const linkLimit = 2048

export const isLink = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= linkLimit && !/[\r\n]/.test(value)

const ACTION_STRINGS: Record<string, { required: string[]; optional: string[] }> = {
  createNode: { required: ["id", "parent", "title"], optional: ["after", "side", "folder"] },
  editTitle: { required: ["id", "title"], optional: [] },
  moveNode: { required: ["id", "parent"], optional: ["after", "side"] },
  removeNode: { required: ["id"], optional: [] },
  setIcon: { required: ["id", "icon"], optional: [] },
  removeIcon: { required: ["id"], optional: [] },
  setLink: { required: ["id", "link"], optional: [] },
  removeLink: { required: ["id"], optional: [] },
  setGroupColor: { required: ["id", "color"], optional: [] },
  removeGroupColor: { required: ["id"], optional: [] },
  addReference: { required: ["id"], optional: [] },
  removeReference: { required: ["id"], optional: ["target"] },
  startAgent: { required: ["id", "role", "provider", "model"], optional: ["reasoning", "mode", "group", "folder"] },
  changeFolder: { required: ["id", "folder"], optional: ["group"] },
  selectModel: { required: ["id", "model"], optional: ["reasoning"] },
  selectMode: { required: ["id", "mode"], optional: [] },
  sendMessage: { required: ["id", "text"], optional: [] },
  answerRequest: { required: ["id", "requestId", "answer"], optional: [] },
  interruptAgent: { required: ["id"], optional: [] },
  loadConversation: { required: ["id"], optional: [] },
  moveAgent: { required: ["id", "to"], optional: [] },
  importSession: { required: ["provider", "ref"], optional: ["under"] },
  importGroup: { required: ["provider", "key"], optional: ["under"] },
  untrack: { required: ["id"], optional: [] },
  followFolder: { required: ["id"], optional: [] },
  unfollowFolder: { required: ["id"], optional: [] },
  archiveNode: { required: ["id"], optional: [] },
  restoreNode: { required: ["id"], optional: [] },
  setSchedule: { required: ["id"], optional: [] },
  pauseSchedule: { required: ["id"], optional: [] },
  resumeSchedule: { required: ["id"], optional: [] },
  removeSchedule: { required: ["id"], optional: [] },
}

export const invalidActionFields = (action: unknown): string | undefined => {
  if (!isObject(action)) return undefined
  const spec = Object.hasOwn(ACTION_STRINGS, action.type as string) ? ACTION_STRINGS[action.type as string] : undefined
  if (!spec) return undefined
  const wrong = [
    ...spec.required.filter((key) => !isString(action[key])),
    ...spec.optional.filter((key) => action[key] !== undefined && !isString(action[key])),
  ]
  return wrong.length > 0 ? `fields of "${action.type}" must be text: ${wrong.join(", ")}` : undefined
}

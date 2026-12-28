import { applyAction } from "./actions"
import { applyAgentEvent } from "./agent"
import { applyMapEvents } from "./events"
import { findByAgentRef, getNode, subtreeIds } from "./map"
import { boundOutputs, clampTool, newerTool, onlyAttachments } from "./validate"
import { scheduleRefused, scheduledText, tickSchedules } from "./schedule"
import type {
  Action,
  AgentEvent,
  Command,
  ConversationEvent,
  Conversations,
  CoreState,
  MapEvent,
  Message,
  MindMap,
  Stepped,
} from "./types"

export const initialState = (map: MindMap): CoreState => ({ map, conversations: {} })

export const conversationOf = (state: CoreState, id: string): Message[] =>
  Object.hasOwn(state.conversations, id) ? state.conversations[id]! : []

export const applyConversationEvent = (conversations: Conversations, event: ConversationEvent): Conversations => {
  switch (event.type) {
    case "messageAdded":
      return {
        ...conversations,
        [event.id]: [...(Object.hasOwn(conversations, event.id) ? conversations[event.id]! : []), event.message],
      }
    case "conversationCleared":
      return Object.fromEntries(Object.entries(conversations).filter(([id]) => id !== event.id))
    case "conversationLoaded":
      return { ...conversations, [event.id]: event.messages }
    case "toolChanged": {
      const list = Object.hasOwn(conversations, event.id) ? conversations[event.id]! : []
      const at = list.findIndex((each) => each.tool?.id === event.tool.id)
      const tool = newerTool(at < 0 ? undefined : list[at]!.tool, event.tool)
      const message: Message = { from: "tool", text: tool.summary, tool }
      return { ...conversations, [event.id]: boundOutputs(at < 0 ? [...list, message] : list.map((each, index) => (index === at ? message : each))) }
    }
    case "conversationMoved": {
      if (!Object.hasOwn(conversations, event.id)) return conversations
      const { [event.id]: moved, ...rest } = conversations
      return { ...rest, [event.to]: moved! }
    }
  }
}

export const applyConversationEvents = (conversations: Conversations, events: ConversationEvent[]): Conversations =>
  events.reduce(applyConversationEvent, conversations)

const added = (id: string, message: Message): ConversationEvent => ({ type: "messageAdded", id, message })

const actionConversation = (state: CoreState, action: Action): ConversationEvent[] => {
  switch (action.type) {
    case "sendMessage":
      return [added(action.id, { from: "user", text: action.text, ...(action.attachments?.length ? { attachments: onlyAttachments(action.attachments) } : {}) })]
    case "answerRequest":
      return [added(action.id, { from: "user", text: action.answer, answerTo: action.requestId })]
    case "moveAgent":
      return Object.hasOwn(state.conversations, action.id) ? [{ type: "conversationMoved", id: action.id, to: action.to }] : []
    case "removeNode":
    case "untrack":
      return subtreeIds(state.map, action.id)
        .filter((id) => Object.hasOwn(state.conversations, id))
        .map((id): ConversationEvent => ({ type: "conversationCleared", id }))
    default:
      return []
  }
}

const eventConversation = (map: MindMap, event: AgentEvent): ConversationEvent[] => {
  if (event.type !== "agentStarted" && event.type !== "agentSaid" && event.type !== "agentNote" && event.type !== "userSaid" && event.type !== "agentAsked" && event.type !== "agentHistory" && event.type !== "agentTool") return []
  const node = findByAgentRef(map, event.agentRef)
  if (!node) return []
  switch (event.type) {
    case "agentStarted":
      return [added(node.id, { from: "user", text: node.title })]
    case "agentSaid":
      return [added(node.id, { from: "agent", text: event.text, ...(event.attachments?.length ? { attachments: onlyAttachments(event.attachments) } : {}) })]
    case "agentNote":
      return [added(node.id, { from: "system", text: event.text, ...(event.harnessId ? { harnessId: event.harnessId } : {}) })]
    case "userSaid":
      return [
        added(node.id, {
          from: "user",
          text: event.text,
          ...(event.attachments?.length ? { attachments: onlyAttachments(event.attachments) } : {}),
          ...(event.harnessId ? { harnessId: event.harnessId } : {}),
        }),
      ]
    case "agentAsked":
      return [added(node.id, { from: "agent", text: event.text, request: { id: event.requestId, kind: event.kind, ...(event.always ? { always: true as const } : {}) }, ...(event.note ? { note: event.note } : {}) })]
    case "agentHistory":
      return [
        {
          type: "conversationLoaded",
          id: node.id,
          messages: boundOutputs(event.messages.map((message) => (message.tool ? (({ tool }) => ({ ...message, text: tool.summary, tool }))({ tool: clampTool(message.tool) }) : message))),
          more: event.more,
        },
      ]
    case "agentTool":
      return [{ type: "toolChanged", id: node.id, tool: clampTool(event.tool) }]
  }
}

export const stepAction = (state: CoreState, action: Action, now?: number): Stepped => {
  const result = applyAction(state.map, action, now)
  if (!result.ok) return result
  const conversationEvents = actionConversation(state, action)
  return {
    ok: true,
    state: { map: result.map, conversations: applyConversationEvents(state.conversations, conversationEvents) },
    events: result.events,
    conversationEvents,
    commands: result.commands,
  }
}

export const stepAgentEvent = (state: CoreState, event: AgentEvent): Stepped => {
  const result = applyAgentEvent(state.map, event)
  if (!result.ok) return result
  const node = (event.type === "userSaid" || event.type === "agentNote") && event.harnessId ? findByAgentRef(result.map, event.agentRef) : undefined
  const repeated = node !== undefined && (state.conversations[node.id] ?? []).some((message) => message.harnessId === (event as { harnessId?: string }).harnessId)
  const conversationEvents = repeated ? [] : eventConversation(result.map, event)
  return {
    ok: true,
    state: { map: result.map, conversations: applyConversationEvents(state.conversations, conversationEvents) },
    events: result.events,
    conversationEvents,
    commands: result.commands,
  }
}

export const stepSchedules = (state: CoreState, now: number): Stepped => {
  const result = tickSchedules(state.map, now)
  if (!result.ok) return result
  const conversationEvents = result.commands.flatMap((command) => {
    const node = command.type === "runSchedule" ? findByAgentRef(result.map, command.agentRef) : undefined
    return node && command.type === "runSchedule" ? [added(node.id, { from: "user", text: scheduledText(command) })] : []
  })
  return {
    ok: true,
    state: { map: result.map, conversations: applyConversationEvents(state.conversations, conversationEvents) },
    events: result.events,
    conversationEvents,
    commands: result.commands,
  }
}

const commandNode = (map: MindMap, command: Command) => {
  if (command.type === "startAgent") return getNode(map.nodes, command.nodeId)
  if (command.type === "importSession" || command.type === "importGroup") return getNode(map.nodes, command.under)
  return findByAgentRef(map, command.agentRef)
}

export const stepCommandFailure = (state: CoreState, command: Command, reason: string): Stepped => {
  const node = commandNode(state.map, command)
  if (!node) return { ok: false, error: "the command's node does not exist anymore" }
  const agent = node.agent
  const restored: MapEvent[] =
    command.type === "runSchedule"
      ? scheduleRefused(state.map, node.id, command.at, reason)
      : command.type === "answerRequest" && agent && (agent.state === "waiting_user" || agent.state === "working") && !agent.pending?.some((r) => r.id === command.requestId)
      ? [
          {
            type: "nodeChanged",
            id: node.id,
            changes: {
              agent: {
                ...agent,
                ...(agent.activityKind === undefined && agent.state === "waiting_user" ? { activity: command.kind === "permission" ? "waiting for permission" : "waiting for an answer", activityKind: "waiting" as const } : {}),
                pending: [...(agent.pending ?? []), { id: command.requestId, kind: command.kind, ...(command.always ? { always: true as const } : {}) }],
              },
            },
          },
        ]
      : []
  const conversationEvents = [added(node.id, { from: "system", text: `failure in ${command.type}: ${reason}` })]
  return {
    ok: true,
    state: {
      map: applyMapEvents(state.map, restored),
      conversations: applyConversationEvents(state.conversations, conversationEvents),
    },
    events: restored,
    conversationEvents,
    commands: [],
  }
}

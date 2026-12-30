export type Side = "left" | "right"
export type ReferenceKind = "file" | "link"

export type ReferenceOrigin = "harness" | "user"

export type Reference = { kind: ReferenceKind; title: string; target: string; origin?: ReferenceOrigin }
export type Attachment = { ref: string; name: string; mime: string }
export type AgentRole = "orchestrator" | "lead" | "subagent"
export type GroupColor = "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink"
export type AgentState = "working" | "waiting_user" | "idle" | "done" | "failed"
export type ActivityKind = "thinking" | "writing" | "command" | "file" | "web" | "delegating" | "waiting" | "compacting" | "other"

export type TaskStatus = "pending" | "in_progress" | "done"

export type AgentTask = { title: string; status: TaskStatus }

export type RequestKind = "permission" | "question"

export type PendingRequest = { id: string; kind: RequestKind; always?: true }

export type CreatedBy = { kind: "session" | "automation"; ref?: string }

export type Interaction = { human: boolean; viewedAt?: number; userMessages?: number; lastUserMessageAt?: number }

export type HarnessFacts = {
  group?: { key: string; title: string }
  folder?: string
  parent?: string
  fixed?: boolean
  lastActivity?: number
  createdBy?: CreatedBy
  interaction?: Interaction
}

export type ModelSelection = { model: string; reasoning?: string }

export type Agent = {
  ref: string
  role?: AgentRole
  provider: string
  model: string
  reasoning?: string
  selection?: ModelSelection
  mode?: string
  modeChoice?: string
  state: AgentState
  contextUsed: number
  activity?: string
  activityKind?: ActivityKind
  tasks?: AgentTask[]
  pending?: PendingRequest[]
  owner?: string
  harness?: HarnessFacts
}

export type ScheduleWhen =
  | { kind: "after"; ms: number }
  | { kind: "at"; at: number }
  | { kind: "every"; ms: number; from?: number }
  | { kind: "daily"; time: string; days?: number[]; zone: string }

export type ScheduleTask = { skill?: string; text?: string }

export type ScheduleOutcome = "sent" | "refused"

export type ScheduleRun = { at: number; outcome: ScheduleOutcome; reason?: string }

export type Schedule = {
  when: ScheduleWhen
  task: ScheduleTask
  next?: number
  paused?: boolean
  waiting?: number
  runs?: ScheduleRun[]
}

export type MapNode = {
  id: string
  parent: string | null
  order: number
  title: string
  icon?: string
  link?: string
  references?: Reference[]
  dismissedReferences?: string[]
  moreReferences?: number
  dismissedSessions?: string[]
  agent?: Agent
  side?: Side
  folder?: string
  followed?: true
  color?: GroupColor
  schedule?: Schedule
  archived?: true
}

export type MindMap = {
  rootId: string
  nodes: Record<string, MapNode>
}

export type Action =
  | {
      type: "createNode"
      id: string
      parent: string
      after?: string
      title: string
      side?: Side
      folder?: string
      followed?: true
    }
  | { type: "editTitle"; id: string; title: string }
  | { type: "moveNode"; id: string; parent: string; after?: string; side?: Side }
  | { type: "removeNode"; id: string }
  | { type: "setIcon"; id: string; icon: string }
  | { type: "removeIcon"; id: string }
  | { type: "setLink"; id: string; link: string }
  | { type: "removeLink"; id: string }
  | { type: "addReference"; id: string; reference: Reference }
  | { type: "removeReference"; id: string; index: number; target?: string }
  | { type: "startAgent"; id: string; role: AgentRole; provider: string; model: string; reasoning?: string; mode?: string; group?: string; folder?: string }
  | { type: "changeFolder"; id: string; folder: string; group?: string }
  | { type: "selectModel"; id: string; model: string; reasoning?: string }
  | { type: "selectMode"; id: string; mode: string }
  | { type: "sendMessage"; id: string; text: string; attachments?: Attachment[] }
  | { type: "answerRequest"; id: string; requestId: string; answer: string }
  | { type: "interruptAgent"; id: string }
  | { type: "loadConversation"; id: string; limit?: number }
  | { type: "moveAgent"; id: string; to: string }
  | { type: "importSession"; provider: string; ref: string; under?: string }
  | { type: "importGroup"; provider: string; key: string; under?: string }
  | { type: "untrack"; id: string }
  | { type: "setGroupColor"; id: string; color: GroupColor }
  | { type: "removeGroupColor"; id: string }
  | { type: "followFolder"; id: string }
  | { type: "unfollowFolder"; id: string }
  | { type: "archiveNode"; id: string }
  | { type: "restoreNode"; id: string }
  | { type: "setSchedule"; id: string; when: ScheduleWhen; task: ScheduleTask }
  | { type: "pauseSchedule"; id: string }
  | { type: "resumeSchedule"; id: string }
  | { type: "removeSchedule"; id: string }

export type AgentEvent =
  | {
      type: "agentStarted"
      agentRef: string
      parentAgentRef?: string
      nodeId?: string
      owner?: string
      harness?: HarnessFacts
      role?: AgentRole
      title?: string
      provider: string
      model: string
      reasoning?: string
      selection?: ModelSelection
      mode?: string
      modeChoice?: string
    }
  | { type: "agentModelChanged"; agentRef: string; model: string; reasoning?: string }
  | { type: "agentModeChanged"; agentRef: string; mode: string }
  | { type: "agentTitleChanged"; agentRef: string; title: string }
  | { type: "agentStateChanged"; agentRef: string; state: AgentState }
  | { type: "agentActivity"; agentRef: string; activity: string; kind?: ActivityKind }
  | { type: "agentTool"; agentRef: string; tool: ToolCall }
  | { type: "agentContextChanged"; agentRef: string; contextUsed: number }
  | { type: "agentTasksChanged"; agentRef: string; tasks: AgentTask[] }
  | { type: "agentSaid"; agentRef: string; text: string; attachments?: Attachment[] }
  | { type: "agentNote"; agentRef: string; text: string; harnessId?: string }
  | { type: "userSaid"; agentRef: string; text: string; attachments?: Attachment[]; harnessId?: string }
  | { type: "agentAsked"; agentRef: string; requestId: string; kind: RequestKind; text: string; always?: true; note?: string }
  | { type: "agentHistory"; agentRef: string; messages: Message[]; more: boolean }
  | { type: "agentRequestClosed"; agentRef: string; requestId: string }
  | { type: "agentHarnessChanged"; agentRef: string; harness: HarnessFacts }
  | { type: "agentFinished"; agentRef: string }
  | { type: "agentRoleCleared"; agentRef: string }
  | { type: "agentReferencesChanged"; agentRef: string; references: Reference[]; rejected?: string[] }
  | { type: "agentFailed"; agentRef: string; reason: string }

export type NodeChanges = Partial<Pick<MapNode, "title" | "references" | "folder" | "dismissedReferences" | "moreReferences" | "dismissedSessions">> & {
  icon?: string | null
  link?: string | null
  color?: GroupColor | null
  followed?: true | null
  archived?: true | null
  agent?: Agent | null
  schedule?: Schedule | null
}

export type MapEvent =
  | { type: "snapshot"; map: MindMap }
  | { type: "nodeAdded"; node: MapNode }
  | { type: "nodeChanged"; id: string; changes: NodeChanges }
  | { type: "nodeMoved"; id: string; parent: string; order: number; side?: Side }
  | { type: "nodeRemoved"; id: string }

export type Command =
  | { type: "startAgent"; nodeId: string; request: string; role: AgentRole; provider: string; model: string; reasoning?: string; mode?: string; group?: string; folder?: string }
  | { type: "sendMessage"; provider: string; agentRef: string; text: string; attachments?: Attachment[]; selection?: ModelSelection; mode?: string }
  | { type: "setMode"; provider: string; agentRef: string; mode: string }
  | { type: "answerRequest"; provider: string; agentRef: string; requestId: string; kind: RequestKind; answer: string; always?: true }
  | { type: "interruptAgent"; provider: string; agentRef: string }
  | { type: "loadConversation"; provider: string; agentRef: string; limit: number }
  | { type: "importSession"; provider: string; ref: string; under: string }
  | { type: "importGroup"; provider: string; key: string; under: string }
  | { type: "regroupAgent"; provider: string; agentRef: string; group: string; folder?: string }
  | { type: "renameAgent"; provider: string; agentRef: string; title: string }
  | { type: "runSchedule"; provider: string; agentRef: string; at: number; skill?: string; text?: string; selection?: ModelSelection; mode?: string }

export type ToolState = "running" | "done" | "failed"

export type ToolCall = {
  id: string
  kind: ActivityKind
  name: string
  summary: string
  description?: string
  detail?: string
  output?: string
  more?: boolean
  exit?: number
  state: ToolState
}

export type Message = {
  from: "user" | "agent" | "system" | "tool"
  text: string
  tool?: ToolCall
  request?: PendingRequest
  note?: string
  answerTo?: string
  attachments?: Attachment[]
  harnessId?: string
}

export type ConversationEvent =
  | { type: "messageAdded"; id: string; message: Message }
  | { type: "conversationCleared"; id: string }
  | { type: "conversationLoaded"; id: string; messages: Message[]; more: boolean }
  | { type: "conversationMoved"; id: string; to: string }
  | { type: "toolChanged"; id: string; tool: ToolCall }

export type Conversations = Record<string, Message[]>

export type CoreState = { map: MindMap; conversations: Conversations }

export type Applied =
  | { ok: true; map: MindMap; events: MapEvent[]; commands: Command[] }
  | { ok: false; error: string }

export type Validation =
  | { ok: true; map: MindMap }
  | { ok: false; errors: string[] }

export type Stepped =
  | { ok: true; state: CoreState; events: MapEvent[]; conversationEvents: ConversationEvent[]; commands: Command[] }
  | { ok: false; error: string }

export type StateValidation =
  | { ok: true; state: CoreState }
  | { ok: false; errors: string[] }

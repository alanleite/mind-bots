import type { AgentEvent, Message } from "../../core/types"

export type { AgentEvent, AgentRole, AgentState, AgentTask, RequestKind, TaskStatus } from "../../core/types"

export type AgentRef = string

export type FileData = { name: string; mime: string; data: Uint8Array }

export type HarnessMessage = Omit<Message, "attachments"> & { files?: FileData[] }

export type ProviderEvent =
  | Exclude<AgentEvent, { type: "agentSaid" | "userSaid" }>
  | { type: "agentSaid" | "userSaid"; agentRef: AgentRef; text: string; files?: FileData[]; harnessId?: string; messageId?: string }
  | { type: "agentTextPartial"; agentRef: AgentRef; messageId: string; text: string }

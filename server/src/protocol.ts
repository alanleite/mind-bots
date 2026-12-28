import type { Action, ConversationEvent, Conversations, MapEvent, MindMap } from "../../core/index"
import type { CatalogPage, CatalogRequest, Check, McpServer, ModeInfo, ModelsPage, ModelsRequest, Place, SkillInfo } from "../../provider/src/provider"

export type ClientMessage =
  | { type: "action"; id?: string; action: Action }
  | { type: "catalog"; id?: string; provider?: string; request?: CatalogRequest }
  | { type: "models"; id?: string; provider?: string; request?: ModelsRequest }
  | { type: "check"; id?: string }
  | { type: "skills"; id?: string; node: string }
  | { type: "mcps"; id?: string; node: string }
  | { type: "folder"; id?: string; provider?: string; folder: string }
  | { type: "watchConversation"; id: string }
  | { type: "unwatchConversation"; id: string }

export type ServerMessage =
  | { type: "state"; map: MindMap; conversations: Conversations; providers: string[]; capabilities: Record<string, string[]>; modes?: Record<string, ModeInfo[]>; zone: string }
  | { type: "mapEvents"; events: MapEvent[] }
  | { type: "conversationEvents"; events: ConversationEvent[] }
  | { type: "refused"; id?: string; error: string; code?: string }
  | { type: "applied"; id: string; events: MapEvent[] }
  | { type: "catalog"; id?: string; provider: string; page: CatalogPage }
  | { type: "models"; id?: string; provider: string; page: ModelsPage }
  | { type: "skills"; id?: string; node: string; provider: string; skills: SkillInfo[] }
  | { type: "mcps"; id?: string; node: string; provider: string; servers: McpServer[] }
  | { type: "folder"; id?: string; provider: string; place: Place }
  | { type: "check"; id?: string; reason: string; report: Check }
  | { type: "partial"; id: string; messageId: string; text: string }
  | { type: "partialCleared"; id: string }

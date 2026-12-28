import { agentNodeId } from "../../core/index"
import type { MindMap } from "../../core/index"

const commands = new Set(["startAgent", "sendMessage", "answerRequest", "interruptAgent", "loadConversation"])

type Candidate = { type?: unknown; id?: unknown }

const renamesSession = (map: MindMap, action: Candidate): boolean => {
  if (action.type !== "editTitle" || typeof action.id !== "string" || !Object.hasOwn(map.nodes, action.id)) return false
  const agent = map.nodes[action.id]!.agent
  return agent !== undefined && action.id === agentNodeId(agent.ref)
}

export const readOnlyRefusal = (map: MindMap, action: Candidate): string | undefined => {
  if (typeof action.type === "string" && commands.has(action.type))
    return `read-only mode: ${action.type} is not accepted, the harness does not receive commands`
  if (renamesSession(map, action)) return "read-only mode: renaming a session is not accepted, the harness does not receive commands"
  return undefined
}

import { agentNodeId } from "../../core/index"
import type { MindMap } from "../../core/index"

const commands = new Set(["startAgent", "sendMessage", "answerRequest", "interruptAgent", "loadConversation"])

type Candidate = { type?: unknown; id?: unknown }

export const titleRefusal = (map: MindMap, action: Candidate): string | undefined => {
  if (action.type !== "editTitle" || typeof action.id !== "string" || !Object.hasOwn(map.nodes, action.id)) return undefined
  const agent = map.nodes[action.id]!.agent
  return agent !== undefined && action.id === agentNodeId(agent.ref)
    ? "the title of a node created for a session comes from the harness and cannot be edited from the map"
    : undefined
}

export const readOnlyRefusal = (map: MindMap, action: Candidate): string | undefined => {
  if (typeof action.type === "string" && commands.has(action.type))
    return `read-only mode: ${action.type} is not accepted, the harness does not receive commands`
  const title = titleRefusal(map, action)
  if (title !== undefined) return `read-only mode: ${title}`
  return undefined
}

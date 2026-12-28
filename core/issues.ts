import { findByAgentRef } from "./map"
import type { Agent, MindMap } from "./types"

export const chosenAgent = (agent: Agent): Agent | undefined =>
  agent.harness?.interaction?.human === true
    ? undefined
    : { ...agent, harness: { ...agent.harness, interaction: { ...agent.harness?.interaction, human: true } } }

export const mapIssues = (map: MindMap): string[] =>
  Object.values(map.nodes).flatMap((node) => {
    const issues: string[] = []
    if (node.agent?.owner !== undefined) {
      const owner = findByAgentRef(map, node.agent.owner)
      if (!owner) issues.push(`subagent "${node.title}" points to owner session ${node.agent.owner}, which is not on the map`)
      else if (node.parent !== owner.id) issues.push(`subagent "${node.title}" is not inside owner session "${owner.title}"`)
    }
    if (node.agent) {
      const twin = Object.values(map.nodes).find((other) => other.id < node.id && other.agent?.provider === node.agent!.provider && other.agent.ref === node.agent!.ref)
      if (twin) issues.push(`nodes "${twin.title}" and "${node.title}" are linked to the same session ${node.agent.ref}`)
    }
    return issues
  })

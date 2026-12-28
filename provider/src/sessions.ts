import { agentNodeId, findByAgentRef, folderHome, sessionFollower } from "../../core/index"
import type { Action, CreatedBy, HarnessFacts, Interaction, MapNode, MindMap } from "../../core/index"
import type { AgentEvent, AgentState } from "./contract"

export type SessionGroup = { key: string; title: string }

export type SessionHint = {
  ref: string
  title?: string
  model?: string
  reasoning?: string
  mode?: string
  parentRef?: string
  parentFixed?: boolean
  group?: SessionGroup
  folder?: string
  lastActivity?: number
  createdBy?: CreatedBy
  interaction?: Interaction
}

export type Placement = { actions: Action[]; events: AgentEvent[]; parentRef: string | null }

export const sessionNodeId = agentNodeId

export const folderNodeId = (map: MindMap, key: string) => {
  const base = `project:${key}`
  let id = base
  for (let index = 2; Object.hasOwn(map.nodes, id); index += 1) id = `${base}#${index}`
  return id
}

export const providerNodeId = (provider: string) => `provider:${provider}`

export const nodeOfSession = (map: MindMap, sessionId: string): MapNode | undefined =>
  findByAgentRef(map, sessionId) ?? (Object.hasOwn(map.nodes, sessionNodeId(sessionId)) ? map.nodes[sessionNodeId(sessionId)] : undefined)

export const followsTitle = (node: MapNode, sessionId: string) => node.id === sessionNodeId(sessionId)

export const titleChanged = (map: MindMap, sessionId: string, title: string): AgentEvent[] => {
  const node = findByAgentRef(map, sessionId)
  return node && followsTitle(node, sessionId) && node.title !== title ? [{ type: "agentTitleChanged", agentRef: sessionId, title }] : []
}

const stateChanged = (agentRef: string, state: AgentState): AgentEvent => ({ type: "agentStateChanged", agentRef, state })

const reconcile = (agentRef: string, current: AgentState, running: boolean): AgentEvent[] => {
  if (running) return current === "idle" || current === "done" || current === "failed" ? [stateChanged(agentRef, "working")] : []
  return current === "working" || current === "waiting_user" ? [stateChanged(agentRef, "idle")] : []
}

export const factsOf = (session: SessionHint): HarnessFacts => ({
  ...(session.group ? { group: session.group } : {}),
  ...(session.folder !== undefined ? { folder: session.folder } : {}),
  ...(session.parentRef !== undefined ? { parent: session.parentRef } : {}),
  ...(session.parentFixed ? { fixed: true } : {}),
  ...(session.lastActivity !== undefined ? { lastActivity: session.lastActivity } : {}),
  ...(session.createdBy ? { createdBy: session.createdBy } : {}),
  ...(session.interaction ? { interaction: session.interaction } : {}),
})

export const touched = (map: MindMap, agentRef: string, at: number): AgentEvent[] => {
  const agent = findByAgentRef(map, agentRef)?.agent
  return agent ? [{ type: "agentHarnessChanged", agentRef, harness: { ...agent.harness, lastActivity: at } }] : []
}

const sameFacts = (a: HarnessFacts | undefined, b: HarnessFacts) =>
  a?.group?.key === b.group?.key &&
  a?.group?.title === b.group?.title &&
  a?.folder === b.folder &&
  a?.parent === b.parent &&
  Boolean(a?.fixed) === Boolean(b.fixed) &&
  a?.lastActivity === b.lastActivity &&
  a?.createdBy?.kind === b.createdBy?.kind &&
  a?.createdBy?.ref === b.createdBy?.ref &&
  a?.interaction?.human === b.interaction?.human &&
  a?.interaction?.viewedAt === b.interaction?.viewedAt &&
  a?.interaction?.userMessages === b.interaction?.userMessages &&
  a?.interaction?.lastUserMessageAt === b.interaction?.lastUserMessageAt

export const adoptChildren = (map: MindMap, parentRef: string): AgentEvent[] =>
  Object.values(map.nodes).flatMap((node): AgentEvent[] =>
    node.agent?.harness?.fixed && node.agent.harness.parent === parentRef && node.agent.owner !== parentRef
      ? [{ type: "agentHarnessChanged", agentRef: node.agent.ref, harness: node.agent.harness }]
      : [],
  )


export const creatorNode = (map: MindMap, session: SessionHint): MapNode | undefined => {
  const by = session.createdBy
  if (session.parentRef !== undefined || by?.kind !== "session" || by.ref === undefined || by.ref === session.ref) return undefined
  const node = findByAgentRef(map, by.ref)
  return node && !(node.dismissedSessions ?? []).includes(session.ref) ? node : undefined
}

export const followed = (map: MindMap, session: SessionHint): boolean =>
  findByAgentRef(map, session.ref) !== undefined ||
  creatorNode(map, session) !== undefined ||
  (session.parentRef !== undefined && findByAgentRef(map, session.parentRef) !== undefined) ||
  sessionFollower(map, factsOf(session)) !== undefined

const modelLabel = (model: string, reasoning: string | undefined) => (reasoning === undefined ? model : `${model} (${reasoning})`)

export const unownedWindowMs = 24 * 3_600_000

export type UnownedSession = { provider: string; ref: string; title: string; group?: SessionGroup; createdAt: number }

export const unownedSessions = (map: MindMap, sessions: { hint: SessionHint; createdAt?: number }[], provider: string, now: number): UnownedSession[] => {
  const groups = new Set(Object.values(map.nodes).flatMap((node) => (node.agent?.provider === provider && node.agent.harness?.group ? [node.agent.harness.group.key] : [])))
  return sessions
    .filter(({ hint, createdAt }) => hint.parentRef === undefined && hint.createdBy === undefined && createdAt !== undefined && now - createdAt <= unownedWindowMs && hint.group !== undefined && groups.has(hint.group.key) && !followed(map, hint))
    .sort((a, b) => b.createdAt! - a.createdAt!)
    .map(({ hint, createdAt }) => ({ provider, ref: hint.ref, title: hint.title || hint.ref, ...(hint.group ? { group: hint.group } : {}), createdAt: createdAt! }))
}

export const describeFix = (before: MindMap, after: MindMap, sessionRef: string): string | undefined => {
  const old = findByAgentRef(before, sessionRef)
  const now = findByAgentRef(after, sessionRef)
  if (!now?.agent) return undefined
  if (!old?.agent) return `"${now.title}": the session entered the map`
  const titleOf = (map: MindMap, id: string | null) => (id === null ? "" : (map.nodes[id]?.title ?? id))
  const changes = [
    old.title !== now.title ? `title "${old.title}" → "${now.title}"` : undefined,
    old.agent.state !== now.agent.state ? `state ${old.agent.state} → ${now.agent.state}` : undefined,
    old.agent.model !== now.agent.model || old.agent.reasoning !== now.agent.reasoning
      ? `model in use ${modelLabel(old.agent.model, old.agent.reasoning)} → ${modelLabel(now.agent.model, now.agent.reasoning)}`
      : undefined,
    old.agent.mode !== now.agent.mode && now.agent.mode !== undefined ? `permission mode in use ${old.agent.mode ?? "unknown"} → ${now.agent.mode}` : undefined,
    old.agent.owner !== now.agent.owner ? `owner session ${old.agent.owner ?? "none"} → ${now.agent.owner ?? "none"}` : undefined,
    old.agent.harness?.group?.key !== now.agent.harness?.group?.key ? `group ${old.agent.harness?.group?.title ?? "none"} → ${now.agent.harness?.group?.title ?? "none"}` : undefined,
    old.agent.harness?.folder !== undefined && now.agent.harness?.folder !== undefined && old.agent.harness.folder !== now.agent.harness.folder && old.agent.harness.group?.key === now.agent.harness.group?.key
      ? `folder ${old.agent.harness.folder} → ${now.agent.harness.folder}`
      : undefined,
    old.agent.harness?.parent !== now.agent.harness?.parent ? `parent session ${old.agent.harness?.parent ?? "none"} → ${now.agent.harness?.parent ?? "none"}` : undefined,
    old.parent !== now.parent ? `moved from "${titleOf(before, old.parent)}" to "${titleOf(after, now.parent)}"` : undefined,
  ].filter((change) => change !== undefined)
  return changes.length === 0 ? undefined : `"${now.title}": ${changes.join("; ")}`
}

export const describeFixes = (before: MindMap, after: MindMap): string[] =>
  Object.values(after.nodes).flatMap((node) => {
    const fix = node.agent ? describeFix(before, after, node.agent.ref) : undefined
    return fix === undefined ? [] : [fix]
  })

export const groupPlacement = (map: MindMap, group: SessionGroup, under: string, followed: boolean): Action[] => {
  const home = folderHome(map, group.key)
  if (!home) return [{ type: "createNode", id: folderNodeId(map, group.key), parent: under, title: group.title, folder: group.key, ...(followed ? { followed: true as const } : {}) }]
  return followed && !home.followed ? [{ type: "followFolder", id: home.id }] : []
}

export const placeSession = (map: MindMap, session: SessionHint, running: boolean | undefined, provider: string, home?: string, explicit = false): Placement => {
  const node = nodeOfSession(map, session.ref)
  const parentNode = session.parentRef === undefined ? undefined : nodeOfSession(map, session.parentRef)
  const title = session.title || session.ref
  const actions: Action[] = []
  const folderPlace = sessionFollower(map, factsOf(session)) ?? (session.group ? folderHome(map, session.group.key) : map.nodes[providerNodeId(provider)])
  const first = (explicit && session.group ? folderPlace?.id : undefined) ?? home ?? (explicit ? undefined : creatorNode(map, session)?.id)
  const placeOf = (): string => {
    if (folderPlace) return folderPlace.id
    const id = session.group ? folderNodeId(map, session.group.key) : providerNodeId(provider)
    actions.push(session.group ? { type: "createNode", id, parent: map.rootId, title: session.group.title, folder: session.group.key, followed: true } : { type: "createNode", id, parent: map.rootId, title: provider })
    return id
  }
  if (!node) actions.push({ type: "createNode", id: sessionNodeId(session.ref), parent: parentNode?.id ?? (first !== undefined && first in map.nodes ? first : placeOf()), title })
  else if (!node.agent && followsTitle(node, session.ref) && node.title !== title) actions.push({ type: "editTitle", id: node.id, title })
  const known = node?.agent?.harness
  const human = Boolean(session.interaction?.human || known?.interaction?.human)
  const interaction = session.interaction || known?.interaction ? { ...known?.interaction, ...session.interaction, human } : undefined
  const facts = {
    ...factsOf(session),
    ...(session.createdBy === undefined && known?.createdBy ? { createdBy: known.createdBy } : {}),
    ...(interaction ? { interaction } : {}),
  }
  const ownerMissing = Boolean(session.parentFixed && parentNode && node?.agent && node.agent.owner !== session.parentRef)
  const refreshed = node?.agent && (!sameFacts(node.agent.harness, facts) || ownerMissing)
  const remodeled = node?.agent && session.model !== undefined && (node.agent.model !== session.model || node.agent.reasoning !== session.reasoning)
  const remoded = node?.agent && session.mode !== undefined && node.agent.mode !== session.mode
  const events: AgentEvent[] = node?.agent
    ? [
        ...titleChanged(map, session.ref, title),
        ...(refreshed ? [{ type: "agentHarnessChanged", agentRef: session.ref, harness: facts } as const] : []),
        ...(remodeled ? [{ type: "agentModelChanged", agentRef: session.ref, model: session.model!, ...(session.reasoning !== undefined ? { reasoning: session.reasoning } : {}) } as const] : []),
        ...(remoded ? [{ type: "agentModeChanged", agentRef: session.ref, mode: session.mode! } as const] : []),
        ...(running === undefined ? [] : reconcile(session.ref, node.agent.state, running)),
      ]
    : [
        {
          type: "agentStarted",
          agentRef: session.ref,
          nodeId: sessionNodeId(session.ref),
          harness: facts,
          ...(session.parentFixed && parentNode ? { owner: session.parentRef! } : {}),
          ...(session.parentRef === undefined ? {} : { role: "subagent" as const }),
          title,
          provider,
          model: session.model ?? "unknown",
          ...(session.model !== undefined && session.reasoning !== undefined ? { reasoning: session.reasoning } : {}),
          ...(session.mode !== undefined ? { mode: session.mode } : {}),
        },
        ...(running ? [] : [stateChanged(session.ref, "idle")]),
      ]
  return { actions, events, parentRef: parentNode ? session.parentRef! : null }
}

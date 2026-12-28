import { agentNodeId, childrenOf, findByAgentRef, folderOf, followMoves, isSelfOrDescendant, isSide, lighterSide, movedTo, orderAfter, sessionFollower, withoutSubtree, getNode, subtreeIds } from "./map"
import { applyMapEvents } from "./events"
import { chosenAgent, nextSelection } from "./issues"
import { sessionMaterial, userReference, withoutReference } from "./references"
import { invalidActionFields, isAgentRole, isEmoji, isLink, linkLimit, onlyAttachments, validateAttachments, validateReference, GROUP_COLORS, isGroupColor } from "./validate"
import { applyScheduleAction, isScheduleAction } from "./schedule"
import type { Action, Agent, Applied, Command, MapEvent, MapNode, MindMap } from "./types"

export const defaultLoadLimit = 50
export const maxLoadLimit = 500

const fail = (error: string): Applied => ({ ok: false, error })

const done = (map: MindMap, events: MapEvent[], commands: Command[] = []): Applied => ({
  ok: true,
  map: applyMapEvents(map, events),
  events,
  commands,
})

const ownerNode = (map: MindMap, agent: Agent | undefined) => (agent?.owner === undefined ? undefined : findByAgentRef(map, agent.owner))

const chosen = (node: MapNode): MapEvent[] => {
  const agent = node.agent ? chosenAgent(node.agent) : undefined
  return agent ? [{ type: "nodeChanged", id: node.id, changes: { agent } }] : []
}

const folderText = (folder: unknown) => typeof folder === "string" && folder !== ""

const liveAgent = (map: MindMap, id: string): Agent | string => {
  const node = getNode(map.nodes, id)
  if (!node) return `node "${id}" does not exist`
  if (!node.agent) return `node "${id}" has no agent`
  if (node.agent.state === "done" || node.agent.state === "failed") return `the agent of node "${id}" has already finished`
  return node.agent
}

export const applyAction = (map: MindMap, action: Action, now?: number): Applied => {
  const invalid = invalidActionFields(action)
  if (invalid) return fail(invalid)
  if (isScheduleAction(action)) return applyScheduleAction(map, action, now)
  switch (action?.type) {
    case "createNode": {
      if (getNode(map.nodes, action.id)) return fail(`a node with id "${action.id}" already exists`)
      if (!getNode(map.nodes, action.parent)) return fail(`parent "${action.parent}" does not exist`)
      if (action.side !== undefined && !isSide(action.side)) return fail("invalid side")
      if (action.side !== undefined && action.parent !== map.rootId) return fail("side only applies to children of the root")
      if (action.folder !== undefined && !folderText(action.folder)) return fail("folder must be a folder (non-empty text)")
      if (action.followed !== undefined && action.followed !== true) return fail("followed only accepts true (follow the node's folder)")
      const folder = action.folder ?? folderOf(getNode(map.nodes, action.parent))
      if (action.followed && folder === undefined) return fail("only a node with a folder can follow: the new node has no folder (nor does its parent)")
      const order = orderAfter(map, action.parent, action.after)
      if (order === null) return fail(`"${action.after}" is not a child of "${action.parent}"`)
      const node: MapNode = {
        id: action.id,
        parent: action.parent,
        order,
        title: action.title,
        ...(action.parent === map.rootId ? { side: action.side ?? lighterSide(map) } : {}),
        ...(folder !== undefined ? { folder } : {}),
        ...(action.followed ? { followed: true as const } : {}),
      }
      return done(map, [...(action.followed ? followMoves(map, action.id, folder!) : []), { type: "nodeAdded", node }])
    }
    case "editTitle": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.title === action.title) return done(map, [])
      if (!node.agent || node.id !== agentNodeId(node.agent.ref)) return done(map, [{ type: "nodeChanged", id: action.id, changes: { title: action.title } }])
      if (action.title.trim() === "") return fail(`the title of session "${node.title}" cannot be empty`)
      return done(map, chosen(node), [{ type: "renameAgent", provider: node.agent.provider, agentRef: node.agent.ref, title: action.title }])
    }
    case "moveNode": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.parent === null) return fail("the root cannot be moved")
      if (!getNode(map.nodes, action.parent)) return fail(`parent "${action.parent}" does not exist`)
      if (isSelfOrDescendant(map, action.parent, action.id))
        return fail("a node cannot be moved into itself")
      const owner = ownerNode(map, node.agent)
      if (owner && action.parent !== owner.id)
        return fail(`the subagent belongs to session "${owner.title}" and can only be reordered within it`)
      if (action.side !== undefined && !isSide(action.side)) return fail("invalid side")
      if (action.side !== undefined && action.parent !== map.rootId) return fail("side only applies to children of the root")
      const order = orderAfter(map, action.parent, action.after, action.id)
      if (order === null) return fail(`"${action.after}" is not a child of "${action.parent}"`)
      if (action.parent !== map.rootId) return done(map, [{ type: "nodeMoved", id: action.id, parent: action.parent, order }, ...chosen(node)])
      const kept = node.parent === map.rootId && isSide(node.side) ? node.side : lighterSide(withoutSubtree(map, action.id))
      return done(map, [{ type: "nodeMoved", id: action.id, parent: action.parent, order, side: action.side ?? kept }, ...chosen(node)])
    }
    case "setIcon": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!isEmoji(action.icon)) return fail("icon must be a single emoji")
      if (node.icon === action.icon) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: action.id, changes: { icon: action.icon } }])
    }
    case "removeIcon": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.icon === undefined) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: action.id, changes: { icon: null } }])
    }
    case "setLink": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!isLink(action.link)) return fail(`link must be one line of text, up to ${linkLimit} characters`)
      if (node.link === action.link) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: action.id, changes: { link: action.link } }])
    }
    case "removeLink": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.link === undefined) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: action.id, changes: { link: null } }])
    }
    case "setGroupColor":
    case "removeGroupColor": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (action.type === "removeGroupColor") return node.color === undefined ? done(map, []) : done(map, [{ type: "nodeChanged", id: node.id, changes: { color: null } }])
      if (!isGroupColor(action.color)) return fail(`color must be one of ${GROUP_COLORS.join(", ")}`)
      if (node.color === action.color) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { color: action.color } }])
    }
    case "addReference": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      const errors = validateReference(`node "${action.id}"`, action.reference)
      if (errors.length > 0) return fail(errors.join("; "))
      if (action.reference.origin === "harness") return fail("only the harness recognizes references; a hand-added one has origin user")
      return done(map, [{ type: "nodeChanged", id: action.id, changes: userReference(node, action.reference) }])
    }
    case "removeReference": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      const references = node.references ?? []
      if (!Number.isInteger(action.index) || action.index < 0 || action.index >= references.length)
        return fail(`invalid reference index in "${action.id}"`)
      const index = action.target === undefined || references[action.index]!.target === action.target ? action.index : references.findIndex((reference) => reference.target === action.target)
      if (index < 0) return fail(`reference "${action.target}" is no longer in "${action.id}"`)
      return done(map, [{ type: "nodeChanged", id: action.id, changes: withoutReference(node, index) }])
    }
    case "removeNode": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.parent === null) return fail("the root cannot be removed")
      const linked = subtreeIds(map, action.id).filter((id) => getNode(map.nodes, id)?.agent !== undefined).length
      if (linked > 0)
        return fail(`the node is linked to ${linked} session(s) and cannot be deleted; deleting does not command the harness, to stop a session use interrupt`)
      return done(map, [{ type: "nodeRemoved", id: action.id }])
    }
    case "startAgent": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.agent) return fail(`node "${action.id}" already has an agent`)
      if (node.title.trim() === "") return fail("the node's text is the initial request and cannot be empty")
      if (!isAgentRole(action.role)) return fail("invalid role")
      if (action.role === "subagent") return fail("subagent is a harness fact (a session with a parent session); when starting from the map, choose orchestrator or lead")
      if (!action.provider || !action.model) return fail("provider and model cannot be empty")
      if (action.reasoning === "") return fail("reasoning cannot be empty; for the model's default, omit the field")
      if (action.mode === "") return fail("mode cannot be empty; for the harness's default, omit the field")
      const { role, provider, model } = action
      if (action.group !== undefined && (typeof action.group !== "string" || action.group === "")) return fail("group must be the key of a harness group")
      if (action.folder !== undefined && !folderText(action.folder)) return fail("folder must be a harness folder")
      const folder = action.folder ?? node.folder
      if (folder !== undefined && action.group === undefined) return fail("the folder must be verified by the harness before starting (group missing)")
      const group = action.group
      return done(map, [], [
        {
          type: "startAgent",
          nodeId: node.id,
          request: node.title,
          role,
          provider,
          model,
          ...(action.reasoning !== undefined ? { reasoning: action.reasoning } : {}),
          ...(action.mode !== undefined ? { mode: action.mode } : {}),
          ...(group !== undefined ? { group } : {}),
          ...(folder !== undefined ? { folder } : {}),
        },
      ])
    }
    case "changeFolder": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!folderText(action.folder)) return fail("folder must be a folder (non-empty text)")
      if (!node.agent) {
        if (node.folder === action.folder) return done(map, [])
        return done(map, [...(node.followed ? followMoves(map, node.id, action.folder) : []), { type: "nodeChanged", id: node.id, changes: { folder: action.folder } }])
      }
      if (typeof action.group !== "string" || action.group === "") return fail("the folder must be verified by the harness before the change (group missing)")
      if (node.agent.owner !== undefined) return fail(`subagent "${node.title}" runs in the owner session's folder; change that folder instead`)
      if (node.agent.harness?.folder === action.folder) return fail(`session "${node.title}" already runs in ${action.folder}`)
      return done(map, chosen(node), [{ type: "regroupAgent", provider: node.agent.provider, agentRef: node.agent.ref, group: action.group, folder: action.folder }])
    }
    case "selectModel": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!node.agent) return fail(`node "${action.id}" has no agent`)
      if (action.model === "") return fail("model cannot be empty")
      if (action.reasoning === "") return fail("reasoning cannot be empty; for the model's default, omit the field")
      const selection = { model: action.model, ...(action.reasoning !== undefined ? { reasoning: action.reasoning } : {}) }
      if (node.agent.selection?.model === selection.model && node.agent.selection.reasoning === selection.reasoning) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent: { ...node.agent, selection } } }])
    }
    case "selectMode": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!node.agent) return fail(`node "${action.id}" has no agent`)
      if (action.mode === "") return fail("mode cannot be empty")
      if (node.agent.modeChoice === action.mode) return done(map, [])
      const command: Command = { type: "setMode", provider: node.agent.provider, agentRef: node.agent.ref, mode: action.mode }
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent: { ...node.agent, modeChoice: action.mode } } }], [command])
    }
    case "sendMessage": {
      const agent = liveAgent(map, action.id)
      if (typeof agent === "string") return fail(agent)
      const invalid = validateAttachments("sendMessage", action.attachments)
      if (invalid.length > 0) return fail(invalid.join("; "))
      const attachments = onlyAttachments(action.attachments)
      if (action.text.trim() === "" && attachments.length === 0) return fail("the message cannot be empty")
      return done(map, [], [
        {
          type: "sendMessage",
          provider: agent.provider,
          agentRef: agent.ref,
          text: action.text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(agent.selection ? { selection: nextSelection(agent) } : {}),
          ...(agent.modeChoice ? { mode: agent.modeChoice } : {}),
        },
      ])
    }
    case "answerRequest": {
      const agent = liveAgent(map, action.id)
      if (typeof agent === "string") return fail(agent)
      const request = agent.pending?.find((r) => r.id === action.requestId)
      if (!request) return fail(`request "${action.requestId}" is not pending in "${action.id}"`)
      if (request.kind === "permission" && action.answer !== "allow" && action.answer !== "deny" && action.answer !== "always")
        return fail('the answer to a permission must be "allow", "always" or "deny"')
      if (action.answer === "always" && request.kind === "permission" && !request.always)
        return fail(`the harness does not offer always allowing request "${request.id}"; allow it once or deny it`)
      if (action.answer.trim() === "") return fail("the answer cannot be empty")
      const { pending, ...rest } = agent
      const remaining = (pending ?? []).filter((r) => r.id !== request.id)
      const { activity, activityKind, ...calm } = rest
      const next: Agent = remaining.length > 0 ? { ...rest, pending: remaining } : activityKind === "waiting" ? calm : rest
      return done(
        map,
        [{ type: "nodeChanged", id: action.id, changes: { agent: next } }],
        [{ type: "answerRequest", provider: agent.provider, agentRef: agent.ref, requestId: request.id, kind: request.kind, answer: action.answer, ...(request.always ? { always: true as const } : {}) }],
      )
    }
    case "interruptAgent": {
      const agent = liveAgent(map, action.id)
      if (typeof agent === "string") return fail(agent)
      return done(map, [], [{ type: "interruptAgent", provider: agent.provider, agentRef: agent.ref }])
    }
    case "loadConversation": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!node.agent) return fail(`node "${action.id}" has no agent`)
      const limit = action.limit === undefined ? defaultLoadLimit : action.limit
      if (!Number.isInteger(limit) || limit < 1 || limit > maxLoadLimit)
        return fail(`limit must be an integer from 1 to ${maxLoadLimit}`)
      return done(map, [], [{ type: "loadConversation", provider: node.agent.provider, agentRef: node.agent.ref, limit }])
    }
    case "moveAgent": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (!node.agent) return fail(`node "${action.id}" has no agent`)
      if (ownerNode(map, node.agent)) return fail("the subagent belongs to the session that created it; its link does not pass to another node")
      const target = getNode(map.nodes, action.to)
      if (!target) return fail(`node "${action.to}" does not exist`)
      if (target.agent) return fail(`node "${action.to}" already has an agent`)
      const owned = childrenOf(map, node.id).filter((child) => child.agent?.owner === node.agent!.ref)
      if (owned.some((child) => isSelfOrDescendant(map, target.id, child.id)))
        return fail("the destination is inside a subagent of this session, which follows the session")
      const base = orderAfter(map, target.id, undefined)!
      const material = sessionMaterial(node, target)
      return done(map, [
        { type: "nodeChanged", id: node.id, changes: { agent: null, ...material.from, ...(node.schedule ? { schedule: null } : {}) } },
        { type: "nodeChanged", id: target.id, changes: { agent: chosenAgent(node.agent) ?? node.agent, ...material.to, ...(node.schedule ? { schedule: node.schedule } : {}) } },
        ...owned.map((child, index) => movedTo(map, child.id, target.id, base + index)),
      ])
    }
    case "importSession": {
      if (!action.provider || !action.ref) return fail("provider and ref cannot be empty")
      const under = action.under ?? map.rootId
      if (!getNode(map.nodes, under)) return fail(`node "${under}" does not exist`)
      if (findByAgentRef(map, action.ref)) return fail(`session "${action.ref}" is already on the map`)
      return done(map, [], [{ type: "importSession", provider: action.provider, ref: action.ref, under }])
    }
    case "importGroup": {
      if (!action.provider || !action.key) return fail("provider and key cannot be empty")
      const under = action.under ?? map.rootId
      if (!getNode(map.nodes, under)) return fail(`node "${under}" does not exist`)
      return done(map, [], [{ type: "importGroup", provider: action.provider, key: action.key, under }])
    }
    case "untrack": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (node.parent === null) return fail("the root cannot be removed")
      const leaving = new Set(subtreeIds(map, action.id))
      const stays = (id: string | undefined) => id !== undefined && getNode(map.nodes, id) !== undefined && !leaving.has(id)
      for (const id of leaving) {
        const agent = getNode(map.nodes, id)?.agent
        const harness = agent?.harness
        const follower = agent ? sessionFollower(map, harness)?.id : undefined
        const parentRef = harness?.parent ?? agent?.owner
        const parent = parentRef ? findByAgentRef(map, parentRef)?.id : undefined
        if (stays(follower))
          return fail(`session "${getNode(map.nodes, id)!.title}" is still followed by node "${getNode(map.nodes, follower!)!.title}", which follows its folder; stop following the folder on that node`)
        if (stays(parent))
          return fail(`session "${getNode(map.nodes, id)!.title}" is still followed by session "${getNode(map.nodes, parent!)!.title}"; stop following the parent session`)
      }
      const remembered = new Map<string, string[]>()
      for (const id of leaving) {
        const agent = getNode(map.nodes, id)?.agent
        const by = agent?.harness?.createdBy
        if (!agent || agent.harness?.parent !== undefined || by?.kind !== "session" || by.ref === undefined) continue
        const creator = findByAgentRef(map, by.ref)
        if (!creator || leaving.has(creator.id)) continue
        const known = remembered.get(creator.id) ?? creator.dismissedSessions ?? []
        if (!known.includes(agent.ref)) remembered.set(creator.id, [...known, agent.ref])
      }
      return done(map, [
        { type: "nodeRemoved", id: action.id },
        ...[...remembered].map(([id, dismissedSessions]): MapEvent => ({ type: "nodeChanged", id, changes: { dismissedSessions } })),
      ])
    }
    case "followFolder":
    case "unfollowFolder": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      if (action.type === "unfollowFolder") return node.followed ? done(map, [{ type: "nodeChanged", id: node.id, changes: { followed: null } }]) : done(map, [])
      const folder = folderOf(node)
      if (folder === undefined) return fail(`node "${node.title}" has no folder; choose its folder before following`)
      if (node.followed) return done(map, [])
      return done(map, [...followMoves(map, node.id, folder), { type: "nodeChanged", id: node.id, changes: { followed: true } }])
    }
    case "archiveNode":
    case "restoreNode": {
      const node = getNode(map.nodes, action.id)
      if (!node) return fail(`node "${action.id}" does not exist`)
      const archive = action.type === "archiveNode"
      if (!archive) return node.archived ? done(map, [{ type: "nodeChanged", id: node.id, changes: { archived: null } }]) : done(map, [])
      if (node.parent === null) return fail("the root cannot be archived")
      return node.archived ? done(map, []) : done(map, [{ type: "nodeChanged", id: node.id, changes: { archived: true } }])
    }
    default:
      return fail("unknown action")
  }
}

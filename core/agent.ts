import { applyMapEvents } from "./events"
import { agentNodeId, findByAgentRef, isSelfOrDescendant, lighterSide, movedTo, orderAfter, getNode } from "./map"
import { recognized } from "./references"
import { isActivityKind, isRequestKind, validateTool, validateAttachments, validateHarness, validateReference, validateSelection, validateTargets, validateTasks } from "./validate"
import type { Agent, AgentEvent, Applied, HarnessFacts, MapEvent, MapNode, MindMap } from "./types"

const fail = (error: string): Applied => ({ ok: false, error })

const isText = (value: unknown): value is string => typeof value === "string" && value !== ""

const done = (map: MindMap, events: MapEvent[]): Applied => ({
  ok: true,
  map: applyMapEvents(map, events),
  events,
  commands: [],
})

const change = (map: MindMap, ref: string, patch: Partial<Agent>): Applied => {
  const node = findByAgentRef(map, ref)
  if (!node || !node.agent) return fail(`agent "${ref}" does not exist`)
  return done(map, [
    { type: "nodeChanged", id: node.id, changes: { agent: { ...node.agent, ...patch } } },
  ])
}

const end = (map: MindMap, ref: string, patch: Partial<Agent>): Applied => {
  const node = findByAgentRef(map, ref)
  if (!node || !node.agent) return fail(`agent "${ref}" does not exist`)
  const { pending: _, activityKind, activity, ...rest } = node.agent
  const kept = activityKind === undefined && activity !== undefined ? { activity } : {}
  return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent: { ...rest, ...kept, ...patch } } }])
}

const ownerFrom = (harness: HarnessFacts | undefined) => (harness?.fixed && harness.parent !== undefined ? harness.parent : undefined)

const keptOwner = (map: MindMap, node: MapNode, owner: string | undefined) => {
  const ownerNode = owner === undefined ? undefined : findByAgentRef(map, owner)
  return ownerNode && !isSelfOrDescendant(map, ownerNode.id, node.id) ? owner : undefined
}

const followOwner = (map: MindMap, node: MapNode, owner: string | undefined): MapEvent[] => {
  const ownerNode = owner === undefined ? undefined : findByAgentRef(map, owner)
  if (!ownerNode || node.parent === ownerNode.id || isSelfOrDescendant(map, ownerNode.id, node.id)) return []
  return [movedTo(map, node.id, ownerNode.id, orderAfter(map, ownerNode.id, undefined)!)]
}

export const applyAgentEvent = (map: MindMap, event: AgentEvent): Applied => {
  switch (event.type) {
    case "agentStarted": {
      if (!event.agentRef || !event.provider || !event.model)
        return fail("agentRef, provider and model cannot be empty")
      if (event.parentAgentRef === "") return fail("parentAgentRef cannot be empty")
      if (event.owner === "") return fail("owner cannot be empty")
      if (findByAgentRef(map, event.agentRef)) return fail(`agent "${event.agentRef}" already exists`)
      if (event.reasoning === "") return fail("reasoning cannot be empty")
      if (event.mode !== undefined && !isText(event.mode)) return fail("mode cannot be empty")
      if (event.modeChoice !== undefined && !isText(event.modeChoice)) return fail("modeChoice cannot be empty")
      if (event.selection !== undefined) {
        const errors = validateSelection(`agent "${event.agentRef}": selection`, event.selection)
        if (errors.length > 0) return fail(errors.join("; "))
      }
      const base: Agent = {
        ref: event.agentRef,
        ...(event.role === undefined ? {} : { role: event.role }),
        provider: event.provider,
        model: event.model,
        ...(event.reasoning === undefined ? {} : { reasoning: event.reasoning }),
        ...(event.selection === undefined ? {} : { selection: event.selection }),
        ...(event.mode === undefined ? {} : { mode: event.mode }),
        ...(event.modeChoice === undefined ? {} : { modeChoice: event.modeChoice }),
        state: "working",
        contextUsed: 0,
        ...(event.harness === undefined ? {} : { harness: event.harness }),
      }
      if (event.harness !== undefined) {
        const errors = validateHarness(`agent "${event.agentRef}"`, event.harness)
        if (errors.length > 0) return fail(errors.join("; "))
      }
      const candidate = event.owner ?? ownerFrom(event.harness)
      if (event.nodeId !== undefined) {
        if (event.parentAgentRef !== undefined) return fail("nodeId and parentAgentRef cannot come together")
        const target = getNode(map.nodes, event.nodeId)
        if (!target) return fail(`node "${event.nodeId}" does not exist`)
        if (target.agent) return fail(`node "${event.nodeId}" already has an agent`)
        const owner = keptOwner(map, target, candidate)
        const agent: Agent = owner ? { ...base, owner } : base
        const bound: MapEvent = { type: "nodeChanged", id: target.id, changes: { agent } }
        return done(map, [bound, ...followOwner(map, target, owner)])
      }
      const id = agentNodeId(event.agentRef)
      if (getNode(map.nodes, id)) return fail(`a node with id "${id}" already exists`)
      if (candidate !== undefined && event.parentAgentRef !== undefined && candidate !== event.parentAgentRef)
        return fail("owner and parentAgentRef diverge")
      const parentNode = event.parentAgentRef
        ? findByAgentRef(map, event.parentAgentRef)
        : ((candidate === undefined ? undefined : findByAgentRef(map, candidate)) ?? getNode(map.nodes, map.rootId))
      if (!parentNode) return fail(`parent agent "${event.parentAgentRef}" does not exist`)
      const agent: Agent = candidate && findByAgentRef(map, candidate) ? { ...base, owner: candidate } : base
      const node = {
        id,
        parent: parentNode.id,
        order: orderAfter(map, parentNode.id, undefined)!,
        title: event.title ?? event.agentRef,
        agent,
        ...(parentNode.id === map.rootId ? { side: lighterSide(map) } : {}),
      }
      return done(map, [{ type: "nodeAdded", node }])
    }
    case "agentModelChanged": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (typeof event.model !== "string" || event.model === "") return fail("model cannot be empty")
      if (event.reasoning !== undefined && (typeof event.reasoning !== "string" || event.reasoning === "")) return fail("reasoning cannot be empty")
      if (node.agent.model === event.model && node.agent.reasoning === event.reasoning) return done(map, [])
      const { reasoning: _, ...rest } = node.agent
      const agent: Agent = { ...rest, model: event.model, ...(event.reasoning === undefined ? {} : { reasoning: event.reasoning }) }
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent } }])
    }
    case "agentModeChanged": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (!isText(event.mode)) return fail("mode cannot be empty")
      if (node.agent.mode === event.mode) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent: { ...node.agent, mode: event.mode } } }])
    }
    case "agentTitleChanged": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (typeof event.title !== "string" || event.title.trim() === "") return fail("title cannot be empty")
      if (node.id !== agentNodeId(event.agentRef) || node.title === event.title) return done(map, [])
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { title: event.title } }])
    }
    case "agentStateChanged":
      if (event.state === "done" || event.state === "failed" || event.state === "idle") return end(map, event.agentRef, { state: event.state })
      return change(map, event.agentRef, {
        state: event.state === "working" && (findByAgentRef(map, event.agentRef)?.agent?.pending?.length ?? 0) > 0 ? "waiting_user" : event.state,
      })
    case "agentActivity": {
      if (event.kind !== undefined && !isActivityKind(event.kind)) return fail("invalid activity kind")
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      const { activityKind: _, ...rest } = node.agent
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent: { ...rest, activity: event.activity, ...(event.kind ? { activityKind: event.kind } : {}) } } }])
    }
    case "agentTool": {
      const problems = validateTool("tool", event.tool)
      if (problems.length > 0) return fail(problems[0]!)
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      return done(map, [])
    }
    case "agentContextChanged":
      if (!(event.contextUsed >= 0 && event.contextUsed <= 1))
        return fail("contextUsed must be between 0 and 1")
      return change(map, event.agentRef, { contextUsed: event.contextUsed })
    case "agentTasksChanged": {
      const errors = validateTasks(`agent "${event.agentRef}"`, event.tasks)
      if (errors.length > 0) return fail(errors.join("; "))
      return change(map, event.agentRef, { tasks: event.tasks })
    }
    case "agentSaid":
    case "userSaid": {
      if (!findByAgentRef(map, event.agentRef)) return fail(`agent "${event.agentRef}" does not exist`)
      const invalid = validateAttachments(`agent "${event.agentRef}"`, event.attachments)
      if (invalid.length > 0) return fail(invalid.join("; "))
      if (event.text.trim() === "" && (event.attachments ?? []).length === 0) return fail("the text cannot be empty")
      return done(map, [])
    }
    case "agentNote":
      if (!findByAgentRef(map, event.agentRef)) return fail(`agent "${event.agentRef}" does not exist`)
      if (typeof event.text !== "string" || event.text.trim() === "") return fail("the text cannot be empty")
      if (event.harnessId !== undefined && (typeof event.harnessId !== "string" || event.harnessId === "")) return fail("harnessId cannot be empty")
      return done(map, [])
    case "agentAsked": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (node.agent.state === "done" || node.agent.state === "failed") return fail(`agent "${event.agentRef}" has already finished`)
      if (!event.requestId) return fail("requestId cannot be empty")
      if (!isRequestKind(event.kind)) return fail("invalid request kind")
      if (event.text.trim() === "") return fail("the text cannot be empty")
      if (event.always !== undefined && (event.always !== true || event.kind !== "permission")) return fail("always only applies to a permission, as true")
      if (event.note !== undefined && (typeof event.note !== "string" || event.note.trim() === "")) return fail("the note cannot be empty")
      const pending = node.agent.pending ?? []
      if (pending.some((r) => r.id === event.requestId)) return fail(`request "${event.requestId}" already exists`)
      return change(map, event.agentRef, { pending: [...pending, { id: event.requestId, kind: event.kind, ...(event.always ? { always: true as const } : {}) }] })
    }
    case "agentHistory": {
      if (!findByAgentRef(map, event.agentRef)) return fail(`agent "${event.agentRef}" does not exist`)
      const invalid = event.messages.flatMap((message, index) => [
        ...validateAttachments(`history[${index}]`, message.attachments),
        ...(message.note !== undefined && (typeof message.note !== "string" || message.note === "") ? [`history[${index}]: note must be non-empty text`] : []),
      ])
      if (invalid.length > 0) return fail(invalid.join("; "))
      return done(map, [])
    }
    case "agentRequestClosed": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      const pending = node.agent.pending ?? []
      if (!pending.some((request) => request.id === event.requestId)) return done(map, [])
      const { pending: _, ...rest } = node.agent
      const remaining = pending.filter((request) => request.id !== event.requestId)
      const { activity, activityKind, ...calm } = rest
      const settled = activityKind === "waiting" ? calm : rest
      const agent: Agent =
        remaining.length > 0 ? { ...rest, pending: remaining } : { ...settled, state: rest.state === "waiting_user" ? "working" : rest.state }
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent } }])
    }
    case "agentHarnessChanged": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      const errors = validateHarness(`agent "${event.agentRef}"`, event.harness)
      if (errors.length > 0) return fail(errors.join("; "))
      const { owner: _, role, ...rest } = node.agent
      const kept = keptOwner(map, node, ownerFrom(event.harness))
      const chosen = role === "orchestrator" || role === "lead" ? role : undefined
      const factual = chosen ?? (event.harness.parent !== undefined ? "subagent" : node.agent.harness?.parent !== undefined ? undefined : role)
      const agent: Agent = { ...rest, ...(factual ? { role: factual } : {}), harness: event.harness, ...(kept ? { owner: kept } : {}) }
      const changed: MapEvent = { type: "nodeChanged", id: node.id, changes: { agent } }
      return done(map, [changed, ...followOwner(map, node, kept)])
    }
    case "agentFinished":
      return end(map, event.agentRef, { state: "done" })
    case "agentRoleCleared": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (node.id !== agentNodeId(event.agentRef)) return fail("the role is only cleared on a node created by the import")
      if (node.agent.role !== "orchestrator") return done(map, [])
      const { role: _, ...agent } = node.agent
      return done(map, [{ type: "nodeChanged", id: node.id, changes: { agent } }])
    }
    case "agentReferencesChanged": {
      const node = findByAgentRef(map, event.agentRef)
      if (!node || !node.agent) return fail(`agent "${event.agentRef}" does not exist`)
      if (!Array.isArray(event.references)) return fail("references must be a list")
      const errors = [
        ...event.references.flatMap((reference, index) => validateReference(`agent "${event.agentRef}"`, reference, index)),
        ...(event.rejected === undefined ? [] : validateTargets("rejected", event.rejected)),
      ]
      if (errors.length > 0) return fail(errors.join("; "))
      const changes = recognized(node, event.references, event.rejected ?? [])
      return done(map, changes ? [{ type: "nodeChanged", id: node.id, changes }] : [])
    }
    case "agentFailed":
      return end(map, event.agentRef, { state: "failed", activity: event.reason })
  }
}

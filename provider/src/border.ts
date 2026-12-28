import { keepMapMessages, mergeTools } from "./tools"
import { agentNodeId, chosenAgent, conversationOf, findByAgentRef, folderHome, initialState, mapIssues, sessionFollower, stepAction, stepAgentEvent, stepCommandFailure, stepSchedules } from "../../core/index"
import type { Action, AgentEvent, AgentRole, Attachment, Command, ConversationEvent, Conversations, CoreState, MapEvent, MindMap, Message, ModelSelection } from "../../core/index"
import type { FileData, HarnessMessage, ProviderEvent } from "./contract"
import { providerNodeId, type UnownedSession } from "./sessions"
import { capabilitiesOf, modelRefusal, modelsPage, modeRefusal, type CatalogPage, type CatalogRequest, type Check, type Host, type McpServer, type ModeInfo, type ModelsPage, type ModelsRequest, type Place, type Provider, type SkillInfo } from "./provider"

export type Acted = { ok: true; events: MapEvent[]; errors: string[] } | { ok: false; error: string; code?: string }

export type Border = {
  act: (action: Action) => Promise<Acted>
  state: () => CoreState
  conversation: (id: string) => Message[]
  rejected: () => string[]
  settled: () => Promise<void>
  subscribe: (listener: (events: MapEvent[]) => void) => () => void
  subscribeConversation: (listener: (events: ConversationEvent[]) => void) => () => void
  subscribePartial: (listener: (change: PartialChange) => void) => () => void
  partials: () => Record<string, TextPartial>
  catalog: (provider: string, request: CatalogRequest) => Promise<CatalogPage>
  models: (provider: string, request: ModelsRequest) => Promise<ModelsPage>
  skills: (nodeId: string) => Promise<{ provider: string; skills: SkillInfo[] }>
  mcps: (nodeId: string) => Promise<{ provider: string; servers: McpServer[] }>
  locate: (provider: string, folder: string) => Promise<Place>
  tick: () => Promise<void>
  check: () => Promise<Check>
  capabilities: () => Record<string, string[]>
  modes: () => Record<string, ModeInfo[]>
  host: Host
}

export type TextPartial = { messageId: string; text: string }

export type PartialChange = { id: string; partial: TextPartial | null }

export type FileStore = { put: (file: FileData) => Attachment; get: (ref: string) => Uint8Array | undefined }

type Binding = { nodeId: string; role: AgentRole; selection?: ModelSelection; modeChoice?: string }

const capabilities: Partial<Record<Command["type"], { method: keyof Provider; label: string }>> = {
  startAgent: { method: "start", label: "starting sessions" },
  sendMessage: { method: "send", label: "sending messages" },
  answerRequest: { method: "reply", label: "replying to requests" },
  interruptAgent: { method: "interrupt", label: "interrupting" },
  loadConversation: { method: "load", label: "reading conversations" },
  importSession: { method: "adopt", label: "importing sessions" },
  importGroup: { method: "adopt", label: "importing groups" },
  regroupAgent: { method: "regroup", label: "moving the session to another group" },
  renameAgent: { method: "rename", label: "renaming sessions" },
}

export const createBorder = (map: MindMap, providers: Record<string, Provider>, conversations: Conversations = {}, files?: FileStore, clock?: () => number): Border => {
  let state: CoreState = { ...initialState(map), conversations }
  const listeners = new Set<(events: MapEvent[]) => void>()
  const rejected: string[] = []
  const bindings = new Map<string, Binding>()
  const dropped = new Set<string>()
  let held: ProviderEvent[] | undefined
  let queue: Promise<void> = Promise.resolve()

  const conversationListeners = new Set<(events: ConversationEvent[]) => void>()

  const batches: { events: MapEvent[]; conversationEvents: ConversationEvent[] }[] = []
  let publishing = false

  const publish = (events: MapEvent[], conversationEvents: ConversationEvent[]) => {
    const moved = detachPartials()
    collect(conversationEvents)
    batches.push({ events, conversationEvents })
    if (!publishing) {
      publishing = true
      for (let batch = batches.shift(); batch; batch = batches.shift()) {
        if (batch.events.length > 0) listeners.forEach((listener) => listener(batch.events))
        if (batch.conversationEvents.length > 0) conversationListeners.forEach((listener) => listener(batch.conversationEvents))
      }
      publishing = false
    }
    moved.forEach((entry) => partials.get(entry.id) === entry.partial && notifyPartial(entry.id, entry.partial))
  }

  const bound = (event: AgentEvent): AgentEvent => {
    if (event.type !== "agentStarted" || event.nodeId !== undefined) return event
    const binding = bindings.get(event.agentRef)
    if (!binding) return event
    bindings.delete(event.agentRef)
    return { ...event, nodeId: binding.nodeId, role: binding.role, ...(binding.selection ? { selection: binding.selection } : {}), ...(binding.modeChoice ? { modeChoice: binding.modeChoice } : {}) }
  }

  const collectors = new Set<{ agentRef: string; messages: Message[] }>()

  const collect = (conversationEvents: ConversationEvent[]) =>
    conversationEvents.forEach((event) => {
      if (event.type !== "messageAdded" && event.type !== "toolChanged") return
      const ref = Object.hasOwn(state.map.nodes, event.id) ? state.map.nodes[event.id]!.agent?.ref : undefined
      const message: Message = event.type === "messageAdded" ? event.message : { from: "tool", text: event.tool.summary, tool: event.tool }
      collectors.forEach((collector) => collector.agentRef === ref && collector.messages.push(message))
    })

  const stored = (data: FileData[] | undefined): Attachment[] =>
    (data ?? []).flatMap((file) => {
      if (!files) return []
      try {
        return [files.put(file)]
      } catch (error) {
        rejected.push(`file ${file.name}: ${String(error)}`)
        return []
      }
    })

  const withAttachments = <T extends { files?: FileData[] }>(item: T): Omit<T, "files"> & { attachments?: Attachment[] } => {
    const { files: data, ...rest } = item
    const attachments = stored(data)
    return attachments.length > 0 ? { ...rest, attachments } : rest
  }

  const canonical = (event: Exclude<ProviderEvent, { type: "agentTextPartial" }>): AgentEvent => {
    if (event.type !== "agentSaid" && event.type !== "userSaid") return event
    const { messageId: _, ...said } = event
    return withAttachments(said) as AgentEvent
  }

  const fileOf = (attachment: Attachment): FileData => {
    const data = files?.get(attachment.ref)
    if (!data) throw new Error(`file not found on the server: ${attachment.name}`)
    return { name: attachment.name, mime: attachment.mime, data }
  }

  const partials = new Map<string, TextPartial & { agentRef: string }>()
  const partialListeners = new Set<(change: PartialChange) => void>()
  const nodeOfRef = (agentRef: string) => Object.values(state.map.nodes).find((candidate) => candidate.agent?.ref === agentRef)
  const notifyPartial = (id: string, partial: TextPartial & { agentRef: string }) =>
    partialListeners.forEach((listener) => listener({ id, partial: { messageId: partial.messageId, text: partial.text } }))
  const setPartial = (id: string, partial: TextPartial & { agentRef: string }) => {
    partials.set(id, partial)
    notifyPartial(id, partial)
  }
  const clearPartial = (id: string) => {
    if (!partials.delete(id)) return
    partialListeners.forEach((listener) => listener({ id, partial: null }))
  }
  const detachPartials = () =>
    [...partials].flatMap(([id, partial]) => {
      if (state.map.nodes[id]?.agent?.ref === partial.agentRef) return []
      const node = nodeOfRef(partial.agentRef)
      const target = node && !dropped.has(partial.agentRef) ? node.id : undefined
      if (target !== undefined) partials.set(target, partial)
      clearPartial(id)
      return target === undefined ? [] : [{ id: target, partial }]
    })
  const ending = (event: Exclude<ProviderEvent, { type: "agentTextPartial" }>, current: TextPartial | undefined) =>
    event.type === "agentSaid"
      ? event.messageId !== undefined ? event.messageId === current?.messageId : event.text !== ""
      : event.type === "agentFinished" ||
        event.type === "agentFailed" ||
        (event.type === "agentStateChanged" && event.state !== "working" && event.state !== "waiting_user")

  const deliver = (incoming: ProviderEvent) => {
    if (held) return void held.push(incoming)
    if (incoming.type === "agentTextPartial") {
      const node = nodeOfRef(incoming.agentRef)
      if (!node || dropped.has(incoming.agentRef)) return
      return setPartial(node.id, { agentRef: incoming.agentRef, messageId: incoming.messageId, text: incoming.text })
    }
    const event = canonical(incoming)
    if (event.type === "agentStarted" && event.nodeId !== undefined) dropped.delete(event.agentRef)
    if (event.type === "agentStarted" && event.parentAgentRef !== undefined && dropped.has(event.parentAgentRef)) dropped.add(event.agentRef)
    if (dropped.has(event.agentRef)) return
    const result = stepAgentEvent(state, bound(event))
    if (!result.ok) return void rejected.push(`${event.type} ${event.agentRef}: ${result.error}`)
    const owner = nodeOfRef(event.agentRef)?.id
    const ended = owner !== undefined && ending(incoming, partials.get(owner)) ? owner : undefined
    state = result.state
    if (ended !== undefined) clearPartial(ended)
    publish(result.events, result.conversationEvents)
  }

  Object.values(providers).forEach((provider) => provider.subscribe(deliver))

  const host: Host = { act: (action) => act(action), map: () => state.map }

  const lacking = (command: Command): string | undefined => {
    const provider = Object.hasOwn(providers, command.provider) ? providers[command.provider] : undefined
    const attaching = command.type === "sendMessage" && (command.attachments?.length ?? 0) > 0
    if (attaching && !files) return "this server does not store files"
    const capability = attaching
      ? { method: "attach" as const, label: "sending files" }
      : command.type === "runSchedule"
        ? command.skill !== undefined ? { method: "runSkill" as const, label: "running skills" } : { method: "send" as const, label: "sending messages" }
        : capabilities[command.type]
    if (!provider || !capability || provider[capability.method]) return undefined
    return `provider ${command.provider} does not support ${capability.label}`
  }

  const run = async (command: Command, newer: Message[]) => {
    const provider = Object.hasOwn(providers, command.provider) ? providers[command.provider] : undefined
    if (!provider) throw new Error(`unknown provider: ${command.provider}`)
    const missing = lacking(command)
    if (missing) throw new Error(missing)
    switch (command.type) {
      case "startAgent": {
        held = []
        let agentRef: string | undefined
        let failure: unknown
        try {
          agentRef = await provider.start!(command.request, command.model, command.group, command.reasoning, command.folder, command.mode)
        } catch (error) {
          failure = error
        }
        const events = held
        held = undefined
        const node = state.map.nodes[command.nodeId]
        if (agentRef !== undefined && node !== undefined && node.agent === undefined) {
          const selection = provider.models ? { model: command.model, ...(command.reasoning !== undefined ? { reasoning: command.reasoning } : {}) } : undefined
          bindings.set(agentRef, { nodeId: command.nodeId, role: command.role, ...(selection ? { selection } : {}), ...(command.mode !== undefined && provider.modes ? { modeChoice: command.mode } : {}) })
        } else {
          events.forEach((event) => event.type === "agentStarted" && event.parentAgentRef === undefined && event.nodeId === undefined && dropped.add(event.agentRef))
          if (agentRef !== undefined) {
            dropped.add(agentRef)
            if (node !== undefined) await provider.stop?.(agentRef)
          }
        }
        events.forEach(deliver)
        if (failure !== undefined) throw failure
        return
      }
      case "sendMessage":
        if (command.attachments?.length) return provider.attach!(command.agentRef, command.text, command.attachments.map(fileOf), command.selection, command.mode)
        return provider.send!(command.agentRef, command.text, command.selection, command.mode)
      case "setMode":
        return provider.setMode?.(command.agentRef, command.mode)
      case "answerRequest":
        return provider.reply!(command.agentRef, command.requestId, command.kind, command.answer)
      case "interruptAgent":
        return provider.interrupt!(command.agentRef)
      case "importSession": {
        await provider.adopt!(host, { session: command.ref, under: command.under })
        const agent = Object.values(state.map.nodes).find((node) => node.agent?.provider === command.provider && node.agent.ref === command.ref)?.agent
        const chosen = agent ? chosenAgent(agent) : undefined
        if (chosen?.harness) deliver({ type: "agentHarnessChanged", agentRef: command.ref, harness: chosen.harness })
        return
      }
      case "importGroup":
        return provider.adopt!(host, { group: command.key, under: command.under })
      case "regroupAgent":
        return command.folder === undefined ? provider.regroup!(command.agentRef, command.group) : provider.regroup!(command.agentRef, command.group, command.folder)
      case "renameAgent":
        return provider.rename!(command.agentRef, command.title)
      case "runSchedule": {
        const chosen = findByAgentRef(state.map, command.agentRef)?.agent?.selection ?? command.selection
        const refusal = chosen && provider.models ? modelRefusal(await provider.models(), command.provider, chosen.model, chosen.reasoning) : undefined
        if (refusal) throw new Error(`the session's model choice is no longer valid: ${refusal.error}; choose another`)
        const mode = findByAgentRef(state.map, command.agentRef)?.agent?.modeChoice ?? command.mode
        if (command.skill !== undefined) return provider.runSkill!(command.agentRef, command.skill, command.text, command.selection, mode)
        return provider.send!(command.agentRef, command.text!, command.selection, mode)
      }
      case "loadConversation": {
        const history = await provider.load!(command.agentRef, command.limit)
        if (!history) {
          const node = findByAgentRef(state.map, command.agentRef)
          return deliver({ type: "agentHistory", agentRef: command.agentRef, messages: node ? conversationOf(state, node.id) : newer, more: false })
        }
        const node = findByAgentRef(state.map, command.agentRef)
        const stored = node ? conversationOf(state, node.id).filter((message) => !newer.includes(message)) : []
        const loaded: Message[] = keepMapMessages(stored, history.messages.map((message: HarnessMessage) => withAttachments(message)))
        const asked = new Set(loaded.flatMap((message) => (message.request ? [message.request.id] : [])))
        const known = new Set(loaded.flatMap((message) => (message.harnessId ? [message.harnessId] : [])))
        const fresh = newer.filter((message) => message.tool !== undefined || ((!message.request || !asked.has(message.request.id)) && (!message.harnessId || !known.has(message.harnessId))))
        return deliver({ type: "agentHistory", agentRef: command.agentRef, messages: mergeTools(loaded, fresh), more: history.more })
      }
    }
  }

  const groupRefusal = async (command: Command): Promise<Acted | undefined> => {
    if (command.type !== "startAgent") return undefined
    const provider = Object.hasOwn(providers, command.provider) ? providers[command.provider] : undefined
    if (!provider?.groups) return undefined
    if (command.group === undefined)
      return {
        ok: false,
        code: "group-required",
        error: `choose the folder the session will run in: the node has no folder, and provider ${command.provider} creates each session in a folder (the known ones are in page.groups of the catalog)`,
      }
    if (command.folder !== undefined) return undefined
    const known = await provider.groups()
    if (known.some((group) => group.key === command.group)) return undefined
    return { ok: false, code: "group-unknown", error: `group "${command.group}" does not exist in provider ${command.provider}` }
  }

  const modelCheck = async (name: string, model: string, reasoning: string | undefined, choosing: boolean): Promise<Acted | undefined> => {
    const provider = Object.hasOwn(providers, name) ? providers[name] : undefined
    if (!provider) return undefined
    if (!provider.models) {
      if (!choosing && reasoning === undefined) return undefined
      return { ok: false, code: "models-unsupported", error: `provider ${name} does not support ${choosing ? "choosing the model" : "choosing the reasoning level"}` }
    }
    const refusal = modelRefusal(await provider.models(), name, model, reasoning)
    return refusal && { ok: false, ...refusal }
  }

  let checks: Promise<unknown> = Promise.resolve()
  let checking = 0

  const sessionOf = (id: string) => {
    const agent = Object.hasOwn(state.map.nodes, id) ? state.map.nodes[id]!.agent : undefined
    return agent ? `${agent.provider}:${agent.ref}` : undefined
  }

  const moved = (): Acted => ({ ok: false, error: "the node's session changed while the action waited for the model check; send it again" })

  const checked = (action: Extract<Action, { type: "selectModel" | "sendMessage" }>, check: () => Promise<Acted | undefined>): Promise<Acted> => {
    checking += 1
    const session = sessionOf(action.id)
    const run = checks.then(async (): Promise<Acted> => {
      if (sessionOf(action.id) !== session) return moved()
      const refusal = await check()
      if (refusal) return refusal
      if (sessionOf(action.id) !== session) return moved()
      return apply(action)
    })
    checks = run.catch(() => undefined).finally(() => (checking -= 1))
    return run
  }

  const selectionCheck = async (id: string): Promise<Acted | undefined> => {
    const agent = Object.hasOwn(state.map.nodes, id) ? state.map.nodes[id]!.agent : undefined
    const provider = agent && Object.hasOwn(providers, agent.provider) ? providers[agent.provider] : undefined
    if (!agent?.selection || !provider?.models) return undefined
    const refusal = await modelCheck(agent.provider, agent.selection.model, agent.selection.reasoning, true)
    return refusal && !refusal.ok ? { ...refusal, error: `the session's model choice is no longer valid: ${refusal.error}; choose another` } : undefined
  }

  const sessionProvider = (nodeId: string) => {
    const agent = Object.hasOwn(state.map.nodes, nodeId) ? state.map.nodes[nodeId]!.agent : undefined
    if (!agent) throw new Error(Object.hasOwn(state.map.nodes, nodeId) ? `node "${nodeId}" has no session` : `node "${nodeId}" does not exist`)
    const provider = Object.hasOwn(providers, agent.provider) ? providers[agent.provider] : undefined
    if (!provider) throw new Error(`unknown provider: ${agent.provider}`)
    return { agent, provider }
  }

  const skillsOf = async (nodeId: string): Promise<{ provider: string; skills: SkillInfo[] }> => {
    const { agent, provider } = sessionProvider(nodeId)
    if (!provider.skills || !provider.runSkill) throw Object.assign(new Error(`provider ${agent.provider} does not support skills; schedule only a text`), { code: "skills-unsupported" })
    return { provider: agent.provider, skills: await provider.skills(agent.ref) }
  }

  const mcpsOf = async (nodeId: string): Promise<{ provider: string; servers: McpServer[] }> => {
    const { agent, provider } = sessionProvider(nodeId)
    if (!provider.mcps) throw Object.assign(new Error(`provider ${agent.provider} does not report MCP servers`), { code: "mcp-unsupported" })
    return { provider: agent.provider, servers: await provider.mcps(agent.ref) }
  }

  const scheduleCheck = async (action: Extract<Action, { type: "setSchedule" }>): Promise<Acted | undefined> => {
    if (clock === undefined) return undefined
    const agent = Object.hasOwn(state.map.nodes, action.id) ? state.map.nodes[action.id]!.agent : undefined
    const provider = agent && Object.hasOwn(providers, agent.provider) ? providers[agent.provider] : undefined
    if (!agent || !provider || typeof action.task !== "object" || action.task === null) return undefined
    if (action.task.skill === undefined) return provider.send ? undefined : { ok: false, error: `provider ${agent.provider} does not support sending messages` }
    try {
      const { skills } = await skillsOf(action.id)
      if (skills.some((skill) => skill.ref === action.task.skill)) return undefined
      return { ok: false, code: "skill-unknown", error: `skill "${action.task.skill}" does not exist for the node's session (the skills are in the skills query)` }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return { ok: false, error: String((error as Error).message ?? error), ...(typeof code === "string" ? { code } : {}) }
    }
  }

  const act = async (action: Action): Promise<Acted> => {
    if (action.type === "selectModel")
      return checked(action, async () => {
        const first = stepAction(state, action)
        if (!first.ok) return first
        return modelCheck(state.map.nodes[action.id]!.agent!.provider, action.model, action.reasoning, true)
      })
    if (action.type === "sendMessage" && (checking > 0 || sessionOf(action.id) !== undefined && state.map.nodes[action.id]!.agent!.selection !== undefined))
      return checked(action, () => selectionCheck(action.id))
    return apply(action)
  }

  const locateIn = async (name: string, folder: string): Promise<Place> => {
    const provider = Object.hasOwn(providers, name) ? providers[name] : undefined
    if (!provider) throw new Error(`unknown provider: ${name}`)
    if (!provider.locate) throw Object.assign(new Error(`provider ${name} does not support choosing the folder of its sessions`), { code: "folder-unsupported" })
    try {
      return await provider.locate(folder)
    } catch (error) {
      throw Object.assign(new Error(String((error as Error).message ?? error)), { code: "folder-unknown" })
    }
  }

  const placed = async (action: Extract<Action, { type: "startAgent" | "changeFolder" }>): Promise<Action | Extract<Acted, { ok: false }>> => {
    const node = Object.hasOwn(state.map.nodes, action.id) ? state.map.nodes[action.id]! : undefined
    const folder = action.folder ?? (action.type === "startAgent" && !node?.agent ? node?.folder : undefined)
    const name = action.type === "startAgent" ? (folder === undefined ? undefined : action.provider) : node?.agent?.provider
    if (name === undefined || typeof folder !== "string" || folder === "") return action
    if (action.type === "changeFolder" && Object.hasOwn(providers, name) && !providers[name]!.regroup) return { ok: false, error: `provider ${name} does not support changing a session's folder; start a new session in that folder` }
    try {
      const place = await locateIn(name, folder)
      if (action.folder === undefined && (Object.hasOwn(state.map.nodes, action.id) ? state.map.nodes[action.id]!.folder : undefined) !== folder)
        return { ok: false, error: "the node's folder changed while the session was starting; start it again" }
      return { ...action, folder: place.folder, group: place.group.key }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return { ok: false, error: String((error as Error).message ?? error), ...(typeof code === "string" ? { code } : {}) }
    }
  }

  const apply = async (asked: Action): Promise<Acted> => {
    let action = asked
    if (action.type === "startAgent" || action.type === "changeFolder") {
      const place = await placed(action)
      if ("ok" in place) return place
      action = place
    }
    if (action.type === "setSchedule") {
      const first = stepAction(state, action, clock?.())
      if (!first.ok) return first
      const refusal = await scheduleCheck(action)
      if (refusal) return refusal
    }
    if (action.type === "selectMode") {
      const first = stepAction(state, action)
      if (!first.ok) return first
      const name = state.map.nodes[action.id]!.agent!.provider
      const refusal = Object.hasOwn(providers, name) ? modeRefusal(providers[name]!.modes, name, action.mode) : undefined
      if (refusal) return { ok: false, ...refusal }
    }
    if (action.type === "startAgent") {
      const first = stepAction(state, action)
      if (!first.ok) return first
      for (const command of first.commands) {
        const refusal =
          (await groupRefusal(command)) ??
          (command.type === "startAgent" ? await modelCheck(command.provider, command.model, command.reasoning, false) : undefined) ??
          (command.type === "startAgent" && command.mode !== undefined && Object.hasOwn(providers, command.provider) ? modeRefusal(providers[command.provider]!.modes, command.provider, command.mode) : undefined)
        if (refusal) return "ok" in refusal ? refusal : { ok: false, ...refusal }
      }
    }
    const result = stepAction(state, action, clock?.())
    if (!result.ok) return result
    const missing = result.commands.map(lacking).find((error) => error !== undefined)
    if (missing) return { ok: false, error: missing }
    const absent = result.commands.flatMap((command) => (command.type === "sendMessage" ? (command.attachments ?? []) : [])).find((attachment) => !files?.get(attachment.ref))
    if (absent) return { ok: false, error: `file not found on the server: ${absent.name}` }
    state = result.state
    return execute(result)
  }

  const execute = async (result: Extract<ReturnType<typeof stepAction>, { ok: true }>): Promise<Acted> => {
    if (result.commands.length === 0) {
      publish(result.events, result.conversationEvents)
      return { ok: true, events: result.events, errors: [] }
    }
    const pending = result.commands.map((command) => ({ agentRef: command.type === "loadConversation" ? command.agentRef : "", messages: [] as Message[] }))
    pending.forEach((collector, index) => result.commands[index]!.type === "loadConversation" && collectors.add(collector))
    const errors: string[] = []
    const mine = (queue = queue.then(async () => {
      for (const [index, command] of result.commands.entries()) {
        try {
          await run(command, pending[index]!.messages)
        } catch (error) {
          errors.push(`${command.type}: ${String(error)}`)
          const failed = stepCommandFailure(state, command, String(error))
          if (failed.ok) {
            state = failed.state
            publish(failed.events, failed.conversationEvents)
          }
        } finally {
          collectors.delete(pending[index]!)
        }
      }
    }))
    publish(result.events, result.conversationEvents)
    await mine
    return { ok: true, events: result.events, errors }
  }

  return {
    act,
    state: () => state,
    conversation: (id) => conversationOf(state, id),
    rejected: () => rejected,
    settled: () => queue,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    subscribePartial: (listener) => {
      partialListeners.add(listener)
      return () => {
        partialListeners.delete(listener)
      }
    },
    partials: () => Object.fromEntries([...partials].map(([id, { messageId, text }]) => [id, { messageId, text }])),
    subscribeConversation: (listener) => {
      conversationListeners.add(listener)
      return () => {
        conversationListeners.delete(listener)
      }
    },
    catalog: async (name, request) => {
      const provider = Object.hasOwn(providers, name) ? providers[name] : undefined
      if (!provider) throw new Error(`unknown provider: ${name}`)
      if (!provider.catalog) throw new Error(`provider ${name} does not offer a catalog`)
      const imported = Object.values(state.map.nodes).flatMap((node) => (node.agent?.provider === name ? [node.agent.ref] : []))
      return provider.catalog({ ...request, exclude: [...(request.exclude ?? []), ...imported] })
    },
    skills: skillsOf,
    mcps: mcpsOf,
    locate: locateIn,
    tick: async () => {
      if (clock === undefined) return
      const result = stepSchedules(state, clock())
      if (!result.ok || (result.events.length === 0 && result.commands.length === 0)) return
      state = result.state
      await execute(result)
    },
    models: async (name, request) => {
      const provider = Object.hasOwn(providers, name) ? providers[name] : undefined
      if (!provider) throw new Error(`unknown provider: ${name}`)
      if (!provider.models) throw Object.assign(new Error(`provider ${name} does not support choosing the model`), { code: "models-unsupported" })
      return modelsPage(await provider.models(), request)
    },
    check: async () => {
      const fixed: string[] = []
      const issues: string[] = []
      const unowned: UnownedSession[] = []
      for (const [name, provider] of Object.entries(providers)) {
        if (!provider.check) continue
        try {
          const report = await provider.check(host)
          fixed.push(...report.fixed)
          issues.push(...report.issues)
          unowned.push(...(report.unowned ?? []))
        } catch (error) {
          issues.push(`the check on provider ${name} failed: ${String(error)}`)
        }
      }
      for (const node of Object.values(state.map.nodes)) {
        const agent = node.agent
        if (!agent || agent.owner !== undefined || agent.harness?.parent !== undefined || agent.harness?.interaction?.human === true) continue
        const place = (sessionFollower(state.map, agent.harness) ?? (agent.harness?.group ? folderHome(state.map, agent.harness.group.key) : undefined))?.id ?? providerNodeId(agent.provider)
        const by = agent.harness?.createdBy
        const creator = by?.kind === "session" && by.ref !== undefined ? findByAgentRef(state.map, by.ref) : undefined
        if (node.parent === place || node.parent === creator?.id) continue
        deliver({ type: "agentHarnessChanged", agentRef: agent.ref, harness: chosenAgent(agent)!.harness! })
        fixed.push(`"${node.title}": counts as chosen by the user (it is out of the place where the import would put it)`)
      }
      for (const node of Object.values(state.map.nodes)) {
        const role = node.agent?.role
        if (!node.agent || node.id !== agentNodeId(node.agent.ref) || role !== "orchestrator") continue
        deliver({ type: "agentRoleCleared", agentRef: node.agent.ref })
        fixed.push(`"${node.title}": role ${role} removed (a session imported from the harness has no chosen role)`)
      }
      const inactive = Object.values(state.map.nodes).filter((node) => node.agent && !Object.hasOwn(providers, node.agent.provider))
      issues.push(
        ...inactive.map((node) => `node "${node.title}" is linked to session ${node.agent!.ref} of provider ${node.agent!.provider}, which is not active on this server`),
        ...mapIssues(state.map),
      )
      const fresh = unowned.filter((session) => !findByAgentRef(state.map, session.ref))
      return { fixed, issues, ...(fresh.length > 0 ? { unowned: fresh } : {}) }
    },
    capabilities: () => Object.fromEntries(Object.entries(providers).map(([name, provider]) => [name, capabilitiesOf(provider)])),
    modes: () => Object.fromEntries(Object.entries(providers).flatMap(([name, provider]) => (provider.modes ? [[name, provider.modes]] : []))),
    host,
  }
}

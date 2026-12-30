import { moodOf, type Mood } from "./robot"
import { childrenOf, folderOf, type ActivityKind, type Agent, type Schedule, type AgentRole, type AgentState, type AgentTask, type Conversations, type Message, type MindMap, type RequestKind } from "./core"
import { creatorRef } from "./filters"
import { viaLabel } from "./catalog"
import { t } from "./i18n"

export type Pending = { id: string; kind: RequestKind; text: string; note?: string; always?: true; node?: string; from?: string }

export type Subagent = { id: string; title: string; state: AgentState; mood: Mood; activity?: string }

export type Session = {
  id: string
  title: string
  icon?: string
  agent?: Agent
  schedule?: Schedule
  parent: { id: string; title: string } | null
  pending: Pending[]
  messages: Message[]
  tasks: AgentTask[]
  subagents: Subagent[]
  canStart: boolean
  startProblem?: string
  tracked: number
  folder: string | null
  followed: boolean
}

export const keyTitle = (key: string): string => key.split("/").filter(Boolean).pop() ?? key

export type StartDefaults = { role: AgentRole; provider: string; model: string; providers: string[]; models: string[] }

export const trackedUnder = (map: MindMap, id: string): number =>
  (map.nodes[id]?.agent ? 1 : 0) + childrenOf(map, id).reduce((sum, child) => sum + trackedUnder(map, child.id), 0)

export const canOpen = (map: MindMap, id: string): boolean => {
  const node = map.nodes[id]
  if (node === undefined) return false
  return node.agent !== undefined || node.parent !== null
}

const loadFailure = /^(?:failure in|falha em) loadConversation: /

export const sessionOf = (map: MindMap, conversations: Conversations, id: string): Session | null => {
  const node = map.nodes[id]
  if (!node || !canOpen(map, id)) return null
  const messages = (conversations[id] ?? []).filter((message) => message.from !== "system" || !loadFailure.test(message.text))
  const agent = node.agent
  const parentNode = node.parent === null ? undefined : map.nodes[node.parent]
  const askedIn = (list: Message[], requestId: string): { text: string; note?: string } => {
    const found = [...list].reverse().find((message) => message.request?.id === requestId)
    return { text: found?.text ?? "", ...(found?.note ? { note: found.note } : {}) }
  }
  const asked = (requestId: string) => askedIn(messages, requestId)
  const owned = agent ? Object.values(map.nodes).filter((other) => other.id !== id && other.agent?.owner === agent.ref && (other.agent.pending?.length ?? 0) > 0) : []
  const startProblem = agent ? undefined : node.title.trim() === "" ? t("session.startProblem") : undefined
  return {
    id,
    title: node.title,
    ...(node.icon ? { icon: node.icon } : {}),
    ...(agent ? { agent } : {}),
    ...(agent && node.schedule ? { schedule: node.schedule } : {}),
    parent: parentNode?.agent ? { id: parentNode.id, title: parentNode.title } : null,
    pending: [
      ...(agent?.pending ?? []).map((request) => ({ id: request.id, kind: request.kind, ...asked(request.id), ...(request.always ? { always: true as const } : {}) })),
      ...owned.flatMap((other) => (other.agent!.pending ?? []).map((request) => ({ id: request.id, kind: request.kind, ...askedIn(conversations[other.id] ?? [], request.id), ...(request.always ? { always: true as const } : {}), node: other.id, from: other.title }))),
    ],
    messages,
    tasks: agent?.tasks ?? [],
    subagents: [
      ...childrenOf(map, id),
      ...Object.values(map.nodes).filter((other) => agent && other.parent !== id && other.agent && creatorRef(other.agent) === agent.ref),
    ].flatMap((child) =>
      child.agent
        ? [{ id: child.id, title: child.title, state: child.agent.state, mood: moodOf(child.agent), ...(activityText(child.agent) && (child.agent.state === "working" || child.agent.state === "waiting_user") ? { activity: activityText(child.agent) } : {}) }]
        : [],
    ),
    canStart: !agent && startProblem === undefined,
    ...(startProblem ? { startProblem } : {}),
    tracked: trackedUnder(map, id),
    folder: folderOf(node) ?? null,
    followed: node.followed === true,
  }
}

const ranked = (values: string[]): string[] => {
  const counts = new Map<string, number>()
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value)
}

export const startDefaults = (map: MindMap, fallbackProviders: string[]): StartDefaults => {
  const agents = Object.values(map.nodes).flatMap((node) => (node.agent ? [node.agent] : []))
  const providers = ranked([...agents.map((agent) => agent.provider)])
  const allProviders = [...providers, ...fallbackProviders.filter((provider) => !providers.includes(provider))]
  const provider = allProviders[0] ?? ""
  const models = ranked(agents.filter((agent) => agent.provider === provider).map((agent) => agent.model))
  return { role: "lead", provider, model: models[0] ?? "", providers: allProviders, models: ranked(agents.map((agent) => agent.model)) }
}

export const usualModel = (map: MindMap, provider: string): string =>
  ranked(Object.values(map.nodes).flatMap((node) => (node.agent?.provider === provider ? [node.agent.model] : [])))[0] ?? ""

export const contextLabel = (agent: Agent): string | null => {
  const percent = Math.round(agent.contextUsed * 100)
  return percent > 0 ? t("session.context", { percent }) : null
}

export const whoLabel = (message: Message): string =>
  message.from === "user"
    ? message.answerTo
      ? t("session.whoUserAnswered")
      : t("session.whoUser")
    : message.from === "agent"
      ? message.request
        ? message.request.kind === "permission"
          ? t("session.whoAgentPermission")
          : t("session.whoAgentAsked")
        : t("session.whoAgent")
      : t("session.whoSystem")

export const shownText = (message: Message, messages: Message[]): string => {
  if (message.request && message.note) return `${message.text}\n\n${message.note}`
  if (!message.answerTo) return message.text
  const asked = messages.find((other) => other.request?.id === message.answerTo)
  if (asked?.request?.kind !== "permission") return message.text
  return message.text === "allow" ? t("session.allowed") : message.text === "always" ? t("session.allowedAlways") : message.text === "deny" ? t("session.denied") : message.text
}

const failureTitle = (name: string): string | undefined =>
  ({
    answerRequest: () => t("session.failAnswerRequest"),
    sendMessage: () => t("session.failSendMessage"),
    startAgent: () => t("session.failStartAgent"),
    stopAgent: () => t("session.failStopAgent"),
    interruptAgent: () => t("session.failInterruptAgent"),
    loadConversation: () => t("session.failLoadConversation"),
  } as Record<string, (() => string) | undefined>)[name]?.()

export const systemNote = (message: Message): { title: string; detail: string } => {
  const match = /^(?:failure in|falha em) (\w+): (.*)$/s.exec(message.text)
  const title = match ? failureTitle(match[1]!) : undefined
  if (!title) return { title: message.text, detail: "" }
  return { title, detail: busyElsewhere(match![2]!) ? "" : match![2]! }
}

export const roleLabel = (role: unknown, labels: Record<AgentRole, string>): string | null =>
  role === "orchestrator" || role === "lead" || role === "subagent" ? labels[role] : null

const activityName = (kind: ActivityKind): string =>
  ({
    thinking: () => t("session.activityThinking"),
    writing: () => t("session.activityWriting"),
    command: () => t("session.activityCommand"),
    file: () => t("session.activityFile"),
    web: () => t("session.activityWeb"),
    delegating: () => t("session.activityDelegating"),
    waiting: () => t("session.activityWaiting"),
    compacting: () => t("session.activityCompacting"),
    other: () => t("session.activityOther"),
  })[kind]()

const generic = new Set(["pensando", "respondendo", "escrevendo", "trabalhando", "esperando voc\u00ea", "thinking", "responding", "writing", "working", "compacting the conversation"])

export const activityLine = (agent: Pick<Agent, "activity" | "activityKind" | "state">): { kind: ActivityKind; name: string; label: string } | null => {
  if (agent.state !== "working" && agent.state !== "waiting_user") return null
  if (!agent.activityKind) return agent.activity?.trim() ? { kind: "other", name: agent.activity.trim(), label: "" } : null
  const name = activityName(agent.activityKind)
  const label = (agent.activity ?? "").trim()
  return { kind: agent.activityKind, name, label: generic.has(label.toLowerCase()) || label.toLowerCase() === name.toLowerCase() ? "" : label }
}

export const activityText = (agent: Pick<Agent, "activity" | "activityKind" | "state">): string | undefined => {
  const line = activityLine(agent)
  if (!line) return agent.activityKind ? undefined : agent.activity
  return line.label ? `${line.name} · ${line.label}` : line.name
}

export const busyElsewhere = (text: string): string | undefined => {
  const hit = text.match(/(?:open in another|aberta em outro processo)[^;]*/)?.[0]
  if (!hit) return undefined
  const parsed =
    /^open in another (.+?) process(?: \(pid (\d+)(?:, ([\w-]+))?\)|(, outside the shared server))?$/.exec(hit) ??
    /^aberta em outro processo do (.+?)(?: \(pid (\d+)(?:, ([\w-]+))?\)|(, fora do servidor compartilhado))?$/.exec(hit)
  const app = parsed?.[1] ?? ""
  const body = !parsed ? t("session.busyOther", { hit }) : parsed[2] ? (parsed[3] ? t("session.busyPid", { app, pid: parsed[2], via: viaLabel(parsed[3]) }) : t("session.busyPidOnly", { app, pid: parsed[2] })) : parsed[4] ? t("session.busyOutside", { app }) : t("session.busyApp", { app })
  return `${body} ${t("session.busyTail")}`
}

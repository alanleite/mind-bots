import type { ActivityKind, CreatedBy, HarnessFacts, Interaction, Message, ModelSelection, PendingRequest, ToolCall } from "../../core/index"
import type { AgentEvent, AgentRef, FileData, HarnessMessage, ProviderEvent, RequestKind, TaskStatus } from "./contract"
import { catalogPage, cleanFolder, type Host, type McpServer, type ModelInfo, type Provider, type SkillInfo } from "./provider"
import { toolCall } from "./tools"
import { absolutePath, fileReference, linkReference, linksIn, recognitionEvent, recognize, textMentions, type Mention } from "./references"
import { describeFixes, factsOf, followed, groupPlacement, nodeOfSession, placeSession, type SessionGroup } from "./sessions"

export type Step = { delayMs: number; events: ProviderEvent[] }

const working = (agentRef: AgentRef): AgentEvent => ({ type: "agentStateChanged", agentRef, state: "working" })
const idle = (agentRef: AgentRef): AgentEvent => ({ type: "agentStateChanged", agentRef, state: "idle" })
const activity = (agentRef: AgentRef, text: string, kind?: ActivityKind): AgentEvent => ({ type: "agentActivity", agentRef, activity: text, ...(kind ? { kind } : {}) })

const streamed = (agentRef: AgentRef, text: string, delayMs: number, after: ProviderEvent[]): Step[] => {
  const messageId = `${agentRef}:reply`
  const words = text.split(" ")
  const cut = (part: number) => words.slice(0, Math.ceil((words.length * part) / 3)).join(" ")
  return [
    ...[1, 2].map((part): Step => ({ delayMs: delayMs / 3, events: [{ type: "agentTextPartial", agentRef, messageId, text: cut(part) }] })),
    { delayMs: delayMs / 3, events: [{ type: "agentSaid", agentRef, text, messageId }, ...after] },
  ]
}
const tasks = (agentRef: AgentRef, statuses: TaskStatus[]): AgentEvent => ({
  type: "agentTasksChanged",
  agentRef,
  tasks: ["read the request", "research", "draft", "review"].map((title, index) => ({ title, status: statuses[index]! })),
})
const context = (agentRef: AgentRef, contextUsed: number): AgentEvent => ({ type: "agentContextChanged", agentRef, contextUsed })

const subagent = (agentRef: AgentRef, parentAgentRef: AgentRef, title: string): AgentEvent => ({
  type: "agentStarted",
  agentRef,
  parentAgentRef,
  owner: parentAgentRef,
  harness: { parent: parentAgentRef, fixed: true },
  role: "subagent",
  title,
  provider: "simulated",
  model: "simulated/small",
})

const said = (agentRef: AgentRef, text: string): AgentEvent => ({ type: "agentSaid", agentRef, text })

export const questionId = (root: AgentRef) => `${root}.q`

export const simulatedModels: ModelInfo[] = [
  { ref: "simulated/large", title: "Simulated large", reasoning: ["low", "medium", "high"] },
  { ref: "simulated/small", title: "Simulated small", reasoning: ["none", "max"] },
]

export const simulatedSkills: SkillInfo[] = [
  { ref: "summarize", title: "summarize", description: "summarizes the conversation so far", kind: "skill" },
  { ref: "review", title: "review", description: "reviews the changes", kind: "command" },
]

export const simulatedMcps: McpServer[] = [
  { name: "files", kind: "local", state: "connected" },
  { name: "browser", title: "Test browser", kind: "local", state: "connected" },
  { name: "translator", kind: "remote", state: "pending" },
  { name: "web-search", kind: "remote", state: "failed", error: "connection refused by search.example.com" },
  { name: "calendar", title: "Team calendar", kind: "remote", state: "needs_auth", error: "authorize access in the harness" },
  { name: "database", kind: "local", state: "disabled" },
]

export const firstTurn = (root: AgentRef, request: string, model: string, harness?: HarnessFacts, reasoning?: string): Step[] => {
  const a = `${root}.a`
  const b = `${root}.b`
  return [
    {
      delayMs: 0,
      events: [{ type: "agentStarted", agentRef: root, title: request, provider: "simulated", model, ...(reasoning !== undefined ? { reasoning } : {}), ...(harness ? { harness } : {}) }],
    },
    { delayMs: 100, events: [working(root), activity(root, `reading the request: ${request}`, "thinking"), context(root, 0.05), tasks(root, ["in_progress", "pending", "pending", "pending"])] },
    { delayMs: 300, events: [activity(root, "planning", "thinking"), said(root, `I will research and draft: ${request}`), context(root, 0.1), tasks(root, ["done", "in_progress", "pending", "pending"])] },
    { delayMs: 200, events: [activity(root, "research", "delegating"), subagent(a, root, "research"), working(a), activity(a, "researching", "web"), context(a, 0.1)] },
    { delayMs: 100, events: [activity(root, "draft", "delegating"), subagent(b, root, "draft"), working(b), activity(b, "drafting", "writing"), context(b, 0.05)] },
    { delayMs: 400, events: [activity(a, "nodejs.org/docs", "web"), context(a, 0.35)] },
    { delayMs: 300, events: [activity(b, "notes/draft.md", "file"), context(b, 0.3)] },
    {
      delayMs: 200,
      events: [
        { type: "agentStateChanged", agentRef: root, state: "waiting_user" },
        activity(root, "waiting for an answer", "waiting"),
        { type: "agentAsked", agentRef: root, requestId: questionId(root), kind: "question", text: "Do you want the short or the long summary?" },
      ],
    },
  ]
}

export const afterAnswer = (root: AgentRef, answer: string): Step[] => {
  const a = `${root}.a`
  const b = `${root}.b`
  return [
    { delayMs: 500, events: [working(root), activity(root, `answer received: ${answer}`)] },
    { delayMs: 300, events: [context(a, 0.5), { type: "agentFinished", agentRef: a }, tasks(root, ["done", "done", "in_progress", "pending"])] },
    { delayMs: 200, events: [context(b, 0.45), { type: "agentFinished", agentRef: b }, tasks(root, ["done", "done", "done", "in_progress"])] },
    { delayMs: 300, events: [activity(root, "gathering results", "thinking"), context(root, 0.4)] },
    { delayMs: 0, events: [activity(root, "responding", "writing")] },
    ...streamed(root, `${answer} summary ready.`, 300, [context(root, 0.45), tasks(root, ["done", "done", "done", "done"]), idle(root)]),
  ]
}

export const healthCommand = "curl -s http://localhost:4571/health"

const tool = (agentRef: AgentRef, call: ToolCall): AgentEvent => ({ type: "agentTool", agentRef, tool: call })

export const commandTurn = (root: AgentRef): Step[] => {
  const call = { id: `${root}.command`, kind: "command" as const, name: "bash", input: { command: healthCommand, description: "Check the service health" } }
  return [
    { delayMs: 100, events: [working(root), activity(root, healthCommand, "command"), tool(root, toolCall({ ...call, state: "running" }))] },
    { delayMs: 300, events: [tool(root, toolCall({ ...call, state: "done", output: '{"status":"ok"}', exit: 0 })), said(root, "Command run: the service answered."), idle(root)] },
  ]
}

export const writeTurn = (root: AgentRef, path: string): Step[] => {
  const call = { id: `${root}.write`, kind: "file" as const, name: "write", input: { filePath: path } }
  return [
    { delayMs: 100, events: [working(root), activity(root, path, "file"), tool(root, toolCall({ ...call, state: "running" }))] },
    { delayMs: 300, events: [tool(root, toolCall({ ...call, state: "done", output: "File written" })), said(root, `Wrote \`${path}\`.`), idle(root)] },
  ]
}

const demoDirectory = "/simulated/demo-project"

export const toolsTurn = (root: AgentRef): Step[] => {
  const calls = [
    {
      activity: "npm test",
      kind: "command" as const,
      call: { id: `${root}.t1`, kind: "command" as const, name: "bash", input: { command: "cd front\nnpm test\nnpm run build", description: "Run the front tests and build" } },
      end: { output: "> app@1.0.0 test\n> node --test\n\n 42 pass\n 0 fail\nRan 42 tests across 6 files. [310.00ms]\n\nBuilt 118 modules in 64ms\n  main.js  412.50 KB", exit: 0 },
    },
    {
      activity: "cat config/missing.json",
      kind: "command" as const,
      call: { id: `${root}.t2`, kind: "command" as const, name: "bash", input: { command: "cat config/missing.json", description: "Read the optional config" } },
      end: { output: "cat: config/missing.json: No such file or directory", exit: 1, failed: true },
    },
    {
      activity: "src/main.ts",
      kind: "file" as const,
      call: { id: `${root}.t3`, kind: "file" as const, name: "read", input: { filePath: `${demoDirectory}/src/main.ts` } },
      end: { output: '1\timport { start } from "./server"\n2\t\n3\tstart({ port: 4571 })' },
    },
    {
      activity: "TODO",
      kind: "file" as const,
      call: { id: `${root}.t4`, kind: "file" as const, name: "grep", input: { pattern: "TODO", path: `${demoDirectory}/src` } },
      end: { output: `${demoDirectory}/src/server.ts:12: // TODO: validate the port\n${demoDirectory}/src/routes.ts:40: // TODO: paginate` },
    },
    {
      activity: "nodejs.org/api/test.html",
      kind: "web" as const,
      call: { id: `${root}.t5`, kind: "web" as const, name: "webfetch", input: { url: "https://nodejs.org/api/test.html" } },
      end: { output: "# Writing tests\n\nDefine tests with a Jest-like API imported from the built-in node:test module." },
    },
    {
      activity: "subagent",
      kind: "delegating" as const,
      call: { id: `${root}.t6`, kind: "delegating" as const, name: "task", input: { description: "Check the changelog for breaking changes", prompt: "Read CHANGELOG.md and list every breaking change since 1.0." } },
      end: { output: "No breaking changes since 1.0; two deprecations in 1.3." },
    },
    {
      activity: "browser · take_screenshot",
      kind: "other" as const,
      call: { id: `${root}.t7`, kind: "other" as const, name: "mcp__browser__take_screenshot", input: { pageId: 1 } },
      end: { output: "Screenshot saved to /simulated/demo-project/shots/home.png" },
    },
  ]
  return [
    { delayMs: 100, events: [working(root), activity(root, "responding", "writing")] },
    ...calls.flatMap(({ activity: line, kind, call, end }): Step[] => [
      { delayMs: 150, events: [activity(root, line, kind), tool(root, toolCall({ ...call, state: "running" }))] },
      { delayMs: 250, events: [tool(root, toolCall({ ...call, state: "failed" in end ? "failed" : "done", output: end.output, ...("exit" in end ? { exit: end.exit } : {}) }))] },
    ]),
    { delayMs: 200, events: [said(root, "Ran the tests, read and searched the code, checked the docs and the changelog, and took a screenshot. One optional config file is missing."), idle(root)] },
  ]
}

export const creatorTurn = (root: AgentRef, title: string): Step[] => [
  { delayMs: 100, events: [working(root), activity(root, `creating the session "${title}"`)] },
  { delayMs: 200, events: [said(root, `Created the session "${title}".`), idle(root)] },
]

export const createdTurn = (root: AgentRef, title: string): Step[] => [
  { delayMs: 100, events: [working(root), activity(root, `working: ${title}`)] },
  { delayMs: 200, events: [said(root, `Started: ${title}`), idle(root)] },
]

export const followUpTurn = (root: AgentRef, request: string): Step[] => [
  { delayMs: 100, events: [working(root), activity(root, "responding", "writing"), context(root, 0.5)] },
  ...streamed(root, `Noted: ${request}`, 300, [context(root, 0.55), idle(root)]),
]

const sizeLabel = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`)

export const attachedTurn = (root: AgentRef, files: FileData[]): Step[] => {
  const image = files.find((file) => file.mime.startsWith("image/"))
  const list = files.map((file) => `${file.name} (${file.mime}, ${sizeLabel(file.data.length)})`).join(", ")
  return [
    { delayMs: 100, events: [working(root), activity(root, `reading ${files.length === 1 ? "the file" : `${files.length} files`}`)] },
    {
      delayMs: 300,
      events: [
        said(root, `Received ${files.length === 1 ? "1 file" : `${files.length} files`}: ${list}.`),
        ...(image ? [{ type: "agentSaid" as const, agentRef: root, text: "This is the image I received.", files: [image] }] : []),
        idle(root),
      ],
    },
  ]
}

export const longTurn = (root: AgentRef): Step[] => [
  { delayMs: 100, events: [working(root), activity(root, "writing part 1 of 10")] },
  ...Array.from({ length: 9 }, (_, index): Step => ({ delayMs: 1000, events: [activity(root, `writing part ${index + 2} of 10`)] })),
  { delayMs: 1000, events: [said(root, "Long text ready."), idle(root)] },
]

export const answeredTurn = (root: AgentRef, answer: string): Step[] => {
  const call = { id: `${root}.ls`, kind: "command" as const, name: "bash", input: { command: "ls", description: "List the folder" } }
  return [
    { delayMs: 200, events: [working(root), activity(root, `answer received: ${answer}`), ...(answer === "allow" ? [tool(root, toolCall({ ...call, state: "running" }))] : [])] },
    {
      delayMs: 300,
      events: [
        ...(answer === "allow" ? [tool(root, toolCall({ ...call, state: "done", output: "a.txt\nb.txt", exit: 0 }))] : []),
        said(root, answer === "allow" ? "Rodei ls: a.txt b.txt" : `Request answered: ${answer}`),
        idle(root),
      ],
    },
  ]
}

export type ExistingSession = {
  id: AgentRef
  title: string
  running: boolean
  history: Message[]
  group?: SessionGroup
  idleDays: number
  tools?: string[]
  pending?: PendingRequest & { text: string }
  createdBy?: CreatedBy
  interaction?: Interaction
}

const demo: SessionGroup = { key: "/simulated/demo-project", title: "demo-project" }

const extraGroups: SessionGroup[] = [
  { key: "/simulated/other", title: "other" },
  { key: "/simulated/new", title: "new" },
]

export const existingSessions: ExistingSession[] = [
  {
    id: "existing-conversation",
    title: "Previous conversation",
    running: false,
    group: demo,
    idleDays: 2,
    interaction: { human: true, userMessages: 30, lastUserMessageAt: 0 },
    tools: ["write src/app.ts", "curl -s http://localhost:3000/api"],
    history: Array.from({ length: 30 }, (_, index): Message[] => [
      { from: "user", text: [`question ${index + 1}`, "question 1: follow https://nodejs.org/docs"][index === 0 ? 1 : 0]! },
      { from: "agent", text: [`answer ${index + 1}`, "answer 2: the architecture is in `docs/architecture.md`.", "answer 3: run\n```\ncurl http://localhost:3000/api\n```"][index === 1 ? 1 : index === 2 ? 2 : 0]! },
    ]).flat(),
  },
  {
    id: "existing-permission",
    title: "Stopped at a permission",
    running: true,
    group: demo,
    idleDays: 0,
    interaction: { human: true, userMessages: 1, lastUserMessageAt: 0 },
    history: [
      { from: "user", text: "list the files" },
      { from: "agent", text: "I will run ls." },
    ],
    pending: { id: "existing-permission.p", kind: "permission", text: "shell ls" },
  },
  {
    id: "existing-idle",
    title: "Idle session",
    running: false,
    group: demo,
    idleDays: 25,
    createdBy: { kind: "session", ref: "existing-conversation" },
    interaction: { human: false, userMessages: 0 },
    history: [
      { from: "user", text: "hi" },
      { from: "agent", text: "Hello!" },
    ],
  },
  {
    id: "existing-no-group",
    title: "Session without a project",
    running: false,
    idleDays: 5,
    createdBy: { kind: "automation" },
    interaction: { human: false, userMessages: 0 },
    history: [
      { from: "user", text: "this has no project" },
      { from: "agent", text: "Right." },
    ],
  },
]

export const simulatedFolders = ["/simulated/demo-project", "/simulated/demo-project/docs", "/simulated/demo-project/src", "/simulated/demo-project/notes", "/simulated/other", "/simulated/new", "/simulated/loose"]

export const simulatedFiles = ["/simulated/demo-project/docs/architecture.md", "/simulated/demo-project/src/app.ts", "/simulated/demo-project/notes/ideas.md"]

const sleepReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export type SimulatedProvider = Provider & { external: (agent: AgentRef, text: string, files?: FileData[]) => Promise<void> } & Required<Pick<Provider, "start" | "send" | "attach" | "reply" | "interrupt" | "load" | "stop" | "observe" | "catalog" | "adopt" | "regroup" | "rename" | "locate" | "check" | "groups" | "models" | "skills" | "runSkill" | "mcps">>

export const createSimulatedProvider = (
  sleep: (ms: number) => Promise<void> = sleepReal,
  prefix = "sim",
  now: () => number = () => Date.now(),
): SimulatedProvider => {
  const listeners = new Set<(event: ProviderEvent) => void>()
  const live: Record<AgentRef, AgentRef | null> = {}
  const cancelled = new Set<AgentRef>()
  const asking = new Map<string, { agentRef: AgentRef; kind: RequestKind; text: string }>()
  const logs: Record<AgentRef, HarnessMessage[]> = {}
  const turns = new Map<AgentRef, Set<object>>()
  const facts: Record<AgentRef, HarnessFacts> = {}
  const titles: Record<AgentRef, string> = {}
  const kids: Record<AgentRef, AgentRef[]> = {}
  const files = new Set(simulatedFiles)
  const used: Record<AgentRef, Mention[]> = {}
  let followedHost: Host | undefined
  const bootedAt = now()
  let placing = false
  let counter = 0
  let played = 0

  const inUse: Record<AgentRef, ModelSelection> = {}
  const modelOf = (agent: AgentRef): ModelSelection => inUse[agent] ?? { model: "simulated/large" }

  const switchModel = (agent: AgentRef, selection: ModelSelection | undefined) => {
    const current = modelOf(agent)
    if (!selection || (current.model === selection.model && current.reasoning === selection.reasoning)) return
    inUse[agent] = selection
    listeners.forEach((listener) => listener({ type: "agentModelChanged", agentRef: agent, ...selection }))
  }

  const emit = (event: ProviderEvent) => {
    if (event.type === "agentStarted") {
      inUse[event.agentRef] = { model: event.model, ...(event.reasoning !== undefined ? { reasoning: event.reasoning } : {}) }
      facts[event.agentRef] = { ...event.harness, lastActivity: now() }
      titles[event.agentRef] = event.title ?? event.agentRef
      if (event.parentAgentRef !== undefined) kids[event.parentAgentRef] = [...(kids[event.parentAgentRef] ?? []), event.agentRef]
    }
    const ending = (event.type === "agentStateChanged" && event.state !== "working") || event.type === "agentFinished" || event.type === "agentFailed"
    if (ending && event.agentRef in facts && !placing) touch(event.agentRef)
    if (event.type === "agentStarted") live[event.agentRef] = event.parentAgentRef ?? null
    if (event.type === "agentFinished") delete live[event.agentRef]
    if (event.type === "agentAsked") asking.set(event.requestId, { agentRef: event.agentRef, kind: event.kind, text: event.text })
    if (event.type === "agentTool") {
      const log = (logs[event.agentRef] ??= [])
      const at = log.findIndex((message) => message.tool?.id === event.tool.id)
      const message: Message = { from: "tool", text: event.tool.summary, tool: event.tool }
      if (at >= 0) log[at] = message
      else log.push(message)
    }
    if (event.type === "agentSaid") (logs[event.agentRef] ??= []).push({ from: "agent", text: event.text, ...(event.files ? { files: event.files } : {}) })
    listeners.forEach((listener) => listener(event))
    if (event.type === "agentStateChanged" && event.state === "working" && event.agentRef in facts && !placing) touch(event.agentRef)
  }

  const touch = (agentRef: AgentRef) => {
    facts[agentRef] = { ...facts[agentRef], lastActivity: now() }
    listeners.forEach((listener) => listener({ type: "agentHarnessChanged", agentRef, harness: facts[agentRef]! }))
  }

  const directoryOf = (agentRef: AgentRef) => facts[agentRef]?.folder ?? facts[agentRef]?.group?.key ?? "/simulated"

  const toolUse = (agentRef: AgentRef, command: string, written?: string) => {
    const at = (logs[agentRef] ?? []).length
    const directory = directoryOf(agentRef)
    if (written !== undefined) files.add(absolutePath(written, directory)!)
    used[agentRef] = [
      ...(used[agentRef] ?? []),
      ...linksIn(command).map((url) => ({ reference: linkReference(url), at, counted: false })),
      ...(written === undefined ? [] : [{ reference: fileReference(written, directory), at, counted: false }]),
    ]
  }

  const recognizeSession = (host: Host, agentRef: AgentRef) => {
    const directory = directoryOf(agentRef)
    const mentions = [...(logs[agentRef] ?? []).flatMap((message, at) => (message.from === "system" || message.from === "tool" ? [] : textMentions(message.text, at, directory))), ...(used[agentRef] ?? [])]
    const event = recognitionEvent(host.map(), agentRef, recognize(mentions, (target) => files.has(target)))
    if (event) listeners.forEach((listener) => listener(event))
  }

  const play = async (root: AgentRef, steps: Step[]): Promise<boolean> => {
    played += 1
    const tag = played
    const tagged = (event: ProviderEvent): ProviderEvent =>
      (event.type === "agentTextPartial" || event.type === "agentSaid") && event.messageId !== undefined
        ? { ...event, messageId: `${event.messageId}:${tag}` }
        : event.type === "agentTool"
          ? { ...event, tool: { ...event.tool, id: `${event.tool.id}:${tag}` } }
          : event
    const turn = {}
    const active = turns.get(root) ?? new Set<object>()
    turns.set(root, active.add(turn))
    try {
      for (const step of steps) {
        await sleep(step.delayMs)
        if (cancelled.has(root) || !active.has(turn)) return false
        step.events.filter((event) => !cancelled.has(event.agentRef)).map(tagged).forEach(emit)
      }
      if (followedHost && !cancelled.has(root) && active.has(turn)) recognizeSession(followedHost, root)
      return true
    } finally {
      active.delete(turn)
    }
  }

  const known = (agent: AgentRef) => agent in live || agent in logs

  let control = false

  const lastActivityOf = (session: ExistingSession) => bootedAt - session.idleDays * 86_400_000

  const groupOf = (session: ExistingSession) => facts[session.id]?.group ?? session.group

  const humans = new Map<AgentRef, { count: number; at: number }>()

  const interactionOf = (session: ExistingSession): Interaction | undefined => {
    const sent = humans.get(session.id)
    if (!session.interaction) return sent ? { human: true, userMessages: sent.count, lastUserMessageAt: sent.at } : undefined
    const userMessages = (session.interaction.userMessages ?? 0) + (sent?.count ?? 0)
    const lastUserMessageAt = sent?.at ?? (session.interaction.lastUserMessageAt !== undefined ? lastActivityOf(session) : undefined)
    return { human: session.interaction.human || sent !== undefined, userMessages, ...(lastUserMessageAt !== undefined ? { lastUserMessageAt } : {}) }
  }

  const hintOf = (session: ExistingSession) => ({
    ref: session.id,
    title: titles[session.id] ?? session.title,
    ...modelOf(session.id),
    group: groupOf(session),
    ...(groupOf(session) ? { folder: facts[session.id]?.folder ?? groupOf(session)!.key } : {}),
    lastActivity: lastActivityOf(session),
    ...(session.createdBy ? { createdBy: session.createdBy } : {}),
    ...(interactionOf(session) ? { interaction: interactionOf(session)! } : {}),
  })

  const markHuman = (agent: AgentRef) => {
    const previous = humans.get(agent)
    const sent = { count: (previous?.count ?? 0) + 1, at: now() }
    humans.set(agent, sent)
    const existing = existingSessions.find((session) => session.id === agent)
    const interaction = existing ? interactionOf(existing)! : { ...facts[agent]?.interaction, human: true, userMessages: (facts[agent]?.interaction?.userMessages ?? 0) + 1, lastUserMessageAt: sent.at }
    if (agent in facts) facts[agent] = { ...facts[agent], interaction }
  }

  const answered = new Set<AgentRef>()
  let unreported: string[] = []
  const busy = (session: ExistingSession) => (turns.get(session.id)?.size ?? 0) > 0 || (session.running && !answered.has(session.id))

  const reconcile = async (host: Host, session: ExistingSession, fixes: string[]) => {
    const before = host.map()
    await bring(host, session)
    fixes.push(...describeFixes(before, host.map()).filter((fix) => !fixes.includes(fix)))
  }

  const bring = async (host: Host, session: ExistingSession, home?: string, explicit = false) => {
    if (home !== undefined && !(home in host.map().nodes)) throw new Error(`the destination node "${home}" no longer exists`)
    const hint = hintOf(session)
    const placement = placeSession(host.map(), hint, busy(session), "simulated", home, explicit)
    facts[session.id] = factsOf(hint)
    for (const action of placement.actions) await host.act(action)
    logs[session.id] ??= [...session.history]
    placing = true
    placement.events.forEach(emit)
    placing = false
    if (!used[session.id]) (session.tools ?? []).forEach((command) => toolUse(session.id, command, command.match(/^write (\S+)$/)?.[1]))
    if (placement.events.some((event) => event.type === "agentStarted")) void sleep(0).then(() => recognizeSession(host, session.id))
    const pending = session.pending
    if (!control || !pending || asking.has(pending.id)) return
    if (nodeOfSession(host.map(), session.id)?.agent?.pending?.some((request) => request.id === pending.id))
      asking.set(pending.id, { agentRef: session.id, kind: pending.kind, text: pending.text })
    else
      [
        { type: "agentStateChanged", agentRef: session.id, state: "waiting_user" } as const,
        activity(session.id, `waiting for permission: ${pending.text}`),
        { type: "agentAsked", agentRef: session.id, requestId: pending.id, kind: pending.kind, text: pending.text } as const,
      ].forEach(emit)
  }

  const knownGroups = (): SessionGroup[] => {
    const all = [demo, ...extraGroups, ...existingSessions.flatMap((session) => (groupOf(session) ? [groupOf(session)!] : [])), ...Object.values(facts).flatMap((fact) => (fact.group ? [fact.group] : []))]
    return [...new Map(all.map((group) => [group.key, group])).values()]
  }

  const groupFor = (key: string): SessionGroup => knownGroups().find((group) => group.key === key) ?? { key, title: key.split("/").filter(Boolean).at(-1) ?? key }

  const liveRoots = () => Object.entries(live).flatMap(([ref, parent]) => (parent === null && !existingSessions.some((session) => session.id === ref) ? [ref] : []))

  const liveHint = (ref: AgentRef, root: AgentRef = ref) => ({
    ref,
    title: titles[ref] ?? logs[ref]?.[0]?.text ?? ref,
    ...modelOf(ref),
    ...(ref === root ? {} : { parentRef: root, parentFixed: true }),
    ...(facts[ref]?.group ? { group: facts[ref]!.group } : {}),
    ...(facts[ref]?.folder !== undefined ? { folder: facts[ref]!.folder } : {}),
    ...(facts[ref]?.lastActivity !== undefined ? { lastActivity: facts[ref]!.lastActivity } : {}),
    ...(facts[ref]?.createdBy ? { createdBy: facts[ref]!.createdBy } : {}),
    ...(facts[ref]?.interaction ? { interaction: facts[ref]!.interaction } : {}),
  })

  const spawn = async (creator: AgentRef, chain: string[]): Promise<void> => {
    const [title, ...rest] = chain
    if (title === undefined) return
    counter += 1
    const ref = `${prefix}-${counter}`
    titles[ref] = title
    logs[ref] = [{ from: "user", text: title }]
    live[ref] = null
    facts[ref] = { ...(facts[creator]?.group ? { group: facts[creator]!.group } : {}), ...(facts[creator]?.folder !== undefined ? { folder: facts[creator]!.folder } : {}), lastActivity: now(), createdBy: { kind: "session", ref: creator }, interaction: { human: false } }
    if (followedHost && followed(followedHost.map(), liveHint(ref))) await bringLive(followedHost, ref)
    if (followedHost && nodeOfSession(followedHost.map(), ref)) await play(ref, createdTurn(ref, title))
    await spawn(ref, rest)
  }

  const bringLive = async (host: Host, root: AgentRef, home?: string, explicit = false) => {
    const family = [root, ...(kids[root] ?? [])]
    const finished = new Set(family.filter((ref) => ref !== root && !(ref in live)))
    for (const ref of family) {
      const hint = liveHint(ref, root)
      const placement = placeSession(host.map(), hint, (turns.get(root)?.size ?? 0) > 0, "simulated", ref === root ? home : undefined, explicit)
      for (const action of placement.actions) await host.act(action)
      placing = true
      placement.events.forEach(emit)
      if (finished.has(ref)) emit({ type: "agentFinished", agentRef: ref })
      placing = false
      if (placement.events.some((event) => event.type === "agentStarted")) recognizeSession(host, ref)
    }
    for (const [requestId, request] of asking)
      if (family.includes(request.agentRef))
        [
          { type: "agentStateChanged", agentRef: request.agentRef, state: "waiting_user" } as const,
          { type: "agentAsked", agentRef: request.agentRef, requestId, kind: request.kind, text: request.text } as const,
        ].forEach(emit)
  }

  return {
    start: async (request, model = "simulated/large", groupKey, reasoning, folder) => {
      counter += 1
      const root = `${prefix}-${counter}`
      logs[root] = [{ from: "user", text: request }]
      const group = groupKey === undefined ? undefined : groupFor(groupKey)
      void play(root, firstTurn(root, request, model, { ...(group ? { group, folder: folder ?? group.key } : {}), interaction: { human: true, userMessages: 1, lastUserMessageAt: now() } }, reasoning))
      return root
    },
    models: async () => simulatedModels,
    messageSubagents: true,
    send: async (agent, request, selection) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      switchModel(agent, selection)
      markHuman(agent)
      ;(logs[agent] ??= []).push({ from: "user", text: request })
      const written = request.match(/^write (\S+)$/i)?.[1]
      const chain = request.match(/^create (.+)$/i)?.[1]?.split(">").map((title) => title.trim()).filter((title) => title !== "")
      if (chain && chain.length > 0) {
        void play(agent, creatorTurn(agent, chain[0]!)).then((finished) => (finished ? spawn(agent, chain) : undefined))
        return
      }
      if (/^run /i.test(request)) toolUse(agent, healthCommand)
      if (written !== undefined) toolUse(agent, `write ${written}`, written)
      const tooling = /^(ferramentas|tools) /i.test(request)
      void play(agent, tooling ? toolsTurn(agent) : /^run /i.test(request) ? commandTurn(agent) : written !== undefined ? writeTurn(agent, written) : /long/i.test(request) ? longTurn(agent) : followUpTurn(agent, request))
    },
    skills: async (agent) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      return simulatedSkills
    },
    mcps: async (agent) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      return simulatedMcps
    },
    runSkill: async (agent, skill, text, selection) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      if (!simulatedSkills.some((candidate) => candidate.ref === skill)) throw new Error(`skill "${skill}" does not exist in the simulated provider`)
      switchModel(agent, selection)
      markHuman(agent)
      const request = `/${skill}${text === undefined ? "" : ` ${text}`}`
      ;(logs[agent] ??= []).push({ from: "user", text: request })
      void play(agent, followUpTurn(agent, request))
    },
    external: async (agent, text, files) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      ;(logs[agent] ??= []).push({ from: "user", text, ...(files?.length ? { files } : {}) })
      emit({ type: "userSaid", agentRef: agent, text, ...(files?.length ? { files } : {}) })
      void play(agent, followUpTurn(agent, text))
    },
    attach: async (agent, request, files, selection) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      switchModel(agent, selection)
      markHuman(agent)
      ;(logs[agent] ??= []).push({ from: "user", text: request, files })
      void play(agent, attachedTurn(agent, files))
    },
    reply: async (agent, requestId, _kind: RequestKind, answer) => {
      if (!asking.delete(requestId)) throw new Error(`unknown request: ${requestId}`)
      const existing = existingSessions.some((session) => session.pending?.id === requestId)
      if (existing) answered.add(agent)
      void play(agent, existing ? answeredTurn(agent, answer) : afterAnswer(agent, answer))
    },
    groups: async () => knownGroups(),
    locate: async (asked) => {
      const folder = cleanFolder(asked)
      if (!folder.startsWith("/")) throw new Error(`write the absolute path of the folder (starts with /): ${asked}`)
      if (!simulatedFolders.includes(folder)) throw new Error(`folder ${folder} does not exist in the simulated provider`)
      const home = knownGroups()
        .filter((group) => folder === group.key || folder.startsWith(`${group.key}/`))
        .sort((a, b) => b.key.length - a.key.length)[0]
      return { folder, group: home ?? groupFor(folder) }
    },
    regroup: async (agent, groupKey, folder) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      if (!groupKey.startsWith("/")) throw new Error(`group "${groupKey}" has no folder in the simulated provider; the session cannot go to it`)
      facts[agent] = { ...facts[agent], group: groupFor(groupKey), folder: folder ?? groupKey, lastActivity: now() }
      listeners.forEach((listener) => listener({ type: "agentHarnessChanged", agentRef: agent, harness: facts[agent]! }))
    },
    rename: async (agent, title) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      titles[agent] = title
      listeners.forEach((listener) => listener({ type: "agentTitleChanged", agentRef: agent, title }))
    },
    interrupt: async (agent) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      turns.get(agent)?.clear()
      ;[...asking].filter(([, request]) => request.agentRef === agent).forEach(([id]) => asking.delete(id))
      ;[agent, ...Object.keys(live).filter((ref) => live[ref] === agent)].forEach((ref) => {
        emit(activity(ref, "interrupted"))
        emit(idle(ref))
      })
      if (followedHost) recognizeSession(followedHost, agent)
    },
    load: async (agent, limit) => {
      if (!known(agent)) throw new Error(`unknown session: ${agent}`)
      const log = logs[agent] ?? []
      const asked = [...asking.entries()]
        .filter(([, request]) => request.agentRef === agent)
        .map(([id, request]): Message => ({ from: "agent", text: request.text, request: { id, kind: request.kind } }))
      return { messages: [...log.slice(-limit), ...asked], more: log.length > limit }
    },
    observe: async (host, options) => {
      followedHost = host
      control = options.control
      const chosen = existingSessions.filter((session) =>
        options.importDays !== undefined ? session.idleDays <= options.importDays || session.running : followed(host.map(), hintOf(session)),
      )
      for (const session of chosen) await reconcile(host, session, unreported)
      for (const node of Object.values(host.map().nodes)) if (node.agent?.provider === "simulated" && known(node.agent.ref)) recognizeSession(host, node.agent.ref)
      return {
        groups: new Set(chosen.flatMap((session) => (session.group ? [session.group.key] : []))).size,
        sessions: chosen.length,
        running: chosen.filter((session) => session.running).length,
        calls: [],
      }
    },
    check: async (host) => {
      const fixed = unreported
      unreported = []
      for (const session of existingSessions) if (followed(host.map(), hintOf(session))) await reconcile(host, session, fixed)
      for (const ref of liveRoots())
        if (!nodeOfSession(host.map(), ref) && followed(host.map(), liveHint(ref))) {
          const before = host.map()
          await bringLive(host, ref)
          fixed.push(...describeFixes(before, host.map()).filter((fix) => !fixed.includes(fix)))
        }
      for (const node of Object.values(host.map().nodes)) if (node.agent?.provider === "simulated" && known(node.agent.ref)) recognizeSession(host, node.agent.ref)
      const issues = Object.values(host.map().nodes)
        .filter((node) => node.agent?.provider === "simulated" && !known(node.agent.ref) && !existingSessions.some((session) => session.id === node.agent!.ref))
        .map((node) => `node "${node.title}" points to session ${node.agent!.ref}, which does not exist in the simulated provider; stop following it or move the link to another session`)
      return { fixed, issues }
    },
    catalog: async (request) =>
      catalogPage(
        [
          ...existingSessions.map((session) => ({
            ref: session.id,
            title: titles[session.id] ?? session.title,
            ...(groupOf(session) ? { group: groupOf(session)! } : {}),
            state: session.running ? ("working" as const) : ("idle" as const),
            lastActivity: lastActivityOf(session),
            ...(session.createdBy ? { createdBy: session.createdBy } : {}),
            ...(interactionOf(session) ? { interaction: interactionOf(session)! } : {}),
          })),
          ...liveRoots().map((ref) => ({
            ref,
            title: logs[ref]?.[0]?.text ?? ref,
            ...(facts[ref]?.group ? { group: facts[ref]!.group! } : {}),
            state: "idle" as const,
            ...(facts[ref]?.lastActivity !== undefined ? { lastActivity: facts[ref]!.lastActivity } : {}),
            ...(facts[ref]?.createdBy ? { createdBy: facts[ref]!.createdBy } : {}),
            ...(facts[ref]?.interaction ? { interaction: facts[ref]!.interaction } : {}),
          })),
        ],
        request,
        knownGroups(),
      ),
    adopt: async (host, adoption) => {
      if (!(adoption.under in host.map().nodes)) throw new Error(`the destination node "${adoption.under}" no longer exists`)
      if ("session" in adoption) {
        const session = existingSessions.find((candidate) => candidate.id === adoption.session)
        const grouping = session ? groupOf(session) : facts[adoption.session]?.group
        if (grouping) for (const action of groupPlacement(host.map(), grouping, adoption.under, false)) await host.act(action)
        if (session) return bring(host, session, adoption.under, true)
        if (live[adoption.session] !== null) throw new Error(`unknown session in the simulated provider: ${adoption.session}`)
        await bringLive(host, adoption.session, adoption.under, true)
        return
      }
      const members = existingSessions.filter((session) => groupOf(session)?.key === adoption.group)
      const created = liveRoots().filter((ref) => facts[ref]?.group?.key === adoption.group)
      const grouping = members[0] ? groupOf(members[0]) : facts[created[0]!]?.group
      if (!grouping) throw new Error(`unknown group in the simulated provider: ${adoption.group}`)
      for (const action of groupPlacement(host.map(), grouping, adoption.under, true)) await host.act(action)
      for (const session of members) await bring(host, session, undefined, true)
      for (const ref of created) if (!nodeOfSession(host.map(), ref)) await bringLive(host, ref, undefined, true)
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    stop: async (agent) => {
      cancelled.add(agent)
      Object.keys(live)
        .filter((ref) => ref === agent || live[ref] === agent)
        .forEach((agentRef) => emit({ type: "agentFinished", agentRef }))
    },
  }
}

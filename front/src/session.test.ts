import { expect, test } from "bun:test"
import type { Agent, Message, MindMap } from "./core"
import { activityLine, busyElsewhere, activityText, canOpen, roleLabel, trackedUnder, contextLabel, sessionOf, shownText, startDefaults, systemNote, whoLabel } from "./session"

const agent = (over: Partial<Agent> = {}): Agent => ({
  ref: "s1",
  role: "orchestrator",
  provider: "simulated",
  model: "simulated/large",
  state: "waiting_user",
  contextUsed: 0.27,
  ...over,
})

const map: MindMap = {
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Mapa" },
    orq: {
      id: "orq",
      parent: "root",
      order: 0,
      title: "Summarize the article",
      icon: "🤖",
      side: "right",
      agent: agent({ pending: [{ id: "q1", kind: "question" }, { id: "p1", kind: "permission" }], tasks: [{ title: "ler", status: "done" }] }),
    },
    sub: { id: "sub", parent: "orq", order: 0, title: "research", agent: agent({ ref: "s2", role: "subagent", state: "working", activity: "reading sources" }) },
    nota: { id: "nota", parent: "orq", order: 1, title: "loose note" },
    vazio: { id: "vazio", parent: "root", order: 1, title: "  ", side: "left" },
    grupo: { id: "grupo", parent: "root", order: 2, title: "Grupo", side: "left" },
  },
}

const conversations = {
  orq: [
    { from: "user" as const, text: "Summarize the article" },
    { from: "agent" as const, text: "Short or long?", request: { id: "q1", kind: "question" as const } },
    { from: "agent" as const, text: "shell rm -rf build", request: { id: "p1", kind: "permission" as const } },
    { from: "system" as const, text: "falha em sendMessage: caiu" },
  ],
}

test("an agent session: pending requests with the conversation text, activities, subagents and parent", () => {
  const session = sessionOf(map, conversations, "orq")!
  expect(session.pending).toEqual([
    { id: "q1", kind: "question", text: "Short or long?" },
    { id: "p1", kind: "permission", text: "shell rm -rf build" },
  ])
  expect(session.messages).toHaveLength(4)
  expect(session.tasks).toEqual([{ title: "ler", status: "done" }])
  expect(session.subagents).toMatchObject([{ id: "sub", title: "research", state: "working", activity: "reading sources" }])
  expect(session.parent).toBeNull()
  expect(session.canStart).toBe(false)
  expect(sessionOf(map, conversations, "sub")!.parent).toEqual({ id: "orq", title: "Summarize the article" })
  expect(sessionOf(map, {}, "sub")!.messages).toEqual([])
})

test("a failed conversation load is not repeated as a message: the history line above the conversation shows it once", () => {
  const failed = { orq: [{ from: "user" as const, text: "hi" }, { from: "system" as const, text: "failure in loadConversation: Error: ENOENT" }, { from: "system" as const, text: "failure in sendMessage: offline" }] }
  expect(sessionOf(map, failed, "orq")!.messages).toEqual([{ from: "user", text: "hi" }, { from: "system", text: "failure in sendMessage: offline" }])
})

test("every node without an agent can start one; without text it explains why", () => {
  expect(sessionOf(map, {}, "nota")!.canStart).toBe(true)
  const empty = sessionOf(map, {}, "vazio")!
  expect(empty.canStart).toBe(false)
  expect(empty.startProblem).toContain("initial request")
  expect(canOpen(map, "grupo")).toBe(true)
  expect(sessionOf(map, {}, "grupo")).toMatchObject({ canStart: true, tracked: 0, folder: null, followed: false })
  expect(sessionOf(map, {}, "nada")).toBeNull()
})

test("start values come from the map agents; without agents, from the known providers", () => {
  expect(startDefaults(map, ["opencode"])).toMatchObject({ role: "lead", provider: "simulated", model: "simulated/large", providers: ["simulated", "opencode"] })
  const bare: MindMap = { rootId: "root", nodes: { root: map.nodes.root } }
  expect(startDefaults(bare, ["opencode", "simulated"])).toMatchObject({ provider: "opencode", model: "", providers: ["opencode", "simulated"] })
})

test("labels: context only when used, and who said each message", () => {
  expect(contextLabel(agent())).toBe("context 27%")
  expect(contextLabel(agent({ contextUsed: 0 }))).toBeNull()
  expect(conversations.orq.map(whoLabel)).toEqual(["You", "Agent asked", "Agent asked for permission", "System"])
  expect(whoLabel({ from: "user", text: "curto", answerTo: "q1" })).toBe("You answered")
})

test("a permission answer shows as Allowed or Denied; a question answer shows as written", () => {
  const messages = [...conversations.orq, { from: "user" as const, text: "allow", answerTo: "p1" }, { from: "user" as const, text: "curto", answerTo: "q1" }]
  expect(shownText(messages[4], messages)).toBe("Allowed")
  expect(shownText({ from: "user", text: "deny", answerTo: "p1" }, messages)).toBe("Denied")
  expect(shownText({ from: "user", text: "always", answerTo: "p1" }, messages)).toBe("Always allowed")
  expect(shownText(messages[5], messages)).toBe("curto")
  expect(shownText(messages[0], messages)).toBe("Summarize the article")
})

test("a command failure becomes a clear explanation with the reason apart; a finished subagent activity disappears", () => {
  expect(systemNote({ from: "system", text: "falha em answerRequest: Error: pedido desconhecido: p1" })).toEqual({
    title: "The answer did not reach the agent; the request is still pending.",
    detail: "Error: pedido desconhecido: p1",
  })
  expect(systemNote({ from: "system", text: "falha em loadConversation: sem rede" })).toEqual({ title: "The conversation could not be loaded.", detail: "sem rede" })
  expect(systemNote({ from: "system", text: "falha em interruptAgent: sem rede" }).title).toBe("The session could not be interrupted.")
  expect(systemNote({ from: "system", text: "outra coisa" })).toEqual({ title: "outra coisa", detail: "" })
  const done: MindMap = { ...map, nodes: { ...map.nodes, sub: { ...map.nodes.sub, agent: { ...map.nodes.sub.agent!, state: "done" } } } }
  expect(sessionOf(done, {}, "orq")!.subagents).toMatchObject([{ id: "sub", title: "research", state: "done" }])
  expect(sessionOf(done, {}, "orq")!.subagents[0]!.activity).toBeUndefined()
})

test("a structure with sessions below opens the node area to take it off the map; the root never opens", () => {
  const withGroup: MindMap = {
    ...map,
    nodes: {
      ...map.nodes,
      grupo2: { id: "grupo2", parent: "root", order: 3, title: "Grupo do harness", side: "left" },
      dentro: { id: "dentro", parent: "grupo2", order: 0, title: "sessão", agent: agent({ ref: "d1" }) },
    },
  }
  expect(trackedUnder(withGroup, "grupo2")).toBe(1)
  expect(trackedUnder(withGroup, "orq")).toBe(2)
  expect(canOpen(withGroup, "grupo2")).toBe(true)
  expect(sessionOf(withGroup, {}, "grupo2")).toMatchObject({ tracked: 1, canStart: true })
  expect(canOpen(withGroup, "grupo")).toBe(true)
  expect(canOpen(withGroup, "root")).toBe(false)
  const rootWithAgent: MindMap = { ...withGroup, nodes: { ...withGroup.nodes, root: { ...withGroup.nodes.root, agent: agent({ ref: "raiz" }) } } }
  expect(canOpen(rootWithAgent, "root")).toBe(true)
})

test("role only shows when marked; absent or neutral shows only the state", () => {
  const labels = { orchestrator: "Orchestrator", lead: "Lead", subagent: "Subagent" }
  expect(roleLabel("subagent", labels)).toBe("Subagent")
  expect(roleLabel("orchestrator", labels)).toBe("Orchestrator")
  expect(roleLabel("lead", labels)).toBe("Lead")
  expect(roleLabel(undefined, labels)).toBeNull()
  expect(roleLabel("session", labels)).toBeNull()
})

test("the folder shown is the node one; on a node with a session, the folder it runs in; follow comes from the node", () => {
  const folders: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Mapa" },
      app: { id: "app", parent: "root", order: 0, title: "app", folder: "/dev/app", followed: true },
      dentro: { id: "dentro", parent: "app", order: 0, title: "tarefa", folder: "/dev/app" },
      solto: { id: "solto", parent: "root", order: 1, title: "solta" },
      sessao: { id: "sessao", parent: "solto", order: 0, title: "s", folder: "/dev/velha", agent: agent({ ref: "s1", harness: { group: { key: "/dev/api", title: "api" }, folder: "/dev/api/web" } }) },
    },
  }
  expect(sessionOf(folders, {}, "app")).toMatchObject({ folder: "/dev/app", followed: true })
  expect(sessionOf(folders, {}, "dentro")).toMatchObject({ folder: "/dev/app", followed: false })
  expect(sessionOf(folders, {}, "solto")).toMatchObject({ folder: null })
  expect(sessionOf(folders, {}, "sessao")).toMatchObject({ folder: "/dev/api/web" })
})

test("line of what the session is doing", () => {
  expect(activityLine({ state: "working", activityKind: "command", activity: "bun test" })).toEqual({ kind: "command", name: "Running", label: "bun test" })
  expect(activityLine({ state: "working", activityKind: "thinking", activity: "pensando" })).toEqual({ kind: "thinking", name: "Thinking", label: "" })
  expect(activityLine({ state: "idle", activityKind: "command", activity: "bun test" })).toBeNull()
  expect(activityLine({ state: "working", activity: "reading sources" })).toEqual({ kind: "other", name: "reading sources", label: "" })
  expect(activityLine({ state: "working" })).toBeNull()
  expect(activityText({ state: "working", activityKind: "web", activity: "docs.bun.sh" })).toBe("On the web · docs.bun.sh")
  expect(activityText({ state: "working", activity: "reading sources" })).toBe("reading sources")
  expect(activityText({ state: "failed", activity: "erro de rede" })).toBe("erro de rede")
})

test("the Subagents panel also lists the session created by this one that sits elsewhere on the map, only once", () => {
  const spread: MindMap = {
    ...map,
    nodes: {
      ...map.nodes,
      longe: { id: "longe", parent: "grupo", order: 0, title: "criada longe", agent: agent({ ref: "s3", role: undefined, state: "working", harness: { createdBy: { kind: "session", ref: "s1" }, interaction: { human: false } } }) },
      minha: { id: "minha", parent: "grupo", order: 1, title: "escolhida", agent: agent({ ref: "s4", role: undefined, state: "idle", harness: { createdBy: { kind: "session", ref: "s1" }, interaction: { human: true } } }) },
    },
  }
  expect(sessionOf(spread, {}, "orq")!.subagents.map((sub) => sub.id)).toEqual(["sub", "longe"])
})

test("refusal for a session open in another process becomes the view-only notice, with pid and client and without the id", () => {
  expect(busyElsewhere("sendMessage: Error: a sessão 0000-1 está aberta em outro processo do Claude Code (pid 4242, cli); o mapa só manda mensagens a sessões que ele mesmo roda")).toBe(
    "This session is open in another Claude Code process (pid 4242, via terminal). The map does not write to a session another client is running: follow it here and talk to it in that client.",
  )
  expect(busyElsewhere("sendMessage: Error: a sessão 01a2-1 está aberta em outro processo do Codex, fora do servidor compartilhado; o mapa só escreve em sessões do servidor compartilhado do Codex")).toBe(
    "This session is open in another Codex process, outside the shared server. The map does not write to a session another client is running: follow it here and talk to it in that client.",
  )
  expect(busyElsewhere("falha em sendMessage: caiu")).toBeUndefined()
})

test("failure and busy-session messages are recognized in the English the core and providers send today", () => {
  expect(systemNote({ from: "system", text: "failure in loadConversation: offline" })).toEqual({ title: "The conversation could not be loaded.", detail: "offline" })
  expect(busyElsewhere("sendMessage: Error: session 0000-1 is open in another Claude Code process (pid 4242, cli); the map only sends sessions it runs itself")).toContain("pid 4242")
  expect(busyElsewhere("sendMessage: Error: session 0000-1 is open in another Claude Code process (pid 7); the map only sends sessions it runs itself")).toContain("(pid 7).")
  expect(busyElsewhere("sendMessage: Error: session 01a2-1 is open in another Codex process, outside the shared server; the map only writes to sessions on the shared Codex server")).toContain("Codex")
})

test("a subagent's open request also shows on the owner session, answerable on the subagent's node", () => {
  const owned: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      orq: { id: "orq", parent: "root", order: 0, title: "Orchestrate", side: "right", agent: agent({ state: "working" }) },
      helper: { id: "helper", parent: "orq", order: 0, title: "Check edge config", agent: agent({ ref: "s1:a1", role: "subagent", owner: "s1", pending: [{ id: "p9", kind: "permission" }] }) },
      other: { id: "other", parent: "orq", order: 1, title: "Not owned", agent: agent({ ref: "s3", role: "subagent", pending: [{ id: "p8", kind: "permission" }] }) },
    },
  }
  const said = { helper: [{ from: "agent" as const, text: "Bash: python3 -c 1", request: { id: "p9", kind: "permission" as const } }] }
  expect(sessionOf(owned, said, "orq")!.pending).toEqual([{ id: "p9", kind: "permission", text: "Bash: python3 -c 1", node: "helper", from: "Check edge config" }])
  expect(sessionOf(owned, said, "helper")!.pending).toEqual([{ id: "p9", kind: "permission", text: "Bash: python3 -c 1" }])
})

test("a request message shows the model's description after what will run; the pending request carries both apart", () => {
  const asked: Message = { from: "agent", text: "Bash: touch a\n\n— not a note", request: { id: "r1", kind: "permission" }, note: "Create a" }
  expect(shownText(asked, [asked])).toBe("Bash: touch a\n\n— not a note\n\nCreate a")
  expect(shownText({ from: "agent", text: "Bash: ls", request: { id: "r2", kind: "permission" } }, [])).toBe("Bash: ls")
})

test("compacting the conversation shows as its own line, without repeating the label", () => {
  expect(activityLine({ state: "working", activity: "compacting the conversation", activityKind: "compacting" })).toEqual({ kind: "compacting", name: "Compacting the conversation", label: "" })
  expect(activityLine({ state: "idle", activity: "compacting the conversation", activityKind: "compacting" })).toBeNull()
})

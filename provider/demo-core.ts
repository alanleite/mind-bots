import { childrenOf } from "../core/index"
import { applyConversationEvents } from "../core/index"
import type { ConversationEvent, MindMap } from "../core/index"
import { createBorder } from "./src/border"
import { defaultRequest, makeProvider, modelFor, providerName } from "./src/run"

const outline = (map: MindMap, id: string, depth: number): string[] => {
  const node = map.nodes[id]!
  const agent = node.agent
  const pending = agent?.pending?.length ? ` pending ${agent.pending.map((r) => r.kind).join(",")}` : ""
  const tag = agent ? ` [${agent.role} ${agent.state} context ${Math.round(agent.contextUsed * 100)}%${pending}]` : ""
  return [`${"  ".repeat(depth)}- ${node.title}${tag}`, ...childrenOf(map, id).flatMap((child) => outline(map, child.id, depth + 1))]
}

const [kind = "", ...rest] = process.argv.slice(2)
const request =
  rest.join(" ") ||
  (kind === "sim" ? defaultRequest(kind) : "Run the shell command: date -u +%Y. Then reply with the year only.")
const followUp =
  kind === "sim"
    ? "one more thing: include the numbers"
    : "Now ask me, using your question tool (not plain text), whether I prefer metric or imperial units, then tell me my choice in one short sentence."
const answers = { permission: "allow", question: kind === "sim" ? "short" : "Blue" } as const

const border = createBorder(
  { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Demo conversation" }, n1: { id: "n1", parent: "root", order: 0, title: request } } },
  { [providerName(kind)]: makeProvider(kind) },
)

const conversationEvents: ConversationEvent[] = []
const begin = Date.now()
const log = (text: string) => console.log(`${String(Date.now() - begin).padStart(6)}ms ${text}`)
border.subscribeConversation((events) =>
  events.forEach((event) => {
    conversationEvents.push(event)
    log(`conversation event: ${JSON.stringify(event)}`)
  }),
)
const node = () => border.state().map.nodes.n1!
const said = () => border.conversation("n1").filter((message) => message.from === "agent").length
const show = (message: ReturnType<typeof border.conversation>[number]) =>
  `${{ user: "user  ", agent: "agent", system: "system", tool: "tool  " }[message.from]} ${message.request ? `[${message.request.kind} ${message.request.id}] ` : ""}${message.answerTo ? `[answer to ${message.answerTo}] ` : ""}${message.text}`

const act = async (action: Parameters<typeof border.act>[0]) => {
  const result = await border.act(action)
  if (!result.ok) throw new Error(`${action.type}: ${result.error}`)
  if (result.errors.length > 0) throw new Error(result.errors.join("; "))
}

const until = async (done: () => Promise<boolean> | boolean) => {
  const deadline = Date.now() + 180_000
  while (!(await done())) {
    if (Date.now() > deadline) {
      log("timed out")
      process.exit(1)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const turn = async (label: string, before: number) => {
  const answered = new Set<string>()
  await until(async () => {
    const agent = node().agent
    for (const request of agent?.pending ?? []) {
      if (answered.has(request.id)) continue
      answered.add(request.id)
      const asked = border.conversation("n1").find((message) => message.request?.id === request.id)!
      log(`question (${request.kind}): ${asked.text}`)
      log(`answer: ${answers[request.kind]}`)
      await act({ type: "answerRequest", id: "n1", requestId: request.id, answer: answers[request.kind] })
    }
    return agent !== undefined && agent.state === "idle" && !agent.pending && said() > before
  })
  log(`end of turn: ${label}`)
}

log(`starting agent (${providerName(kind)}, ${modelFor(kind)}) on the node: ${request}`)
await act({ type: "startAgent", id: "n1", role: "lead", provider: providerName(kind), model: modelFor(kind) })
await turn("initial request", 0)

log(`follow-up message: ${followUp}`)
const before = said()
await act({ type: "sendMessage", id: "n1", text: followUp })
await turn("follow-up", before)

console.log("\nconversation of node n1:")
border.conversation("n1").forEach((message) => console.log(`  ${show(message)}`))
const replayed = applyConversationEvents({}, conversationEvents)
console.log(`\nconversation events emitted: ${conversationEvents.length}`)
console.log(`empty initial state + events == core conversation: ${JSON.stringify(replayed) === JSON.stringify(border.state().conversations)}`)
console.log("\nfinal map:")
console.log(outline(border.state().map, "root", 0).join("\n"))
console.log("\nagent block on the node (what the map carries):")
console.log(JSON.stringify(node().agent))
console.log(`\nprovider events rejected by the core: ${border.rejected().length}`)
border.rejected().forEach((line) => console.log(`  ${line}`))

const removal = await border.act({ type: "removeNode", id: "n1" })
log(removal.ok ? "node removed" : `deleting the node was refused: ${removal.error}`)
process.exit(0)

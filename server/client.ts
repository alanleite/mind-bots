import { applyConversationEvents, applyMapEvents, childrenOf } from "../core/index"
import type { Conversations, MindMap } from "../core/index"
import type { ServerMessage } from "./src/protocol"

const [url = "", ...rest] = process.argv.slice(2)
const name = rest.includes("--name") ? rest[rest.indexOf("--name") + 1] : "client"
if (!url.startsWith("ws://")) {
  console.error("usage: bun run client.ts ws://127.0.0.1:4571 [--name A] < script")
  process.exit(1)
}

const out: string[] = []
const print = (line: string) => {
  out.push(line)
  console.log(`[${name}] ${line.length > 600 ? `${line.slice(0, 600)}…` : line}`)
}

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]))
      : value

const digest = (value: unknown) => Bun.hash(JSON.stringify(canonical(value))).toString(16)

const outline = (map: MindMap, id: string, depth: number): string[] => {
  const node = map.nodes[id]!
  const agent = node.agent
  const pending = agent?.pending?.length ? ` pending ${agent.pending.map((r) => r.kind).join(",")}` : ""
  const tag = agent ? ` [${agent.role ? `${agent.role} ` : ""}${agent.state}${pending}]` : ""
  return [`${"  ".repeat(depth)}- ${node.title} (${node.id})${tag}`, ...childrenOf(map, id).flatMap((child) => outline(map, child.id, depth + 1))]
}

let map: MindMap | undefined
let conversations: Conversations = {}
const socket = new WebSocket(url)
const opened = new Promise<void>((resolve, reject) => {
  socket.onopen = () => resolve()
  socket.onerror = () => reject(new Error(`could not connect to ${url}`))
})

socket.onmessage = (raw) => {
  const message = JSON.parse(String(raw.data)) as ServerMessage
  switch (message.type) {
    case "state":
      map = message.map
      conversations = message.conversations
      print(`providers: ${(message.providers ?? []).join(", ")}`)
      print("initial state, map:")
      outline(map, map.rootId, 1).forEach((line) => print(line))
      print("initial state, conversations:")
      Object.entries(conversations).forEach(([id, messages]) =>
        messages.forEach((m) => print(`  ${id} ${m.from}: ${m.text}${m.request ? ` [${m.request.kind} ${m.request.id}]` : ""}`)),
      )
      break
    case "mapEvents":
      map = applyMapEvents(map!, message.events)
      message.events.forEach((event) => print(`map ${JSON.stringify(event)}`))
      break
    case "conversationEvents":
      conversations = applyConversationEvents(conversations, message.events)
      message.events.forEach((event) => print(`conversation ${JSON.stringify(event)}`))
      break
    case "refused":
      print(`REFUSED${message.id ? ` (${message.id})` : ""}${message.code ? ` [${message.code}]` : ""}: ${message.error}`)
      break
    case "catalog":
      print(`catalog (${message.id}) from ${message.provider}${message.page.hidden ? `, ${message.page.hidden} hidden (no human interaction or run by another harness)` : ""}${message.page.next ? `, next page: ${message.page.next}` : ""}:`)
      message.page.groups?.forEach((group) => print(`  group ${group.title} [${group.key}] ${group.sessions} sessions`))
      message.page.sessions.forEach((session) =>
        print(`  session ${session.title} [${session.ref}]${session.group ? ` in group ${session.group.title}` : ""} ${session.state}, ${session.subagents} subagents${session.via ? ` (via ${session.via})` : ""}`),
      )
      break
    case "models":
      print(`models (${message.id}) from ${message.provider}${message.page.next ? `, next page: ${message.page.next}` : ""}:`)
      message.page.models.forEach((model) => print(`  model ${model.ref} "${model.title}" levels: ${model.reasoning.join(", ") || "none"}`))
      break
    case "skills":
      print(`skills (${message.id}) of the session of node ${message.node} in ${message.provider}: ${message.skills.length}`)
      message.skills.forEach((skill) => print(`  ${skill.kind} ${skill.ref} "${skill.title}"`))
      break
    case "mcps":
      print(`MCP (${message.id}) of the session of node ${message.node} in ${message.provider}: ${message.servers.length}`)
      message.servers.forEach((server) => print(`  ${server.state} ${server.name}${server.kind ? ` (${server.kind})` : ""}${server.error ? `: ${server.error}` : ""}`))
      break
    case "check":
      print(`check (${message.reason}${message.id ? `, ${message.id}` : ""}): ${message.report.fixed.length} fixes, ${message.report.issues.length} pending`)
      message.report.fixed.forEach((fix) => print(`  fixed: ${fix}`))
      message.report.issues.forEach((issue) => print(`  pending: ${issue}`))
      break
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let mark = 0

const waitFor = async (text: string) => {
  const deadline = Date.now() + 90_000
  while (!out.slice(mark).some((line) => line.includes(text))) {
    if (Date.now() > deadline) {
      print(`timed out waiting for: ${text}`)
      process.exit(1)
    }
    await sleep(50)
  }
}

const substitute = (line: string) =>
  line.replace(/\$pending:([\w:.-]+)/g, (_, id: string) => map?.nodes[id]?.agent?.pending?.[0]?.id ?? "NO-REQUEST")

await opened
let counter = 0
const script = (await Bun.stdin.text()).split("\n").map((line) => line.trim()).filter((line) => line !== "")
await sleep(300)
for (const line of script) {
  if (line.startsWith("sleep ")) await sleep(Number(line.slice(6)))
  else if (line.startsWith("wait ")) await waitFor(line.slice(5))
  else if (line.startsWith("refs ")) {
    const node = map?.nodes[line.slice(5)]
    print(`references of ${line.slice(5)}:${node?.moreReferences ? ` (+${node.moreReferences})` : ""}`)
    ;(node?.references ?? []).forEach((reference) => print(`  ${reference.origin ?? "no origin"} ${reference.kind} ${reference.target}`))
    if (node?.dismissedReferences?.length) print(`  deleted: ${node.dismissedReferences.join(" ")}`)
  } else if (line === "check") {
    counter += 1
    const id = `${name}-${counter}`
    print(`query ${id}: check`)
    mark = out.length
    socket.send(JSON.stringify({ type: "check", id }))
  } else if (/^models(@[\w-]+)? /.test(line)) {
    counter += 1
    const id = `${name}-${counter}`
    const [head, ...body] = line.split(" ")
    const provider = head!.includes("@") ? head!.split("@")[1] : undefined
    print(`query ${id}: models${provider ? ` from ${provider}` : ""} ${body.join(" ")}`)
    mark = out.length
    socket.send(JSON.stringify({ type: "models", id, ...(provider ? { provider } : {}), request: JSON.parse(body.join(" ")) }))
  } else if (line.startsWith("skills ") || line.startsWith("mcps ")) {
    counter += 1
    const id = `${name}-${counter}`
    const [type, ...rest] = line.split(" ")
    print(`query ${id}: ${type} of ${rest.join(" ")}`)
    mark = out.length
    socket.send(JSON.stringify({ type, id, node: rest.join(" ") }))
  } else if (line.startsWith("schedule ")) {
    const schedule = map?.nodes[line.slice(9)]?.schedule
    print(`schedule of ${line.slice(9)}: ${schedule ? JSON.stringify(schedule) : "none"}`)
  } else if (line.startsWith("agent ")) {
    const agent = map?.nodes[line.slice(6)]?.agent
    print(`agent of ${line.slice(6)}: model in use ${agent?.model ?? "-"}${agent?.reasoning ? ` (${agent.reasoning})` : ""}; selection ${agent?.selection ? `${agent.selection.model}${agent.selection.reasoning ? ` (${agent.selection.reasoning})` : ""}` : "none"}`)
  } else if (/^catalog(@[\w-]+)? /.test(line)) {
    counter += 1
    const id = `${name}-${counter}`
    const [head, ...body] = line.split(" ")
    const provider = head!.includes("@") ? head!.split("@")[1] : undefined
    print(`query ${id}: catalog${provider ? ` from ${provider}` : ""} ${body.join(" ")}`)
    mark = out.length
    socket.send(JSON.stringify({ type: "catalog", id, ...(provider ? { provider } : {}), request: JSON.parse(body.join(" ")) }))
  } else {
    counter += 1
    const id = `${name}-${counter}`
    print(`sends ${id}: ${substitute(line)}`)
    mark = out.length
    socket.send(JSON.stringify({ type: "action", id, action: JSON.parse(substitute(line)) }))
  }
}
await sleep(500)
print(`summary: map=${digest(map)} conversations=${digest(conversations)}`)
socket.close()
process.exit(0)

import example from "./example/weather.json"
import { applyAction, applyAgentEvent, childrenOf, validateMap } from "./index"
import type { Action, AgentEvent, MindMap } from "./index"

const validated = validateMap(example)
if (!validated.ok) throw new Error(validated.errors.join("\n"))

const steps: (Action | AgentEvent)[] = [
  { type: "createNode", id: "icons", parent: "root", after: "forecast", title: "Weather icons" },
  { type: "addReference", id: "icons", reference: { kind: "file", title: "icons.md", target: "docs/icons.md" } },
  { type: "addReference", id: "icons", reference: { kind: "link", title: "SVG", target: "https://developer.mozilla.org/docs/Web/SVG" } },
  { type: "removeReference", id: "icons", index: 0 },
  { type: "editTitle", id: "icons", title: "Icons and illustrations" },
  { type: "moveNode", id: "ideas", parent: "forecast" },
  { type: "agentStarted", agentRef: "sub-retry", parentAgentRef: "lead-sync", role: "subagent", title: "Retry after failure", provider: "opencode", model: "claude-sonnet-5-5" },
  { type: "agentActivity", agentRef: "sub-retry", activity: "Reading sync.js" },
  { type: "agentContextChanged", agentRef: "sub-retry", contextUsed: 0.07 },
  { type: "agentTasksChanged", agentRef: "sub-retry", tasks: [{ title: "Read sync.js", status: "done" }, { title: "Retry the refresh", status: "in_progress" }] },
  { type: "agentStateChanged", agentRef: "sub-review", state: "working" },
  { type: "agentFailed", agentRef: "sub-tests", reason: "tests failed: timeout at station 3" },
  { type: "agentFinished", agentRef: "sub-retry" },
  { type: "removeNode", id: "forecast" },
  { type: "moveNode", id: "root", parent: "icons" },
]

const outline = (map: MindMap, id: string, depth: number): string[] => {
  const n = map.nodes[id]!
  const done = n.agent?.tasks?.filter((t) => t.status === "done").length
  const progress = n.agent?.tasks ? ` ${done}/${n.agent.tasks.length}` : ""
  const refs = n.references?.length ? ` (${n.references.length} references)` : ""
  const tag = refs + (n.agent ? ` [${n.agent.role} ${n.agent.state} ${Math.round(n.agent.contextUsed * 100)}%${progress}]` : "")
  return [
    `${"  ".repeat(depth)}- ${n.title}${tag}`,
    ...childrenOf(map, id).flatMap((c) => outline(map, c.id, depth + 1)),
  ]
}

let map = validated.map
for (const step of steps) {
  const result = step.type.startsWith("agent")
    ? applyAgentEvent(map, step as AgentEvent)
    : applyAction(map, step as Action)
  console.log(`> ${JSON.stringify(step)}`)
  if (!result.ok) {
    console.log(`  error: ${result.error}`)
    continue
  }
  for (const event of result.events) console.log(`  ${JSON.stringify(event)}`)
  map = result.map
}

console.log("\nfinal map:")
console.log(outline(map, map.rootId, 0).join("\n"))

import { describe, expect, test } from "bun:test"
import example from "./example/weather.json"
import {
  applyAction,
  applyAgentEvent,
  applyMapEvent,
  applyMapEvents,
  childrenOf,
  validateMap,
} from "./index"
import type { Action, AgentEvent, MindMap } from "./index"

const base = (): MindMap => {
  const v = validateMap(example)
  if (!v.ok) throw new Error(v.errors.join())
  return v.map
}

const act = (map: MindMap, action: Action) => {
  const r = applyAction(map, action)
  if (!r.ok) throw new Error(r.error)
  return r
}

const agent = (map: MindMap, event: AgentEvent) => {
  const r = applyAgentEvent(map, event)
  if (!r.ok) throw new Error(r.error)
  return r
}

describe("validateMap", () => {
  test("accepts the example", () => {
    expect(validateMap(example).ok).toBe(true)
  })

  test("a non-object input returns a readable error", () => {
    expect(validateMap(null)).toEqual({ ok: false, errors: ["the map must be an object"] })
    expect(validateMap("x").ok).toBe(false)
  })

  test("missing fields", () => {
    const r = validateMap({})
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors).toEqual(["rootId must be text", "nodes must be an object"])
  })

  test("nonexistent root", () => {
    const r = validateMap({ rootId: "x", nodes: {} })
    expect(r).toEqual({ ok: false, errors: [`rootId "x" does not exist in nodes`] })
  })

  test("node and agent errors", () => {
    const r = validateMap({
      rootId: "a",
      nodes: {
        a: { id: "a", parent: null, order: 0, title: "a", agent: { role: "x", contextUsed: 2 }, references: [{ kind: "pdf", title: "", target: 1 }, 5] },
      },
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.errors).toContain(`node "a": references[0].kind invalid`)
      expect(r.errors).toContain(`node "a": references[0].title must be non-empty text`)
      expect(r.errors).toContain(`node "a": references[0].target must be non-empty text`)
      expect(r.errors).toContain(`node "a": references[1] must be an object`)
      expect(r.errors).toContain(`node "a": agent.role invalid`)
      expect(r.errors).toContain(`node "a": agent.contextUsed must be a number between 0 and 1`)
    }
  })

  test("nonexistent parent, cycle and orphan", () => {
    const node = (id: string, parent: string | null) => ({ id, parent, order: 0, title: id })
    expect(validateMap({ rootId: "a", nodes: { a: node("a", null), b: node("b", "z") } }).ok).toBe(false)
    const cyc = validateMap({ rootId: "a", nodes: { a: node("a", null), b: node("b", "c"), c: node("c", "b") } })
    expect(cyc.ok).toBe(false)
    if (!cyc.ok) expect(cyc.errors.some((e) => e.includes("cycle"))).toBe(true)
    const two = validateMap({ rootId: "a", nodes: { a: node("a", null), b: node("b", null) } })
    expect(two.ok).toBe(false)
  })

  test("repeated agent.ref", () => {
    const m = structuredClone(example) as any
    m.nodes["sub-review"].agent.ref = "sub-tests"
    const r = validateMap(m)
    expect(r.ok).toBe(false)
  })
})

describe("applyAction", () => {
  test("createNode at the end of the siblings and emits nodeAdded", () => {
    const r = act(base(), { type: "createNode", id: "n", parent: "root", title: "New" })
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({ type: "nodeAdded", node: { id: "n", parent: "root", order: 4 } })
    expect(childrenOf(r.map, "root").at(-1)!.id).toBe("n")
  })

  test("createNode after a sibling goes between it and the next", () => {
    const r = act(base(), { type: "createNode", id: "n", parent: "root", after: "forecast", title: "N" })
    expect(childrenOf(r.map, "root").map((c) => c.id)).toEqual(["forecast", "n", "sync", "references", "ideas"])
  })

  test("addReference appends to the end in a nodeChanged with the whole list", () => {
    const first = act(base(), { type: "addReference", id: "ideas", reference: { kind: "file", title: "a", target: "a.md" } })
    expect(first.events).toEqual([
      { type: "nodeChanged", id: "ideas", changes: { references: [{ kind: "file", title: "a", target: "a.md", origin: "user" }] } },
    ])
    const second = act(first.map, { type: "addReference", id: "ideas", reference: { kind: "link", title: "b", target: "https://x.dev" } })
    expect(second.map.nodes.ideas!.references).toEqual([
      { kind: "file", title: "a", target: "a.md", origin: "user" },
      { kind: "link", title: "b", target: "https://x.dev", origin: "user" },
    ])
  })

  test("removeReference removes by index; a bad index and a missing node are refused", () => {
    const m = base()
    const before = m.nodes.sync!.references!.length
    const r = act(m, { type: "removeReference", id: "sync", index: 0 })
    expect(r.map.nodes.sync!.references).toHaveLength(before - 1)
    expect(r.map.nodes.sync!.references![0]!.title).toBe("formats.md")
    expect(applyAction(m, { type: "removeReference", id: "sync", index: before }).ok).toBe(false)
    expect(applyAction(m, { type: "removeReference", id: "sync", index: -1 }).ok).toBe(false)
    expect(applyAction(m, { type: "removeReference", id: "ideas", index: 0 }).ok).toBe(false)
    expect(applyAction(m, { type: "removeReference", id: "nothing", index: 0 }).ok).toBe(false)
  })

  test("createNode with followed other than true, empty folder and malformed index are refused without an exception", () => {
    const m = base()
    expect(applyAction(m, { type: "createNode", id: "n", parent: "root", title: "x", followed: false as never }).ok).toBe(false)
    expect(applyAction(m, { type: "createNode", id: "n", parent: "root", title: "x", folder: "" }).ok).toBe(false)
    expect(applyAction(m, { type: "removeReference", id: "sync", index: { toString: null } as never }).ok).toBe(false)
  })

  test("setIcon sets and changes the icon; removeIcon removes it; repeating emits no event", () => {
    const first = act(base(), { type: "setIcon", id: "ideas", icon: "💡" })
    expect(first.events).toEqual([{ type: "nodeChanged", id: "ideas", changes: { icon: "💡" } }])
    expect(first.map.nodes.ideas!.icon).toBe("💡")
    expect(act(first.map, { type: "setIcon", id: "ideas", icon: "💡" }).events).toEqual([])
    const swapped = act(first.map, { type: "setIcon", id: "ideas", icon: "👨‍👩‍👧" })
    expect(swapped.map.nodes.ideas!.icon).toBe("👨‍👩‍👧")
    const removed = act(swapped.map, { type: "removeIcon", id: "ideas" })
    expect(removed.events).toEqual([{ type: "nodeChanged", id: "ideas", changes: { icon: null } }])
    expect("icon" in removed.map.nodes.ideas!).toBe(false)
    expect(act(removed.map, { type: "removeIcon", id: "ideas" }).events).toEqual([])
  })

  test("setLink gives a node a URL or a path without touching its title; removeLink removes it; repeating emits no event", () => {
    const first = act(base(), { type: "setLink", id: "ideas", link: "https://example.org/a b" })
    expect(first.events).toEqual([{ type: "nodeChanged", id: "ideas", changes: { link: "https://example.org/a b" } }])
    expect(first.map.nodes.ideas!.title).toBe(base().nodes.ideas!.title)
    expect(act(first.map, { type: "setLink", id: "ideas", link: "https://example.org/a b" }).events).toEqual([])
    const path = act(first.map, { type: "setLink", id: "ideas", link: "../notes/Plan Q3.md" })
    expect(path.map.nodes.ideas!.link).toBe("../notes/Plan Q3.md")
    const removed = act(path.map, { type: "removeLink", id: "ideas" })
    expect(removed.events).toEqual([{ type: "nodeChanged", id: "ideas", changes: { link: null } }])
    expect("link" in removed.map.nodes.ideas!).toBe(false)
    expect(act(removed.map, { type: "removeLink", id: "ideas" }).events).toEqual([])
  })

  test("setLink refuses empty, multi-line, padded or oversized links and a nonexistent node; validateMap validates link", () => {
    const m = base()
    for (const link of ["", " ", "a\nb", " https://a.b", "x".repeat(2049)]) expect(applyAction(m, { type: "setLink", id: "ideas", link }).ok).toBe(false)
    expect(applyAction(m, { type: "setLink", id: "nothing", link: "https://a.b" }).ok).toBe(false)
    expect(applyAction(m, { type: "setLink", id: "ideas", link: 3 } as never).ok).toBe(false)
    const stored = { ...m, nodes: { ...m.nodes, ideas: { ...m.nodes.ideas!, link: "a\nb" } } }
    expect(validateMap(stored).ok).toBe(false)
    expect(validateMap({ ...m, nodes: { ...m.nodes, ideas: { ...m.nodes.ideas!, link: "docs/a.md" } } }).ok).toBe(true)
  })

  test("setIcon refuses text, several emojis and a nonexistent node; validateMap validates icon", () => {
    const m = base()
    expect(applyAction(m, { type: "setIcon", id: "ideas", icon: "a" }).ok).toBe(false)
    expect(applyAction(m, { type: "setIcon", id: "ideas", icon: "💡💡" }).ok).toBe(false)
    expect(applyAction(m, { type: "setIcon", id: "ideas", icon: "" }).ok).toBe(false)
    expect(applyAction(m, { type: "setIcon", id: "nothing", icon: "💡" }).ok).toBe(false)
    expect(applyAction(m, { type: "removeIcon", id: "nothing" }).ok).toBe(false)
    const node = (icon: unknown) => ({ rootId: "a", nodes: { a: { id: "a", parent: null, order: 0, title: "a", icon } } })
    expect(validateMap(node("🎯")).ok).toBe(true)
    expect(validateMap(node("🇧🇷")).ok).toBe(true)
    expect(validateMap(node("x")).ok).toBe(false)
    expect(validateMap(node(3)).ok).toBe(false)
    expect(validateMap(node("1️⃣")).ok).toBe(true)
    expect(validateMap(node("👨🏽‍💻")).ok).toBe(true)
    expect(validateMap(node("💡\u0301")).ok).toBe(false)
    expect(validateMap(node("1")).ok).toBe(false)
  })

  test("an invalid addReference is refused", () => {
    const m = base()
    expect(applyAction(m, { type: "addReference", id: "nothing", reference: { kind: "file", title: "a", target: "a" } }).ok).toBe(false)
    expect(applyAction(m, { type: "addReference", id: "ideas", reference: { kind: "file", title: "", target: "a" } }).ok).toBe(false)
    expect(applyAction(m, { type: "addReference", id: "ideas", reference: { kind: "pdf" as never, title: "a", target: "a" } }).ok).toBe(false)
  })

  test("an invalid createNode returns an error", () => {
    const m = base()
    expect(applyAction(m, { type: "createNode", id: "root", parent: "root", title: "x" }).ok).toBe(false)
    expect(applyAction(m, { type: "createNode", id: "n", parent: "nothing", title: "x" }).ok).toBe(false)
    expect(applyAction(m, { type: "createNode", id: "n", parent: "root", after: "no-such-node", title: "x" }).ok).toBe(false)
  })

  test("editTitle emits nodeChanged; an equal title emits nothing", () => {
    const m = base()
    const r = act(m, { type: "editTitle", id: "ideas", title: "Other" })
    expect(r.events).toEqual([{ type: "nodeChanged", id: "ideas", changes: { title: "Other" } }])
    expect(r.map.nodes.ideas!.title).toBe("Other")
    expect(act(m, { type: "editTitle", id: "ideas", title: "Ideas for later" }).events).toEqual([])
    expect(applyAction(m, { type: "editTitle", id: "x", title: "a" }).ok).toBe(false)
  })

  test("moveNode changes parent and order; rejects cycle and root", () => {
    const m = base()
    const r = act(m, { type: "moveNode", id: "ideas", parent: "forecast" })
    expect(r.events).toEqual([{ type: "nodeMoved", id: "ideas", parent: "forecast", order: 0 }])
    expect(r.map.nodes.ideas!.parent).toBe("forecast")
    expect(applyAction(m, { type: "moveNode", id: "sync", parent: "sub-review" }).ok).toBe(false)
    expect(applyAction(m, { type: "moveNode", id: "sync", parent: "sync" }).ok).toBe(false)
    expect(applyAction(m, { type: "moveNode", id: "root", parent: "ideas" }).ok).toBe(false)
  })

  test("moveNode within the same parent reorders", () => {
    const r = act(base(), { type: "moveNode", id: "ideas", parent: "root", after: "forecast" })
    expect(childrenOf(r.map, "root").map((c) => c.id)).toEqual(["forecast", "ideas", "sync", "references"])
  })

  test("removeNode removes the subtree with one event; not the root", () => {
    const m = base()
    const withChild = act(m, { type: "createNode", id: "child", parent: "ideas", title: "f" }).map
    const r = act(withChild, { type: "removeNode", id: "ideas" })
    expect(r.events).toEqual([{ type: "nodeRemoved", id: "ideas" }])
    expect(r.map.nodes.child).toBeUndefined()
    expect(Object.keys(r.map.nodes)).toHaveLength(Object.keys(m.nodes).length - 1)
    expect(applyAction(m, { type: "removeNode", id: "root" }).ok).toBe(false)
    expect(applyAction(m, { type: "removeNode", id: "sync" })).toMatchObject({ ok: false, error: expect.stringContaining("linked to 3 session") })
  })

  test("does not mutate the input map", () => {
    const m = base()
    const copy = structuredClone(m)
    act(m, { type: "removeNode", id: "ideas" })
    act(m, { type: "editTitle", id: "ideas", title: "x" })
    expect(m).toEqual(copy)
  })
})

describe("applyAgentEvent", () => {
  const start: AgentEvent = {
    type: "agentStarted",
    agentRef: "s3",
    parentAgentRef: "lead-sync",
    role: "subagent",
    title: "New sub",
    provider: "opencode",
    model: "m",
  }

  test("agentStarted with a parent creates a child node of the parent agent's node", () => {
    const r = agent(base(), start)
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({
      type: "nodeAdded",
      node: {
        id: "agent:s3",
        parent: "sync",
        title: "New sub",
        agent: { ref: "s3", role: "subagent", state: "working", contextUsed: 0 },
      },
    })
  })

  test("agentStarted without a parent creates under the root; the default title is the ref", () => {
    const r = agent(base(), { type: "agentStarted", agentRef: "orch", role: "orchestrator", provider: "p", model: "m" })
    expect(r.map.nodes["agent:orch"]).toMatchObject({ parent: "root", title: "orch" })
  })

  test("invalid agentStarted", () => {
    const m = base()
    expect(applyAgentEvent(m, { ...start, parentAgentRef: "nothing" }).ok).toBe(false)
    expect(applyAgentEvent(m, { ...start, agentRef: "sub-review" }).ok).toBe(false)
  })

  test("state, activity, context, end and failure", () => {
    let m = base()
    m = agent(m, { type: "agentStateChanged", agentRef: "sub-tests", state: "idle" }).map
    expect(m.nodes["sub-tests"]!.agent!.state).toBe("idle")
    m = agent(m, { type: "agentActivity", agentRef: "sub-tests", activity: "reading" }).map
    expect(m.nodes["sub-tests"]!.agent!.activity).toBe("reading")
    m = agent(m, { type: "agentContextChanged", agentRef: "sub-tests", contextUsed: 0.9 }).map
    expect(m.nodes["sub-tests"]!.agent!.contextUsed).toBe(0.9)
    m = agent(m, { type: "agentFinished", agentRef: "sub-tests" }).map
    expect(m.nodes["sub-tests"]!.agent!.state).toBe("done")
    const f = agent(m, { type: "agentFailed", agentRef: "sub-review", reason: "broke" })
    expect(f.map.nodes["sub-review"]!.agent).toMatchObject({ state: "failed", activity: "broke" })
    expect(f.events).toHaveLength(1)
  })

  test("agentTasksChanged replaces the whole list in a single event", () => {
    const first = agent(base(), {
      type: "agentTasksChanged",
      agentRef: "sub-tests",
      tasks: [{ title: "a", status: "done" }, { title: "b", status: "pending" }],
    })
    expect(first.events).toEqual([
      { type: "nodeChanged", id: "sub-tests", changes: { agent: expect.objectContaining({ tasks: [{ title: "a", status: "done" }, { title: "b", status: "pending" }] }) } },
    ])
    const second = agent(first.map, { type: "agentTasksChanged", agentRef: "sub-tests", tasks: [{ title: "c", status: "in_progress" }] })
    expect(second.map.nodes["sub-tests"]!.agent!.tasks).toEqual([{ title: "c", status: "in_progress" }])
    expect(second.map.nodes["sub-tests"]!.agent!.state).toBe("working")
  })

  test("invalid agentTasksChanged and unknown agent", () => {
    const m = base()
    expect(applyAgentEvent(m, { type: "agentTasksChanged", agentRef: "x", tasks: [] }).ok).toBe(false)
    expect(applyAgentEvent(m, { type: "agentTasksChanged", agentRef: "sub-tests", tasks: [{ title: "", status: "done" }] }).ok).toBe(false)
    expect(applyAgentEvent(m, { type: "agentTasksChanged", agentRef: "sub-tests", tasks: [{ title: "a", status: "finished" as never }] }).ok).toBe(false)
  })

  test("unknown agent and context out of range", () => {
    const m = base()
    expect(applyAgentEvent(m, { type: "agentFinished", agentRef: "x" }).ok).toBe(false)
    expect(applyAgentEvent(m, { type: "agentContextChanged", agentRef: "sub-tests", contextUsed: 1.5 }).ok).toBe(false)
  })
})

describe("robustness", () => {
  test("ids inherited from Object are not nodes", () => {
    const m = base()
    expect(applyAction(m, { type: "createNode", id: "n", parent: "toString", title: "x" }).ok).toBe(false)
    expect(applyMapEvent(m, { type: "nodeChanged", id: "toString", changes: { title: "x" } })).toBe(m)
    const r = validateMap({ rootId: "a", nodes: { a: { id: "a", parent: "toString", order: 0, title: "a" } } })
    expect(r.ok).toBe(false)
  })

  test("validateMap refuses malformed tasks", () => {
    const node = (tasks: unknown) => ({ rootId: "a", nodes: { a: { id: "a", parent: null, order: 0, title: "a", agent: { ref: "r", role: "lead", provider: "p", model: "m", state: "idle", contextUsed: 0, tasks } } } })
    expect(validateMap(node([{ title: "x", status: "done" }])).ok).toBe(true)
    expect(validateMap(node("x")).ok).toBe(false)
    expect(validateMap(node(new Array(2))).ok).toBe(false)
    expect(validateMap(node([{ title: "x", status: "nope" }])).ok).toBe(false)
  })

  test("agentStarted with empty fields is refused", () => {
    const m = base()
    expect(applyAgentEvent(m, { type: "agentStarted", agentRef: "", role: "lead", provider: "p", model: "m" }).ok).toBe(false)
    expect(applyAgentEvent(m, { type: "agentStarted", agentRef: "a", parentAgentRef: "", role: "lead", provider: "p", model: "m" }).ok).toBe(false)
  })
})

describe("applyMapEvent", () => {
  test("applying the emitted events to the old map reproduces the new map", () => {
    let m = base()
    let followed = base()
    const steps: (Action | AgentEvent)[] = [
      { type: "createNode", id: "a", parent: "root", after: "forecast", title: "A" },
      { type: "moveNode", id: "ideas", parent: "a" },
      { type: "editTitle", id: "a", title: "AA" },
      { type: "agentStarted", agentRef: "z", parentAgentRef: "lead-sync", role: "subagent", provider: "p", model: "m" },
      { type: "agentFailed", agentRef: "z", reason: "r" },
      { type: "removeNode", id: "a" },
    ]
    for (const s of steps) {
      const r = s.type.startsWith("agent") ? agent(m, s as AgentEvent) : act(m, s as Action)
      m = r.map
      followed = applyMapEvents(followed, r.events)
      expect(followed).toEqual(m)
    }
  })

  test("snapshot replaces the map; an event for a nonexistent node is ignored", () => {
    const m = base()
    const other: MindMap = { rootId: "r", nodes: { r: { id: "r", parent: null, order: 0, title: "R" } } }
    expect(applyMapEvent(m, { type: "snapshot", map: other })).toBe(other)
    expect(applyMapEvent(m, { type: "nodeChanged", id: "x", changes: { title: "a" } })).toBe(m)
    expect(applyMapEvent(m, { type: "nodeMoved", id: "x", parent: "root", order: 1 })).toBe(m)
    expect(applyMapEvent(m, { type: "nodeRemoved", id: "x" })).toBe(m)
  })
})

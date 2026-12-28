import { expect, test } from "bun:test"
import type { Agent, MapNode, MindMap } from "./core"
import { applyFilters, defaultFilters } from "./filters"
import { helpersOf, helpersText, moodOf, robotSvg, stateText, tiredAt } from "./robot"

test("tired when context passes the threshold, only while idle or working", () => {
  expect(tiredAt).toBe(0.8)
  expect(moodOf({ state: "working", contextUsed: 0.79 })).toBe("working")
  expect(moodOf({ state: "working", contextUsed: 0.8 })).toBe("tired")
  expect(moodOf({ state: "idle", contextUsed: 0.95 })).toBe("tired")
  expect(moodOf({ state: "waiting_user", contextUsed: 0.95 })).toBe("waiting_user")
  expect(moodOf({ state: "failed", contextUsed: 0.95 })).toBe("failed")
  expect(moodOf({ state: "done", contextUsed: 0.95 })).toBe("done")
})

test("a different face per state, solid head for those that need attention or finished", () => {
  const moods = ["idle", "working", "waiting_user", "failed", "done", "tired", "delegating"] as const
  const faces = moods.map((mood) => robotSvg(mood))
  expect(new Set(faces).size).toBe(moods.length)
  expect(faces.filter((face) => face.includes("r-solid")).length).toBe(3)
  expect(robotSvg("working")).toContain("r-eyes")
  expect(robotSvg("tired")).toContain("r-drop")
})

test("idle with helpers working for it: only the idle session, over tiredness; waiting, failed, working and done stay", () => {
  expect(moodOf({ state: "idle", contextUsed: 0 }, 2)).toBe("delegating")
  expect(moodOf({ state: "idle", contextUsed: 0.95 }, 1)).toBe("delegating")
  expect(moodOf({ state: "idle", contextUsed: 0 }, 0)).toBe("idle")
  expect(moodOf({ state: "working", contextUsed: 0 }, 3)).toBe("working")
  expect(moodOf({ state: "working", contextUsed: 0.9 }, 3)).toBe("tired")
  expect(moodOf({ state: "waiting_user", contextUsed: 0 }, 3)).toBe("waiting_user")
  expect(moodOf({ state: "failed", contextUsed: 0 }, 3)).toBe("failed")
  expect(moodOf({ state: "done", contextUsed: 0 }, 3)).toBe("done")
})

test("the delegating robot carries the number of helpers working; the state text too", () => {
  expect(robotSvg("delegating", 2)).toContain("r-badge")
  expect(robotSvg("delegating", 2)).toContain(">2</text>")
  expect(robotSvg("delegating", 12)).toContain(">9+</text>")
  expect(robotSvg("delegating")).not.toContain("<text")
  expect(robotSvg("idle", 2)).not.toContain("r-badge")
  const labels = { working: "Working", waiting_user: "Waiting for you", idle: "Idle", done: "Done", failed: "Failed" }
  expect(stateText("idle", 2, labels)).toBe("Idle · 2 subagents working")
  expect(stateText("idle", 1, labels)).toBe("Idle · 1 subagent working")
  expect(stateText("working", 0, labels, 1)).toBe(`${labels.working} · 1 subagent needs you`)
  expect(stateText("idle", 2, labels, 3)).toBe("Idle · 2 subagents working · 3 subagents need you")
  expect(stateText("idle", 0, labels)).toBe("Idle")
  expect(stateText("waiting_user", 2, labels)).toBe("Waiting for you")
  expect(helpersText(3)).toBe("3 subagents working")
})

const agent = (ref: string, state: Agent["state"], harness?: Agent["harness"], extra: Partial<Agent> = {}): Agent => ({
  ref,
  provider: "simulated",
  model: "m",
  state,
  contextUsed: 0,
  ...(harness ? { harness } : {}),
  ...extra,
})

const node = (id: string, parent: string | null, extra: Partial<MapNode> = {}): MapNode => ({ id, parent, order: 0, title: id, ...extra })

const team = (over: Record<string, MapNode> = {}): MindMap => ({
  rootId: "root",
  nodes: {
    root: node("root", null, {}),
    dono: node("dono", "root", { side: "right", agent: agent("dono", "idle") }),
    sub: node("sub", "dono", { order: 1, agent: agent("sub", "done", { parent: "dono", fixed: true }, { role: "subagent", owner: "dono" }) }),
    neta: node("neta", "sub", { agent: agent("neta", "working", { parent: "sub", fixed: true }, { role: "subagent", owner: "sub" }) }),
    criada: node("criada", "root", { order: 2, side: "left", agent: agent("criada", "working", { createdBy: { kind: "session", ref: "dono" }, interaction: { human: false } }) }),
    arrastada: node("arrastada", "dono", { order: 3, agent: agent("arrastada", "working", { createdBy: { kind: "session", ref: "dono" }, interaction: { human: true } }) }),
    pedindo: node("pedindo", "dono", { order: 4, agent: agent("pedindo", "waiting_user", { parent: "dono", fixed: true }, { role: "subagent", owner: "dono" }) }),
    ...over,
  },
})

const helpers = (map: MindMap, id: string, dynamic = true): number => helpersOf(applyFilters(map, { ...defaultFilters, dynamic }, Date.now(), { old: new Map() }).alerts, id)

test("whoever it created works for it, at any depth; the one the user dragged and the one waiting for the user do not count", () => {
  expect(helpers(team(), "dono")).toBe(2)
  expect(helpers(team(), "sub")).toBe(1)
  expect(helpers(team(), "arrastada")).toBe(0)
  expect(moodOf(team().nodes.dono.agent!, helpers(team(), "dono"))).toBe("delegating")
})

test("with the Subagents option off it still counts; when the last one finishes, it returns to the session own mood", () => {
  expect(helpers(team(), "dono", false)).toBe(2)
  const quiet = team({
    neta: node("neta", "sub", { agent: agent("neta", "done", { parent: "sub", fixed: true }, { role: "subagent", owner: "sub" }) }),
    criada: node("criada", "root", { order: 2, side: "left", agent: agent("criada", "idle", { createdBy: { kind: "session", ref: "dono" }, interaction: { human: false } }) }),
  })
  expect(helpers(quiet, "dono")).toBe(0)
  expect(helpers(quiet, "dono", false)).toBe(0)
  expect(moodOf(quiet.nodes.dono.agent!, helpers(quiet, "dono"))).toBe("idle")
})

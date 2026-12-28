import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, initialState, stepAction, stepCommandFailure, stepSchedules, tickSchedules, validateMap } from "./index"
import type { Agent, AgentState, Applied, MindMap, Schedule } from "./index"

const minute = 60_000
const t0 = 1_800_000_000_000

const agent: Agent = { ref: "s1", provider: "p", model: "p/a", state: "idle", contextUsed: 0 }

const base = (state: AgentState = "idle", schedule?: Schedule): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    n1: { id: "n1", parent: "root", order: 0, title: "session", agent: { ...agent, state }, ...(schedule ? { schedule } : {}) },
    n2: { id: "n2", parent: "root", order: 1, title: "idea" },
  },
})

const mapOf = (result: Applied) => {
  if (!result.ok) throw new Error(result.error)
  return result.map
}

const scheduleOf = (map: MindMap) => map.nodes.n1!.schedule

const withState = (map: MindMap, state: AgentState) => mapOf(applyAgentEvent(map, { type: "agentStateChanged", agentRef: "s1", state }))

test("the three kinds of when compute the next run from the given instant", () => {
  const after = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "after", ms: 5 * minute }, task: { text: "summarize" } }, t0))
  expect(scheduleOf(after)).toEqual({ when: { kind: "after", ms: 5 * minute }, task: { text: "summarize" }, next: t0 + 5 * minute })
  const at = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "at", at: t0 + 3_600_000 }, task: { skill: "echo" } }, t0))
  expect(scheduleOf(at)).toEqual({ when: { kind: "at", at: t0 + 3_600_000 }, task: { skill: "echo" }, next: t0 + 3_600_000 })
  const every = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { skill: "echo", text: "hi" } }, t0))
  expect(scheduleOf(every)).toEqual({ when: { kind: "every", ms: minute }, task: { skill: "echo", text: "hi" }, next: t0 + minute })
  const from = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: 10 * minute, from: t0 - 25 * minute }, task: { text: "x" } }, t0))
  expect(scheduleOf(from)!.next).toBe(t0 + 5 * minute)
})

test("once after a delay: it does not fire early, fires on time with the command and the message, and does not fire again", () => {
  const map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { skill: "echo", text: "banana" } }, t0))
  expect(tickSchedules(map, t0 + minute - 1)).toMatchObject({ events: [], commands: [] })
  const fired = stepSchedules(initialState(map), t0 + minute)
  if (!fired.ok) throw new Error(fired.error)
  expect(fired.commands).toEqual([{ type: "runSchedule", provider: "p", agentRef: "s1", at: t0 + minute, skill: "echo", text: "banana" }])
  expect(fired.conversationEvents).toEqual([{ type: "messageAdded", id: "n1", message: { from: "user", text: "/echo banana" } }])
  expect(scheduleOf(fired.state.map)).toEqual({ when: { kind: "after", ms: minute }, task: { skill: "echo", text: "banana" }, runs: [{ at: t0 + minute, outcome: "sent" }] })
  expect(tickSchedules(fired.state.map, t0 + 10 * minute)).toMatchObject({ events: [], commands: [] })
})

test("set time: refuses a time that has already passed and fires once when it arrives", () => {
  expect(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "at", at: t0 }, task: { text: "x" } }, t0)).toEqual({ ok: false, error: "the set time has already passed" })
  const map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "at", at: t0 + 2 * minute }, task: { text: "good morning" } }, t0))
  const fired = tickSchedules(map, t0 + 2 * minute + 300)
  expect(fired).toMatchObject({ commands: [{ type: "runSchedule", text: "good morning", at: t0 + 2 * minute + 300 }] })
  expect(scheduleOf(mapOf(fired))!.next).toBeUndefined()
})

test("cadence: fires at every interval and the minimum is 1 minute", () => {
  expect(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute - 1 }, task: { text: "x" } }, t0)).toEqual({
    ok: false,
    error: "the minimum cadence is 1 minute: when.ms must be an integer of at least 60000",
  })
  let map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "ping" } }, t0))
  const sent: number[] = []
  for (const at of [t0 + minute, t0 + minute + 10, t0 + 2 * minute, t0 + 3 * minute]) {
    const result = tickSchedules(map, at)
    if (!result.ok) throw new Error(result.error)
    sent.push(...result.commands.map((command) => (command.type === "runSchedule" ? command.at : 0)))
    map = result.map
  }
  expect(sent).toEqual([t0 + minute, t0 + 2 * minute, t0 + 3 * minute])
  expect(scheduleOf(map)!.next).toBe(t0 + 4 * minute)
})

test("busy session: the firing waits for it to be free, without stacking, and goes out only once", () => {
  let map = mapOf(applyAction(base("working"), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "ping" } }, t0))
  const first = tickSchedules(map, t0 + minute)
  expect(first).toMatchObject({ commands: [] })
  map = mapOf(first)
  expect(scheduleOf(map)).toMatchObject({ waiting: t0 + minute, next: t0 + 2 * minute })
  map = withState(map, "waiting_user")
  map = mapOf(tickSchedules(map, t0 + 2 * minute))
  map = mapOf(tickSchedules(map, t0 + 3 * minute))
  expect(scheduleOf(map)).toMatchObject({ waiting: t0 + minute, next: t0 + 4 * minute })
  expect(scheduleOf(map)!.runs).toBeUndefined()
  map = withState(map, "idle")
  const freed = tickSchedules(map, t0 + 3 * minute + 500)
  expect(freed).toMatchObject({ commands: [{ type: "runSchedule", at: t0 + 3 * minute + 500 }] })
  map = mapOf(freed)
  expect(scheduleOf(map)).toEqual({ when: { kind: "every", ms: minute }, task: { text: "ping" }, next: t0 + 4 * minute, runs: [{ at: t0 + 3 * minute + 500, outcome: "sent" }] })
  expect(tickSchedules(map, t0 + 3 * minute + 900)).toMatchObject({ events: [], commands: [] })
})

test("restart with an overdue firing: runs once on startup, not once per missed interval", () => {
  const saved = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "ping" } }, t0))
  const reloaded = validateMap(JSON.parse(JSON.stringify(saved)))
  if (!reloaded.ok) throw new Error(reloaded.errors.join("; "))
  const late = t0 + 47 * minute + 20_000
  const result = tickSchedules(reloaded.map, late)
  expect(result).toMatchObject({ commands: [{ type: "runSchedule", at: late }] })
  expect(result.ok && result.commands.length).toBe(1)
  expect(scheduleOf(mapOf(result))!.next).toBe(t0 + 48 * minute)
  const once = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { text: "x" } }, t0))
  expect(tickSchedules(once, t0 + 90 * minute)).toMatchObject({ commands: [{ type: "runSchedule" }] })
})

test("pausing does not fire and keeps the wait; resuming comes back without firing the missed intervals and releases the wait once", () => {
  let map = mapOf(applyAction(base("working"), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "ping" } }, t0))
  map = mapOf(tickSchedules(map, t0 + minute))
  map = mapOf(applyAction(map, { type: "pauseSchedule", id: "n1" }, t0 + minute + 1))
  expect(scheduleOf(map)).toEqual({ when: { kind: "every", ms: minute }, task: { text: "ping" }, next: t0 + 2 * minute, paused: true, waiting: t0 + minute })
  map = withState(map, "idle")
  expect(tickSchedules(map, t0 + 9 * minute)).toMatchObject({ events: [], commands: [] })
  expect(applyAction(map, { type: "pauseSchedule", id: "n1" }, t0)).toMatchObject({ ok: true, events: [] })
  map = mapOf(applyAction(map, { type: "resumeSchedule", id: "n1" }, t0 + 9 * minute + 30_000))
  expect(scheduleOf(map)).toEqual({ when: { kind: "every", ms: minute }, task: { text: "ping" }, next: t0 + 10 * minute, waiting: t0 + minute })
  const fired = tickSchedules(map, t0 + 9 * minute + 40_000)
  expect(fired).toMatchObject({ commands: [{ type: "runSchedule" }] })
  map = mapOf(fired)
  expect(scheduleOf(map)).toEqual({ when: { kind: "every", ms: minute }, task: { text: "ping" }, next: t0 + 10 * minute, runs: [{ at: t0 + 9 * minute + 40_000, outcome: "sent" }] })
  expect(tickSchedules(map, t0 + 9 * minute + 50_000)).toMatchObject({ commands: [] })
  expect(tickSchedules(map, t0 + 10 * minute)).toMatchObject({ commands: [{ type: "runSchedule" }] })
})

test.each([
  ["after a delay", { kind: "after", ms: minute }],
  ["hora set", { kind: "at", at: t0 + minute }],
] as const)("once (%s) overdue with the session busy: pausing and resuming does not lose the run, which goes out only once when the session becomes free", (_name, when) => {
  let map = mapOf(applyAction(base("working"), { type: "setSchedule", id: "n1", when, task: { text: "x" } }, t0))
  map = mapOf(tickSchedules(map, t0 + minute))
  expect(scheduleOf(map)).toEqual({ when, task: { text: "x" }, waiting: t0 + minute })
  map = mapOf(applyAction(map, { type: "pauseSchedule", id: "n1" }, t0 + minute + 5))
  expect(scheduleOf(map)).toEqual({ when, task: { text: "x" }, paused: true, waiting: t0 + minute })
  map = withState(map, "idle")
  expect(tickSchedules(map, t0 + 5 * minute)).toMatchObject({ events: [], commands: [] })
  map = withState(mapOf(applyAction(map, { type: "resumeSchedule", id: "n1" }, t0 + 6 * minute)), "working")
  expect(scheduleOf(map)).toEqual({ when, task: { text: "x" }, waiting: t0 + minute })
  map = mapOf(tickSchedules(map, t0 + 7 * minute))
  expect(scheduleOf(map)).toEqual({ when, task: { text: "x" }, waiting: t0 + minute })
  map = withState(map, "idle")
  const fired = tickSchedules(map, t0 + 8 * minute)
  expect(fired).toMatchObject({ commands: [{ type: "runSchedule", at: t0 + 8 * minute }] })
  map = mapOf(fired)
  expect(scheduleOf(map)).toEqual({ when, task: { text: "x" }, runs: [{ at: t0 + 8 * minute, outcome: "sent" }] })
  expect(tickSchedules(map, t0 + 9 * minute)).toMatchObject({ events: [], commands: [] })
})

test("pausing at the instant of expiry, before the clock notices: the run becomes pending instead of being lost", () => {
  const once = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { text: "x" } }, t0))
  let map = mapOf(applyAction(once, { type: "pauseSchedule", id: "n1" }, t0 + minute))
  expect(scheduleOf(map)).toEqual({ when: { kind: "after", ms: minute }, task: { text: "x" }, paused: true, waiting: t0 + minute })
  expect(tickSchedules(map, t0 + 2 * minute)).toMatchObject({ events: [], commands: [] })
  map = mapOf(applyAction(map, { type: "resumeSchedule", id: "n1" }, t0 + 3 * minute))
  expect(tickSchedules(map, t0 + 3 * minute)).toMatchObject({ commands: [{ type: "runSchedule" }] })
  const early = mapOf(applyAction(once, { type: "pauseSchedule", id: "n1" }, t0 + minute - 1))
  expect(scheduleOf(early)).toEqual({ when: { kind: "after", ms: minute }, task: { text: "x" }, next: t0 + minute, paused: true })

  const every = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "x" } }, t0))
  const paused = mapOf(applyAction(every, { type: "pauseSchedule", id: "n1" }, t0 + minute + 10))
  expect(scheduleOf(paused)).toEqual({ when: { kind: "every", ms: minute }, task: { text: "x" }, next: t0 + 2 * minute, paused: true, waiting: t0 + minute })
  const resumed = mapOf(applyAction(paused, { type: "resumeSchedule", id: "n1" }, t0 + minute + 20))
  expect(tickSchedules(resumed, t0 + minute + 30)).toMatchObject({ commands: [{ type: "runSchedule" }] })
})

test("editing with a pending firing discards the pending one: what runs has changed", () => {
  let map = mapOf(applyAction(base("working"), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { text: "old" } }, t0))
  map = mapOf(tickSchedules(map, t0 + minute))
  map = mapOf(applyAction(map, { type: "pauseSchedule", id: "n1" }, t0 + minute + 1))
  map = mapOf(applyAction(map, { type: "setSchedule", id: "n1", when: { kind: "after", ms: 5 * minute }, task: { text: "new" } }, t0 + 2 * minute))
  expect(scheduleOf(map)).toEqual({ when: { kind: "after", ms: 5 * minute }, task: { text: "new" }, next: t0 + 7 * minute, paused: true })
  map = withState(mapOf(applyAction(map, { type: "resumeSchedule", id: "n1" }, t0 + 3 * minute)), "idle")
  expect(tickSchedules(map, t0 + 4 * minute)).toMatchObject({ events: [], commands: [] })
  expect(tickSchedules(map, t0 + 7 * minute)).toMatchObject({ commands: [{ type: "runSchedule", text: "new" }] })
})

test("editing changes when and what runs and keeps the pause and history; deleting removes the schedule", () => {
  let map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { text: "a" } }, t0))
  map = mapOf(tickSchedules(map, t0 + minute))
  expect(applyAction(map, { type: "pauseSchedule", id: "n1" }, t0)).toEqual({ ok: false, error: "the schedule has already run its one time; to run again, edit it" })
  map = mapOf(applyAction(map, { type: "setSchedule", id: "n1", when: { kind: "every", ms: 2 * minute }, task: { skill: "echo" } }, t0 + 5 * minute))
  expect(scheduleOf(map)).toEqual({ when: { kind: "every", ms: 2 * minute }, task: { skill: "echo" }, next: t0 + 7 * minute, runs: [{ at: t0 + minute, outcome: "sent" }] })
  const removed = applyAction(map, { type: "removeSchedule", id: "n1" }, t0)
  expect(removed).toMatchObject({ events: [{ type: "nodeChanged", id: "n1", changes: { schedule: null } }] })
  expect(scheduleOf(mapOf(removed))).toBeUndefined()
  expect(applyAction(mapOf(removed), { type: "removeSchedule", id: "n1" }, t0)).toEqual({ ok: false, error: 'node "session" has no schedule' })
})

test("clear refusals: no clock, node without a session, nothing to run, when malformed", () => {
  const set = { type: "setSchedule" as const, id: "n1", when: { kind: "after" as const, ms: minute }, task: { text: "x" } }
  expect(applyAction(base(), set)).toEqual({ ok: false, error: "scheduling needs the server clock, which only runs in control mode (--control)" })
  expect(applyAction(base(), { ...set, id: "n2" }, t0)).toEqual({ ok: false, error: 'node "idea" has no session; in this version only a node with a session can be scheduled' })
  expect(applyAction(base(), { ...set, task: {} }, t0)).toEqual({ ok: false, error: "say what to run: a skill, a text or both" })
  expect(applyAction(base(), { ...set, task: { text: "  " } }, t0)).toMatchObject({ ok: false })
  expect(applyAction(base(), { ...set, when: { kind: "monthly" } as never }, t0)).toEqual({ ok: false, error: 'when.kind must be "after", "at", "every" or "daily"' })
})

test("a session that has finished refuses the firing and it is recorded; a harness failure becomes a refusal with the reason", () => {
  const ended = mapOf(applyAction(base("done"), { type: "setSchedule", id: "n1", when: { kind: "after", ms: minute }, task: { text: "x" } }, t0))
  const refused = tickSchedules(ended, t0 + minute)
  expect(refused).toMatchObject({ commands: [] })
  expect(scheduleOf(mapOf(refused))!.runs).toEqual([{ at: t0 + minute, outcome: "refused", reason: "the node's session has finished" }])

  const map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { skill: "vanished" } }, t0))
  const fired = stepSchedules(initialState(map), t0 + minute)
  if (!fired.ok) throw new Error(fired.error)
  const failed = stepCommandFailure(fired.state, fired.commands[0]!, "the skill is gone does not exist")
  if (!failed.ok) throw new Error(failed.error)
  expect(scheduleOf(failed.state.map)!.runs).toEqual([{ at: t0 + minute, outcome: "refused", reason: "the skill is gone does not exist" }])
  expect(failed.conversationEvents).toEqual([{ type: "messageAdded", id: "n1", message: { from: "system", text: "failure in runSchedule: the skill is gone does not exist" } }])
})

test("the history keeps only the last 10 runs", () => {
  let map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "x" } }, t0))
  for (let index = 1; index <= 12; index += 1) map = mapOf(tickSchedules(map, t0 + index * minute))
  expect(scheduleOf(map)!.runs!.map((run) => run.at)).toEqual(Array.from({ length: 10 }, (_, index) => t0 + (index + 3) * minute))
})

test("the schedule follows the session in moveAgent and leaves with it in untrack", () => {
  const map = mapOf(applyAction(base(), { type: "setSchedule", id: "n1", when: { kind: "every", ms: minute }, task: { text: "x" } }, t0))
  const moved = mapOf(applyAction(map, { type: "moveAgent", id: "n1", to: "n2" }))
  expect(moved.nodes.n1!.schedule).toBeUndefined()
  expect(moved.nodes.n2!.schedule).toEqual(scheduleOf(map))
  expect(validateMap(moved).ok).toBe(true)
  const gone = stepAction(initialState(map), { type: "untrack", id: "n1" })
  expect(gone.ok && Object.values(gone.state.map.nodes).some((node) => node.schedule)).toBe(false)
})

test("validateMap refuses a schedule on a node without a session and a malformed schedule", () => {
  const map = base()
  const bad = { ...map, nodes: { ...map.nodes, n2: { ...map.nodes.n2!, schedule: { when: { kind: "every", ms: 10 }, task: {} } } } }
  expect(validateMap(bad)).toEqual({
    ok: false,
    errors: ['node "n2": schedule only applies to a node with a session', 'node "n2": the minimum cadence is 1 minute: when.ms must be an integer of at least 60000', 'node "n2": say what to run: a skill, a text or both'],
  })
})

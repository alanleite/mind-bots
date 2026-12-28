import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { validateState } from "../../core/index"
import type { CoreState } from "../../core/index"
import { createBorder } from "../../provider/src/border"
import { createSimulatedProvider } from "../../provider/src/simulated"
import { startClock } from "./clock"
import type { ServerMessage } from "./protocol"
import { startServer, type RunningServer } from "./server"
import { createSqliteStore } from "./sqlite-store"

const instant = () => Promise.resolve()
const minute = 60_000
const t0 = 1_800_000_000_000
const node = "agent:existing-idle"

let dir = ""
let running: RunningServer[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-schedule-"))
})
afterEach(async () => {
  await Promise.all(running.map((server) => server.stop()))
  running = []
  await rm(dir, { recursive: true, force: true })
})

const empty = (): CoreState => ({
  map: { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } },
  conversations: {},
})

type Border = ReturnType<typeof createBorder>

const when = (border: Border, predicate: (state: CoreState) => boolean) =>
  new Promise<void>((resolve) => {
    if (predicate(border.state())) return resolve()
    const check = () => {
      if (!predicate(border.state())) return
      stopMap()
      stopConversation()
      resolve()
    }
    const stopMap = border.subscribe(check)
    const stopConversation = border.subscribeConversation(check)
  })

const connect = async (port: number) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const messages: ServerMessage[] = []
  const waiters: (() => void)[] = []
  socket.onmessage = (raw) => {
    messages.push(JSON.parse(String(raw.data)))
    waiters.splice(0).forEach((wake) => wake())
  }
  const until = (predicate: (messages: ServerMessage[]) => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => (predicate(messages) ? resolve() : waiters.push(check))
      check()
    })
  await new Promise<void>((resolve) => (socket.onopen = () => resolve()))
  await until((received) => received.length > 0)
  const ask = async (id: string, value: Record<string, unknown>) => {
    socket.send(JSON.stringify({ ...value, id }))
    await until((received) => received.some((message) => "id" in message && message.id === id))
    return messages.find((message) => "id" in message && message.id === id)!
  }
  return { messages, ask, until, close: () => socket.close() }
}

const boot = async (initial: CoreState, clock: () => number) => {
  const sim = createSimulatedProvider(instant)
  const border = createBorder(initial.map, { simulated: sim }, initial.conversations, undefined, clock)
  const store = createSqliteStore(join(dir, "map.db"))
  const server = await startServer({ border, store, port: 0, provider: "simulated" })
  running.push(server)
  await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  return { border, server, store }
}

const runsOf = (border: Border) => border.state().map.nodes[node]?.schedule?.runs ?? []
const repliesOf = (border: Border) => border.conversation(node).filter((message) => message.from === "agent" && message.text.startsWith("Noted: /summarize")).length
const idle = (border: Border) => border.state().map.nodes[node]?.agent?.state === "idle"

test("end to end through the server: a schedule every minute fires twice, survives a restart and runs only once for what it missed", async () => {
  let now = t0
  const first = await boot(empty(), () => now)
  const client = await connect(first.server.port)
  expect(await client.ask("A-1", { type: "action", action: { type: "importSession", provider: "simulated", ref: "existing-idle" } })).toMatchObject({ type: "applied" })
  await when(first.border, () => idle(first.border))

  const listed = await client.ask("S-1", { type: "skills", node })
  expect(listed).toMatchObject({ type: "skills", node, provider: "simulated", skills: [{ ref: "summarize", kind: "skill" }, { ref: "review", kind: "command" }] })
  expect(await client.ask("A-2", { type: "action", action: { type: "setSchedule", id: node, when: { kind: "every", ms: minute }, task: { skill: "vanished" } } })).toMatchObject({
    type: "refused",
    code: "skill-unknown",
  })
  expect(await client.ask("A-3", { type: "action", action: { type: "setSchedule", id: node, when: { kind: "every", ms: minute }, task: { skill: "summarize", text: "the day" } } })).toMatchObject({
    type: "applied",
    events: [{ type: "nodeChanged", id: node, changes: { schedule: { when: { kind: "every", ms: minute }, task: { skill: "summarize", text: "the day" }, next: t0 + minute } } }],
  })

  now = t0 + minute
  await first.border.tick()
  await when(first.border, () => idle(first.border) && repliesOf(first.border) === 1)
  now = t0 + 2 * minute
  await first.border.tick()
  await when(first.border, () => idle(first.border) && repliesOf(first.border) === 2)
  expect(runsOf(first.border)).toEqual([
    { at: t0 + minute, outcome: "sent" },
    { at: t0 + 2 * minute, outcome: "sent" },
  ])
  expect(first.border.conversation(node).filter((message) => message.from === "user").map((message) => message.text).slice(-2)).toEqual(["/summarize the day", "/summarize the day"])
  await client.until((messages) => messages.some((message) => message.type === "mapEvents" && message.events.some((event) => event.type === "nodeChanged" && event.changes.schedule?.runs?.length === 2)))
  client.close()
  await first.server.stop()
  running = []

  now = t0 + 5 * minute + 10_000
  const loaded = validateState(await createSqliteStore(join(dir, "map.db")).load())
  if (!loaded.ok) throw new Error(loaded.errors.join("; "))
  expect(loaded.state.map.nodes[node]!.schedule).toMatchObject({ next: t0 + 3 * minute, runs: [{ outcome: "sent" }, { outcome: "sent" }] })
  const second = await boot(loaded.state, () => now)
  const ticks: (() => void)[] = []
  const stop = startClock(second.border.tick, (run) => {
    ticks.push(run)
    return () => undefined
  })
  await when(second.border, () => runsOf(second.border).length === 3 && idle(second.border) && repliesOf(second.border) === 3)
  ticks.forEach((run) => run())
  await second.border.settled()
  stop()
  expect(runsOf(second.border)).toEqual([
    { at: t0 + minute, outcome: "sent" },
    { at: t0 + 2 * minute, outcome: "sent" },
    { at: t0 + 5 * minute + 10_000, outcome: "sent" },
  ])
  expect(second.border.state().map.nodes[node]!.schedule!.next).toBe(t0 + 6 * minute)
})

test("outside control mode the schedule is refused; a provider without skills refuses only the skill one", async () => {
  const sim = createSimulatedProvider(instant)
  const border = createBorder(empty().map, { simulated: sim })
  await sim.observe({ act: border.act, map: () => border.state().map }, { control: true })
  await border.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  expect(await border.act({ type: "setSchedule", id: node, when: { kind: "every", ms: minute }, task: { text: "x" } })).toEqual({
    ok: false,
    error: "scheduling needs the server clock, which only runs in control mode (--control)",
  })

  const { skills: _skills, runSkill: _runSkill, ...bare } = createSimulatedProvider(instant)
  const plain = createBorder(empty().map, { simulated: bare }, {}, undefined, () => t0)
  await bare.observe({ act: plain.act, map: () => plain.state().map }, { control: true })
  await plain.act({ type: "importSession", provider: "simulated", ref: "existing-idle" })
  expect(await plain.act({ type: "setSchedule", id: node, when: { kind: "every", ms: minute }, task: { skill: "summarize" } })).toEqual({
    ok: false,
    code: "skills-unsupported",
    error: "provider simulated does not support skills; schedule only a text",
  })
  expect(await plain.act({ type: "setSchedule", id: node, when: { kind: "every", ms: minute }, task: { text: "x" } })).toMatchObject({ ok: true })
})

test("through the server: it comes due with the session busy, pausing and resuming do not lose the run, and it goes out only once when the session becomes free", async () => {
  let now = t0
  const busy = "agent:existing-permission"
  const { border, server } = await boot(empty(), () => now)
  const client = await connect(server.port)
  expect(await client.ask("A-1", { type: "action", action: { type: "importSession", provider: "simulated", ref: "existing-permission" } })).toMatchObject({ type: "applied" })
  await when(border, () => border.state().map.nodes[busy]?.agent?.state === "waiting_user")
  expect(await client.ask("A-2", { type: "action", action: { type: "setSchedule", id: busy, when: { kind: "after", ms: minute }, task: { skill: "summarize", text: "the day" } } })).toMatchObject({ type: "applied" })
  const schedule = () => border.state().map.nodes[busy]?.schedule
  const sent = () => border.conversation(busy).filter((message) => message.from === "user" && message.text === "/summarize the day").length

  now = t0 + minute
  await border.tick()
  expect(schedule()).toEqual({ when: { kind: "after", ms: minute }, task: { skill: "summarize", text: "the day" }, waiting: t0 + minute })
  expect(await client.ask("A-3", { type: "action", action: { type: "pauseSchedule", id: busy } })).toMatchObject({ type: "applied" })
  expect(schedule()).toMatchObject({ paused: true, waiting: t0 + minute })
  now = t0 + 2 * minute
  await border.tick()
  expect(sent()).toBe(0)
  expect(await client.ask("A-4", { type: "action", action: { type: "resumeSchedule", id: busy } })).toMatchObject({ type: "applied" })
  expect(schedule()).toEqual({ when: { kind: "after", ms: minute }, task: { skill: "summarize", text: "the day" }, waiting: t0 + minute })
  now = t0 + 3 * minute
  await border.tick()
  expect(sent()).toBe(0)

  const pending = border.state().map.nodes[busy]!.agent!.pending![0]!
  expect(await client.ask("A-5", { type: "action", action: { type: "answerRequest", id: busy, requestId: pending.id, answer: "allow" } })).toMatchObject({ type: "applied" })
  await when(border, () => border.state().map.nodes[busy]?.agent?.state === "idle")
  now = t0 + 4 * minute
  await border.tick()
  await when(border, () => sent() === 1 && border.state().map.nodes[busy]?.agent?.state === "idle")
  now = t0 + 5 * minute
  await border.tick()
  await border.settled()
  expect(sent()).toBe(1)
  expect(schedule()).toEqual({ when: { kind: "after", ms: minute }, task: { skill: "summarize", text: "the day" }, runs: [{ at: t0 + 4 * minute, outcome: "sent" }] })
  client.close()
})

test("through the server: the time zone goes in the state, the daily one fires once, survives a restart and runs only once after three days stopped", async () => {
  const day = 24 * 60 * minute
  const sp = "Etc/GMT+3"
  const start = Date.UTC(2026, 11, 27, 11, 0)
  let now = start
  const first = await boot(empty(), () => now)
  const client = await connect(first.server.port)
  expect(client.messages[0]).toMatchObject({ type: "state", zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  expect(await client.ask("A-1", { type: "action", action: { type: "importSession", provider: "simulated", ref: "existing-idle" } })).toMatchObject({ type: "applied" })
  await when(first.border, () => idle(first.border))
  expect(await client.ask("A-2", { type: "action", action: { type: "setSchedule", id: node, when: { kind: "daily", time: "09:00", zone: "Mars/Olympus" }, task: { text: "good morning" } } })).toMatchObject({ type: "refused" })
  expect(await client.ask("A-3", { type: "action", action: { type: "setSchedule", id: node, when: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5], zone: sp }, task: { text: "good morning" } } })).toMatchObject({ type: "applied" })
  expect(first.border.state().map.nodes[node]!.schedule!.next).toBe(Date.UTC(2026, 11, 28, 12, 0))
  now = Date.UTC(2026, 11, 28, 12, 0)
  await first.border.tick()
  await when(first.border, () => runsOf(first.border).length === 1 && idle(first.border))
  expect(first.border.state().map.nodes[node]!.schedule!.next).toBe(Date.UTC(2026, 11, 29, 12, 0))
  client.close()
  await first.server.stop()
  running = []

  now = Date.UTC(2026, 11, 28, 12, 0) + 3 * day + minute
  const loaded = validateState(await createSqliteStore(join(dir, "map.db")).load())
  if (!loaded.ok) throw new Error(loaded.errors.join("; "))
  expect(loaded.state.map.nodes[node]!.schedule!.when).toEqual({ kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5], zone: sp })
  const second = await boot(loaded.state, () => now)
  await second.border.tick()
  await when(second.border, () => runsOf(second.border).length === 2 && idle(second.border))
  await second.border.tick()
  await second.border.settled()
  expect(runsOf(second.border)).toHaveLength(2)
  expect(second.border.state().map.nodes[node]!.schedule!.next).toBe(Date.UTC(2027, 0, 1, 12, 0))
})

import { expect, test } from "bun:test"
import type { MapEvent, MindMap } from "./core"
import type { Status } from "./core-adapter"
import { createRemoteCore, handshakeMs, retryDelay, sameMap, type SocketLike } from "./remote-core"
import type { McpInfo } from "./harness-lists"

const map: MindMap = {
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Raiz" },
    a: { id: "a", parent: "root", order: 0, title: "A" },
  },
}

const checks: unknown[] = []

const fakeSocket = (sent: unknown[]): SocketLike => ({
  send: (data) => {
    const message = JSON.parse(data)
    if (message.type === "check") checks.push(message)
    else sent.push(message)
  },
  close: () => {},
  onopen: null,
  onclose: null,
  onerror: null,
  onmessage: null,
})

const setup = () => {
  const sent: Array<{ id: string; action: { type: string; [key: string]: unknown } }> = []
  const sockets: SocketLike[] = []
  const waits: Array<{ run: () => void; ms: number }> = []
  const connect = () => {
    const created = fakeSocket(sent)
    sockets.push(created)
    return created
  }
  const socket = connect()
  let first = true
  const core = createRemoteCore(
    () => {
      if (first) {
        first = false
        return socket
      }
      return connect()
    },
    "T",
    (run, ms) => {
      if (ms !== handshakeMs) waits.push({ run, ms })
    },
  )
  const seen: MapEvent[] = []
  const statuses: Status[] = []
  const errors: string[] = []
  core.subscribe((events) => seen.push(...events))
  core.onStatus((status) => statuses.push(status))
  core.onRefused((error) => errors.push(error))
  const receive = (message: unknown, target: SocketLike = sockets[sockets.length - 1]) => target.onmessage!({ data: JSON.stringify(message) })
  return { socket, sockets, waits, core, sent, seen, statuses, errors, receive }
}

test("state becomes a snapshot and the server events arrive as they are", () => {
  const { socket, seen, receive, statuses } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "B" } }] })
  receive({ type: "conversationEvents", events: [] })
  expect(statuses).toEqual(["connecting", "open"])
  expect(seen.map((event) => event.type)).toEqual(["snapshot", "nodeChanged"])
})

test("sending an action sends the message and changes nothing by itself", () => {
  const { socket, core, sent, seen, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  expect(core.dispatch({ type: "editTitle", id: "a", title: "Novo" })).toBe(true)
  expect(sent).toEqual([{ type: "action", id: "T-1", action: { type: "editTitle", id: "a", title: "Novo" } }] as never)
  expect(seen.length).toBe(1)
})

test("a refused action reports the reason and leaves the undo history", () => {
  const { socket, core, sent, errors, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "editTitle", id: "a", title: "Novo" })
  receive({ type: "refused", id: sent[0].id, error: "node tied to a session" })
  expect(errors).toEqual(["Refused by the server: node tied to a session"])
  expect(core.undo()).toBe(false)
})

test("undo sends the opposite action and redo resends the original; only applies to what this tab did", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  expect(core.undo()).toBe(false)
  core.dispatch({ type: "editTitle", id: "a", title: "Novo" })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "Novo" } }] })
  core.undo()
  expect(sent[1].action).toEqual({ type: "editTitle", id: "a", title: "A" })
  core.redo()
  expect(sent[2].action).toEqual({ type: "editTitle", id: "a", title: "Novo" })
  receive({ type: "mapEvents", events: [{ type: "nodeAdded", node: { id: "b", parent: "root", order: 1, title: "de agente" } }] })
  expect(core.undo()).toBe(true)
  expect(core.undo()).toBe(false)
  expect(sent.every((message) => message.action.id !== "b")).toBe(true)
})

test("without a connection the edit is refused with a reason and the dropped connection is reported", () => {
  const { socket, core, sent, errors, statuses, receive } = setup()
  expect(core.dispatch({ type: "editTitle", id: "a", title: "x" })).toBe(false)
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  socket.onclose!()
  expect(statuses).toEqual(["connecting", "open", "reconnecting"])
  expect(core.dispatch({ type: "editTitle", id: "a", title: "x" })).toBe(false)
  expect(errors.length).toBe(2)
  expect(sent.length).toBe(0)
})

test("create followed by a merged title becomes a single step", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "createNode", id: "n", parent: "root", title: "" })
  receive({ type: "mapEvents", events: [{ type: "nodeAdded", node: { id: "n", parent: "root", order: 1, title: "" } }] })
  core.dispatch({ type: "editTitle", id: "n", title: "Oi" }, true)
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "n", changes: { title: "Oi" } }] })
  core.undo()
  expect(sent[sent.length - 1].action).toEqual({ type: "removeNode", id: "n" })
  expect(core.undo()).toBe(false)
})

const sided: MindMap = { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, side: "right" } } }

test("redoing a creation uses the side the server confirmed for the action; an event from another tab does not count as confirmation", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map: sided, conversations: {} })
  core.dispatch({ type: "createNode", id: "n", parent: "root", title: "N" })
  expect(sent[0].action.side).toBeUndefined()
  const added = { type: "nodeAdded", node: { id: "n", parent: "root", order: 1, title: "N", side: "right" } }
  receive({ type: "mapEvents", events: [added] })
  receive({ type: "mapEvents", events: [{ type: "nodeMoved", id: "n", parent: "root", order: 1, side: "left" }] })
  receive({ type: "applied", id: sent[0].id, events: [added] })
  core.undo()
  receive({ type: "mapEvents", events: [{ type: "nodeRemoved", id: "n" }] })
  core.redo()
  expect(sent[sent.length - 1].action).toEqual({ type: "createNode", id: "n", parent: "root", title: "N", side: "right" })
})

test("undoing and redoing a side change: the undo confirmation does not rewrite the redo", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map: sided, conversations: {} })
  core.dispatch({ type: "moveNode", id: "a", parent: "root", side: "left" })
  const there = { type: "nodeMoved", id: "a", parent: "root", order: 0, side: "left" }
  receive({ type: "mapEvents", events: [there] })
  receive({ type: "applied", id: sent[0].id, events: [there] })
  core.undo()
  const back = sent[sent.length - 1]
  expect(back.action).toEqual({ type: "moveNode", id: "a", parent: "root", side: "right" })
  const event = { type: "nodeMoved", id: "a", parent: "root", order: 0, side: "right" }
  receive({ type: "mapEvents", events: [event] })
  receive({ type: "applied", id: back.id, events: [event] })
  core.redo()
  expect(sent[sent.length - 1].action).toEqual({ type: "moveNode", id: "a", parent: "root", side: "left" })
})

test("title merged before the creation is confirmed: redo still uses the confirmed side", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map: sided, conversations: {} })
  core.dispatch({ type: "createNode", id: "n", parent: "root", title: "" })
  const added = { type: "nodeAdded", node: { id: "n", parent: "root", order: 1, title: "", side: "right" } }
  receive({ type: "mapEvents", events: [added] })
  core.dispatch({ type: "editTitle", id: "n", title: "N" }, true)
  receive({ type: "applied", id: sent[0].id, events: [added] })
  core.undo()
  receive({ type: "mapEvents", events: [{ type: "nodeRemoved", id: "n" }] })
  core.redo()
  expect(sent.slice(-2).map((m) => m.action)).toEqual([
    { type: "createNode", id: "n", parent: "root", title: "", side: "right" },
    { type: "editTitle", id: "n", title: "N" },
  ])
})

test("the initial conversation comes in the state and follows the conversation events", () => {
  const { socket, core, receive } = setup()
  let calls = 0
  core.onConversation(() => (calls += 1))
  socket.onopen!()
  receive({ type: "state", map, conversations: { a: [{ from: "user", text: "hi" }] } })
  receive({ type: "conversationEvents", events: [{ type: "messageAdded", id: "a", message: { from: "agent", text: "hello" } }] })
  expect(core.live).toBe(true)
  expect(core.conversations()).toEqual({ a: [{ from: "user", text: "hi" }, { from: "agent", text: "hello" }] })
  receive({ type: "conversationEvents", events: [{ type: "conversationCleared", id: "a" }] })
  expect(core.conversations().a).toBeUndefined()
  expect(calls).toBe(3)
})

test("session actions do not clear redo; an edit outside the history clears it", () => {
  const { socket, core, sent, receive } = setup()
  socket.onopen!()
  const withAgent: MindMap = { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, agent: { ref: "s1", role: "lead", provider: "simulated", model: "m", state: "working", contextUsed: 0 } } } }
  receive({ type: "state", map: withAgent, conversations: {} })
  core.dispatch({ type: "editTitle", id: "a", title: "B" })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "B" } }] })
  core.undo()
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "A" } }] })
  core.dispatch({ type: "sendMessage", id: "a", text: "hi" })
  expect(core.redo()).toBe(true)
  expect(sent[sent.length - 1].action).toEqual({ type: "editTitle", id: "a", title: "B" })
  core.undo()
  core.dispatch({ type: "removeNode", id: "a" })
  expect(core.redo()).toBe(false)
})

test("the confirmation of an action reaches the sender along with the action itself", () => {
  const { socket, core, sent, receive } = setup()
  const confirmed: unknown[] = []
  core.onApplied((action, ok) => confirmed.push([action, ok]))
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "sendMessage", id: "a", text: "hi" })
  receive({ type: "applied", id: "outro", events: [] })
  receive({ type: "applied", id: sent[0].id, events: [] })
  expect(confirmed).toEqual([[{ type: "sendMessage", id: "a", text: "hi" }, true]])
})

test("the confirmation says the command failed when that action's failure arrived before it, even with the conversation replaced in between", () => {
  const { socket, core, sent, receive } = setup()
  const confirmed: boolean[] = []
  core.onApplied((_, ok) => confirmed.push(ok))
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "sendMessage", id: "a", text: "hi" })
  core.dispatch({ type: "sendMessage", id: "a", text: "tchau" })
  core.dispatch({ type: "interruptAgent", id: "a" })
  receive({
    type: "conversationEvents",
    events: [
      { type: "messageAdded", id: "a", message: { from: "system", text: "falha em sendMessage: caiu" } },
      { type: "conversationLoaded", id: "a", messages: [], more: false },
    ],
  })
  receive({ type: "applied", id: sent[0].id, events: [] })
  receive({ type: "applied", id: sent[1].id, events: [] })
  receive({ type: "applied", id: sent[2].id, events: [] })
  expect(confirmed).toEqual([false, false, true])
  core.dispatch({ type: "sendMessage", id: "a", text: "de novo" })
  receive({ type: "applied", id: sent[3].id, events: [] })
  expect(confirmed).toEqual([false, false, true, true])
})

test("loadConversation, interruptAgent and moveAgent do not clear redo", () => {
  const { socket, core, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "editTitle", id: "a", title: "B" })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "B" } }] })
  core.undo()
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "A" } }] })
  core.dispatch({ type: "loadConversation", id: "a" })
  core.dispatch({ type: "interruptAgent", id: "a" })
  core.dispatch({ type: "moveAgent", id: "a", to: "root" })
  expect(core.redo()).toBe(true)
})

test("the 'more' of the loaded conversation applies to whoever received the event, follows the moved conversation and disappears on reconnect", () => {
  const { socket, sockets, waits, core, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  expect(core.more("a")).toBeUndefined()
  receive({ type: "conversationEvents", events: [{ type: "conversationLoaded", id: "a", messages: [{ from: "user", text: "hi" }], more: true }] })
  expect(core.more("a")).toBe(true)
  receive({ type: "conversationEvents", events: [{ type: "conversationMoved", id: "a", to: "b" }] })
  expect([core.more("a"), core.more("b")]).toEqual([undefined, true])
  receive({ type: "conversationEvents", events: [{ type: "conversationLoaded", id: "b", messages: [], more: false }] })
  expect(core.more("b")).toBe(false)
  receive({ type: "conversationEvents", events: [{ type: "conversationLoaded", id: "b", messages: [], more: true }, { type: "conversationCleared", id: "b" }] })
  expect(core.more("b")).toBeUndefined()
  receive({ type: "conversationEvents", events: [{ type: "conversationLoaded", id: "a", messages: [], more: true }] })
  socket.onclose!()
  waits[0].run()
  sockets[1].onopen!()
  receive({ type: "state", map, conversations: {} })
  expect(core.more("a")).toBeUndefined()
})

test("the wait between attempts grows and has a cap, with no limit on attempts", () => {
  expect([0, 1, 2, 3, 4, 5, 6, 40].map(retryDelay)).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000, 15000])
})

test("when the connection is lost it retries by itself, with a counted attempt, and returns to the server state", () => {
  const { socket, sockets, waits, core, seen, receive } = setup()
  const status: Array<[string, number]> = []
  core.onStatus((next, attempt) => status.push([next, attempt]))
  socket.onopen!()
  receive({ type: "state", map, conversations: { a: [{ from: "user", text: "hi" }] } })
  socket.onclose!()
  expect(waits.map((item) => item.ms)).toEqual([500])
  waits[0].run()
  expect(sockets.length).toBe(2)
  sockets[1].onclose!()
  expect(waits.map((item) => item.ms)).toEqual([500, 1000])
  waits[1].run()
  sockets[2].onopen!()
  receive({ type: "state", map: { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, title: "Mudou fora" } } }, conversations: { a: [{ from: "agent", text: "voltei" }] } })
  expect(status.slice(-2)).toEqual([["reconnecting", 2], ["open", 0]])
  expect(seen.filter((event) => event.type === "snapshot").length).toBe(2)
  expect(core.conversations().a).toEqual([{ from: "agent", text: "voltei" }])
})

test("events from an old socket are ignored after it dropped", () => {
  const { socket, sockets, waits, receive, seen, core } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  socket.onclose!()
  waits[0].run()
  sockets[1].onopen!()
  receive({ type: "state", map, conversations: {} })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "velho" } }] }, socket)
  expect(seen.filter((event) => event.type === "nodeChanged").length).toBe(0)
  expect(core.dispatch({ type: "editTitle", id: "a", title: "x" })).toBe(true)
})

test("undo survives if the server returns with the same map and is discarded if it changed", () => {
  const same = setup()
  same.socket.onopen!()
  same.receive({ type: "state", map, conversations: {} })
  same.core.dispatch({ type: "editTitle", id: "a", title: "Novo" })
  same.receive({ type: "applied", id: same.sent[0].id, events: [] })
  same.receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "Novo" } }] })
  same.socket.onclose!()
  same.waits[0].run()
  same.sockets[1].onopen!()
  same.receive({ type: "state", map: { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, title: "Novo" } } }, conversations: {} })
  expect(same.core.undo()).toBe(true)

  const changed = setup()
  changed.socket.onopen!()
  changed.receive({ type: "state", map, conversations: {} })
  changed.core.dispatch({ type: "editTitle", id: "a", title: "Novo" })
  changed.receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "Novo" } }] })
  changed.socket.onclose!()
  changed.waits[0].run()
  changed.sockets[1].onopen!()
  changed.receive({ type: "state", map: { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, title: "Outro" } } }, conversations: {} })
  expect(changed.core.undo()).toBe(false)
})

test("without a connection the edit is refused and nothing is queued", () => {
  const { socket, sockets, waits, core, sent, receive, errors } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  socket.onclose!()
  expect(core.dispatch({ type: "editTitle", id: "a", title: "x" })).toBe(false)
  waits[0].run()
  sockets[1].onopen!()
  receive({ type: "state", map, conversations: {} })
  expect(sent.length).toBe(0)
  expect(errors.length).toBe(1)
})

test("the same map with keys in another order counts as equal", () => {
  expect(sameMap(map, JSON.parse(JSON.stringify({ nodes: map.nodes, rootId: map.rootId })))).toBe(true)
  expect(sameMap(map, { ...map, rootId: "a" })).toBe(false)
})

test("only counts as connected when the state arrives, and the wait only restarts then", () => {
  const { socket, sockets, waits, core } = setup()
  const status: Array<[string, number]> = []
  core.onStatus((next, attempt) => status.push([next, attempt]))
  socket.onopen!()
  expect(status).toEqual([["connecting", 0]])
  socket.onclose!()
  waits[0].run()
  sockets[1].onopen!()
  sockets[1].onclose!()
  expect(waits.map((item) => item.ms)).toEqual([500, 1000])
})

test("actions without confirmation at the time of the drop leave undo even with the same map; confirmed ones stay", () => {
  const { socket, sockets, waits, core, sent, receive } = setup()
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  core.dispatch({ type: "editTitle", id: "a", title: "Confirmada" })
  receive({ type: "applied", id: sent[0].id, events: [] })
  receive({ type: "mapEvents", events: [{ type: "nodeChanged", id: "a", changes: { title: "Confirmada" } }] })
  core.dispatch({ type: "editTitle", id: "a", title: "Perdida" })
  socket.onclose!()
  waits[0].run()
  sockets[1].onopen!()
  receive({ type: "state", map: { ...map, nodes: { ...map.nodes, a: { ...map.nodes.a, title: "Confirmada" } } }, conversations: {} })
  expect(core.undo()).toBe(true)
  expect(sent[sent.length - 1].action).toEqual({ type: "editTitle", id: "a", title: "A" })
  expect(core.undo()).toBe(false)
})

test("the new state is already available when the status becomes open", () => {
  const { socket, sockets, waits, core } = setup()
  const seenAtOpen: number[] = []
  let count = 0
  core.subscribe(() => (count += 1))
  core.onStatus((status) => {
    if (status === "open") seenAtOpen.push(count)
  })
  socket.onopen!()
  sockets[0].onmessage!({ data: JSON.stringify({ type: "state", map, conversations: {} }) })
  expect(seenAtOpen).toEqual([1])
  expect(waits.length).toBe(0)
})

test("an open socket that does not deliver the state is closed after the deadline to retry", () => {
  const closed: string[] = []
  const sockets: SocketLike[] = []
  const pending: Array<{ run: () => void; ms: number }> = []
  const core = createRemoteCore(
    () => {
      const created: SocketLike = { send: () => {}, close: () => closed.push("fechado"), onopen: null, onclose: null, onerror: null, onmessage: null }
      sockets.push(created)
      return created
    },
    "T",
    (run, ms) => pending.push({ run, ms }),
  )
  expect(core.live).toBe(true)
  expect(pending[0].ms).toBe(handshakeMs)
  pending[0].run()
  expect(closed).toEqual(["fechado"])
})

test("the attempt deadline counts from the start, even if the connection never opens; the state arriving in time disarms the deadline", () => {
  const closed: string[] = []
  const sockets: SocketLike[] = []
  const pending: Array<{ run: () => void; ms: number }> = []
  const core = createRemoteCore(
    () => {
      const created: SocketLike = { send: () => {}, close: () => closed.push("fechado"), onopen: null, onclose: null, onerror: null, onmessage: null }
      sockets.push(created)
      return created
    },
    "T",
    (run, ms) => pending.push({ run, ms }),
  )
  expect(pending.map((item) => item.ms)).toEqual([handshakeMs])
  pending[0].run()
  expect(closed).toEqual(["fechado"])
  sockets[0].onclose!()
  expect(pending.map((item) => item.ms)).toEqual([handshakeMs, 500])
  pending[1].run()
  expect(pending.map((item) => item.ms)).toEqual([handshakeMs, 500, handshakeMs])
  sockets[1].onopen!()
  sockets[1].onmessage!({ data: JSON.stringify({ type: "state", map, conversations: {} }) })
  pending[2].run()
  expect(closed).toEqual(["fechado"])
  expect(core.conversations()).toEqual({})
})

test("catalog: the query goes with an id and returns through the response or the refusal of the same id; without a connection it answers an error", async () => {
  const { socket, core, sent, receive } = setup()
  expect(await core.catalog({ limit: 8 })).toEqual({ ok: false, error: "No connection to the server." })
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  const asked = core.catalog({ limit: 8, search: "lo" })
  const message = sent[sent.length - 1] as unknown as { type: string; id: string; request: unknown }
  expect(message.type).toBe("catalog")
  expect(message.request).toEqual({ limit: 8, search: "lo" })
  receive({ type: "catalog", id: message.id, provider: "simulated", page: { sessions: [], groups: [] } })
  expect(await asked).toEqual({ ok: true, provider: "simulated", page: { sessions: [], groups: [] } })
  const refused = core.catalog({ limit: 8 })
  const second = sent[sent.length - 1] as unknown as { id: string }
  const errors: string[] = []
  core.onRefused((error) => errors.push(error))
  receive({ type: "refused", id: second.id, error: "provider x offers no catalog" })
  expect(await refused).toEqual({ ok: false, error: "provider x offers no catalog" })
  expect(errors).toEqual([])
  const dropped = core.catalog({ limit: 8 })
  socket.onclose!()
  expect(await dropped).toEqual({ ok: false, error: "No connection to the server." })
})

test("check: on connect it asks for one, and each report that arrives replaces the list of sessions with no known origin", () => {
  const { socket, core, receive } = setup()
  const seen: string[][] = []
  core.onUnowned((sessions) => seen.push(sessions.map((session) => session.ref)))
  socket.onopen!()
  const before = checks.length
  receive({ type: "state", map, conversations: {} })
  expect(checks.length).toBe(before + 1)
  expect((checks[checks.length - 1] as { id: string }).id).toMatch(/^T-k/)
  receive({ type: "check", reason: "pedido", report: { fixed: [], issues: [], unowned: [{ provider: "opencode", ref: "ses_a", title: "a", createdAt: 1 }] } })
  receive({ type: "check", id: "T-k1", reason: "pedido", report: { fixed: [], issues: [], unowned: [{ provider: "opencode", ref: "ses_a", title: "a", createdAt: 1 }] } })
  socket.onclose!()
  expect(seen).toEqual([[], ["ses_a"], []])
})

test("several harnesses: the providers list comes from the state and the catalog query carries the chosen one", () => {
  const { socket, core, sent, receive } = setup()
  expect(core.providers()).toEqual([])
  socket.onopen!()
  receive({ type: "state", map, conversations: {}, providers: ["simulated", "claude-code", 3, ""] })
  expect(core.providers()).toEqual(["simulated", "claude-code"])
  expect(core.capabilities()).toBeNull()
  receive({ type: "state", map, conversations: {}, providers: ["simulated"], capabilities: { simulated: ["sendMessage"] } })
  expect(core.capabilities()?.simulated).toEqual(["sendMessage"])
  void core.catalog({ limit: 8 }, "claude-code")
  expect(sent[sent.length - 1]).toMatchObject({ type: "catalog", provider: "claude-code", request: { limit: 8 } })
  void core.catalog({ limit: 8 })
  expect("provider" in sent[sent.length - 1]).toBe(false)
  receive({ type: "state", map, conversations: {} })
  expect(core.providers()).toEqual([])
})

test("MCP servers: the query carries the node, returns through the response or the refusal with a code of the same id, without becoming a notice; without a connection it answers an error", async () => {
  const { socket, core, sent, receive } = setup()
  expect(await core.mcps("n1")).toEqual({ ok: false, error: "No connection to the server." })
  socket.onopen!()
  receive({ type: "state", map, conversations: {} })
  const asked = core.mcps("n1")
  const message = sent[sent.length - 1] as unknown as { type: string; id: string; node: string }
  expect(message).toMatchObject({ type: "mcps", node: "n1" })
  const servers: McpInfo[] = [{ name: "arquivos", kind: "local", state: "connected" }]
  receive({ type: "mcps", id: message.id, node: "n1", provider: "simulated", servers })
  expect(await asked).toEqual({ ok: true, provider: "simulated", servers })
  const errors: string[] = []
  core.onRefused((error) => errors.push(error))
  const refused = core.mcps("n1")
  const second = sent[sent.length - 1] as unknown as { id: string }
  receive({ type: "refused", id: second.id, code: "mcp-unsupported", error: "provider x does not report MCP servers" })
  expect(await refused).toEqual({ ok: false, code: "mcp-unsupported", error: "provider x does not report MCP servers" })
  expect(errors).toEqual([])
  const dropped = core.mcps("n1")
  socket.onclose!()
  expect(await dropped).toEqual({ ok: false, error: "No connection to the server." })
})

import { expect, test } from "bun:test"
import { outputPreview, anchorIndex, anchorOf, prependedCount, resolvePending, shiftAnchors, durationLabel, maxTurns, observeTurn, toolSummary, turnPlaces, type Anchor, type Said, type Seen, type Turn } from "./turns"

const idle: Seen = { state: "idle", model: "m/grande" }
const working = (activity?: string, activityKind?: Seen["activityKind"], model = "m/grande"): Seen => ({ state: "working", model, ...(activity ? { activity } : {}), ...(activityKind ? { activityKind } : {}) })

const user = (text: string, harnessId?: string): Said => ({ from: "user", text, ...(harnessId ? { harnessId } : {}) })
const agent = (text: string): Said => ({ from: "agent", text })
const at = (messages: Said[], upto: number): Anchor | null => anchorOf(messages.slice(0, upto))
const u1 = anchorOf([user("u1")])

const run = (steps: Seen[], after: Anchor | null = u1): Turn[] => {
  let turns: Turn[] = []
  let before: Seen | undefined = idle
  steps.forEach((now, index) => {
    turns = observeTurn(turns, before, now, after, 1000 * (index + 1))
    before = now
  })
  return turns
}

test("a turn starts when working and ends when stopping, with model and duration; activities no longer become tools", () => {
  const turns = run([working("thinking", "thinking"), working("bun test", "command"), working("src/a.ts", "file"), working("responding", "writing"), idle])
  expect(turns).toEqual([{ id: 1000, after: u1, started: 1000, ended: 5000, model: "m/grande" }])
})

test("an activity change inside an open turn returns the same list", () => {
  const turns = run([working("bun test", "command")])
  expect(observeTurn(turns, working("bun test", "command"), working("bun test", "command"), u1, 9)).toBe(turns)
  expect(observeTurn([], undefined, idle, null, 1)).toEqual([])
})

test("a turn seen already in progress has no start and therefore no duration", () => {
  const turns = observeTurn([], undefined, working("ls", "command"), null, 5)
  expect(turns[0]).toEqual({ id: 5, after: null, model: "m/grande" })
})

test("the turn model is the last one seen and the list keeps only the most recent turns", () => {
  expect(run([working(undefined, undefined, "a"), working(undefined, undefined, "b"), idle])[0]!.model).toBe("b")
  let turns: Turn[] = []
  for (let k = 0; k < maxTurns + 5; k += 1) {
    turns = observeTurn(turns, idle, working(), anchorOf([user(`u${k}`)]), 2 * k)
    turns = observeTurn(turns, working(), idle, null, 2 * k + 1)
  }
  expect(turns).toHaveLength(maxTurns)
  expect(turns[0]!.after).toEqual(anchorOf([user("u5")]))
})

test("summary by kind, with files and pages counted without repeats", () => {
  expect(toolSummary([{ kind: "command", summary: "a" }, { kind: "command", summary: "a" }, { kind: "file", summary: "x" }, { kind: "file", summary: "x" }, { kind: "web", summary: "w" }, { kind: "delegating", summary: "d" }, { kind: "other", summary: "browser · click" }])).toBe(
    "Ran 2 commands · Touched 1 file · Fetched 1 page · Delegated 1 task · Used 1 tool",
  )
  expect(toolSummary([])).toBe("")
})

test("readable duration", () => {
  expect(durationLabel(400)).toBe("<1s")
  expect(durationLabel(42_400)).toBe("42s")
  expect(durationLabel(162_000)).toBe("2m 42s")
  expect(durationLabel(120_000)).toBe("2m")
  expect(durationLabel(3_900_000)).toBe("1h 5m")
})

test("place of each turn: the footer goes after the last reply of an ended turn, none for a live turn", () => {
  const messages = [user("u1"), agent("a1"), user("u2"), agent("a2"), agent("a3"), user("u3")]
  const first: Turn = { id: 1, after: null, ended: 3 }
  const done: Turn = { id: 2, after: at(messages, 3), started: 1, ended: 2 }
  const live: Turn = { id: 3, after: at(messages, 6) }
  expect(turnPlaces([first, done, live], messages).map(({ footer }) => footer)).toEqual([1, 4, null])
  expect(turnPlaces([{ id: 1, after: { text: "sumiu", nth: 1 } }], messages)).toEqual([])
  expect(turnPlaces([{ id: 1, after: at(messages, 2), ended: 1 }, { id: 2, after: at(messages, 3), ended: 2 }], messages).map(({ footer }) => footer)).toEqual([null, 4])
  expect(turnPlaces([{ id: 1, after: at(messages, 6), ended: 1 }], messages).map(({ footer }) => footer)).toEqual([null])
})

test("the turn ends before the next user message: replies of unseen turns do not get its footer", () => {
  const messages = [user("vai"), agent("feito"), user("vai"), agent("feito de novo")]
  expect(turnPlaces([{ id: 1, after: at(messages, 1), ended: 2 }], messages).map(({ footer }) => footer)).toEqual([1])
})

test("anchor: equal messages are told apart by occurrence, and the harness id counts when it arrives later", () => {
  const messages = [user("continua"), agent("ok"), user("continua"), agent("ok")]
  expect(anchorIndex(messages, at(messages, 1)!)).toBe(0)
  expect(anchorIndex(messages, at(messages, 3)!)).toBe(2)
  const later = messages.map((message, index) => (index === 2 ? { ...message, harnessId: "h2" } : message))
  expect(anchorIndex(later, at(messages, 3)!)).toBe(2)
  const withId = anchorOf([user("continua", "h9")])!
  expect(anchorIndex([user("continua"), user("continua", "h9")], withId)).toBe(1)
})

test("an agent question is not the reply and the user answer to it does not end the turn", () => {
  const messages: Said[] = [user("vai"), { from: "agent", text: "posso?", request: { id: "r1", kind: "permission" } }, { from: "user", text: "allow", answerTo: "r1" }, agent("feito")]
  expect(turnPlaces([{ id: 1, after: at(messages, 1), ended: 2 }], messages).map(({ footer }) => footer)).toEqual([3])
})

test("older history loaded on top shifts the occurrence of an anchor without id", () => {
  const messages = [user("continua"), agent("ok")]
  const turns: Turn[] = [{ id: 1, after: at(messages, 1), ended: 1 }]
  const older = [user("continua"), agent("antes")]
  const shifted = shiftAnchors(turns, older)
  expect(anchorIndex([...older, ...messages], shifted[0]!.after!)).toBe(2)
  expect(shiftAnchors(turns, [])).toBe(turns)
})

test("history loaded on top is recognized even when messages gain the harness id", () => {
  const old = [user("continua"), agent("ok")]
  const now = [user("antes"), agent("a"), user("continua", "h1"), agent("ok")]
  expect(prependedCount(old, now)).toBe(2)
  expect(prependedCount(old, old)).toBeUndefined()
  expect(prependedCount([], now)).toBeUndefined()
})

test("a turn seen before the history arrives stays pending and anchors on the last user request when it arrives", () => {
  const turns = observeTurn([], idle, working("ls", "command"), undefined, 1)
  expect(turns[0]!.pending).toBe(true)
  const messages = [user("vai"), agent("feito"), user("de novo")]
  expect(turnPlaces(turns, messages)).toEqual([])
  const resolved = resolvePending(turns, messages)
  expect(resolved[0]).toEqual({ id: 1, after: at(messages, 3), model: "m/grande", started: 1 })
  expect(resolvePending(resolved, messages)).toBe(resolved)
})

test("output preview keeps the first lines and counts the hidden ones", () => {
  expect(outputPreview("a\nb\nc\n", 5)).toEqual({ shown: "a\nb\nc", hidden: 0 })
  expect(outputPreview("1\n2\n3\n4", 2)).toEqual({ shown: "1\n2", hidden: 2 })
})

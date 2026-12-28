import { expect, test } from "bun:test"
import { applyAction, applyAgentEvent, applyMapEvents, referenceLimit, validateMap } from "./index"
import type { Action, AgentEvent, MapEvent, MindMap, Reference } from "./index"

const map = (references?: Reference[]): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "root" },
    s: {
      id: "s",
      parent: "root",
      order: 0,
      title: "session",
      side: "right",
      ...(references ? { references } : {}),
      agent: { ref: "ses_1", provider: "opencode", model: "m", state: "idle", contextUsed: 0 },
    },
    n: { id: "n", parent: "root", order: 1, title: "another node", side: "left" },
  },
})

const run = (start: MindMap, steps: (Action | AgentEvent)[]) => {
  let current = start
  const events: MapEvent[][] = []
  for (const step of steps) {
    const result = step.type.startsWith("agent") ? applyAgentEvent(current, step as AgentEvent) : applyAction(current, step as Action)
    if (!result.ok) throw new Error(result.error)
    expect(applyMapEvents(current, result.events)).toEqual(result.map)
    expect(validateMap(result.map).ok).toBe(true)
    current = result.map
    events.push(result.events)
  }
  return { map: current, events }
}

const link = (target: string): Reference => ({ kind: "link", title: target.replace(/^https?:\/\//, ""), target })
const seen = (references: Reference[], rejected?: string[]): AgentEvent => ({ type: "agentReferencesChanged", agentRef: "ses_1", references, ...(rejected ? { rejected } : {}) })

test("recognized ones enter with origin harness, in order, and resending the same emits nothing", () => {
  const { map: after, events } = run(map(), [seen([link("https://a.dev"), link("https://b.dev")]), seen([link("https://a.dev"), link("https://b.dev")])])
  expect(after.nodes.s!.references).toEqual([
    { ...link("https://a.dev"), origin: "harness" },
    { ...link("https://b.dev"), origin: "harness" },
  ])
  expect(events[1]).toEqual([])
})

test("a hand-added one has origin user; the interface cannot say it came from the harness", () => {
  const { map: after } = run(map(), [{ type: "addReference", id: "s", reference: link("https://user.dev") }])
  expect(after.nodes.s!.references).toEqual([{ ...link("https://user.dev"), origin: "user" }])
  expect(applyAction(map(), { type: "addReference", id: "s", reference: { ...link("https://x.dev"), origin: "harness" } })).toEqual({
    ok: false,
    error: "only the harness recognizes references; a hand-added one has origin user",
  })
})

test("deleting a recognized one remembers the target and recognition does not bring it back; adding it by hand undoes the memory", () => {
  const recognition = seen([link("https://a.dev"), link("https://b.dev")])
  const { map: after, events } = run(map(), [recognition, { type: "removeReference", id: "s", index: 0 }, recognition])
  expect(events[1]).toEqual([{ type: "nodeChanged", id: "s", changes: { references: [{ ...link("https://b.dev"), origin: "harness" }], dismissedReferences: ["https://a.dev"] } }])
  expect(events[2]).toEqual([])
  expect(after.nodes.s!.references!.map((reference) => reference.target)).toEqual(["https://b.dev"])
  const back = run(after, [{ type: "addReference", id: "s", reference: link("https://a.dev") }, recognition])
  expect(back.events[0]).toEqual([
    {
      type: "nodeChanged",
      id: "s",
      changes: { references: [{ ...link("https://b.dev"), origin: "harness" }, { ...link("https://a.dev"), origin: "user" }], dismissedReferences: [] },
    },
  ])
  expect(back.map.nodes.s!.dismissedReferences).toBeUndefined()
  expect(back.events[1]).toEqual([])
})

test("adding by hand an already recognized target does not duplicate: it becomes the user's in the same place", () => {
  const { map: after } = run(map(), [seen([link("https://a.dev"), link("https://b.dev")]), { type: "addReference", id: "s", reference: { kind: "link", title: "my title", target: "https://a.dev" } }])
  expect(after.nodes.s!.references).toEqual([
    { kind: "link", title: "my title", target: "https://a.dev", origin: "user" },
    { ...link("https://b.dev"), origin: "harness" },
  ])
})

test("The user's survives any recognition, even when cited as noise", () => {
  const { map: after } = run(map(), [
    { type: "addReference", id: "s", reference: link("http://localhost:3000") },
    seen([link("https://a.dev")], ["http://localhost:3000"]),
    seen([]),
  ])
  expect(after.nodes.s!.references).toEqual([
    { ...link("http://localhost:3000"), origin: "user" },
    { ...link("https://a.dev"), origin: "harness" },
  ])
})

test("limit: only the recognized ones count; new ones enter at the end up to 12 and the rest becomes moreReferences; deleting frees a slot", () => {
  const many = Array.from({ length: 15 }, (_, i) => link(`https://l.dev/${i}`))
  const { map: after, events } = run(map([{ ...link("https://user.dev"), origin: "user" }]), [seen(many)])
  const references = after.nodes.s!.references!
  expect(references).toHaveLength(1 + referenceLimit)
  expect(references[0]!.target).toBe("https://user.dev")
  expect(references.at(-1)!.target).toBe("https://l.dev/11")
  expect(after.nodes.s!.moreReferences).toBe(3)
  expect(events[0]![0]).toMatchObject({ changes: { moreReferences: 3 } })
  const freed = run(after, [{ type: "removeReference", id: "s", index: 1 }, seen(many)])
  expect(freed.map.nodes.s!.references!.map((reference) => reference.target)).toContain("https://l.dev/12")
  expect(freed.map.nodes.s!.references!.map((reference) => reference.target)).not.toContain("https://l.dev/0")
  expect(freed.map.nodes.s!.moreReferences).toBe(2)
})

test("a new recognized one neither removes nor reorders the ones the user already sees", () => {
  const { map: after } = run(map(), [seen([link("https://a.dev"), link("https://b.dev")]), seen([link("https://c.dev"), link("https://b.dev"), link("https://a.dev")])])
  expect(after.nodes.s!.references!.map((reference) => reference.target)).toEqual(["https://a.dev", "https://b.dev", "https://c.dev"])
})

test("a recognized one that became noise leaves; one that was only left out of the scan stays", () => {
  const { map: after } = run(map(), [seen([link("https://a.dev"), link("https://b.dev")]), seen([], ["https://a.dev"])])
  expect(after.nodes.s!.references!.map((reference) => reference.target)).toEqual(["https://b.dev"])
})

test("old map: without origin, the one that counts becomes harness, the one the session cites as noise leaves and the one the session never cited stays as the user's", () => {
  const { map: after } = run(map([link("https://vale.dev"), link("http://localhost:3000"), link("https://user.dev")]), [seen([link("https://vale.dev")], ["http://localhost:3000"])])
  expect(after.nodes.s!.references).toEqual([
    { ...link("https://vale.dev"), origin: "harness" },
    { ...link("https://user.dev"), origin: "user" },
  ])
})

test("moveAgent carries the recognized ones, the memory and the count; the user's stay on the source node", () => {
  const many = Array.from({ length: 14 }, (_, i) => link(`https://l.dev/${i}`))
  const { map: after, events } = run(map([{ ...link("https://user.dev"), origin: "user" }]), [
    seen(many),
    { type: "removeReference", id: "s", index: 1 },
    seen(many),
    { type: "moveAgent", id: "s", to: "n" },
    seen(many),
  ])
  expect(after.nodes.s!.references).toEqual([{ ...link("https://user.dev"), origin: "user" }])
  expect(after.nodes.s!.dismissedReferences).toBeUndefined()
  expect(after.nodes.s!.moreReferences).toBeUndefined()
  expect(after.nodes.n!.dismissedReferences).toEqual(["https://l.dev/0"])
  expect(after.nodes.n!.references!.map((reference) => reference.target)).not.toContain("https://l.dev/0")
  expect(after.nodes.n!.references!.filter((reference) => reference.origin === "harness")).toHaveLength(referenceLimit)
  expect(after.nodes.n!.moreReferences).toBe(1)
  expect(events[4]).toEqual([])
})

test("validation: malformed origin, memory and count are refused", () => {
  const bad = map([{ ...link("https://a.dev"), origin: "x" as never }])
  bad.nodes.s = { ...bad.nodes.s!, dismissedReferences: ["a", "a"], moreReferences: 0 }
  const result = validateMap(bad)
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.errors).toEqual([
    'node "s": references[0].origin must be "harness" or "user"',
    'node "s": dismissedReferences has a repeated target',
    'node "s": moreReferences must be a positive integer',
  ])
  expect(applyAgentEvent(map(), { type: "agentReferencesChanged", agentRef: "ses_x", references: [] })).toEqual({ ok: false, error: 'agent "ses_x" does not exist' })
  expect(applyAgentEvent(map(), seen([{ kind: "link", title: "", target: "x" }])).ok).toBe(false)
})

test("removeReference with target deletes the right reference even if the list changed; a target that vanished is refused", () => {
  const start = run(map(), [seen([link("https://a.dev"), link("https://b.dev"), link("https://c.dev")])]).map
  const shifted = run(start, [seen([link("https://b.dev"), link("https://c.dev")], ["https://a.dev"])]).map
  const { map: after } = run(shifted, [{ type: "removeReference", id: "s", index: 1, target: "https://b.dev" }])
  expect(after.nodes.s!.references!.map((reference) => reference.target)).toEqual(["https://c.dev"])
  expect(after.nodes.s!.dismissedReferences).toEqual(["https://b.dev"])
  expect(applyAction(after, { type: "removeReference", id: "s", index: 0, target: "https://b.dev" })).toEqual({ ok: false, error: 'reference "https://b.dev" is no longer in "s"' })
})

test("old map with more than 12 that count: only 12 become recognized, the rest stays as the user's", () => {
  const old = Array.from({ length: 14 }, (_, i) => link(`https://v.dev/${i}`))
  const { map: after } = run(map(old), [seen(old)])
  const origins = after.nodes.s!.references!.map((reference) => reference.origin)
  expect(origins.filter((origin) => origin === "harness")).toHaveLength(referenceLimit)
  expect(origins.slice(referenceLimit)).toEqual(["user", "user"])
  expect(after.nodes.s!.moreReferences).toBeUndefined()
})

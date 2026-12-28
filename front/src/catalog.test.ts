import { expect, test } from "bun:test"
import type { MindMap } from "./core"
import { agoLabel, capabilitiesOf, distinctVias, offers, harnessLabel, importTarget, pickHarness, recentGroups, itemKey, itemsOf, providerMissing, unownedItems, unownedLabel, unownedOf, viaLabel, type CatalogPage } from "./catalog"

const session = (ref: string) => ({ ref, title: ref, state: "idle" as const, subagents: 0 })

const page: CatalogPage = {
  sessions: Array.from({ length: 8 }, (_, index) => session(`s${index}`)),
  groups: [{ key: "/g", title: "g", sessions: 3 }],
}

test("list has at most 8 items; groups only appear with a search and come first; items just imported disappear", () => {
  expect(itemsOf(page, "", new Set()).map(itemKey)).toEqual(page.sessions.map((each) => `session:${each.ref}`))
  const searched = itemsOf(page, "g", new Set())
  expect(searched).toHaveLength(8)
  expect(searched[0]).toEqual({ kind: "group", group: page.groups![0] })
  expect(itemsOf(page, "g", new Set(["group:/g", "session:s0"])).map(itemKey)[0]).toBe("session:s1")
})

test("time ago: minutes, hours, days and months; no date stays empty", () => {
  const now = Date.parse("2026-12-26T12:00:00Z")
  expect(agoLabel(undefined, now)).toBe("")
  expect(agoLabel(now - 20_000, now)).toBe("just now")
  expect(agoLabel(now - 5 * 60_000, now)).toBe("5 min ago")
  expect(agoLabel(now - 3 * 3600_000, now)).toBe("3 h ago")
  expect(agoLabel(now - 86400_000, now)).toBe("1 day ago")
  expect(agoLabel(now - 12 * 86400_000, now)).toBe("12 days ago")
  expect(agoLabel(now - 65 * 86400_000, now)).toBe("2 months ago")
})

test("the session goes under the selected node when it can be a parent; otherwise under the root", () => {
  const map: MindMap = {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "r" },
      proj: { id: "proj", parent: "root", order: 0, title: "project" },
      ses: { id: "ses", parent: "proj", order: 0, title: "s", agent: { ref: "x", role: "lead", provider: "p", model: "m", state: "idle", contextUsed: 0 } },
    },
  }
  expect(importTarget(map, "proj")).toBe("proj")
  expect(importTarget(map, "ses")).toBe("root")
  expect(importTarget(map, null)).toBe("root")
  expect(importTarget(map, "refs:proj")).toBe("root")
})

test("a provider error without a catalog is recognized so it can be explained instead of just shown", () => {
  expect(providerMissing("provider claude does not offer a catalog")).toBe(true)
  expect(providerMissing("session is already on the map")).toBe(false)
})

test("harness projects: most recent first, undated last, with the count of what was left out", () => {
  const groups = [
    { key: "/a", title: "a", sessions: 1, lastActivity: 10 },
    { key: "/b", title: "b", sessions: 0 },
    { key: "/c", title: "c", sessions: 2, lastActivity: 30 },
    { key: "/d", title: "d", sessions: 1, lastActivity: 20 },
  ]
  const { shown, more } = recentGroups(groups, 3)
  expect(shown.map((group) => group.key)).toEqual(["/c", "/d", "/a"])
  expect(more).toBe(1)
})

test("sessions with no known origin: read from the consistency report, nothing without the field; malformed ones are dropped; already on the map or importing disappear; search by title and group", () => {
  expect(unownedOf({ fixed: [], issues: [] })).toEqual([])
  expect(unownedOf(undefined)).toEqual([])
  const list = unownedOf({
    unowned: [
      { provider: "opencode", ref: "ses_a", title: "Review login", group: { key: "/home/user/projects/app", title: "app" }, createdAt: 1000 },
      { provider: "opencode", ref: "ses_b", title: "Draft" },
      { provider: "other", ref: "ses_b", title: "duplicate" },
      { provider: "opencode", title: "no ref" },
      "junk",
    ],
  })
  expect(list).toEqual([
    { provider: "opencode", ref: "ses_a", title: "Review login", group: { key: "/home/user/projects/app", title: "app" }, createdAt: 1000 },
    { provider: "opencode", ref: "ses_b", title: "Draft" },
  ])
  expect(unownedItems(list, "", new Set()).map(itemKey)).toEqual(["session:ses_a", "session:ses_b"])
  expect(unownedItems(list, "", new Set(["session:ses_a"])).map(itemKey)).toEqual(["session:ses_b"])
  expect(unownedItems(list, "APP", new Set()).map(itemKey)).toEqual(["session:ses_a"])
  expect(unownedItems(list, "dra", new Set())[0]).toEqual({ kind: "unowned", session: list[1] })
  expect(unownedLabel(1)).toBe("1 new with no origin")
  expect(unownedLabel(2)).toBe("2 new with no origin")
})

test("harness: only chosen with more than one; the remembered one counts if it still exists; the client only shows when there is more than one in the list", () => {
  expect(pickHarness([], "opencode")).toBeUndefined()
  expect(pickHarness(["opencode"], "opencode")).toBeUndefined()
  expect(pickHarness(["opencode", "claude-code"], "claude-code")).toBe("claude-code")
  expect(pickHarness(["opencode", "claude-code"], "gone")).toBe("opencode")
  expect(pickHarness(["opencode", "claude-code"], null)).toBe("opencode")
  expect(harnessLabel("claude-code")).toBe("Claude Code")
  expect(harnessLabel("codex")).toBe("Codex")
  expect(harnessLabel("other")).toBe("other")
  expect(viaLabel("cli")).toBe("terminal")
  expect(viaLabel("novo")).toBe("novo")
  const session = (via?: string) => ({ ref: "r", title: "t", state: "idle" as const, subagents: 0, ...(via ? { via } : {}) })
  expect(distinctVias([session("cli"), session("cli"), session()])).toBe(false)
  expect(distinctVias([session("cli"), session("opencode")])).toBe(true)
})

test("capabilities: an old server without the field leaves everything as before; with the field, what is missing from the list disappears", () => {
  expect(offers(null, "claude-code", "attachFiles")).toBe(true)
  const caps = capabilitiesOf({ opencode: ["attachFiles", "regroup"], "claude-code": ["sendMessage", 3], ruim: "x" })
  expect(offers(caps, "opencode", "attachFiles")).toBe(true)
  expect(offers(caps, "claude-code", "attachFiles")).toBe(false)
  expect(offers(caps, "claude-code", "sendMessage")).toBe(true)
  expect(offers(caps, "bad", "sendMessage")).toBe(true)
  expect(offers(caps, "constructor", "sendMessage")).toBe(true)
  expect(capabilitiesOf(undefined)).toBeNull()
  expect(capabilitiesOf(["opencode"])).toBeNull()
})

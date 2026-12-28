import { expect, test } from "bun:test"
import { listSummary, loadedOf, mcpDetail, mcpStateLabel, mcpTrouble, searchFrom, skillsNote, type McpInfo } from "./harness-lists"
import { findSkills, type SkillOption } from "./schedule"

const servers: McpInfo[] = [
  { name: "files", kind: "local", state: "connected" },
  { name: "translator", kind: "remote", state: "pending" },
  { name: "web-search", kind: "remote", state: "failed", error: "connection refused" },
  { name: "calendar", title: "Team calendar", kind: "remote", state: "needs_auth", error: "authorize" },
  { name: "database", state: "disabled" },
]

const many: SkillOption[] = Array.from({ length: 37 }, (_, index) =>
  index < 30 ? { ref: `skill-${index}`, title: `skill-${index}`, description: index === 7 ? "Formats sample reports" : "other", kind: "skill" } : { ref: `command:c${index}`, title: `c${index}`, kind: "command" },
)

test("header: loading, failure, the count, and for MCP how many failed or need authentication", () => {
  expect(listSummary({ mode: "loading" })).toBe("…")
  expect(listSummary({ mode: "failed", error: "x" })).toBe("could not read")
  expect(listSummary({ mode: "ready", list: many })).toBe("37")
  expect(mcpTrouble(servers)).toBe(2)
  expect(listSummary({ mode: "ready", list: servers }, mcpTrouble)).toBe("5 · 2 with problems")
  expect(listSummary({ mode: "ready", list: servers.slice(0, 2) }, mcpTrouble)).toBe("2")
  expect(listSummary({ mode: "ready", list: [] }, mcpTrouble)).toBe("0")
})

test("query result becomes state: list, no capability (the section disappears) or failure with the message", () => {
  expect(loadedOf({ ok: true, list: servers }, "mcp-unsupported")).toEqual({ mode: "ready", list: servers })
  expect(loadedOf({ ok: false, error: "not reported", code: "mcp-unsupported" }, "mcp-unsupported")).toEqual({ mode: "unsupported" })
  expect(loadedOf({ ok: false, error: "the harness answered 500" }, "mcp-unsupported")).toEqual({ mode: "failed", error: "the harness answered 500" })
})

test("each MCP state has a label; the line below joins title and kind when present", () => {
  expect(servers.map((server) => mcpStateLabel(server.state))).toEqual(["connected", "connecting", "failed", "needs authentication", "off"])
  expect(servers.map(mcpDetail)).toEqual(["local", "remote", "remote", "Team calendar · remote", ""])
})

test("with many skills the search appears and filters by name, ref and description; the note says how many match or that none does", () => {
  expect(many.length > searchFrom).toBe(true)
  expect(findSkills(many, "").length).toBe(37)
  expect(findSkills(many, "format reports").map((skill) => skill.ref)).toEqual(["skill-7"])
  expect(findSkills(many, "command:").length).toBe(7)
  expect(skillsNote(37, 37, "")).toBe("")
  expect(skillsNote(37, 7, "command:")).toBe("7 of 37")
  expect(skillsNote(37, 0, " zzz ")).toBe("No skill matches “zzz”.")
  expect(skillsNote(0, 0, "")).toBe("No skills or commands in this session.")
})

import { expect, test } from "bun:test"
import { sessionRows, sourcesLine } from "./side-cards"

test("session card rows keep their order and leave missing facts empty", () => {
  expect(sessionRows({ harness: "OpenCode", folder: "/a/b", model: "Opus", provider: "anthropic", reasoning: "Alto" })).toEqual([
    ["Harness", "OpenCode"],
    ["Folder", "/a/b"],
    ["Project", undefined],
    ["Model", "Opus"],
    ["Provider", "anthropic"],
    ["Reasoning", "Alto"],
    ["Role", undefined],
  ])
})

test("context sources line shows only the skill and MCP counts from the list summaries", () => {
  expect(sourcesLine("37", "4")).toBe("37 skills · 4 MCP")
  expect(sourcesLine("1", "4 · 2 com problema")).toBe("1 skill · 4 MCP")
  expect(sourcesLine("…", null)).toBe("skills: …")
  expect(sourcesLine(null, "0")).toBe("0 MCP")
  expect(sourcesLine(null, null)).toBe("")
})

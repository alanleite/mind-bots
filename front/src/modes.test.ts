import { expect, test } from "bun:test"
import { modeChanged, modeList, modesOf, modeTitle, nextMode } from "./modes"

const list = [
  { ref: "default", title: "Ask before actions" },
  { ref: "acceptEdits", title: "Accept edits", description: "Edits without asking" },
  { ref: "bypassPermissions", title: "Bypass permissions", danger: true as const },
]

test("modes from the server: only well-formed items, the danger mark only when true; an old server without the field has none", () => {
  const modes = modesOf({ "claude-code": [...list, { ref: "" }, { title: "x" }, { ref: "plan", danger: "yes" }], opencode: [], broken: "x" })
  expect(modeList(modes, "claude-code")).toEqual([...list, { ref: "plan", title: "plan" }])
  expect(modeList(modes, "opencode")).toEqual([])
  expect(modeList(modesOf(undefined), "claude-code")).toEqual([])
  expect(modeList(modesOf(["claude-code"]), "claude-code")).toEqual([])
})

test("the next mode is the choice, or the first listed (what the harness uses with none); the next tag only when it differs from the mode in use", () => {
  expect(nextMode({}, list)).toBe("default")
  expect(nextMode({ modeChoice: "acceptEdits" }, list)).toBe("acceptEdits")
  expect(nextMode({}, [])).toBeUndefined()
  expect(modeChanged({ mode: "default" }, list)).toBe(false)
  expect(modeChanged({ mode: "acceptEdits" }, list)).toBe(true)
  expect(modeChanged({ mode: "acceptEdits", modeChoice: "acceptEdits" }, list)).toBe(false)
  expect(modeChanged({ modeChoice: "acceptEdits" }, list)).toBe(false)
  expect(modeTitle(list, "acceptEdits")).toBe("Accept edits")
  expect(modeTitle(list, "auto")).toBe("auto")
})

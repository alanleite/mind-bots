import { expect, test } from "bun:test"
import { withSides, type MindMap } from "./core"
import { callsOutside, crumbs, focusMap, parseFocus, pathTo, resolveFocus } from "./focus"

const node = (id: string, parent: string | null, order: number, extra: Partial<MindMap["nodes"][string]> = {}) => ({ id, parent, order, title: id, ...extra })

const map: MindMap = {
  rootId: "r",
  nodes: {
    r: node("r", null, 0, {}),
    a: node("a", "r", 0, { side: "right" }),
    a1: node("a1", "a", 0),
    a2: node("a2", "a", 1),
    a11: node("a11", "a1", 0),
    b: node("b", "r", 1, { side: "left", agent: { ref: "s", provider: "p", model: "m", state: "waiting_user", contextUsed: 0 } }),
    c: node("c", "r", 2, { side: "left", agent: { ref: "t", provider: "p", model: "m", state: "failed", contextUsed: 0 } }),
  },
}

test("focus draws the chosen node as the root, with only its subtree, and the children spread to both sides", () => {
  const focused = focusMap(map, "a")
  expect(focused.rootId).toBe("a")
  expect(Object.keys(focused.nodes).sort()).toEqual(["a", "a1", "a11", "a2"])
  expect(focused.nodes.a.parent).toBeNull()
  expect(focused.nodes.a.side).toBeUndefined()
  const sided = withSides(focused)
  expect(new Set([sided.nodes.a1.side, sided.nodes.a2.side])).toEqual(new Set(["left", "right"]))
  expect(map.nodes.a.parent).toBe("r")
})

test("with no focus, focus on the root or on a node that is gone, the whole map shows", () => {
  expect(focusMap(map, null)).toBe(map)
  expect(focusMap(map, "r")).toBe(map)
  expect(focusMap(map, "sumiu")).toBe(map)
})

test("stored path: focus goes back to the level above that still exists", () => {
  expect(pathTo(map, "a11")).toEqual(["r", "a", "a1", "a11"])
  expect(resolveFocus(map, ["r", "a", "a1", "a11"])).toBe("a11")
  expect(resolveFocus(map, ["r", "a", "sumiu", "longe"])).toBe("a")
  expect(resolveFocus(map, ["r", "sumiu"])).toBeNull()
  expect(resolveFocus(map, [])).toBeNull()
  expect(parseFocus('["r","a"]')).toEqual(["r", "a"])
  expect(parseFocus("lixo")).toEqual([])
  expect(parseFocus('[1,2]')).toEqual([])
})

test("what needs the user out of view is counted for the back signal", () => {
  expect(callsOutside(map, "a")).toEqual({ waiting: 1, failed: 1 })
  expect(callsOutside(map, "b")).toEqual({ waiting: 0, failed: 1 })
  expect(callsOutside(map, null)).toEqual({ waiting: 0, failed: 0 })
})

test("the path fits on one line: with many levels, it keeps the root and the last ones", () => {
  expect(crumbs(["r", "a", "a1"], 4)).toEqual(["r", "a", "a1"])
  expect(crumbs(["r", "a", "a1", "a11", "x"], 4)).toEqual(["r", null, "a11", "x"])
})

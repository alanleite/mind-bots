import { expect, test } from "bun:test"
import { applyAction, type MindMap } from "./core"
import { dropActions } from "./drop"

const map: MindMap = {
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Mapa" },
    "project:/a": { id: "project:/a", parent: "root", order: 0, title: "a", side: "right", folder: "/a" },
    "project:/b": { id: "project:/b", parent: "root", order: 1, title: "b", side: "left", folder: "/b" },
    nota: { id: "nota", parent: "project:/a", order: 1, title: "nota", folder: "/a" },
    s: { id: "s", parent: "project:/a", order: 0, title: "s", agent: { ref: "s", provider: "p", model: "m", state: "idle", contextUsed: 0, harness: { group: { key: "/a", title: "a" } } } },
  },
}

test("dropping a session under a node from another folder only changes the place: no request to the harness and the folder does not change", () => {
  const actions = dropActions(map, "s", { kind: "into", id: "project:/b" })
  expect(actions).toEqual([{ type: "moveNode", id: "s", parent: "project:/b" }])
  const result = applyAction(map, actions[0]!)
  expect(result).toMatchObject({ ok: true, commands: [] })
  const moved = applyAction(map, dropActions(map, "nota", { kind: "into", id: "project:/b" })[0]!)
  expect(moved.ok && moved.map.nodes.nota).toMatchObject({ parent: "project:/b", folder: "/a" })
})

import { expect, test } from "bun:test"
import { childrenOf, validateMap } from "./core"
import { draftAction, draftOf, overlayDraft, settleEdit } from "./draft"
import { sampleMap } from "./sample"

const base = (() => {
  const result = validateMap(sampleMap)
  if (!result.ok) throw new Error("invalid map")
  return result.map
})()

test("the draft appears in the shown map without touching the core map", () => {
  const draft = draftOf("novo", base.rootId, base.rootId)
  const shown = overlayDraft(base, draft)
  expect(shown.draft).toBe(draft)
  expect(shown.map.nodes.novo?.title).toBe("")
  expect(base.nodes.novo).toBeUndefined()
})

test("the draft goes after the given sibling", () => {
  const first = childrenOf(base, base.rootId)[0]!
  const draft = draftOf("novo", base.rootId, first.id, first.id)
  const shown = overlayDraft(base, draft)
  const ids = childrenOf(shown.map, base.rootId).map((node) => node.id)
  expect(ids[ids.indexOf(first.id) + 1]).toBe("novo")
})

test("the draft disappears when the confirmed node reaches the core map", () => {
  const draft = draftOf("novo", base.rootId, base.rootId)
  const arrived = overlayDraft(base, draft).map
  expect(overlayDraft(arrived, draft)).toEqual({ map: arrived, draft: null })
})

test("the draft disappears when the parent no longer exists", () => {
  const draft = draftOf("novo", "nao-existe", base.rootId)
  expect(overlayDraft(base, draft)).toEqual({ map: base, draft: null })
})

test("once sent, the draft shows the title until the core confirms", () => {
  const draft = { ...draftOf("novo", base.rootId, base.rootId), title: "Ideia" }
  expect(overlayDraft(base, draft).map.nodes.novo?.title).toBe("Ideia")
})

test("creation only carries the confirmed title", () => {
  const draft = draftOf("novo", base.rootId, base.rootId)
  expect(draftAction(draft, "Projeto")).toEqual({ type: "createNode", id: "novo", parent: base.rootId, title: "Projeto" })
})

test("an empty draft disappears, with text it creates; an existing empty node keeps its title", () => {
  expect(settleEdit(true, "   ")).toEqual({ type: "drop" })
  expect(settleEdit(true, " Oi ")).toEqual({ type: "create", title: "Oi" })
  expect(settleEdit(false, "")).toEqual({ type: "keep" })
  expect(settleEdit(false, " Novo ")).toEqual({ type: "rename", title: "Novo" })
})

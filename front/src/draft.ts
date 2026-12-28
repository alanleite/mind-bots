import { applyAction, type Action, type MindMap } from "./core"

export type Draft = { id: string; parent: string; after?: string; from: string; title: string | null }

export const draftOf = (id: string, parent: string, from: string, after?: string): Draft => ({
  id,
  parent,
  ...(after ? { after } : {}),
  from,
  title: null,
})

export const draftAction = (draft: Draft, title: string): Action => ({
  type: "createNode",
  id: draft.id,
  parent: draft.parent,
  ...(draft.after ? { after: draft.after } : {}),
  title,
})

export const overlayDraft = (base: MindMap, draft: Draft | null): { map: MindMap; draft: Draft | null } => {
  if (draft === null || base.nodes[draft.id]) return { map: base, draft: null }
  const result = applyAction(base, draftAction(draft, draft.title ?? ""))
  return result.ok ? { map: result.map, draft } : { map: base, draft: null }
}

export type Settle = { type: "create"; title: string } | { type: "drop" } | { type: "rename"; title: string } | { type: "keep" }

export const settleEdit = (isDraft: boolean, text: string): Settle => {
  const title = text.trim()
  if (isDraft) return title === "" ? { type: "drop" } : { type: "create", title }
  return title === "" ? { type: "keep" } : { type: "rename", title }
}

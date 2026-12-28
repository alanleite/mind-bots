import { childrenOf, sideOf, type Action, type MindMap, type Side } from "./core"
import type { Box } from "./layout"
import type { View } from "./view-tree"

export type Drop = { kind: "into" | "before" | "after"; id: string; side?: Side }

const subtree = (map: MindMap, id: string): string[] => [id, ...childrenOf(map, id).flatMap((child) => subtree(map, child.id))]

export const findDrop = (
  view: View,
  boxes: Record<string, Box>,
  dragId: string,
  px: number,
  py: number,
  intoOnly: ReadonlySet<string> = new Set(),
): Drop | null => {
  const excluded = new Set(subtree(view.map, dragId))
  for (const id of Object.keys(view.map.nodes)) {
    if (excluded.has(id) || view.virtual[id]) continue
    const box = boxes[id]
    if (!box) continue
    const reach = view.map.nodes[id].parent === view.map.rootId ? 17 : 9
    if (px < box.x - 8 || px > box.x + box.w + 8 || py < box.y - reach || py > box.y + box.h + reach) continue
    const edge = Math.min(14, box.h / 3)
    if (view.map.nodes[id].parent === null) return { kind: "into", id, side: px < box.x + box.w / 2 ? "left" : "right" }
    if (intoOnly.has(id)) return { kind: "into", id }
    if (py < box.y + edge) return { kind: "before", id }
    if (py > box.y + box.h - edge) return { kind: "after", id }
    return { kind: "into", id }
  }
  return null
}

export const dropActions = (real: MindMap, dragId: string, drop: Drop): Action[] => {
  const target = real.nodes[drop.id]
  const parent = drop.kind === "into" ? drop.id : target.parent
  if (parent === null) return []
  const side = parent !== real.rootId ? undefined : drop.kind === "into" ? (drop.side ?? "right") : sideOf(real, drop.id)
  const crossing = side !== undefined && (real.nodes[dragId].parent !== real.rootId || sideOf(real, dragId) !== side)
  const sided = (action: Action & { type: "moveNode" }): Action => (crossing ? { ...action, side } : action)
  const siblings = childrenOf(real, parent)
    .map((node) => node.id)
    .filter((id) => id !== dragId)
  const before =
    drop.kind === "into"
      ? null
      : drop.kind === "before"
        ? drop.id
        : (siblings[siblings.indexOf(drop.id) + 1] ?? null)
  const index = before === null ? siblings.length : siblings.indexOf(before)
  const wanted = [...siblings.slice(0, index), dragId, ...siblings.slice(index)]
  const current = childrenOf(real, parent).map((node) => node.id)
  const sameSide = side === undefined || sideOf(real, dragId) === side
  if (real.nodes[dragId].parent === parent && wanted.join() === current.join() && sameSide) return []
  if (index === siblings.length) return [sided({ type: "moveNode", id: dragId, parent })]
  if (index > 0) return [sided({ type: "moveNode", id: dragId, parent, after: siblings[index - 1] })]
  return [
    sided({ type: "moveNode", id: dragId, parent }),
    ...siblings.map((id): Action => ({ type: "moveNode", id, parent })),
  ]
}

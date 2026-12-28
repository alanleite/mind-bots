import { childrenOf, type MindMap } from "./core"
import { depthOf, type Box } from "./layout"

export type Direction = "up" | "down" | "left" | "right"

const centerY = (box: Box): number => box.y + box.h / 2
const centerX = (box: Box): number => box.x + box.w / 2

export const navigate = (
  map: MindMap,
  boxes: Record<string, Box>,
  id: string,
  direction: Direction,
): string | null => {
  const node = map.nodes[id]
  const mine = boxes[id]
  if (direction === "left" || direction === "right") {
    const sign = direction === "right" ? 1 : -1
    const ahead = (other: string): boolean => (centerX(boxes[other]) - centerX(mine)) * sign > 0
    if (node.parent !== null && boxes[node.parent] && ahead(node.parent)) return node.parent
    const kids = childrenOf(map, id).filter((kid) => boxes[kid.id] && ahead(kid.id))
    if (kids.length === 0) return null
    return kids.reduce((best, kid) =>
      Math.abs(centerY(boxes[kid.id]) - centerY(mine)) < Math.abs(centerY(boxes[best.id]) - centerY(mine)) ? kid : best,
    ).id
  }
  const root = boxes[map.rootId]
  const sideOf = (other: string): number => Math.sign(centerX(boxes[other]) - centerX(root))
  const depth = depthOf(map, id)
  const candidates = Object.keys(map.nodes).filter((other) => {
    if (other === id || !boxes[other] || depthOf(map, other) !== depth || sideOf(other) !== sideOf(id)) return false
    const delta = centerY(boxes[other]) - centerY(mine)
    return direction === "up" ? delta < -1 : delta > 1
  })
  if (candidates.length === 0) return null
  return candidates.reduce((best, other) =>
    Math.abs(centerY(boxes[other]) - centerY(mine)) < Math.abs(centerY(boxes[best]) - centerY(mine)) ? other : best,
  )
}

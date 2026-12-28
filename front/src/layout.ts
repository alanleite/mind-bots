import type { Agent, MapNode, MindMap, Side } from "./core"
import { kidsOf } from "./view-tree"
import { activityText } from "./session"

export type Size = { w: number; h: number; line: number; filled: boolean; below?: { w: number; h: number } }
export type Box = Size & { x: number; y: number }

export const layout = (
  map: MindMap,
  sizeOf: (node: MapNode) => Size,
  gapX = 56,
  gapY = 14,
  rootGapX?: number,
  rootGapY = 32,
): Record<string, Box> => {
  const childrenOf = kidsOf(map)
  const rootGap = rootGapX ?? gapX + Math.min(56, 8 * Math.max(0, childrenOf(map.rootId).length - 3))
  type Extent = { size: Size; up: number; down: number; mid: number; lines: number[] }
  const extents: Record<string, Extent> = Object.create(null)
  const measure = (id: string): Extent => {
    const size = sizeOf(map.nodes[id])
    const gap = id === map.rootId ? rootGapY : gapY
    const lines: number[] = []
    let height = 0
    childrenOf(id).forEach((kid, index) => {
      const child = measure(kid.id)
      if (index > 0) height += gap
      lines.push(height + child.up)
      height += child.up + child.down
    })
    const mid = lines.length ? (lines[0] + lines[lines.length - 1]) / 2 : 0
    const own = size.h + (size.below?.h ?? 0)
    extents[id] = { size, mid, lines, up: Math.max(size.line, mid), down: Math.max(own - size.line, height - mid) }
    return extents[id]
  }
  measure(map.rootId)
  const boxes: Record<string, Box> = {}
  const place = (id: string, x: number, line: number) => {
    const { size, mid, lines } = extents[id]
    boxes[id] = { ...size, x, y: line - size.line }
    const kids = childrenOf(id)
    const gap = id === map.rootId ? rootGap : gapX + Math.min(48, 4 * Math.max(0, kids.length - 6))
    const right = x + Math.max(size.w, size.below?.w ?? 0) + gap
    kids.forEach((kid, index) => place(kid.id, right, line - mid + lines[index]))
  }
  place(map.rootId, 0, extents[map.rootId].up)
  return boxes
}

export const agentHeight = (agent: Agent): number =>
  12 + 28 + ((agent.tasks ?? []).length ? 14 : 0) + (activityText(agent) ? 14 : 0)

export const depthOf = (map: MindMap, id: string): number => {
  let depth = 0
  let node = map.nodes[id]
  while (node.parent !== null) {
    depth += 1
    node = map.nodes[node.parent]
  }
  return depth
}

export const rootStroke = 6

export const strokeOf = (depth: number): number => (depth <= 0 ? rootStroke : depth === 1 ? 4.5 : depth === 2 ? 3 : 2)

export const bends = (dys: number[]): number[] =>
  dys.map((dy) => {
    const side = dys.filter((other) => dy !== 0 && Math.sign(other) === Math.sign(dy))
    if (side.length < 2 || Math.max(...side.map(Math.abs)) <= 100) return 0.5
    const order = [...side].sort((a, b) => Math.abs(b) - Math.abs(a)).indexOf(dy)
    return 0.15 + (0.5 * order) / (side.length - 1)
  })

const mirror = (box: Box): Box => ({ ...box, x: -(box.x + box.w) })

export const branchPath = (parent: Box, box: Box, bend = 0.5, onLeft = false): string => {
  const p = onLeft ? mirror(parent) : parent
  const b = onLeft ? mirror(box) : box
  const fx = (x: number): number => (onLeft ? -x : x)
  const x1 = p.x + p.w
  const y1 = p.y + p.line
  const x2 = b.x
  const y2 = b.y + b.line
  const mx = x1 + (x2 - x1) * bend
  const curve = `M${fx(x1)} ${y1} C${fx(mx)} ${y1} ${fx(mx)} ${y2} ${fx(x2)} ${y2}`
  return b.filled ? curve : `${curve} L${fx(b.x + b.w)} ${y2}`
}

const round = (value: number): number => Math.round(value * 100) / 100

export const branchShape = (parent: Box, box: Box, bend: number, from: number, to: number, inset = 0, onLeft = false): string => {
  const p = onLeft ? mirror(parent) : parent
  const b = onLeft ? mirror(box) : box
  const fx = (x: number): number => round(onLeft ? -x : x)
  const sweep = (flag: number): number => (onLeft ? 1 - flag : flag)
  const x1 = p.x + p.w - inset
  const y1 = p.y + p.line
  const x2 = b.x
  const y2 = b.y + b.line
  const mx = x1 + (x2 - x1) * bend
  const steps = Math.max(16, Math.min(96, Math.round((Math.abs(x2 - x1) + Math.abs(y2 - y1)) / 4)))
  const upper: string[] = []
  const lower: string[] = []
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps
    const u = 1 - t
    const x = u * u * u * x1 + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * x2
    const y = u * u * u * y1 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y2
    const dx = 3 * u * u * (mx - x1) + 3 * t * t * (x2 - mx) || 1
    const dy = 6 * u * t * (y2 - y1)
    const length = Math.hypot(dx, dy)
    const half = (from + (to - from) * t) / 2
    upper.push(`${fx(x + (dy / length) * half)} ${round(y - (dx / length) * half)}`)
    lower.push(`${fx(x - (dy / length) * half)} ${round(y + (dx / length) * half)}`)
  }
  const r = from / 2
  const start = `M${fx(x1)} ${round(y1 - r)} A${round(r)} ${round(r)} 0 0 ${sweep(0)} ${fx(x1)} ${round(y1 + r)}`
  const curve = `${start} L${lower.join(" L")} L${upper.reverse().join(" L")} Z`
  if (b.filled) return curve
  const end = b.x + b.w
  const h = to / 2
  return `${curve} M${fx(x2)} ${round(y2 - h)} L${fx(end)} ${round(y2 - h)} A${round(h)} ${round(h)} 0 0 ${sweep(1)} ${fx(end)} ${round(y2 + h)} L${fx(x2)} ${round(y2 + h)} Z`
}

export const layoutSides = (
  map: MindMap,
  sizeOf: (node: MapNode) => Size,
  sideOfBranch: (id: string) => Side,
): { boxes: Record<string, Box>; sides: Record<string, Side> } => {
  const rootId = map.rootId
  const sides: Record<string, Side> = Object.create(null)
  const branchOfId = (id: string): string => {
    let node = map.nodes[id]
    while (node.parent !== null && node.parent !== rootId) node = map.nodes[node.parent]
    return node.id
  }
  for (const id of Object.keys(map.nodes)) if (id !== rootId) sides[id] = sideOfBranch(branchOfId(id))
  const half = (side: Side): MindMap => ({
    rootId,
    nodes: Object.fromEntries(Object.entries(map.nodes).filter(([id]) => id === rootId || sides[id] === side)),
  })
  const right = layout(half("right"), sizeOf)
  const left = layout(half("left"), sizeOf)
  const anchor = (placed: Record<string, Box>) => placed[rootId].y + placed[rootId].line
  const rootW = right[rootId].w
  const boxes: Record<string, Box> = Object.create(null)
  for (const [id, box] of Object.entries(right)) boxes[id] = { ...box, y: box.y - anchor(right) }
  for (const [id, box] of Object.entries(left))
    if (id !== rootId) boxes[id] = { ...box, x: rootW - box.x - box.w, y: box.y - anchor(left) }
  return { boxes, sides }
}

export const balancedRoom = (room: { left: number; right: number }): { left: number; right: number } => {
  const side = Math.max(room.left, room.right)
  return { left: side, right: side }
}

export const breakLines = (pieces: { text: string; top: number | null }[]): string[] => {
  const lines: string[] = []
  let line = ""
  let top: number | null = null
  for (const piece of pieces) {
    if (piece.top === null) {
      lines.push(line)
      line = ""
      top = null
      continue
    }
    if (top !== null && Math.abs(piece.top - top) > 1) {
      lines.push(line.replace(/\s+$/, ""))
      line = ""
    }
    top = piece.top
    line += piece.text
  }
  return [...lines, line]
}

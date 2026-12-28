import type { HarnessFacts, MapEvent, MapNode, MindMap, Side } from "./types"

export const childrenOf = (map: MindMap, id: string): MapNode[] =>
  Object.values(map.nodes)
    .filter((n) => n.parent === id)
    .sort((a, b) => a.order - b.order)

export const isSelfOrDescendant = (map: MindMap, id: string, ancestor: string): boolean => {
  let current: string | null = id
  while (current !== null) {
    if (current === ancestor) return true
    current = getNode(map.nodes, current)?.parent ?? null
  }
  return false
}

const between = (a: number, b: number): number => ((a < 0) !== (b < 0) ? (a + b) / 2 : a + (b - a) / 2)

export const orderAfter = (
  map: MindMap,
  parent: string,
  after: string | undefined,
  exclude?: string,
): number | null => {
  const siblings = childrenOf(map, parent).filter((n) => n.id !== exclude)
  if (after === undefined) {
    const last = siblings[siblings.length - 1]
    return last ? last.order + 1 : 0
  }
  const index = siblings.findIndex((n) => n.id === after)
  if (index < 0) return null
  const next = siblings[index + 1]
  const current = siblings[index]!
  return next ? between(current.order, next.order) : current.order + 1
}

export const subtreeIds = (map: MindMap, id: string): string[] =>
  [id, ...childrenOf(map, id).flatMap((c) => subtreeIds(map, c.id))]

export const withNode = (map: MindMap, node: MapNode): MindMap => ({
  ...map,
  nodes: { ...map.nodes, [node.id]: node },
})

export const withoutSubtree = (map: MindMap, id: string): MindMap => {
  const removed = new Set(subtreeIds(map, id))
  return {
    ...map,
    nodes: Object.fromEntries(Object.entries(map.nodes).filter(([k]) => !removed.has(k))),
  }
}

export const agentNodeId = (agentRef: string) => `agent:${agentRef}`

export const folderOf = (node: MapNode | undefined): string | undefined =>
  node?.agent ? (node.agent.harness?.folder ?? node.agent.harness?.group?.key ?? node.folder) : node?.folder

export const inMapOrder = (map: MindMap): MapNode[] => {
  const kids: Record<string, MapNode[]> = Object.create(null)
  for (const node of Object.values(map.nodes)) if (node.parent !== null) (kids[node.parent] ??= []).push(node)
  const found: MapNode[] = []
  const visit = (id: string) => {
    for (const child of (kids[id] ?? []).sort((a, b) => a.order - b.order)) {
      found.push(child)
      visit(child.id)
    }
  }
  visit(map.rootId)
  return found
}

export const followerOf = (map: MindMap, folder: string | undefined): MapNode | undefined =>
  folder === undefined ? undefined : inMapOrder(map).find((node) => node.followed === true && folderOf(node) === folder)

export const sessionFollower = (map: MindMap, harness: HarnessFacts | undefined): MapNode | undefined =>
  followerOf(map, harness?.folder) ?? followerOf(map, harness?.group?.key)

export const folderHome = (map: MindMap, folder: string): MapNode | undefined =>
  followerOf(map, folder) ?? inMapOrder(map).find((node) => !node.agent && node.folder === folder)

export const followMoves = (map: MindMap, id: string, folder: string): MapEvent[] =>
  Object.values(map.nodes)
    .filter((node) => node.id !== id && node.followed === true && folderOf(node) === folder)
    .map((node) => ({ type: "nodeChanged", id: node.id, changes: { followed: null } }))

export const findByAgentRef = (map: MindMap, ref: string): MapNode | undefined =>
  Object.values(map.nodes).find((n) => n.agent?.ref === ref)

export const getNode = (nodes: MindMap["nodes"], id: string): MapNode | undefined =>
  Object.hasOwn(nodes, id) ? nodes[id] : undefined

export const isSide = (side: unknown): side is Side => side === "left" || side === "right"

const sizeOf = (kids: Record<string, string[]>, id: string): number => {
  let size = 0
  const stack = [id]
  while (stack.length) {
    size += 1
    stack.push(...(kids[stack.pop()!] ?? []))
  }
  return size
}

const kidsIndex = (map: MindMap): Record<string, string[]> => {
  const kids: Record<string, string[]> = Object.create(null)
  for (const node of Object.values(map.nodes)) if (node.parent !== null) (kids[node.parent] ??= []).push(node.id)
  return kids
}

export const withSides = (map: MindMap): MindMap => {
  const branches = childrenOf(map, map.rootId)
  if (branches.every((branch) => isSide(branch.side))) return map
  const kids = kidsIndex(map)
  const weight = { left: 0, right: 0 }
  for (const branch of branches) if (isSide(branch.side)) weight[branch.side] += sizeOf(kids, branch.id)
  const nodes = { ...map.nodes }
  for (const branch of branches) {
    if (isSide(branch.side)) continue
    const side: Side = weight.left < weight.right ? "left" : "right"
    weight[side] += sizeOf(kids, branch.id)
    nodes[branch.id] = { ...branch, side }
  }
  return { ...map, nodes }
}

export const lighterSide = (map: MindMap): Side => {
  const sided = withSides(map)
  const kids = kidsIndex(sided)
  const weight = { left: 0, right: 0 }
  for (const branch of childrenOf(sided, sided.rootId)) weight[branch.side ?? "right"] += sizeOf(kids, branch.id)
  return weight.left < weight.right ? "left" : "right"
}

export const sideOf = (map: MindMap, id: string): Side | undefined => {
  let node = getNode(map.nodes, id)
  while (node && node.parent !== null && node.parent !== map.rootId) node = getNode(map.nodes, node.parent)
  if (!node || node.parent === null) return undefined
  return node.side ?? withSides(map).nodes[node.id]?.side
}

export const movedTo = (map: MindMap, id: string, parent: string, order: number): MapEvent =>
  parent === map.rootId
    ? { type: "nodeMoved", id, parent, order, side: lighterSide(withoutSubtree(map, id)) }
    : { type: "nodeMoved", id, parent, order }

export const archivedNodes = (map: MindMap): MapNode[] => {
  const kids: Record<string, MapNode[]> = Object.create(null)
  for (const node of Object.values(map.nodes)) if (node.parent !== null) (kids[node.parent] ??= []).push(node)
  const found: MapNode[] = []
  const visit = (id: string) => {
    for (const child of (kids[id] ?? []).sort((a, b) => a.order - b.order)) {
      if (child.archived) found.push(child)
      else visit(child.id)
    }
  }
  visit(map.rootId)
  return found
}

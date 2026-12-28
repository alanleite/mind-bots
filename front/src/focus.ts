import type { AgentState, MindMap } from "./core"

export const focusKey = "mv.foco"

export const parseFocus = (raw: string | null): string[] => {
  try {
    const data = JSON.parse(raw ?? "")
    return Array.isArray(data) && data.every((item) => typeof item === "string") ? data : []
  } catch {
    return []
  }
}

export const pathTo = (map: MindMap, id: string): string[] => {
  const path: string[] = []
  for (let each: string | null = id; each !== null && map.nodes[each]; each = map.nodes[each].parent) path.unshift(each)
  return path[0] === map.rootId ? path : []
}

export const resolveFocus = (map: MindMap, saved: string[]): string | null => {
  for (let index = saved.length - 1; index >= 0; index -= 1) {
    const id = saved[index]
    if (map.nodes[id]) return id === map.rootId ? null : id
  }
  return null
}

export const subtreeOf = (map: MindMap, id: string): Set<string> => {
  const kids = new Map<string, string[]>()
  for (const node of Object.values(map.nodes)) {
    if (node.parent === null) continue
    const list = kids.get(node.parent)
    if (list) list.push(node.id)
    else kids.set(node.parent, [node.id])
  }
  const found = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const each = stack.pop()!
    if (!map.nodes[each] || found.has(each)) continue
    found.add(each)
    stack.push(...(kids.get(each) ?? []))
  }
  return found
}

export const focusMap = (map: MindMap, focus: string | null): MindMap => {
  if (focus === null || focus === map.rootId || !map.nodes[focus]) return map
  const inside = subtreeOf(map, focus)
  const nodes: MindMap["nodes"] = {}
  for (const id of inside) {
    const { side: _side, ...rest } = map.nodes[id]
    nodes[id] = id === focus ? { ...rest, parent: null } : rest
  }
  return { rootId: focus, nodes }
}

const calling: ReadonlySet<AgentState> = new Set(["waiting_user", "failed"])

export const callsOutside = (map: MindMap, focus: string | null): { waiting: number; failed: number } => {
  if (focus === null || !map.nodes[focus]) return { waiting: 0, failed: 0 }
  const inside = subtreeOf(map, focus)
  let waiting = 0
  let failed = 0
  for (const node of Object.values(map.nodes)) {
    if (inside.has(node.id) || !node.agent || !calling.has(node.agent.state)) continue
    if (node.agent.state === "failed") failed += 1
    else waiting += 1
  }
  return { waiting, failed }
}

export const crumbs = (path: string[], room: number): (string | null)[] =>
  path.length <= room ? path : [path[0], null, ...path.slice(path.length - (room - 2))]

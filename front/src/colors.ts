import type { GroupColor, MindMap } from "./core"

export const hashOf = (text: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

const isProject = (map: MindMap, id: string): boolean => id !== map.rootId && map.nodes[id]?.parent === map.rootId

export const projectOf = (map: MindMap, id: string): string | null => {
  for (let each: string | null = id; each !== null && map.nodes[each]; each = map.nodes[each].parent) if (isProject(map, each)) return each
  return null
}

export const projectColors = (map: MindMap, size: number): Record<string, number> => {
  const colors: Record<string, number> = Object.create(null)
  const taken = new Set<number>()
  const projects = Object.values(map.nodes).flatMap((node) => (node.parent === map.rootId ? [node.id] : [])).sort()
  for (const project of projects) {
    const order = Array.from({ length: size }, (_, step) => (hashOf(project) + step) % size)
    colors[project] = order.find((color) => !taken.has(color)) ?? order[0] ?? hashOf(project) % size
    taken.add(colors[project])
  }
  return colors
}

export const groupColorNames: Record<GroupColor, string> = {
  red: "Vermelho",
  orange: "Laranja",
  yellow: "Amarelo",
  green: "Verde",
  teal: "Turquesa",
  blue: "Azul",
  purple: "Roxo",
  pink: "Rosa",
}

export const colorable = (map: MindMap, id: string): boolean => {
  const node = map.nodes[id]
  return node !== undefined && node.parent !== null
}

export const dotShown = (map: MindMap, id: string): boolean =>
  colorable(map, id) && (map.nodes[id].parent === map.rootId || map.nodes[id].color !== undefined)

export const toneOf = (
  map: MindMap,
  id: string,
  auto: Record<string, number>,
  palette: readonly string[],
  groups: Record<GroupColor, string>,
): string | null => {
  let fallback: string | null = null
  for (let each: string | null = id; each !== null && map.nodes[each]; each = map.nodes[each].parent) {
    const node = map.nodes[each]
    if (node.color) return groups[node.color]
    if (fallback === null && isProject(map, each) && auto[each] !== undefined) fallback = palette[auto[each]]
  }
  return fallback
}

import type { MindMap } from "./core"

export const flowEdges = (real: MindMap, visible: MindMap, up: (id: string) => string | null = (id) => real.nodes[id]?.parent ?? null): Set<string> => {
  const edges = new Set<string>()
  for (const node of Object.values(real.nodes)) {
    if (node.agent?.state !== "working") continue
    let end: string | null = node.id
    while (end !== null && !visible.nodes[end]) end = up(end)
    for (let each = end; each !== null && visible.nodes[each]?.parent != null && !edges.has(each); each = visible.nodes[each].parent) edges.add(each)
  }
  return edges
}

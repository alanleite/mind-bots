import { t } from "./i18n"
import type { MapNode, MindMap } from "./core"
import { failedAlone, isSectionId, sectionOwner, type Tally } from "./filters"

type Sections = Readonly<Record<string, Tally>>

export type Virtual =
  | ({ type: "section"; owner: string } & Tally)
  | { type: "shelf"; count: number }
  | { type: "shelved"; id: string; inside: number; from: string; what: string }

export type View = {
  map: MindMap
  virtual: Record<string, Virtual>
  hidden: Record<string, number>
  expandable: Set<string>
}

export const shelfId = "shelf:"
export const shelvedId = (id: string): string => `shelved:${id}`

export type Shelved = { node: MapNode; inside: number; from: string; what: string }

const titled = (node: MapNode): string => node.title.trim() || t("viewTree.untitled")

export const originOf = (map: MindMap, id: string, keep = 2): string => {
  const names: string[] = []
  for (let at = map.nodes[id]?.parent ?? null; at !== null && at !== map.rootId && map.nodes[at]; at = map.nodes[at].parent) names.unshift(titled(map.nodes[at]))
  return names.length > keep ? `… › ${names.slice(-keep).join(" › ")}` : names.join(" › ")
}

export const whatOf = (map: MindMap, node: MapNode): string =>
  node.agent ? (node.agent.owner !== undefined ? t("viewTree.whatSubagent") : t("viewTree.whatSession")) : node.parent === map.rootId ? t("viewTree.whatProject") : t("viewTree.whatIdea")

const ownerOfVirtual = (id: string): string | null => (isSectionId(id) ? sectionOwner(id) : null)

export const kidsOf = (map: MindMap): ((id: string) => MapNode[]) => {
  const index = new Map<string, MapNode[]>()
  for (const node of Object.values(map.nodes)) {
    if (node.parent === null) continue
    const list = index.get(node.parent)
    if (list) list.push(node)
    else index.set(node.parent, [node])
  }
  for (const list of index.values()) list.sort((a, b) => a.order - b.order)
  return (id) => index.get(id) ?? []
}

const below = (kids: (id: string) => MapNode[], id: string, sections: Sections): number =>
  kids(id).reduce((sum, child) => sum + (Object.hasOwn(sections, child.id) ? 0 : 1) + below(kids, child.id, sections), 0)

export const belowBySide = (map: MindMap, id: string, sideOf: (id: string) => "left" | "right", sections: Sections = {}): { left: number; right: number } => {
  const kids = kidsOf(map)
  const count = { left: 0, right: 0 }
  for (const kid of kids(id)) count[sideOf(kid.id)] += (Object.hasOwn(sections, kid.id) ? 0 : 1) + below(kids, kid.id, sections)
  return count
}

export const buildView = (
  real: MindMap,
  collapsed: ReadonlySet<string>,
  openGroups: ReadonlySet<string>,
  closedSides: ReadonlySet<"left" | "right"> = new Set(),
  sideOf: (id: string) => "left" | "right" = () => "right",
  sections: Sections = {},
  shelved: readonly Shelved[] = [],
): View => {
  const nodes: Record<string, MapNode> = {}
  const virtual: Record<string, Virtual> = Object.create(null)
  const hidden: Record<string, number> = Object.create(null)
  const expandable = new Set<string>()
  const childrenOf = kidsOf(real)

  const shelve = (kids: MapNode[]) => {
    nodes[shelfId] = { id: shelfId, parent: real.rootId, order: (kids.length ? kids[kids.length - 1].order : 0) + 2, title: t("viewTree.shelf") }
    virtual[shelfId] = { type: "shelf", count: shelved.length }
    expandable.add(shelfId)
    if (!openGroups.has(shelfId)) {
      hidden[shelfId] = shelved.length
      return
    }
    shelved.forEach(({ node, inside, from, what }, index) => {
      const sid = shelvedId(node.id)
      nodes[sid] = { id: sid, parent: shelfId, order: index, title: node.title }
      virtual[sid] = { type: "shelved", id: node.id, inside, from, what }
    })
  }

  const visit = (id: string) => {
    const node = real.nodes[id]
    nodes[id] = node
    const section = Object.hasOwn(sections, id) ? sections[id] : undefined
    if (section && node.parent !== null) virtual[id] = { type: "section", owner: node.parent, ...section }
    const all = childrenOf(id)
    if (all.length > 0) expandable.add(id)
    if (collapsed.has(id)) {
      hidden[id] = below(childrenOf, id, sections)
      return
    }
    const atRoot = id === real.rootId && closedSides.size > 0
    const kids = atRoot ? all.filter((kid) => !closedSides.has(sideOf(kid.id))) : all
    if (atRoot) {
      const count = belowBySide(real, id, sideOf, sections)
      const shut = [...closedSides].reduce((sum, side) => sum + count[side], 0)
      if (shut > 0) hidden[id] = shut
    }
    kids.forEach((kid) => visit(kid.id))
    if (id === real.rootId && shelved.length > 0 && !(atRoot && closedSides.has("right"))) shelve(kids)
  }
  visit(real.rootId)
  return { map: { rootId: real.rootId, nodes }, virtual, hidden, expandable }
}

export const nearestVisible = (view: View, real: MindMap, id: string | null, up?: (id: string) => string | null | undefined): string => {
  let current: string | null = id
  while (current !== null) {
    if (view.map.nodes[current]) return current
    const placed = up?.(current)
    current = placed !== undefined ? placed : real.nodes[current] ? real.nodes[current].parent : ownerOfVirtual(current)
  }
  return real.rootId
}

const busy = new Set(["working", "waiting_user"])

export const quietBranches = (map: MindMap, lively: (id: string) => boolean = () => false): string[] => {
  const kids: Record<string, string[]> = Object.create(null)
  for (const node of Object.values(map.nodes)) if (node.parent !== null) (kids[node.parent] ??= []).push(node.id)
  const order: string[] = []
  const stack = [map.rootId]
  while (stack.length) {
    const id = stack.pop()!
    order.push(id)
    stack.push(...(kids[id] ?? []))
  }
  const active: Record<string, boolean> = Object.create(null)
  const quiet: string[] = []
  for (const id of order.reverse()) {
    const below = (kids[id] ?? []).some((kid) => active[kid]) || lively(id)
    active[id] = below || busy.has(map.nodes[id].agent?.state ?? "") || failedAlone(map.nodes[id].agent)
    if (!below && kids[id] && id !== map.rootId) quiet.push(id)
  }
  return quiet
}

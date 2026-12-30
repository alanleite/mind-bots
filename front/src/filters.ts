import { t } from "./i18n"
import type { Agent, MapNode, MindMap } from "./core"

export type Filters = { dynamic: boolean; old: boolean; weeks: number; silent: boolean }

export const defaultFilters: Filters = { dynamic: true, old: true, weeks: 3, silent: true }

export type Overrides = {
  old: ReadonlyMap<string, boolean>
  silent?: ReadonlyMap<string, boolean>
  keep?: string | null
}

export type Toggle = { count: number; hidden: boolean }

export type Tally = { total: number; working: number; needs: number }

export type Filtered = {
  map: MindMap
  donos: Record<string, string>
  sections: Record<string, Tally>
  alerts: Record<string, Tally>
  old: Record<string, Toggle>
  silent: Record<string, Toggle>
  moved: ReadonlySet<string>
  hidden: { dynamic: number; old: number; silent: number }
  waiting: Record<string, number>
}

const sectionPrefix = "subs:"

export const sectionId = (owner: string): string => `${sectionPrefix}${owner}`

export const isSectionId = (id: string): boolean => id.startsWith(sectionPrefix)

export const sectionOwner = (id: string): string => id.slice(sectionPrefix.length)

export const lastActivityOf = (agent: Agent): number | undefined => {
  const value = agent.harness?.lastActivity
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export const parseFilters = (raw: string | null): Filters => {
  try {
    const data = JSON.parse(raw ?? "") as Partial<Filters>
    const weeks = Number(data.weeks)
    return {
      dynamic: typeof data.dynamic === "boolean" ? data.dynamic : defaultFilters.dynamic,
      old: typeof data.old === "boolean" ? data.old : defaultFilters.old,
      weeks: Number.isInteger(weeks) && weeks >= 1 && weeks <= 52 ? weeks : defaultFilters.weeks,
      silent: typeof data.silent === "boolean" ? data.silent : defaultFilters.silent,
    }
  } catch {
    return defaultFilters
  }
}

export const failedAlone = (agent: Pick<Agent, "state" | "owner" | "harness"> | undefined): boolean =>
  agent !== undefined && agent.state === "failed" && agent.owner === undefined && agent.harness?.parent === undefined

export const needsUser = (agent: Agent | undefined): boolean =>
  agent !== undefined && (agent.state === "waiting_user" || failedAlone(agent) || (agent.pending?.length ?? 0) > 0)

export const asksUser = (agent: Agent | undefined): boolean => agent !== undefined && (agent.state === "waiting_user" || (agent.pending?.length ?? 0) > 0)

const busy = (node: MapNode): boolean => node.agent !== undefined && (node.agent.state === "working" || needsUser(node.agent))

export const creatorRef = (agent: Agent): string | undefined => {
  if (agent.owner !== undefined) return agent.owner
  if (agent.harness?.parent !== undefined) return agent.harness.parent
  if (agent.harness?.interaction?.human === true) return undefined
  return agent.harness?.createdBy?.kind === "session" ? agent.harness.createdBy.ref : undefined
}

export const isSilent = (node: MapNode): boolean =>
  node.agent !== undefined &&
  node.agent.role !== "subagent" &&
  node.agent.owner === undefined &&
  node.agent.harness?.parent === undefined &&
  node.agent.harness?.createdBy?.kind !== "session" &&
  node.agent.harness?.interaction?.human === false

const ownRefs = (node: MapNode): boolean => (node.references ?? []).some((reference) => reference.origin !== "harness")

type Kids = Record<string, MapNode[]>

const kidsOf = (map: MindMap): Kids => {
  const kids: Kids = Object.create(null)
  for (const node of Object.values(map.nodes)) if (node.parent !== null) (kids[node.parent] ??= []).push(node)
  for (const list of Object.values(kids)) list.sort((a, b) => a.order - b.order)
  return kids
}

const subtree = (map: MindMap, kids: Kids, id: string): MapNode[] => [map.nodes[id], ...(kids[id] ?? []).flatMap((child) => subtree(map, kids, child.id))]

const inPlace = (map: MindMap, node: MapNode): boolean => {
  const parent = node.parent === null ? undefined : map.nodes[node.parent]
  if (!parent || !node.agent) return false
  const facts = node.agent.harness
  if (facts?.parent) return parent.agent?.ref === facts.parent
  if (!facts?.group) return parent.id === `provider:${node.agent.provider}` || parent.title === node.agent.provider
  return !parent.agent && parent.folder !== undefined && (parent.folder === facts.group.key || parent.folder === facts.folder)
}

const donosOf = (map: MindMap, kids: Kids): Record<string, string> => {
  const byRef = new Map<string, string>()
  for (const node of Object.values(map.nodes)) if (node.agent) byRef.set(node.agent.ref, node.id)
  const dono: Record<string, string> = Object.create(null)
  for (const node of Object.values(map.nodes)) {
    const ref = node.agent ? creatorRef(node.agent) : undefined
    const id = ref === undefined ? undefined : byRef.get(ref)
    if (id !== undefined && id !== node.id && !map.nodes[sectionId(id)]) dono[node.id] = id
  }
  const up = (id: string): string | null => dono[id] ?? map.nodes[id]?.parent ?? null
  for (const id of Object.keys(dono)) {
    const seen = new Set<string>()
    for (let at = up(id); at !== null && !seen.has(at); at = up(at)) {
      if (at === id) {
        delete dono[id]
        break
      }
      seen.add(at)
    }
  }
  const pinned: Record<string, boolean> = Object.create(null)
  const pin = (id: string): boolean =>
    (pinned[id] ??= ownRefs(map.nodes[id]) || (kids[id] ?? []).some((kid) => dono[kid.id] === undefined || pin(kid.id)))
  for (const id of Object.keys(dono)) if (pin(id)) delete dono[id]
  return dono
}

const exposed = (map: MindMap, dono: Record<string, string>): Set<string> => {
  const out = new Set<string>()
  for (const id of Object.keys(dono)) {
    if (!asksUser(map.nodes[id].agent)) continue
    for (let at: string | null = id; at !== null && dono[at] !== undefined && !out.has(at); at = map.nodes[at].parent) out.add(at)
  }
  return out
}

const sectioned = (map: MindMap, kids: Kids, dono: Record<string, string>): MindMap => {
  const nodes: Record<string, MapNode> = { ...map.nodes }
  const out = exposed(map, dono)
  for (const [id, owner] of Object.entries(dono)) {
    const sid = sectionId(owner)
    const order = Math.max(0, ...(kids[owner] ?? []).filter((kid) => dono[kid.id] === undefined).map((kid) => kid.order)) + 1
    if (out.has(id)) {
      if (map.nodes[id].parent === owner) nodes[id] = { ...map.nodes[id], order: order - 0.5 + map.nodes[id].order / 1e6 }
      continue
    }
    nodes[sid] ??= { id: sid, parent: owner, order, title: t("filters.subagents") }
    nodes[id] = { ...map.nodes[id], parent: sid }
    delete nodes[id].side
  }
  return { ...map, nodes }
}

const tallies = (map: MindMap, dono: Record<string, string>): Record<string, Tally> => {
  const members: Record<string, string[]> = Object.create(null)
  for (const [id, owner] of Object.entries(dono)) (members[owner] ??= []).push(id)
  const memo: Record<string, Tally> = Object.create(null)
  const count = (owner: string): Tally =>
    (memo[sectionId(owner)] ??= (members[owner] ?? []).reduce<Tally>(
      (sum, id) => {
        const member = map.nodes[id].agent
        const below = members[id] ? count(id) : { total: 0, working: 0, needs: 0 }
        return {
          total: sum.total + 1 + below.total,
          working: sum.working + (member?.state === "working" && !needsUser(member) ? 1 : 0) + below.working,
          needs: sum.needs + (needsUser(member) ? 1 : 0) + below.needs,
        }
      },
      { total: 0, working: 0, needs: 0 },
    ))
  for (const owner of Object.keys(members)) count(owner)
  return memo
}

export const active = (tally: Tally | undefined): boolean => (tally?.working ?? 0) + (tally?.needs ?? 0) > 0

const onlyActive = (full: MindMap, kids: Kids, dono: Record<string, string>, sections: Record<string, Tally>): { map: MindMap; hidden: number } => {
  const memo: Record<string, boolean> = Object.create(null)
  const lively = (member: MapNode): boolean => (memo[member.id] ??= busy(member) || (kids[sectionId(member.id)] ?? []).some(lively))
  const nodes: Record<string, MapNode> = {}
  let hidden = 0
  for (const [id, node] of Object.entries(full.nodes)) {
    if (sections[id] !== undefined) continue
    if (dono[id] === undefined) nodes[id] = node
    else if (!isSectionId(node.parent ?? "")) nodes[id] = node.parent === dono[id] ? { ...node, order: node.order + 0.5 } : node
    else if (!lively(node)) hidden += 1
    else nodes[id] = { ...node, parent: dono[id], order: full.nodes[node.parent!].order + (kids[node.parent!] ?? []).indexOf(node) }
  }
  return { map: { ...full, nodes }, hidden }
}

const forgotten = (real: MindMap, tree: MindMap, kids: Kids, dono: Record<string, string>, sections: Record<string, Tally>, node: MapNode, cutoff: number): boolean => {
  if (!node.agent || dono[node.id] !== undefined || (node.references?.length ?? 0) > 0) return false
  const last = lastActivityOf(node.agent)
  if (last === undefined || last >= cutoff || !inPlace(real, real.nodes[node.id])) return false
  const below = subtree(tree, kids, node.id)
  if (below.some(busy)) return false
  return below.slice(1).every((child) => sections[child.id] !== undefined || (dono[child.id] !== undefined && (child.references?.length ?? 0) === 0))
}

const waitingOf = (map: MindMap): Record<string, number> => {
  const byRef = new Map<string, string>()
  for (const node of Object.values(map.nodes)) if (node.agent) byRef.set(node.agent.ref, node.id)
  const counts: Record<string, number> = Object.create(null)
  for (const node of Object.values(map.nodes)) {
    if (!asksUser(node.agent)) continue
    const seen = new Set([node.id])
    for (let ref = creatorRef(node.agent!); ref !== undefined; ) {
      const id = byRef.get(ref)
      if (id === undefined || seen.has(id)) break
      seen.add(id)
      counts[id] = (counts[id] ?? 0) + 1
      const owner = map.nodes[id].agent
      ref = owner ? creatorRef(owner) : undefined
    }
  }
  return counts
}

export const withoutArchived = (map: MindMap): MindMap => {
  if (!Object.values(map.nodes).some((node) => node.archived)) return map
  const gone: Record<string, boolean> = Object.create(null)
  const away = (id: string): boolean => (gone[id] ??= map.nodes[id].archived === true || (map.nodes[id].parent !== null && away(map.nodes[id].parent!)))
  return { ...map, nodes: Object.fromEntries(Object.entries(map.nodes).filter(([id]) => !away(id))) }
}

export const applyFilters = (whole: MindMap, filters: Filters, now: number, overrides: Overrides): Filtered => {
  const real = withoutArchived(whole)
  const realKids = kidsOf(real)
  const dono = donosOf(real, realKids)
  const full = Object.keys(dono).length ? sectioned(real, realKids, dono) : real
  const fullKids = Object.keys(dono).length ? kidsOf(full) : realKids
  const allSections = tallies(real, dono)
  const waiting = waitingOf(real)
  const alerts: Record<string, Tally> = Object.create(null)
  for (const [sid, tally] of Object.entries(allSections)) alerts[sectionOwner(sid)] = tally
  const hidden = { dynamic: 0, old: 0, silent: 0 }
  let tree = full
  if (!filters.dynamic && Object.keys(dono).length) {
    const kept = onlyActive(full, fullKids, dono, allSections)
    hidden.dynamic = kept.hidden
    tree = kept.map
  }
  const kids = tree === full ? fullKids : kidsOf(tree)
  const sections = filters.dynamic ? allSections : {}
  const removed = new Set<string>()
  const kept = new Set<string>()
  for (let id = overrides.keep ?? null; id !== null && tree.nodes[id]; id = tree.nodes[id].parent) kept.add(id)
  const old: Record<string, Toggle> = Object.create(null)
  const silent: Record<string, Toggle> = Object.create(null)
  const cutoff = now - filters.weeks * 7 * 24 * 60 * 60 * 1000
  const pins: Record<string, boolean> = Object.create(null)
  const pinned = (node: MapNode): boolean =>
    (pins[node.id] ??=
      busy(node) ||
      ownRefs(node) ||
      active(alerts[node.id]) ||
      (kids[node.id] ?? []).some((kid) => allSections[kid.id] === undefined && (!isSilent(kid) || pinned(kid))))
  const drop = (id: string) => subtree(tree, kids, id).forEach((node) => removed.add(node.id))
  const visit = (id: string) => {
    for (const child of kids[id] ?? []) {
      if (kept.has(child.id)) {
        visit(child.id)
        continue
      }
      if (isSilent(child) && !pinned(child)) {
        const override = overrides.silent?.get(id)
        if (filters.silent || override !== undefined) {
          const show = override ?? false
          const size = show ? 1 : subtree(tree, kids, child.id).filter(isSilent).length
          silent[id] = { count: (silent[id]?.count ?? 0) + size, hidden: !show }
          if (!show) {
            drop(child.id)
            hidden.silent += size
            continue
          }
          visit(child.id)
          continue
        }
      }
      if (forgotten(real, full, fullKids, dono, allSections, child, cutoff)) {
        const show = overrides.old.get(id) ?? !filters.old
        old[id] = { count: (old[id]?.count ?? 0) + 1, hidden: !show }
        if (!show) {
          drop(child.id)
          hidden.old += 1
          continue
        }
      }
      visit(child.id)
    }
  }
  visit(tree.rootId)
  const moved = new Set(Object.keys(dono).filter((id) => tree.nodes[id] && !removed.has(id)))
  const visibleSections: Record<string, Tally> = Object.assign(Object.create(null), Object.fromEntries(Object.entries(sections).filter(([sid]) => tree.nodes[sid] && !removed.has(sid))))
  if (removed.size === 0 && tree === real) return { map: real, donos: dono, sections: visibleSections, alerts, old, silent, moved, hidden, waiting }
  const map = removed.size === 0 ? tree : { ...tree, nodes: Object.fromEntries(Object.entries(tree.nodes).filter(([id]) => !removed.has(id))) }
  return { map, donos: dono, sections: visibleSections, alerts, old, silent, moved, hidden, waiting }
}

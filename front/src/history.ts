import { applyAction, childrenOf, type Action, type GroupColor, type MapNode, type MindMap, type Reference, type Side } from "./core"

export type Undo =
  | { type: "remove"; id: string }
  | { type: "title"; id: string; title: string; expected: string }
  | { type: "icon"; id: string; icon: string | null; expected: string | null }
  | { type: "link"; id: string; link: string | null; expected: string | null }
  | { type: "color"; id: string; color: GroupColor | null; expected: GroupColor | null }
  | { type: "followed"; id: string; followed: boolean }
  | { type: "archived"; id: string; archived: boolean }
  | {
      type: "layout"
      parents: Record<string, string>
      expected: Record<string, string>
      orders: Record<string, string[]>
      sides: Record<string, Side | null>
      expectedSides: Record<string, Side | null>
    }
  | { type: "unref"; id: string; target: string }
  | { type: "reref"; id: string; reference: Reference }
  | { type: "restore"; nodes: MapNode[]; orders: Record<string, string[]> }

export type Entry = { undo: Undo[]; redo: Action[] }

const orderOf = (map: MindMap, parent: string): string[] => childrenOf(map, parent).map((node) => node.id)

const subtreeNodes = (map: MindMap, id: string): MapNode[] => [
  map.nodes[id],
  ...childrenOf(map, id).flatMap((child) => subtreeNodes(map, child.id)),
]

const undoOf = (map: MindMap, action: Action, after: MindMap): Undo | null => {
  switch (action.type) {
    case "createNode":
      return { type: "remove", id: action.id }
    case "editTitle":
      return map.nodes[action.id] && map.nodes[action.id].title !== after.nodes[action.id].title
        ? { type: "title", id: action.id, title: map.nodes[action.id].title, expected: after.nodes[action.id].title }
        : null
    case "setIcon":
    case "removeIcon":
      return map.nodes[action.id]
        ? { type: "icon", id: action.id, icon: map.nodes[action.id].icon ?? null, expected: after.nodes[action.id].icon ?? null }
        : null
    case "setLink":
    case "removeLink":
      return map.nodes[action.id] && (map.nodes[action.id].link ?? null) !== (after.nodes[action.id].link ?? null)
        ? { type: "link", id: action.id, link: map.nodes[action.id].link ?? null, expected: after.nodes[action.id].link ?? null }
        : null
    case "setGroupColor":
    case "removeGroupColor":
      return map.nodes[action.id] && (map.nodes[action.id].color ?? null) !== (after.nodes[action.id].color ?? null)
        ? { type: "color", id: action.id, color: map.nodes[action.id].color ?? null, expected: after.nodes[action.id].color ?? null }
        : null
    case "followFolder":
    case "unfollowFolder":
      return map.nodes[action.id] && (map.nodes[action.id].followed === true) !== (after.nodes[action.id].followed === true)
        ? { type: "followed", id: action.id, followed: map.nodes[action.id].followed === true }
        : null
    case "archiveNode":
    case "restoreNode":
      return map.nodes[action.id] && (map.nodes[action.id].archived === true) !== (after.nodes[action.id].archived === true)
        ? { type: "archived", id: action.id, archived: map.nodes[action.id].archived === true }
        : null
    case "moveNode": {
      const node = map.nodes[action.id]
      if (!node || node.parent === null || !map.nodes[action.parent]) return null
      return {
        type: "layout",
        parents: { [action.id]: node.parent },
        expected: { [action.id]: action.parent },
        orders: { [node.parent]: orderOf(map, node.parent), [action.parent]: orderOf(map, action.parent) },
        sides: { [action.id]: node.side ?? null },
        expectedSides: { [action.id]: after.nodes[action.id]?.side ?? null },
      }
    }
    case "addReference": {
      const node = map.nodes[action.id]
      if (!node || node.references?.some((reference) => reference.target === action.reference.target)) return null
      return { type: "unref", id: action.id, target: action.reference.target }
    }
    case "removeReference": {
      const reference = map.nodes[action.id]?.references?.[action.index]
      return reference && reference.origin !== "harness" ? { type: "reref", id: action.id, reference } : null
    }
    case "removeNode": {
      const node = map.nodes[action.id]
      if (!node || node.parent === null) return null
      const nodes = subtreeNodes(map, action.id)
      if (nodes.some((candidate) => candidate.agent !== undefined)) return null
      return { type: "restore", nodes, orders: { [node.parent]: orderOf(map, node.parent) } }
    }
    default:
      return null
  }
}

const mergeLayout = (a: Undo & { type: "layout" }, b: Undo & { type: "layout" }): Undo => ({
  type: "layout",
  parents: { ...b.parents, ...a.parents },
  expected: { ...a.expected, ...b.expected },
  orders: { ...b.orders, ...a.orders },
  sides: { ...b.sides, ...a.sides },
  expectedSides: { ...a.expectedSides, ...b.expectedSides },
})

const confirmed = (action: Action, before: MindMap, after: MindMap): Action => {
  if (action.type !== "createNode" && action.type !== "moveNode") return action
  if (action.type === "moveNode" && before.nodes[action.id]?.parent === action.parent) return action
  const side = after.nodes[action.id]?.side
  return side && action.side === undefined ? { ...action, side } : action
}

export const confirmSide = (entry: Entry, id: string, side: Side): Entry => ({
  undo: entry.undo.map((item) =>
    item.type === "layout" && id in item.expectedSides ? { ...item, expectedSides: { ...item.expectedSides, [id]: side } } : item,
  ),
  redo: entry.redo.map((action) =>
    (action.type === "createNode" || action.type === "moveNode") && action.id === id && action.side !== undefined ? { ...action, side } : action,
  ),
})

export const entryOf = (map: MindMap, actions: Action[]): Entry | null => {
  const undo: Undo[] = []
  const redo: Action[] = []
  let current = map
  for (const action of actions) {
    const result = applyAction(current, action)
    if (!result.ok) return null
    const item = undoOf(current, action, result.map)
    if (item === null) return null
    redo.push(confirmed(action, current, result.map))
    current = result.map
    const last = undo[undo.length - 1]
    if (last && last.type === "layout" && item.type === "layout") undo[undo.length - 1] = mergeLayout(last, item)
    else undo.push(item)
  }
  return { undo, redo }
}

const run = (map: MindMap, actions: Action[]): { map: MindMap; actions: Action[] } => {
  let current = map
  const kept: Action[] = []
  for (const action of actions) {
    const result = applyAction(current, action)
    if (!result.ok) continue
    current = result.map
    kept.push(action)
  }
  return { map: current, actions: kept }
}

const reorder = (map: MindMap, parent: string, wanted: string[]): Action[] => {
  if (!map.nodes[parent]) return []
  const present = orderOf(map, parent).filter((id) => wanted.includes(id))
  const target = wanted.filter((id) => present.includes(id))
  const first = target.findIndex((id, index) => present[index] !== id)
  if (first < 0) return []
  return target.slice(first).map((id): Action => ({ type: "moveNode", id, parent }))
}

const planItem = (map: MindMap, item: Undo): Action[] => {
  switch (item.type) {
    case "remove":
      return map.nodes[item.id] && childrenOf(map, item.id).length === 0 ? [{ type: "removeNode", id: item.id }] : []
    case "title":
      return map.nodes[item.id]?.title === item.expected ? [{ type: "editTitle", id: item.id, title: item.title }] : []
    case "icon": {
      const node = map.nodes[item.id]
      if (!node || (node.icon ?? null) !== item.expected) return []
      if (item.icon !== null) return [{ type: "setIcon", id: item.id, icon: item.icon }]
      return node.icon === undefined ? [] : [{ type: "removeIcon", id: item.id }]
    }
    case "link": {
      const node = map.nodes[item.id]
      if (!node || (node.link ?? null) !== item.expected) return []
      if (item.link !== null) return [{ type: "setLink", id: item.id, link: item.link }]
      return node.link === undefined ? [] : [{ type: "removeLink", id: item.id }]
    }
    case "color": {
      const node = map.nodes[item.id]
      if (!node || (node.color ?? null) !== item.expected) return []
      if (item.color !== null) return [{ type: "setGroupColor", id: item.id, color: item.color }]
      return node.color === undefined ? [] : [{ type: "removeGroupColor", id: item.id }]
    }
    case "followed": {
      const node = map.nodes[item.id]
      if (!node || (node.followed === true) === item.followed) return []
      return [{ type: item.followed ? "followFolder" : "unfollowFolder", id: item.id }]
    }
    case "archived": {
      const node = map.nodes[item.id]
      if (!node || (node.archived === true) === item.archived) return []
      return [{ type: item.archived ? "archiveNode" : "restoreNode", id: item.id }]
    }
    case "layout": {
      const moves = Object.entries(item.parents)
        .filter(([id, parent]) => {
          const node = map.nodes[id]
          if (!node || !map.nodes[parent] || node.parent !== item.expected[id]) return false
          if ((node.side ?? null) !== item.expectedSides[id]) return false
          return node.parent !== parent || (item.sides[id] !== null && node.side !== item.sides[id])
        })
        .map(([id, parent]): Action => {
          const side = item.sides[id]
          return side && parent === map.rootId ? { type: "moveNode", id, parent, side } : { type: "moveNode", id, parent }
        })
      const moved = run(map, moves)
      const orders = Object.entries(item.orders).flatMap(([parent, wanted]) => reorder(moved.map, parent, wanted))
      return [...moved.actions, ...orders]
    }
    case "unref": {
      const index = map.nodes[item.id]?.references?.findIndex((reference) => reference.target === item.target && reference.origin === "user") ?? -1
      return index < 0 ? [] : [{ type: "removeReference", id: item.id, index, target: item.target }]
    }
    case "reref":
      return !map.nodes[item.id] || map.nodes[item.id].references?.some((reference) => reference.target === item.reference.target)
        ? []
        : [{ type: "addReference", id: item.id, reference: { ...item.reference, origin: "user" } }]
    case "restore": {
      const creations = item.nodes
        .filter((node) => !map.nodes[node.id] && node.parent !== null)
        .flatMap((node): Action[] => [
          {
            type: "createNode",
            id: node.id,
            parent: node.parent!,
            title: node.title,
            ...(node.side ? { side: node.side } : {}),
            ...(node.folder !== undefined ? { folder: node.folder } : {}),
            ...(node.followed ? { followed: true as const } : {}),
          },
          ...(node.icon !== undefined ? [{ type: "setIcon" as const, id: node.id, icon: node.icon }] : []),
          ...(node.link !== undefined ? [{ type: "setLink" as const, id: node.id, link: node.link }] : []),
          ...(node.color !== undefined ? [{ type: "setGroupColor" as const, id: node.id, color: node.color }] : []),
          ...(node.references ?? []).map((reference): Action => ({ type: "addReference", id: node.id, reference })),
        ])
      const created = run(map, creations)
      const orders = Object.entries(item.orders).flatMap(([parent, wanted]) => reorder(created.map, parent, wanted))
      return [...created.actions, ...orders]
    }
  }
}

export const planUndo = (map: MindMap, entry: Entry): Action[] => {
  let current = map
  const plan: Action[] = []
  for (const item of [...entry.undo].reverse()) {
    const step = run(current, planItem(current, item))
    current = step.map
    plan.push(...step.actions)
  }
  return plan
}

const covers = (map: MindMap, id: string, allowed: string[]): boolean =>
  subtreeNodes(map, id).every((node) => allowed.includes(node.id))

export const planRedo = (map: MindMap, entry: Entry): Action[] => {
  const restores = entry.undo.flatMap((item) => (item.type === "restore" ? [item] : []))
  return entry.redo.filter((action) => {
    if (action.type !== "removeNode" || !map.nodes[action.id]) return true
    const known = restores.find((item) => item.nodes[0]?.id === action.id)
    return known === undefined || covers(map, action.id, known.nodes.map((node) => node.id))
  })
}

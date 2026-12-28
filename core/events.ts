import { withNode, withoutSubtree, getNode } from "./map"
import type { MapEvent, MapNode, MindMap } from "./types"

const tidy = (node: MapNode): MapNode => {
  const { dismissedReferences, moreReferences, dismissedSessions, ...rest } = node
  return {
    ...rest,
    ...(dismissedReferences !== undefined && dismissedReferences.length > 0 ? { dismissedReferences } : {}),
    ...(dismissedSessions !== undefined && dismissedSessions.length > 0 ? { dismissedSessions } : {}),
    ...(moreReferences !== undefined && moreReferences > 0 ? { moreReferences } : {}),
  }
}

export const applyMapEvent = (map: MindMap, event: MapEvent): MindMap => {
  switch (event.type) {
    case "snapshot":
      return event.map
    case "nodeAdded":
      return withNode(map, event.node)
    case "nodeChanged": {
      const node = getNode(map.nodes, event.id)
      if (!node) return map
      const { icon, link, color, followed, agent, schedule, archived, ...rest } = event.changes
      const { agent: previous, color: hue, followed: watching, schedule: planned, archived: stored, link: linked, ...plain } = tidy({ ...node, ...rest })
      const pointed = link === null ? undefined : (link ?? linked)
      const kept = agent === null ? undefined : (agent ?? previous)
      const painted = color === null ? undefined : (color ?? hue)
      const watched = followed === null ? undefined : (followed ?? watching)
      const timed = schedule === null ? undefined : (schedule ?? planned)
      const shelved = archived === null ? undefined : (archived ?? stored)
      const merged = {
        ...plain,
        ...(kept === undefined ? {} : { agent: kept }),
        ...(painted === undefined ? {} : { color: painted }),
        ...(watched === undefined ? {} : { followed: watched }),
        ...(timed === undefined ? {} : { schedule: timed }),
        ...(shelved === undefined ? {} : { archived: shelved }),
        ...(pointed === undefined ? {} : { link: pointed }),
      }
      if (icon === undefined) return withNode(map, merged)
      if (icon === null) {
        const { icon: _removed, ...without } = merged
        return withNode(map, without)
      }
      return withNode(map, { ...merged, icon })
    }
    case "nodeMoved": {
      const node = getNode(map.nodes, event.id)
      if (!node) return map
      const { side: _side, ...rest } = node
      return withNode(map, { ...rest, parent: event.parent, order: event.order, ...(event.side ? { side: event.side } : {}) })
    }
    case "nodeRemoved":
      return getNode(map.nodes, event.id) ? withoutSubtree(map, event.id) : map
  }
}

export const applyMapEvents = (map: MindMap, events: MapEvent[]): MindMap =>
  events.reduce(applyMapEvent, map)

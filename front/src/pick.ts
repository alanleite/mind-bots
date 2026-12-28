import { applyAction, type MindMap } from "./core"

export const pickTargets = (map: MindMap, from: string): Set<string> =>
  new Set(Object.keys(map.nodes).filter((to) => to !== from && applyAction(map, { type: "moveAgent", id: from, to }).ok))

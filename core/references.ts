import type { MapNode, NodeChanges, Reference } from "./types"

export const referenceLimit = 12

const plain = ({ kind, title, target }: Reference) => ({ kind, title, target })

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])

export const userReference = (node: MapNode, reference: Reference): NodeChanges => {
  const references = node.references ?? []
  const added: Reference = { ...plain(reference), origin: "user" }
  const index = references.findIndex((other) => other.target === reference.target && other.origin !== "user")
  const next = index >= 0 ? references.map((other, i) => (i === index ? added : other)) : [...references, added]
  const dismissed = node.dismissedReferences ?? []
  const kept = dismissed.filter((target) => target !== reference.target)
  return { references: next, ...(kept.length !== dismissed.length ? { dismissedReferences: kept } : {}) }
}

export const withoutReference = (node: MapNode, index: number): NodeChanges => {
  const references = node.references ?? []
  const removed = references[index]!
  const dismissed = node.dismissedReferences ?? []
  return {
    references: references.filter((_, i) => i !== index),
    ...(dismissed.includes(removed.target) ? {} : { dismissedReferences: [...dismissed, removed.target] }),
  }
}

export const recognized = (node: MapNode, references: Reference[], rejected: string[]): NodeChanges | undefined => {
  const accepted = new Set(references.map((reference) => reference.target))
  const refused = new Set(rejected)
  const dismissed = new Set(node.dismissedReferences ?? [])
  const surviving = (node.references ?? []).filter((reference) => reference.origin === "user" || !refused.has(reference.target) || accepted.has(reference.target))
  let harness = surviving.filter((reference) => reference.origin === "harness").length
  const kept = surviving.map((reference): Reference => {
    if (reference.origin !== undefined) return reference
    const promoted = accepted.has(reference.target) && harness < referenceLimit
    if (promoted) harness += 1
    return { ...reference, origin: promoted ? "harness" : "user" }
  })
  const present = new Set(kept.map((reference) => reference.target))
  const fresh = references.filter((reference, index) => !present.has(reference.target) && !dismissed.has(reference.target) && references.findIndex((other) => other.target === reference.target) === index)
  const room = Math.max(0, referenceLimit - kept.filter((reference) => reference.origin === "harness").length)
  const added = fresh.slice(0, room).map((reference): Reference => ({ ...plain(reference), origin: "harness" }))
  const next = [...kept, ...added]
  const more = fresh.length - added.length
  const changes: NodeChanges = {
    ...(same(next, node.references) ? {} : { references: next }),
    ...(more === (node.moreReferences ?? 0) ? {} : { moreReferences: more }),
  }
  return Object.keys(changes).length > 0 ? changes : undefined
}

export const sessionMaterial = (from: MapNode, to: MapNode): { from: NodeChanges; to: NodeChanges } => {
  const carried = (from.references ?? []).filter((reference) => reference.origin === "harness")
  const dismissed = from.dismissedReferences ?? []
  const more = from.moreReferences ?? 0
  const blocked = new Set([...(to.dismissedReferences ?? []), ...(to.references ?? []).map((reference) => reference.target)])
  const arriving = carried.filter((reference) => !blocked.has(reference.target))
  const union = [...(to.dismissedReferences ?? []), ...dismissed.filter((target) => !(to.dismissedReferences ?? []).includes(target))]
  const sessions = from.dismissedSessions ?? []
  const allSessions = [...(to.dismissedSessions ?? []), ...sessions.filter((ref) => !(to.dismissedSessions ?? []).includes(ref))]
  return {
    from: {
      ...(carried.length > 0 ? { references: (from.references ?? []).filter((reference) => reference.origin !== "harness") } : {}),
      ...(dismissed.length > 0 ? { dismissedReferences: [] } : {}),
      ...(more > 0 ? { moreReferences: 0 } : {}),
      ...(sessions.length > 0 ? { dismissedSessions: [] } : {}),
    },
    to: {
      ...(arriving.length > 0 ? { references: [...(to.references ?? []), ...arriving] } : {}),
      ...(union.length !== (to.dismissedReferences ?? []).length ? { dismissedReferences: union } : {}),
      ...(allSessions.length !== (to.dismissedSessions ?? []).length ? { dismissedSessions: allSessions } : {}),
      ...(more !== (to.moreReferences ?? 0) ? { moreReferences: more } : {}),
    },
  }
}

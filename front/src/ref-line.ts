import type { MapNode, Reference } from "./core"

export const folderLimit = 28

export const shortFolder = (folder: string, limit = folderLimit): string => {
  if (folder.length <= limit) return folder
  const segments = folder.split("/").filter(Boolean)
  let tail = segments[segments.length - 1] ?? ""
  for (let index = segments.length - 2; index >= 0 && `…/${segments[index]}/${tail}`.length <= limit; index--) tail = `${segments[index]}/${tail}`
  return `…/${tail}`
}

export const refLine = (reference: Pick<Reference, "kind" | "title">): { name: string; folder: string } => {
  if (reference.kind !== "file") return { name: reference.title, folder: "" }
  const path = reference.title.replace(/\/+$/, "")
  const cut = path.lastIndexOf("/")
  if (cut < 0) return { name: path || reference.title, folder: "" }
  return { name: path.slice(cut + 1), folder: shortFolder(path.slice(0, cut) || "/") }
}

export const restoredReference = (target: string): Reference => {
  if (!/^https?:\/\//i.test(target)) return { kind: "file", title: target, target }
  const title = target.replace(/^https?:\/\//i, "").replace(/\/$/, "")
  return { kind: "link", title: title.trim() ? title : target, target }
}

export const opens = (reference: Reference): boolean => reference.kind === "link" && /^https?:\/\//i.test(reference.target)

export type NodeRefs = {
  items: { reference: Reference; index: number; hand: boolean }[]
  gone: Reference[]
  more: number
}

export const referencesOf = (node: MapNode): NodeRefs => ({
  items: (node.references ?? []).map((reference, index) => ({ reference, index, hand: reference.origin === "user" && node.agent !== undefined })),
  gone: (node.dismissedReferences ?? []).map(restoredReference),
  more: node.moreReferences ?? 0,
})

export const hasReferences = (node: MapNode): boolean => {
  const refs = referencesOf(node)
  return refs.items.length > 0 || refs.gone.length > 0 || refs.more > 0
}

export const resolvePath = (path: string, folder: string | undefined): string => {
  if (!folder || path.startsWith("/") || path.startsWith("~") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\")) return path
  const drive = /^([a-z]:)[\\/]/i.exec(folder)?.[1]
  const sep = drive && folder.includes("\\") ? "\\" : "/"
  const segments: string[] = []
  for (const segment of `${drive ? folder.slice(drive.length) : folder}/${path}`.split(/[\\/]/)) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") segments.pop()
    else segments.push(segment)
  }
  return `${drive ?? ""}${sep}${segments.join(sep)}`
}

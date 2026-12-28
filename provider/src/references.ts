import { applyAgentEvent, findByAgentRef } from "../../core/index"
import type { MindMap, Reference } from "../../core/index"
import type { AgentEvent } from "./contract"

export type Mention = { reference: Reference; at: number; counted: boolean }

export type Recognition = { references: Reference[]; rejected: string[] }

export const sentLimit = 200

const fence = /^\s*(?:>\s*)*(`{3,}|~{3,})/

export const textParts = (text: string): { prose: string; code: string } => {
  const prose: string[] = []
  const code: string[] = []
  let open: string | undefined
  for (const line of text.split("\n")) {
    const mark = line.match(fence)?.[1]
    if (mark && open === undefined) open = mark
    else if (mark && mark[0] === open![0] && mark.length >= open!.length && line.replace(/^\s*(?:>\s*)*/, "").trim() === mark) open = undefined
    else (open === undefined ? prose : code).push(line)
  }
  return { prose: prose.join("\n"), code: code.join("\n") }
}

const balanced = (url: string) => {
  let trimmed = url.replace(/[.,;:!?*_]+$/, "")
  while (trimmed.endsWith(")") && (trimmed.match(/\(/g) ?? []).length < (trimmed.match(/\)/g) ?? []).length) trimmed = trimmed.slice(0, -1).replace(/[.,;:!?*_]+$/, "")
  return trimmed
}

export const linksIn = (text: string): string[] =>
  [...text.matchAll(/https?:\/\/[^\s<>"'`\[\]{}|\\^]+/g)].map((match) => balanced(match[0])).filter((url) => url.length > "https://x".length)

const whole = (url: string) => !url.includes("…")

export const linkKey = (url: string): string => {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`
  } catch {
    return url
  }
}

export const linkReference = (url: string): Reference => ({ kind: "link", title: url.replace(/^https?:\/\//, "").slice(0, 80), target: url })

const inlineCode = /`([^`\n]+)`/g

const named = /[^/.][^/]*\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}$/

const pathLike = (token: string, spaced = false) =>
  !token.includes("://") &&
  !token.startsWith("-") &&
  token.length < 400 &&
  named.test(token) &&
  (spaced ? /^(~|\.{1,2})?\/?[^/]+(\/[^/]+)*$/.test(token) && token.includes("/") : /^(~|\.{1,2})?\/?([^\s/]+\/)*[^\s/]+$/.test(token) && !/^\.+$/.test(token))

const located = (token: string) => token.replace(/#L\d+(-L?\d+)?$/, "").replace(/(:\d+){1,2}$/, "")

export const pathsIn = (prose: string): string[] => {
  const spans = [...prose.matchAll(inlineCode)].map((match) => match[1]!.trim())
  const loose = prose
    .replace(inlineCode, " ")
    .split(/[\s()[\]<>"'`|*]+/)
    .map((token) => token.replace(/[.,;:!?]+$/, ""))
  return [...spans.map(located).filter((span) => pathLike(span, /\s/.test(span))), ...loose.map(located).filter((token) => pathLike(token))]
}

export const homeOf = (directory: string) => directory.match(/^(\/Users\/[^/]+|\/home\/[^/]+)/)?.[1]

const normalized = (path: string) => {
  const segments: string[] = []
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") segments.pop()
    else segments.push(segment)
  }
  return `/${segments.join("/")}`
}

export const absolutePath = (path: string, directory: string): string | undefined => {
  if (path.startsWith("~/")) {
    const home = homeOf(directory)
    return home === undefined ? undefined : normalized(home + path.slice(1))
  }
  return normalized(path.startsWith("/") ? path : `${directory}/${path}`)
}

export const fileReference = (path: string, directory: string): Reference => {
  const target = absolutePath(path, directory) ?? path
  const base = `${normalized(directory)}/`
  return { kind: "file", title: target.startsWith(base) ? target.slice(base.length) : target, target }
}

export const textMentions = (text: string, at: number, directory: string): Mention[] => {
  const { prose, code } = textParts(text)
  return [
    ...linksIn(prose).map((url) => ({ reference: linkReference(url), at, counted: whole(url) })),
    ...linksIn(code).map((url) => ({ reference: linkReference(url), at, counted: false })),
    ...pathsIn(prose).flatMap((path) => (absolutePath(path, directory) === undefined ? [] : [{ reference: fileReference(path, directory), at, counted: true }])),
  ]
}

export const fileCandidates = (mentions: Mention[]): string[] => [
  ...new Set(
    mentions
      .filter((mention) => mention.counted && mention.reference.kind === "file")
      .sort((a, b) => b.at - a.at)
      .map((mention) => mention.reference.target),
  ),
]

export const recognize = (mentions: Mention[], exists: (target: string) => boolean | undefined): Recognition => {
  const chosen = new Map<string, { reference: Reference; at: number }>()
  const unknown = new Set(mentions.filter((mention) => mention.counted && mention.reference.kind === "file" && exists(mention.reference.target) === undefined).map((mention) => mention.reference.target))
  for (const mention of [...mentions].sort((a, b) => a.at - b.at)) {
    if (!mention.counted || (mention.reference.kind === "file" && exists(mention.reference.target) !== true)) continue
    const key = mention.reference.kind === "link" ? linkKey(mention.reference.target) : mention.reference.target
    const current = chosen.get(key)
    chosen.set(key, { reference: current?.reference ?? mention.reference, at: mention.at })
  }
  const references = [...chosen.values()].sort((a, b) => b.at - a.at).map((entry) => entry.reference)
  const accepted = new Set(references.map((reference) => reference.target))
  return { references, rejected: [...new Set(mentions.map((mention) => mention.reference.target))].filter((target) => !accepted.has(target) && !unknown.has(target)) }
}

export const recognitionEvent = (map: MindMap, sessionRef: string, recognition: Recognition): AgentEvent | undefined => {
  const node = findByAgentRef(map, sessionRef)
  if (!node?.agent) return undefined
  const present = new Set((node.references ?? []).map((reference) => reference.target))
  const known = new Map([...(node.dismissedReferences ?? []), ...present].map((target) => [linkKey(target), target]))
  const spelled = recognition.references.map((reference) => {
    const target = reference.kind === "link" && !present.has(reference.target) ? (known.get(linkKey(reference.target)) ?? reference.target) : reference.target
    return target === reference.target ? reference : { ...reference, target }
  })
  const references = spelled.filter((reference, index) => index < sentLimit || present.has(reference.target))
  const sent = new Set(references.map((reference) => reference.target))
  const keys = new Set(references.filter((reference) => reference.kind === "link").map((reference) => linkKey(reference.target)))
  const doubles = [...present].filter((target) => !sent.has(target) && /^https?:\/\//.test(target) && keys.has(linkKey(target)))
  const rejected = [...new Set([...recognition.rejected.filter((target) => present.has(target) && !sent.has(target)), ...doubles])]
  const event: AgentEvent = { type: "agentReferencesChanged", agentRef: sessionRef, references, ...(rejected.length > 0 ? { rejected } : {}) }
  const applied = applyAgentEvent(map, event)
  return applied.ok && applied.events.length > 0 ? event : undefined
}

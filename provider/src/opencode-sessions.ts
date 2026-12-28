import { folderHome, inMapOrder } from "../../core/index"
import type { Action, MindMap } from "../../core/index"
import { fileReference, textMentions, type Mention } from "./references"
import { folderNodeId, type SessionGroup, type SessionHint } from "./sessions"
import { modelInUse, type HarnessModel } from "./translate"
import { mcpError, mcpStates, type McpServer, type McpState, type SkillInfo } from "./provider"

export type SessionInfo = {
  id: string
  parentID?: string
  projectID: string
  model?: HarnessModel
  title?: string
  time: { created?: number; updated: number; viewed?: number }
  location: { directory: string }
}

export const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

const suffix = (path: string, segments: number) => path.split("/").filter(Boolean).slice(-segments).join("/") || path

const distinguishing = (paths: string[]): Record<string, string> => {
  const depth = Math.max(...paths.map((path) => path.split("/").filter(Boolean).length))
  for (let segments = 2; segments <= depth; segments++) {
    const names = paths.map((path) => suffix(path, segments))
    if (new Set(names).size === names.length) return Object.fromEntries(paths.map((path, index) => [path, names[index]!]))
  }
  return Object.fromEntries(paths.map((path) => [path, path]))
}

export const projectFacts = (canonical: string): SessionGroup => ({ key: canonical, title: folderName(canonical) })

export const missingLocation = (status: number, body: string): string | undefined => {
  if (status !== 404) return undefined
  try {
    const parsed = JSON.parse(body)
    return parsed?._tag === "LocationNotFoundError" && typeof parsed.location?.directory === "string" ? parsed.location.directory : undefined
  } catch {
    return undefined
  }
}

export const locationGone = (directory: string) => `the session's folder no longer exists in the harness: ${directory}`

export const projectGroup = (map: MindMap, canonical: string): { group: SessionGroup; renames: Action[] } => {
  const group = projectFacts(canonical)
  const { key, title: plain } = group
  if (folderHome(map, key)) return { group, renames: [] }
  const clashing = inMapOrder(map).filter((node) => !node.agent && node.folder !== undefined && node.folder !== key && folderName(node.folder) === plain)
  if (clashing.length === 0) return { group, renames: [] }
  const names = distinguishing([...new Set(clashing.map((node) => node.folder!)), canonical])
  const renames: Action[] = clashing.filter((node) => node.title === plain).map((node): Action => ({ type: "editTitle", id: node.id, title: names[node.folder!]! }))
  return { group, renames: [...renames, { type: "editTitle", id: folderNodeId(map, key), title: names[canonical]! }] }
}

export const sessionHint = (session: SessionInfo, group: SessionGroup, spawner?: string): SessionHint => {
  const creator = session.parentID ?? spawner
  return {
    ref: session.id,
    title: session.title,
    ...(session.model ? modelInUse(session.model) : {}),
    parentRef: session.parentID,
    parentFixed: session.parentID !== undefined,
    group,
    folder: session.location.directory,
    lastActivity: session.time.updated,
    ...(creator !== undefined ? { createdBy: { kind: "session" as const, ref: creator } } : {}),
    interaction: { human: session.time.viewed !== undefined, ...(session.time.viewed !== undefined ? { viewedAt: session.time.viewed } : {}) },
  }
}

const sessionIds = /ses_[A-Za-z0-9]{20,}/g

export const mentionsIn = (part: Record<string, any>): string[] =>
  part?.type !== "tool" ? [] : [...new Set(JSON.stringify([part.state?.content ?? null, part.state?.metadata ?? null]).match(sessionIds) ?? [])]

export const spawnedWithin = (createdAt: number | undefined, start: number, end = start) =>
  createdAt !== undefined && createdAt >= start - 5_000 && createdAt <= end + 5_000

export const otherMentions = (mentions: string[], self: string): string[] => mentions.filter((ref) => ref !== self)

export const possibleCreators = (createdAt: number | undefined, mentions: { by: string; at: number; until: number }[]): string[] => [
  ...new Set(mentions.filter((mention) => spawnedWithin(createdAt, mention.at, mention.until)).map((mention) => mention.by)),
]

export const soleCreator = (createdAt: number | undefined, mentions: { by: string; at: number; until: number }[]): string | undefined => {
  const creators = possibleCreators(createdAt, mentions)
  return creators.length === 1 ? creators[0] : undefined
}

export const isRecent = (session: SessionInfo, running: Set<string>, now: number, days: number) =>
  running.has(session.id) || session.time.updated >= now - days * 86_400_000

export const parentsFirst = (sessions: SessionInfo[]): SessionInfo[] => {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const done = new Set<string>()
  const ordered: SessionInfo[] = []
  const visit = (session: SessionInfo) => {
    if (done.has(session.id)) return
    done.add(session.id)
    const parent = session.parentID === undefined ? undefined : byId.get(session.parentID)
    if (parent) visit(parent)
    ordered.push(session)
  }
  sessions.forEach(visit)
  return ordered
}

export const toolPaths = (input: unknown): string[] => {
  if (typeof input !== "object" || input === null) return []
  const record = input as Record<string, unknown>
  if (Array.isArray(record.paths)) return record.paths.filter((path): path is string => typeof path === "string" && path !== "")
  const path = record.path ?? record.filePath ?? record.file_path
  if (typeof path === "string" && path !== "") return [path]
  const patch = record.patch ?? record.patchText ?? record.input
  if (typeof patch !== "string") return []
  return [...patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map((match) => match[1]!.trim())
}

export const slimMessage = (message: Record<string, any>): Record<string, any> => ({
  type: message.type,
  ...(typeof message.time?.created === "number" ? { time: { created: message.time.created } } : {}),
  ...(typeof message.text === "string" ? { text: message.text } : {}),
  ...(Array.isArray(message.content)
    ? {
        content: message.content.flatMap((part: Record<string, any>): Record<string, unknown>[] =>
          part?.type === "text" && typeof part.text === "string"
            ? [{ type: "text", text: part.text }]
            : part?.type === "tool"
              ? [
                  {
                    type: "tool",
                    name: part.name,
                    state: { status: part.state?.status, input: { paths: toolPaths(part.state?.input) } },
                    mentions: mentionsIn(part),
                    at: typeof part.time?.created === "number" ? part.time.created : message.time?.created,
                    until: typeof part.time?.completed === "number" ? part.time.completed : undefined,
                  },
                ]
              : [],
        ),
      }
    : {}),
})

export const sessionMentions = (messages: Record<string, any>[], directory: string): Mention[] =>
  messages.flatMap((message, at): Mention[] => {
    if (message.type === "user") return typeof message.text === "string" ? textMentions(message.text, at, directory) : []
    if (message.type !== "assistant" || !Array.isArray(message.content)) return []
    return message.content.flatMap((part: Record<string, any>): Mention[] => {
      if (part?.type === "text" && typeof part.text === "string") return textMentions(part.text, at, directory)
      if (part?.type === "tool") return toolPaths(part.state?.input).map((path) => ({ reference: fileReference(path, directory), at, counted: false }))
      return []
    })
  })

export const commandPrefix = "command:"

export const skillList = (skills: { id: string; name: string; description?: string }[], commands: { name: string; description?: string }[]): SkillInfo[] => [
  ...skills.map((skill): SkillInfo => ({ ref: skill.id, title: skill.name, ...(skill.description ? { description: skill.description } : {}), kind: "skill" })),
  ...commands.map((command): SkillInfo => ({ ref: `${commandPrefix}${command.name}`, title: command.name, ...(command.description ? { description: command.description } : {}), kind: "command" })),
]

export const mcpList = (servers: { name: string; title?: string; status: { status: string; error?: string } }[]): McpServer[] =>
  servers.map((server): McpServer => {
    const status = server.status?.status
    const known = (mcpStates as readonly string[]).includes(status) ? (status as McpState) : undefined
    const error = known === undefined ? `state "${String(status)}" that the map does not know` : typeof server.status.error === "string" ? server.status.error : ""
    return {
      name: server.name,
      ...(server.title && server.title !== server.name ? { title: server.title } : {}),
      state: known ?? "failed",
      ...(mcpError(error) !== "" ? { error: mcpError(error) } : {}),
    }
  })

export const skillPrompt = (id: string, text: string | undefined) => ({
  text: `/${id}${text === undefined ? "" : ` ${text}`}`,
  skills: [{ id, mention: { start: 0, end: id.length + 1, text: `/${id}` } }],
})

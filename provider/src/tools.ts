import { toolLimits, type ActivityKind, type Message, type ToolCall, type ToolState } from "../../core"

const keepQuotes = (_: string, key: string, gap: string, value: string) => `${key}${gap}${/^["']/.test(value) ? `${value[0]}***${value[0]}` : "***"}`

const masks: Array<[RegExp, string | ((...parts: string[]) => string)]> = [
  [/\b([A-Za-z0-9_]*(?:KEY|TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIALS?)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, "$1=***"],
  [/\b([A-Za-z0-9_-]*(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|cookie|credential)[A-Za-z0-9_-]*)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, keepQuotes],
  [/(--(?:password|passwd|pass|token|secret|api-key|apikey|access-key|auth)[\s=]+)("[^"]*"|'[^']*'|\S+)/gi, "$1***"],
  [/\b(authorization\s*:\s*)(bearer|basic|token)\s+[^\s"']+/gi, "$1$2 ***"],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***"],
  [/(\s(?:-u|--user)[\s=]+)[^\s:]+:\S+/g, "$1***"],
  [/(:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1***@"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g, "***"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "***"],
  [/\bAKIA[A-Z0-9]{12,}/g, "***"],
]

export const redact = (text: string): string => masks.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement as string), text)

export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim()

const secretKey = /password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|auth|cookie|credential|private[_-]?key/i

export const maskInput = (input: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(input ?? {}).map(([key, value]) => [
      key,
      secretKey.test(key) && value !== undefined && value !== null && value !== ""
        ? "***"
        : typeof value === "string"
          ? redact(value)
          : value !== null && typeof value === "object" && !Array.isArray(value)
            ? maskInput(value as Record<string, unknown>)
            : value,
    ]),
  )

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined)

export const mcpName = (name: string): { server: string; tool: string } | null => {
  const parts = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name)
  return parts ? { server: parts[1]!, tool: parts[2]! } : null
}

export const toolSummary = (kind: ActivityKind, name: string, input: Record<string, unknown> | undefined): string => oneLine(redact(rawSummary(kind, name, maskInput(input))))

const rawSummary = (kind: ActivityKind, name: string, given: Record<string, unknown>): string => {
  const mcp = mcpName(name)
  if (mcp) return `${mcp.server} · ${mcp.tool}`
  if (kind === "command") return text(given.command) ?? text(given.cmd) ?? name
  if (kind === "file") {
    const path = text(given.filePath) ?? text(given.file_path) ?? text(given.path) ?? text(given.notebook_path)
    const pattern = text(given.pattern) ?? text(given.query) ?? text(given.glob)
    if (pattern && path) return `${pattern} · ${path}`
    return pattern ?? path ?? name
  }
  if (kind === "web") return text(given.url) ?? text(given.query) ?? name
  if (kind === "delegating") return text(given.description) ?? text(given.prompt)?.split("\n")[0] ?? text(given.subagent_type) ?? name
  const first = Object.entries(given).find(([, value]) => typeof value === "string" && value.trim() !== "")
  return first ? `${first[0]}: ${first[1]}` : name
}

export const toolCall = (fields: {
  id: string
  kind: ActivityKind
  name: string
  input?: Record<string, unknown>
  state: ToolState
  description?: string
  output?: string
  exit?: number
}): ToolCall => {
  const summary = toolSummary(fields.kind, fields.name, fields.input)
  const command = fields.kind === "command" ? (text(fields.input?.command) ?? text(fields.input?.cmd)) : undefined
  const full = command ? redact(command.trim()) : undefined
  const detail = full && (full !== summary || summary.length > toolLimits.summary) ? full : undefined
  const given = fields.description ?? (fields.kind === "command" ? text(fields.input?.description) : undefined)
  const description = given ? redact(given) : undefined
  return {
    id: fields.id,
    kind: fields.kind,
    name: fields.name,
    summary,
    ...(description ? { description: oneLine(description) } : {}),
    ...(detail ? { detail } : {}),
    ...(fields.output !== undefined && fields.output !== "" ? { output: redact(fields.output) } : {}),
    ...(fields.exit !== undefined && Number.isInteger(fields.exit) ? { exit: fields.exit } : {}),
    state: fields.state,
  }
}

const mapOnly = (message: Message) => message.request !== undefined || message.answerTo !== undefined || message.from === "system"

const sameMessage = (a: Message, b: Message) =>
  a.request || b.request
    ? a.request?.id !== undefined && a.request.id === b.request?.id
    : a.tool || b.tool
      ? a.tool?.id !== undefined && a.tool.id === b.tool?.id
      : a.harnessId !== undefined && b.harnessId !== undefined
        ? a.harnessId === b.harnessId
        : a.from === b.from && a.text === b.text

const findable = (message: Message) => !mapOnly(message) || message.request !== undefined || message.harnessId !== undefined

export const keepMapMessages = (stored: Message[], loaded: Message[]): Message[] => {
  const notes = loaded.filter((message) => message.from === "system" && message.harnessId === undefined).map((message) => message.text)
  const places: (number | undefined)[] = []
  let cursor = 0
  for (const message of stored) {
    const anywhere = mapOnly(message)
    const at = findable(message) ? loaded.findIndex((candidate, index) => index >= (anywhere ? 0 : cursor) && sameMessage(message, candidate)) : -1
    places.push(at < 0 ? undefined : at)
    if (at >= 0 && !anywhere) cursor = at + 1
  }
  const before = new Map<number, Message[]>()
  stored.forEach((message, index) => {
    if (!mapOnly(message) || places[index] !== undefined) return
    if (message.from === "system" && message.harnessId === undefined) {
      const seen = notes.indexOf(message.text)
      if (seen >= 0) return void notes.splice(seen, 1)
    }
    const anchor = Math.min(loaded.length, ...places.slice(index + 1).filter((place): place is number => place !== undefined))
    before.set(anchor, [...(before.get(anchor) ?? []), message])
  })
  return [...loaded.flatMap((message, index) => [...(before.get(index) ?? []), message]), ...(before.get(loaded.length) ?? [])]
}

export const mergeTools = (loaded: Message[], fresh: Message[]): Message[] => {
  const latest = new Map<string, Message>()
  for (const message of fresh) if (message.tool) latest.set(message.tool.id, message)
  const settled = (state: string) => state === "done" || state === "failed"
  const pick = (old: Message, incoming: Message) => (old.tool && incoming.tool && settled(old.tool.state) && !settled(incoming.tool.state) ? old : incoming)
  const merged = loaded.map((message) => {
    const update = message.tool ? latest.get(message.tool.id) : undefined
    if (!update) return message
    latest.delete(message.tool!.id)
    return pick(message, update)
  })
  const placed = new Set<string>()
  const rest = fresh.filter((message) => {
    if (!message.tool) return true
    if (!latest.has(message.tool.id) || placed.has(message.tool.id)) return false
    placed.add(message.tool.id)
    return true
  }).map((message) => (message.tool ? latest.get(message.tool.id)! : message))
  return [...merged, ...rest]
}

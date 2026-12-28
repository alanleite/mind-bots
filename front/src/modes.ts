export type ModeInfo = { ref: string; title: string; description?: string; danger?: true }

export type Modes = Readonly<Record<string, readonly ModeInfo[]>>

const modeOf = (raw: unknown): ModeInfo[] => {
  if (!raw || typeof raw !== "object") return []
  const item = raw as Record<string, unknown>
  if (typeof item.ref !== "string" || item.ref === "") return []
  return [
    {
      ref: item.ref,
      title: typeof item.title === "string" && item.title !== "" ? item.title : item.ref,
      ...(typeof item.description === "string" && item.description !== "" ? { description: item.description } : {}),
      ...(item.danger === true ? { danger: true as const } : {}),
    },
  ]
}

export const modesOf = (raw: unknown): Modes => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const entries = Object.entries(raw as Record<string, unknown>).flatMap(([name, list]): [string, ModeInfo[]][] => (Array.isArray(list) ? [[name, list.flatMap(modeOf)]] : []))
  return Object.assign(Object.create(null), Object.fromEntries(entries.filter(([, list]) => list.length > 0)))
}

export const modeList = (modes: Modes, provider: string): readonly ModeInfo[] => (Object.hasOwn(modes, provider) ? modes[provider]! : [])

export const nextMode = (agent: { modeChoice?: string }, list: readonly ModeInfo[]): string | undefined => agent.modeChoice ?? list[0]?.ref

export const modeChanged = (agent: { mode?: string; modeChoice?: string }, list: readonly ModeInfo[]): boolean => {
  const next = nextMode(agent, list)
  return agent.mode !== undefined && next !== undefined && next !== agent.mode
}

export const modeInfo = (list: readonly ModeInfo[], ref: string | undefined): ModeInfo | undefined => (ref === undefined ? undefined : list.find((mode) => mode.ref === ref))

export const modeTitle = (list: readonly ModeInfo[], ref: string | undefined): string => (ref === undefined ? "" : (modeInfo(list, ref)?.title ?? ref))

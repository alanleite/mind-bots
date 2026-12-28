import { t, type Key } from "./i18n"
import { nextSelection } from "./core"

export type ModelInfo = { ref: string; title: string; reasoning: string[] }
export type ModelsRequest = { search?: string; limit?: number; cursor?: string }
export type ModelsPage = { models: ModelInfo[]; next?: string }
export type ModelsResult = { ok: true; provider: string; page: ModelsPage } | { ok: false; error: string; code?: string }
export type Choice = { model: string; reasoning?: string }

const levelKeys: Record<string, Key> = {
  none: "models.levelNone",
  minimal: "models.levelMinimal",
  low: "models.levelLow",
  medium: "models.levelMedium",
  high: "models.levelHigh",
  xhigh: "models.levelXhigh",
  max: "models.levelMax",
}

export const levelLabel = (id: string | undefined): string => (id === undefined ? t("models.levelDefault") : levelKeys[id] ? t(levelKeys[id]!) : id)

export const modelLabel = (models: ModelInfo[] | null, ref: string): string =>
  models?.find((model) => model.ref === ref)?.title || ref.slice(ref.lastIndexOf("/") + 1)

export const levelsOf = (models: ModelInfo[] | null, ref: string): string[] => models?.find((model) => model.ref === ref)?.reasoning ?? []

export const filterModels = (models: ModelInfo[], search: string): ModelInfo[] => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return models.filter((model) => {
    const text = `${model.title} ${model.ref}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

export const nextChoice = (agent: { model: string; reasoning?: string; selection?: Choice }): Choice =>
  nextSelection(agent) ?? (agent.reasoning ? { model: agent.model, reasoning: agent.reasoning } : { model: agent.model })

export const diverges = (agent: { model: string; reasoning?: string; selection?: Choice }): { model: boolean; reasoning: boolean } => {
  const next = nextChoice(agent)
  return { model: next.model !== agent.model, reasoning: (next.reasoning ?? "") !== (agent.reasoning ?? "") }
}

export const withModel = (models: ModelInfo[] | null, current: Choice, ref: string): Choice =>
  current.reasoning !== undefined && levelsOf(models, ref).includes(current.reasoning) ? { model: ref, reasoning: current.reasoning } : { model: ref }

export const loadAllModels = async (query: (request: ModelsRequest) => Promise<ModelsResult>): Promise<ModelsResult> => {
  const models: ModelInfo[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  let provider = ""
  do {
    const result = await query(cursor === undefined ? { limit: 200 } : { limit: 200, cursor })
    if (!result.ok) return result
    provider = result.provider
    models.push(...result.page.models)
    if (cursor !== undefined) seen.add(cursor)
    cursor = result.page.next
  } while (cursor !== undefined && !seen.has(cursor))
  return { ok: true, provider, page: { models } }
}

export const orderModels = (models: ModelInfo[], first: string[]): { model: ModelInfo; used: boolean }[] => {
  const rank = new Map<string, number>()
  for (const ref of first) if (!rank.has(ref)) rank.set(ref, rank.size)
  const seen = new Set<string>()
  const unique = models.filter((model) => !seen.has(model.ref) && Boolean(seen.add(model.ref)))
  const used = unique.filter((model) => rank.has(model.ref)).sort((a, b) => rank.get(a.ref)! - rank.get(b.ref)!)
  return [...used.map((model) => ({ model, used: true })), ...unique.filter((model) => !rank.has(model.ref)).map((model) => ({ model, used: false }))]
}

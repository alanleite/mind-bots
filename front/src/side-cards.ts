import { t } from "./i18n"

export type SessionFacts = {
  harness?: string
  folder?: string
  project?: string
  model?: string
  provider?: string
  reasoning?: string
  role?: string
}

export const sessionRows = (facts: SessionFacts): [string, string | undefined][] => [
  [t("sideCards.harness"), facts.harness],
  [t("sideCards.folder"), facts.folder],
  [t("sideCards.project"), facts.project],
  [t("sideCards.model"), facts.model],
  [t("sideCards.provider"), facts.provider],
  [t("sideCards.reasoning"), facts.reasoning],
  [t("sideCards.role"), facts.role],
]

const part = (summary: string | null, one: string, many: string): string => {
  if (summary === null || summary === "") return ""
  const count = /^(\d+)(.*)$/.exec(summary)
  if (!count) return `${many}: ${summary}`
  return `${count[1]} ${count[1] === "1" ? one : many}`
}

export const sourcesLine = (skills: string | null, mcp: string | null): string =>
  [part(skills, t("sideCards.skillOne"), t("sideCards.skillMany")), part(mcp, t("sideCards.mcp"), t("sideCards.mcp"))].filter((text) => text !== "").join(" · ")

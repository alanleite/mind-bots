import { t } from "./i18n"
import { findSkills, type SkillOption, type SkillsResult } from "./schedule"

export type McpState = "connected" | "pending" | "failed" | "needs_auth" | "disabled"

export type McpInfo = { name: string; title?: string; kind?: "local" | "remote"; state: McpState; error?: string }

export type McpResult = { ok: true; provider: string; servers: McpInfo[] } | { ok: false; error: string; code?: string }

export type Loaded<T> = { mode: "loading" } | { mode: "ready"; list: T[] } | { mode: "unsupported" } | { mode: "failed"; error: string }

export const mcpStateLabel = (state: McpState): string => t(`harnessLists.mcp.${state}`)

const kindLabel = (kind: NonNullable<McpInfo["kind"]>): string => t(kind === "local" ? "harnessLists.kindLocal" : "harnessLists.kindRemote")

export const searchFrom = 8

export const loadedOf = <T>(result: { ok: true; list: T[] } | { ok: false; error: string; code?: string }, unsupported: string): Loaded<T> =>
  result.ok ? { mode: "ready", list: result.list } : result.code === unsupported ? { mode: "unsupported" } : { mode: "failed", error: result.error }

export const mcpTrouble = (servers: McpInfo[]): number => servers.filter((server) => server.state === "failed" || server.state === "needs_auth").length

export const listSummary = <T>(state: Loaded<T>, trouble: (list: T[]) => number = () => 0): string => {
  if (state.mode === "loading") return "…"
  if (state.mode === "failed") return t("harnessLists.unreadable")
  if (state.mode === "unsupported") return ""
  const problems = trouble(state.list)
  return problems > 0 ? t("harnessLists.withProblems", { count: state.list.length, problems }) : String(state.list.length)
}

export const mcpDetail = (server: McpInfo): string => [server.title, server.kind ? kindLabel(server.kind) : undefined].filter(Boolean).join(" · ")

export const skillsNote = (all: number, found: number, search: string): string =>
  all === 0 ? t("harnessLists.noSkills") : found === 0 ? t("harnessLists.noMatch", { search: search.trim() }) : found < all ? t("harnessLists.foundOf", { found, all }) : ""

type Box = { box: HTMLDetailsElement; sum: HTMLElement; content: HTMLElement }

export type HarnessLists = {
  skills: (node: string) => Promise<SkillsResult>
  render: (node: string, ref: string, showSkills: boolean, showMcp: boolean) => void
  shown: () => boolean
  forget: () => void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

export const createHarnessLists = (deps: {
  skillsSec: Box
  mcpSec: Box
  skills: (node: string) => Promise<SkillsResult>
  mcps: (node: string) => Promise<McpResult>
  refOf: (node: string) => string | undefined
  onChange: () => void
}): HarnessLists => {
  const asked = new Map<string, Promise<SkillsResult>>()
  const skillStates = new Map<string, Loaded<SkillOption>>()
  const mcpStates = new Map<string, Loaded<McpInfo>>()
  const keyOf = (node: string) => `${node}\n${deps.refOf(node) ?? ""}`
  const skills = (node: string): Promise<SkillsResult> => {
    const key = keyOf(node)
    const known = asked.get(key)
    if (known) return known
    const query = deps.skills(node).then((result) => {
      if (!result.ok && asked.get(key) === query) asked.delete(key)
      return result
    })
    asked.set(key, query)
    return query
  }

  let node = ""
  let key = ""
  let search = ""
  let skillSig = ""
  let mcpSig = ""

  const searchBox = el("input", "s-control s-list-search")
  searchBox.type = "search"
  searchBox.placeholder = t("harnessLists.search")
  searchBox.setAttribute("aria-label", t("harnessLists.search"))
  const skillList = el("ul", "s-list")
  const skillNote = el("div", "s-hint")
  deps.skillsSec.content.append(searchBox, skillList, skillNote)
  const mcpList = el("ul", "s-list")
  const mcpNote = el("div", "s-hint")
  deps.mcpSec.content.append(mcpList, mcpNote)

  searchBox.addEventListener("input", () => {
    search = searchBox.value
    drawSkills()
  })
  searchBox.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && searchBox.value !== "") {
      event.stopPropagation()
      searchBox.value = ""
      search = ""
      drawSkills()
    }
  })

  const retry = (forget: () => void) => {
    const button = el("button", "s-secondary s-list-retry", t("harnessLists.retry"))
    button.type = "button"
    button.addEventListener("click", () => {
      forget()
      deps.onChange()
    })
    return button
  }

  const load = (wantSkills: boolean, wantMcp: boolean) => {
    const mine = key
    const id = node
    if (wantSkills && !skillStates.has(mine)) {
      skillStates.set(mine, { mode: "loading" })
      void skills(id).then((result) => {
        skillStates.set(mine, loadedOf(result.ok ? { ok: true, list: result.skills } : result, "skills-unsupported"))
        if (mine === key) deps.onChange()
      })
    }
    if (wantMcp && !mcpStates.has(mine)) {
      mcpStates.set(mine, { mode: "loading" })
      void deps.mcps(id).then((result) => {
        mcpStates.set(mine, loadedOf(result.ok ? { ok: true, list: result.servers } : result, "mcp-unsupported"))
        if (mine === key) deps.onChange()
      })
    }
  }

  const drawSkills = () => {
    const state = skillStates.get(key) ?? { mode: "loading" }
    const sig = JSON.stringify([key, search, state])
    if (sig === skillSig) return
    skillSig = sig
    deps.skillsSec.sum.textContent = listSummary(state)
    const list = state.mode === "ready" ? state.list : []
    const found = findSkills(list, search)
    searchBox.hidden = state.mode !== "ready" || list.length <= searchFrom
    skillList.hidden = found.length === 0
    skillList.replaceChildren(
      ...found.map((skill) => {
        const item = el("li", "s-list-item")
        const line = el("div", "s-list-line")
        line.append(el("span", "s-list-name", `/${skill.title}`))
        if (skill.kind === "command") line.append(el("span", "s-list-tag", t("harnessLists.command")))
        item.append(line)
        if (skill.description) {
          const description = el("div", "s-list-desc", skill.description)
          description.title = skill.description
          item.append(description)
        }
        return item
      }),
    )
    skillNote.className = `s-hint${state.mode === "failed" ? " error" : ""}`
    skillNote.replaceChildren(
      ...(state.mode === "loading"
        ? [document.createTextNode(t("harnessLists.loadingSkills"))]
        : state.mode === "failed"
          ? [document.createTextNode(t("harnessLists.skillsFailed", { error: state.error })), retry(() => skillStates.delete(key))]
          : state.mode === "ready"
            ? [document.createTextNode(skillsNote(list.length, found.length, search))]
            : []),
    )
    skillNote.hidden = skillNote.textContent === ""
  }

  const drawMcp = () => {
    const state = mcpStates.get(key) ?? { mode: "loading" }
    const sig = JSON.stringify([key, state])
    if (sig === mcpSig) return
    mcpSig = sig
    deps.mcpSec.sum.textContent = listSummary(state, mcpTrouble)
    const list = state.mode === "ready" ? state.list : []
    mcpList.hidden = list.length === 0
    mcpList.replaceChildren(
      ...list.map((server) => {
        const item = el("li", "s-list-item s-mcp")
        item.dataset.state = server.state
        const line = el("div", "s-list-line")
        line.append(el("span", "s-mcp-dot"), el("span", "s-list-name", server.name), el("span", "s-list-tag", mcpStateLabel(server.state)))
        item.append(line)
        const detail = mcpDetail(server)
        if (detail) item.append(el("div", "s-list-desc", detail))
        if (server.error) item.append(el("div", "s-list-error", server.error))
        return item
      }),
    )
    mcpNote.className = `s-hint${state.mode === "failed" ? " error" : ""}`
    mcpNote.replaceChildren(
      ...(state.mode === "loading"
        ? [document.createTextNode(t("harnessLists.loadingMcp"))]
        : state.mode === "failed"
          ? [document.createTextNode(t("harnessLists.mcpFailed", { error: state.error })), retry(() => mcpStates.delete(key))]
          : state.mode === "ready" && list.length === 0
            ? [document.createTextNode(t("harnessLists.noMcp"))]
            : []),
    )
    mcpNote.hidden = mcpNote.textContent === ""
  }

  return {
    skills,
    render: (id, ref, showSkills, showMcp) => {
      const next = `${id}\n${ref}`
      if (next !== key) {
        node = id
        key = next
        search = ""
        searchBox.value = ""
        skillSig = ""
        mcpSig = ""
      }
      load(showSkills, showMcp)
      deps.skillsSec.box.hidden = !showSkills || skillStates.get(key)?.mode === "unsupported"
      deps.mcpSec.box.hidden = !showMcp || mcpStates.get(key)?.mode === "unsupported"
      if (!deps.skillsSec.box.hidden) drawSkills()
      if (!deps.mcpSec.box.hidden) drawMcp()
    },
    shown: () => !deps.skillsSec.box.hidden || !deps.mcpSec.box.hidden,
    forget: () => {
      asked.clear()
      skillStates.clear()
      mcpStates.clear()
      skillSig = ""
      mcpSig = ""
    },
  }
}

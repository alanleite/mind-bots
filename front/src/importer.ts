import { agentNodeId, folderHome, folderOf, followerOf, type Action, type AgentState, type MindMap } from "./core"
import type { Core, Status } from "./core-adapter"
import { t } from "./i18n"
import { agoLabel, catalogLimit, distinctVias, harnessLabel, hiddenLabel, importTarget, itemKey, itemsOf, offers, pickHarness, providerMissing, unownedItems, unownedLabel, viaLabel, type CatalogItem, type CatalogPage, type Unowned } from "./catalog"

export type Importer = {
  element: HTMLElement
  open: () => void
  close: () => void
  isOpen: () => boolean
  refresh: () => void
  refused: (error: string, action?: Action) => boolean
}

type Deps = {
  core: Core
  map: () => MindMap | null
  selected: () => string | null
  states: Record<AgentState, string>
  onImported: (nodeId: string) => void
  onClose: () => void
  notify: (text: string) => void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

type View =
  | { kind: "idle" }
  | { kind: "page"; provider: string; page: CatalogPage }
  | { kind: "error"; text: string; missing: boolean }

export const createImporter = (deps: Deps): Importer => {
  const { core } = deps
  let status: Status = "connecting"
  let view: View = { kind: "idle" }
  let search = ""
  let token = 0
  let typing = 0
  let active = 0
  let activeKey: string | null = null
  let notice = ""
  let loading = false
  const allBy = new Map<string, boolean>()
  const harnessKey = "mv.importar.harness"
  const saved = (): string | null => {
    try {
      return localStorage.getItem(harnessKey)
    } catch {
      return null
    }
  }
  let picked: string | null = null
  const listed = (): string[] => core.providers().filter((name) => offers(core.capabilities(), name, "catalog") && offers(core.capabilities(), name, "import"))
  const harness = (): string | undefined => pickHarness(listed(), picked ?? saved())
  const allNow = (): boolean => allBy.get(harness() ?? "") ?? false
  const importing = new Map<string, { provider: string; key: string }>()
  const pending = (provider: string, key: string): string => `${provider}\n${key}`
  const names = new Map<string, string>()

  const root = el("div", "")
  root.id = "importer"
  const pill = el("button", "views-pill imp-pill")
  pill.type = "button"
  pill.setAttribute("aria-expanded", "false")
  pill.setAttribute("aria-controls", "imp-pop")
  pill.append(el("span", "views-label", t("importer.import")))
  pill.title = t("importer.pillTitle")
  const pop = el("div", "imp-pop")
  pop.id = "imp-pop"
  pop.hidden = true
  pop.setAttribute("role", "dialog")
  pop.setAttribute("aria-label", t("importer.dialogLabel"))
  pop.tabIndex = -1
  const input = el("input", "imp-search")
  input.type = "search"
  input.spellcheck = false
  input.placeholder = t("importer.searchHarness")
  input.setAttribute("aria-label", t("importer.searchHarness"))
  input.setAttribute("role", "combobox")
  input.setAttribute("aria-controls", "imp-list")
  input.setAttribute("aria-expanded", "true")
  input.autocomplete = "off"
  const list = el("ul", "imp-list")
  list.id = "imp-list"
  list.setAttribute("role", "listbox")
  const message = el("div", "imp-message")
  message.setAttribute("role", "status")
  message.setAttribute("aria-live", "polite")
  const foot = el("div", "imp-foot")
  const extra = el("div", "imp-hidden")
  const extraText = el("span", "")
  const extraLink = el("button", "views-link")
  extraLink.type = "button"
  extraLink.addEventListener("mousedown", (event) => event.preventDefault())
  extraLink.addEventListener("click", () => {
    allBy.set(harness() ?? "", !allNow())
    activeKey = null
    query()
    if (!input.disabled) input.focus({ preventScroll: true })
  })
  extra.append(extraText, extraLink)
  const tabs = el("div", "imp-harness")
  tabs.setAttribute("role", "group")
  tabs.setAttribute("aria-label", t("importer.harnessGroup"))
  const choose = (name: string) => {
    if (name === harness()) return
    picked = name
    try {
      localStorage.setItem(harnessKey, name)
    } catch {}
    active = 0
    activeKey = null
    notice = ""
    view = { kind: "idle" }
    query()
    input.focus({ preventScroll: true })
  }
  const renderTabs = () => {
    const names = listed()
    const now = harness()
    tabs.hidden = names.length < 2
    const signature = `${names.join("\n")}|${now}`
    if (tabs.dataset.sig === signature) return
    tabs.dataset.sig = signature
    tabs.replaceChildren(
      ...names.map((name) => {
        const button = el("button", "imp-harness-option", harnessLabel(name))
        button.type = "button"
        button.setAttribute("aria-pressed", String(name === now))
        button.addEventListener("mousedown", (event) => event.preventDefault())
        button.addEventListener("click", () => choose(name))
        return button
      }),
    )
  }
  pop.append(tabs, input, message, list, extra, foot)
  root.append(pill, pop)

  const online = (): boolean => core.live && status === "open"

  const inMap = (): Set<string> => {
    const map = deps.map()
    const keys = new Set([...importing.values()].filter((entry) => harness() === undefined || entry.provider === harness()).map((entry) => entry.key))
    if (!map) return keys
    for (const node of Object.values(map.nodes)) {
      if (node.agent) keys.add(`session:${node.agent.ref}`)
      if (node.followed) keys.add(`group:${folderOf(node)}`)
    }
    return keys
  }

  let unowned: Unowned[] = []
  let mixed = false

  const importable = (): Unowned[] => (core.providers().length === 0 ? unowned : unowned.filter((session) => listed().includes(session.provider)))

  const ofHarness = (): Unowned[] => {
    const name = harness()
    return name === undefined ? importable() : unowned.filter((session) => session.provider === name)
  }

  const fresh = (): CatalogItem[] => (online() ? unownedItems(importable(), "", inMap()) : [])

  const items = (): CatalogItem[] => {
    const skip = inMap()
    const first = online() ? unownedItems(ofHarness(), search, skip) : []
    const taken = new Set([...skip, ...first.map(itemKey)])
    return [...first, ...(view.kind === "page" ? itemsOf(view.page, search, taken) : [])]
  }

  const renderPill = () => {
    const count = fresh().length
    pill.replaceChildren(el("span", "views-label", t("importer.import")))
    if (count > 0) pill.append(el("span", "views-count imp-unowned", unownedLabel(count)))
    pill.title =
      count > 0
        ? count === 1
          ? t("importer.pillUnownedOne")
          : t("importer.pillUnownedMany", { count })
        : t("importer.pillTitle")
  }

  const target = (): { id: string; title: string; root: boolean; blocked: boolean } => {
    const map = deps.map()
    if (!map) return { id: "", title: "", root: true, blocked: false }
    const selected = deps.selected()
    const id = importTarget(map, selected)
    const blocked = selected !== null && map.nodes[selected] !== undefined && id === map.rootId && selected !== map.rootId
    return { id, title: map.nodes[id]?.title.trim() || t("importer.untitled"), root: id === map.rootId, blocked }
  }

  const row = (item: CatalogItem, index: number): HTMLElement => {
    const li = el("li", `imp-item is-${item.kind}${index === active ? " active" : ""}`)
    li.id = `imp-item-${index}`
    li.setAttribute("role", "option")
    li.setAttribute("aria-selected", String(index === active))
    if (item.kind === "unowned") {
      const { session } = item
      li.append(el("span", "dot idle"))
      const body = el("span", "imp-body")
      const head = el("span", "imp-head")
      head.append(el("span", "imp-title", session.title.trim() || t("importer.untitled")))
      body.append(head)
      const meta = el("span", "imp-meta")
      if (session.group) meta.append(el("span", "imp-group", session.group.title))
      const ago = agoLabel(session.createdAt, Date.now())
      if (ago) meta.append(el("span", "", t("importer.created", { ago })))
      body.append(meta)
      li.append(body)
      li.title = t("importer.unownedTitle")
    } else if (item.kind === "group") {
      const { group } = item
      li.append(el("span", "imp-kind", t("importer.folder")))
      const body = el("span", "imp-body")
      body.append(el("span", "imp-title", group.title || group.key))
      const meta = el("span", "imp-meta")
      const quiet = group.hidden ?? 0
      const total = group.sessions + quiet
      meta.append(el("span", "", total === 1 ? t("importer.sessionOne") : t("importer.sessionMany", { n: total })))
      if (quiet > 0) meta.append(el("span", "imp-quiet", quiet === 1 ? t("importer.notOpenedOne") : t("importer.notOpenedMany", { n: quiet })))
      const map = deps.map()
      const place = map !== null && !followerOf(map, group.key) && folderHome(map, group.key) !== undefined
      const ago = agoLabel(group.lastActivity, Date.now())
      if (ago) meta.append(el("span", "", ago))
      body.append(meta, el("span", "imp-follow", place ? t("importer.followPlace") : t("importer.followNew")))
      li.append(body)
      li.title = `${place ? t("importer.groupPlace", { title: group.title }) : ""}${t("importer.groupTitle")}${(group.hidden ?? 0) > 0 ? t("importer.groupIncludes", { n: group.hidden ?? 0 }) : ""}`
    } else {
      const { session } = item
      const dot = el("span", `dot ${session.state}`)
      li.append(dot)
      const body = el("span", "imp-body")
      const head = el("span", "imp-head")
      head.append(el("span", "imp-title", session.title.trim() || t("importer.untitled")))
      body.append(head)
      const meta = el("span", "imp-meta")
      if (session.subagents > 0) meta.append(el("span", "imp-subs", session.subagents === 1 ? t("importer.subagentOne") : t("importer.subagentMany", { n: session.subagents })))
      if (session.group) meta.append(el("span", "imp-group", session.group.title))
      meta.append(el("span", "", deps.states[session.state] ?? session.state))
      if (session.interaction?.human === false) meta.append(el("span", "imp-quiet", t("importer.notOpened")))
      if (session.via && mixed) meta.append(el("span", "imp-via", t("importer.via", { via: viaLabel(session.via) })))
      const ago = agoLabel(session.lastActivity, Date.now())
      if (ago) meta.append(el("span", "", ago))
      body.append(meta)
      li.append(body)
    }
    li.addEventListener("mousedown", (event) => event.preventDefault())
    li.addEventListener("mousemove", () => {
      if (active === index) return
      active = index
      activeKey = itemKey(item)
      render()
    })
    li.addEventListener("click", () => bring(item))
    return li
  }

  const render = () => {
    const shown = items()
    mixed = distinctVias(shown.flatMap((item) => (item.kind === "session" ? [item.session] : [])))
    if (activeKey === null) active = shown.length ? 0 : -1
    else {
      active = shown.findIndex((item) => itemKey(item) === activeKey)
      if (active < 0) active = shown.length ? 0 : -1
    }
    if (active >= 0) activeKey = itemKey(shown[active])
    const where = target()
    foot.textContent = !online()
      ? ""
      : where.blocked
        ? t("importer.footBlocked", { title: where.title })
        : where.root
          ? t("importer.footRoot", { title: where.title })
          : t("importer.footNode", { title: where.title })
    foot.hidden = foot.textContent === ""
    let text = notice
    let tone = notice ? "error" : ""
    if (!text) {
      if (!core.live) {
        text = t("importer.noServer")
        tone = "info"
      } else if (status !== "open") {
        text = t("importer.noConnection")
        tone = "info"
      } else if (loading && shown.length === 0) {
        text = t("importer.loading")
      } else if (view.kind === "error") {
        text = view.missing ? t("importer.noCatalog", { text: view.text }) : t("importer.loadFailed", { text: view.text })
        tone = view.missing ? "info" : "error"
      } else if (!loading && view.kind === "page" && shown.length === 0) {
        text = search.trim()
          ? t("importer.noMatch", { query: search.trim() })
          : !allNow() && (view.page.hidden ?? 0) > 0
            ? harness() === undefined
              ? t("importer.noneOpened")
              : t("importer.noneHarnessHidden", { harness: harnessLabel(harness()!) })
            : t("importer.noneHarness", { harness: harness() === undefined ? t("importer.harnessWord") : harnessLabel(harness()!) })
      }
    }
    message.textContent = text
    message.className = `imp-message${tone ? ` ${tone}` : ""}`
    message.hidden = text === ""
    const hidden = view.kind === "page" ? (view.page.hidden ?? 0) : 0
    const all = allNow()
    const many = harness() !== undefined
    extra.hidden = !online() || view.kind !== "page" || (!all && hidden === 0)
    extraText.textContent = all
      ? many
        ? t("importer.showingHidden")
        : t("importer.showingUnopened")
      : many
        ? `${hidden === 1 ? t("importer.hiddenByDefaultOne") : t("importer.hiddenByDefaultMany", { n: hidden })} · `
        : `${hiddenLabel(hidden)} · `
    extraLink.textContent = all ? t("importer.hideAgain") : t("importer.showAll")
    renderTabs()
    const placeholder = many ? t("importer.searchNamed", { harness: harnessLabel(harness()!) }) : t("importer.searchHarness")
    if (input.placeholder !== placeholder) {
      input.placeholder = placeholder
      input.setAttribute("aria-label", placeholder)
    }
    list.classList.toggle("stale", loading)
    const firstOther = shown.findIndex((item) => item.kind !== "unowned")
    const label = (text: string): HTMLElement => {
      const li = el("li", "imp-label", text)
      li.setAttribute("role", "presentation")
      return li
    }
    list.replaceChildren(
      ...shown.flatMap((item, index) => [
        ...(index === 0 && item.kind === "unowned" ? [label(t("importer.unownedLabel"))] : []),
        ...(index === firstOther && firstOther > 0 ? [label(search.trim() ? t("importer.others") : t("importer.recent"))] : []),
        row(item, index),
      ]),
    )
    renderPill()
    list.querySelector(".imp-item.active")?.scrollIntoView({ block: "nearest" })
    input.disabled = !online()
    if (input.disabled && !pop.hidden && document.activeElement === input) pop.focus({ preventScroll: true })
    if (active >= 0 && shown.length > 0) input.setAttribute("aria-activedescendant", `imp-item-${active}`)
    else input.removeAttribute("aria-activedescendant")
  }

  const query = () => {
    if (!online()) {
      render()
      return
    }
    token += 1
    const mine = token
    if (core.providers().length > 0 && listed().length === 0) {
      loading = false
      view = { kind: "error", text: t("importer.noHarness"), missing: true }
      render()
      return
    }
    loading = true
    if (view.kind === "error") view = { kind: "idle" }
    render()
    const text = search.trim()
    const name = harness() ?? (listed()[0] !== undefined && listed()[0] !== core.providers()[0] ? listed()[0] : undefined)
    void core.catalog({ limit: catalogLimit, ...(text ? { search: text } : {}), ...(allNow() ? { all: true } : {}) }, name).then((result) => {
      if (mine !== token) return
      loading = false
      if (result.ok) {
        view = { kind: "page", provider: result.provider, page: result.page }
      } else view = { kind: "error", text: result.error, missing: providerMissing(result.error) }
      render()
    })
  }

  const bring = (item: CatalogItem) => {
    const provider = item.kind === "unowned" ? item.session.provider : view.kind === "page" && !loading ? view.provider : null
    if (!online() || provider === null) return
    const key = itemKey(item)
    if (importing.has(pending(provider, key))) return
    const where = target()
    notice = ""
    const action: Action =
      item.kind === "group"
        ? { type: "importGroup", provider, key: item.group.key, under: where.id }
        : { type: "importSession", provider, ref: item.session.ref, under: where.id }
    const from = harness() === undefined ? "" : t("importer.fromHarness", { harness: harnessLabel(provider) })
    names.set(pending(provider, key), item.kind === "group" ? t("importer.nameGroup", { title: item.group.title || item.group.key, from }) : t("importer.nameSession", { title: item.session.title.trim() || t("importer.untitled"), from }))
    activeKey = null
    importing.set(pending(provider, key), { provider, key })
    if (!core.dispatch(action)) importing.delete(pending(provider, key))
    render()
  }

  const setOpen = (open: boolean) => {
    pop.hidden = !open
    pill.setAttribute("aria-expanded", String(open))
    if (open) {
      notice = ""
      active = 0
      activeKey = null
      input.value = search
      render()
      if (input.disabled) pop.focus({ preventScroll: true })
      else input.focus({ preventScroll: true })
      input.select()
      query()
    } else {
      window.clearTimeout(typing)
      if (root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
      deps.onClose()
    }
  }

  pill.addEventListener("click", () => setOpen(pop.hidden === true))
  input.addEventListener("input", () => {
    search = input.value
    active = 0
    activeKey = null
    notice = ""
    token += 1
    loading = true
    render()
    window.clearTimeout(typing)
    typing = window.setTimeout(query, 160)
  })
  root.addEventListener("keydown", (event) => {
    if (pop.hidden) return
    event.stopPropagation()
    if (event.isComposing) return
    const shown = items()
    if (event.key === "Escape") {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === "Tab") {
      event.preventDefault()
      const stops = [...(input.disabled ? [] : [input]), ...(extra.hidden ? [] : [extraLink]), ...(tabs.hidden ? [] : [...tabs.querySelectorAll<HTMLButtonElement>("button")])]
      const at = stops.indexOf(document.activeElement as HTMLButtonElement)
      stops[(at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus({ preventScroll: true })
    } else if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault()
      active = (active + 1) % shown.length
      activeKey = itemKey(shown[active])
      render()
    } else if (event.key === "ArrowUp" && shown.length) {
      event.preventDefault()
      active = active <= 0 ? shown.length - 1 : active - 1
      activeKey = itemKey(shown[active])
      render()
    } else if (event.key === "Enter" && event.target === input && !event.repeat && shown[active]) {
      event.preventDefault()
      bring(shown[active])
    }
  })
  document.addEventListener("mousedown", (event) => {
    const target = event.target as HTMLElement
    if (pop.hidden || root.contains(target)) return
    if (target.closest("#viewport .node") && !target.closest(".agent, .state")) return
    setOpen(false)
  })

  core.onStatus((next) => {
    if (next === status) return
    status = next
    if (next !== "open") importing.clear()
    renderPill()
    if (!pop.hidden) {
      if (next === "open") query()
      else render()
    }
  })
  core.onUnowned((sessions) => {
    unowned = sessions
    renderPill()
    if (!pop.hidden) render()
  })
  core.onApplied((action, ok) => {
    if (action.type !== "importSession" && action.type !== "importGroup") return
    const key = action.type === "importGroup" ? `group:${action.key}` : `session:${action.ref}`
    importing.delete(pending(action.provider, key))
    if (!ok) notice = t("importer.importUnfinished", { name: names.get(pending(action.provider, key)) ?? t("importer.itemWord") })
    else deps.onImported(action.type === "importGroup" ? (followerOf(deps.map() ?? { rootId: "", nodes: {} }, action.key)?.id ?? "") : agentNodeId(action.ref))
    if (!pop.hidden) query()
  })

  const refused = (error: string, action?: Action): boolean => {
    if (!action || (action.type !== "importSession" && action.type !== "importGroup")) return false
    const key = action.type === "importGroup" ? `group:${action.key}` : `session:${action.ref}`
    importing.delete(pending(action.provider, key))
    notice = t("importer.importFailed", { name: names.get(pending(action.provider, key)) ?? (action.type === "importGroup" ? t("importer.theGroup") : t("importer.theSession")), error })
    if (pop.hidden) {
      deps.notify(notice)
      renderPill()
      notice = ""
      return true
    }
    query()
    return true
  }

  return {
    element: root,
    open: () => setOpen(true),
    close: () => {
      if (!pop.hidden) setOpen(false)
    },
    isOpen: () => !pop.hidden,
    refresh: () => {
      renderPill()
      if (!pop.hidden) render()
    },
    refused,
  }
}

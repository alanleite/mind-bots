import type { Action, Agent, AgentRole, AgentState, MindMap, ToolCall } from "./core"
import type { Core, Status } from "./core-adapter"
import { inkOn } from "./theme"
import { activityLine, busyElsewhere, contextLabel, usualModel, keyTitle, roleLabel, sessionOf, shownText, startDefaults, systemNote, whoLabel, type Pending, type Session } from "./session"
import { attachmentsView, createPicker, createViewer, readClipboard } from "./attachments"
import { createDictation, insertText } from "./voice"
import { markdownClick, markdownCss, renderMarkdown } from "./markdown"
import { clampPanel, fullPanel, glideMs, keyboardInset, panelKey, panelStep, preferredPanel, shownPanel } from "./panel"
import { anchorOf, durationLabel, observeTurn, outputPreview, prependedCount, resolvePending, shiftAnchors, toolSummary, turnPlaces, type Seen, type Turn } from "./turns"
import { injectStyle } from "./style"
import { harnessLabel, offers } from "./catalog"
import { homeFrom, typedPath } from "./folders"
import { moodOf, robotSvg, stateText, type Mood } from "./robot"
import { createSchedulePanel } from "./schedule-panel"
import { createHarnessLists } from "./harness-lists"
import { sessionRows, sourcesLine } from "./side-cards"
import { clockState, clockSvg, nextLabel, shortLabel } from "./schedule"
import { createChoiceMenu, type MenuItem } from "./choice-menu"
import { createTabs } from "./tabs"
import { createRefsPanel } from "./refs-panel"
import { hasReferences, resolvePath } from "./ref-line"
import { t } from "./i18n"
import { diverges, filterModels, orderModels, levelLabel, levelsOf, loadAllModels, modelLabel, nextChoice, withModel, type Choice, type ModelInfo } from "./models"
import { modeChanged, modeInfo, modeList, modeTitle, nextMode, type ModeInfo } from "./modes"

export type SessionModal = {
  open: (id: string, focus?: boolean) => void
  openSchedule: (id: string) => void
  openReferences: (id: string) => void
  close: () => void
  current: () => string | null
  holds: (node: EventTarget | null) => boolean
  width: () => number
  refresh: () => void
  refused: (error: string, action?: Action, code?: string) => boolean
}

type Deps = {
  core: Core
  map: () => MindMap | null
  colorOf: (id: string) => string
  states: Record<AgentState, string>
  roles: Record<AgentRole, string>
  onClose: (id: string, width: number) => void
  onOpen: (id: string, width: number, entering: boolean) => void
  onResize: (width: number) => void
  pickTarget: (from: string, done: (to: string | null) => void) => void
  showNode: (id: string) => void
  hiddenSessions: (id: string) => number
  helpers: (id: string) => number
  waiting: (id: string) => number
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

const robotIcon = (state: AgentState, mood: Mood, helpers = 0): HTMLElement => {
  const span = el("span", `r-icon sig-${state}`)
  span.innerHTML = robotSvg(mood, helpers)
  return span
}

const icons = {
  more: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>',
  plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
  send: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>',
  stop: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>',
  busy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5"/></svg>',
}
const taskMarks = { pending: "○", in_progress: "◐", done: "✓" }
const taskLabel = (status: "pending" | "in_progress" | "done"): string => t(status === "pending" ? "modal.taskPending" : status === "in_progress" ? "modal.taskInProgress" : "modal.taskDone")
const sessionActions = new Set(["startAgent", "changeFolder", "sendMessage", "answerRequest", "loadConversation", "interruptAgent", "moveAgent", "untrack", "selectModel", "selectMode", "setSchedule", "pauseSchedule", "resumeSchedule", "removeSchedule"])
const shownModels = 50
const maxLoad = 500
const firstLoad = 100
const armMs = 4000

export const createSessionModal = (deps: Deps): SessionModal => {
  const { core } = deps
  injectStyle("markdown", markdownCss)
  let current: string | null = null
  let lastSession: Session | null = null
  let shownMessages = 0
  let shownKeys: string[] = []
  let shownList: Session["messages"] = []
  let signatures = { head: "", needs: "", tasks: "", subs: "", mode: "" }
  const sentAnswers = new Set<string>()
  let status: Status = "connecting"
  const online = (): boolean => core.live && status === "open"
  const drafts = new Map<string, string>()
  let startFor: string | null = null
  const starting = new Map<string, number>()
  const sending = new Map<string, string>()
  const loads = new Map<string, boolean>()
  const loadFailed = new Map<string, string>()
  const limits = new Map<string, number>()
  const interrupting = new Set<string>()
  let keepScroll = false
  let moving = false
  let armed = false
  let armTimer = 0
  let untrackArmed = false
  let untrackTimer = 0
  const untracking = new Set<string>()
  let notice: { text: string; tone: "info" | "error" } | null = null
  let lastPending: string[] = []
  let primed = false
  const answers = new Map<string, string>()
  const noFiles = new Set<string>()
  const elsewhere = new Map<string, string>()
  const dismissedElsewhere = new Map<string, number>()
  const foreignOf = (session: Session): string | undefined => {
    const told = elsewhere.get(session.id)
    if (told) return told
    for (let at = session.messages.length - 1; at >= 0; at -= 1) {
      const message = session.messages[at]!
      if (message.from !== "system") return undefined
      const hit = busyElsewhere(message.text)
      if (hit === undefined) continue
      if (at < (dismissedElsewhere.get(session.id) ?? 0)) return undefined
      elsewhere.set(session.id, hit)
      return hit
    }
    return undefined
  }
  const harnesses = (): string[] => core.providers()
  const can = (provider: string, name: string): boolean => offers(core.capabilities(), provider, name)
  const quietSubagent = (session: Session): string | undefined => {
    const agent = session.agent
    if (!agent || (agent.role !== "subagent" && agent.owner === undefined) || can(agent.provider, "messageSubagents")) return undefined
    const owner = Object.values(deps.map()?.nodes ?? {}).find((node) => node.agent?.ref === (agent.owner ?? agent.harness?.parent))
    return t("modal.subagentNoMessages", { owner: owner?.title ?? t("modal.subagentOwnerUnknown") })
  }
  let folderEdit: { mode: "start" | "session"; id: string; value: string; error?: string } | null = null
  let refocusFolder = false
  const pendingFolders = new Map<string, { from?: string; to: string }>()
  const projectTitles = new Map<string, string>()
  let groupNote: { text: string; tone: "info" | "error" } | null = null
  type ModelState = { mode: "loading" | "ready" | "unsupported" | "failed"; list: ModelInfo[] }
  const modelStates = new Map<string, ModelState>()
  let modelsVersion = 0
  const startChoices = new Map<string, Choice>()
  const startKey = (id: string) => `${id}\n${startProvider}`
  const selecting = new Set<string>()
  let startProvider = ""
  let pickAfterLoad: { id: string; provider: string } | null = null
  const ensureModels = (provider: string) => {
    if (!provider || !online() || modelStates.has(provider)) return
    if (!can(provider, "models")) {
      modelStates.set(provider, { mode: "unsupported", list: [] })
      modelsVersion += 1
      return
    }
    const entry: ModelState = { mode: "loading", list: [] }
    modelStates.set(provider, entry)
    void loadAllModels((request) => core.models(request, provider)).then((result) => {
      if (modelStates.get(provider) !== entry) return
      modelStates.set(provider, result.ok ? { mode: "ready", list: result.page.models } : { mode: result.code === "models-unsupported" ? "unsupported" : "failed", list: [] })
      modelsVersion += 1
      signatures.mode = ""
      refresh()
      const wanted = pickAfterLoad
      if (wanted?.provider === provider) pickAfterLoad = null
      if (wanted?.provider === provider && wanted.id === current && result.ok && !modelPick.hidden && !modelPick.disabled) {
        pickedFor = JSON.stringify(composerChoice())
        modelMenu.open(modelPick)
      }
    })
  }
  const modeOf = (provider: string) => modelStates.get(provider)?.mode
  const listOf = (provider: string): ModelInfo[] | null => (modelStates.get(provider)?.mode === "ready" ? modelStates.get(provider)!.list : null)
  const sessionList = (): ModelInfo[] | null => (lastSession?.agent ? listOf(lastSession.agent.provider) : null)
  const reloadModels = (provider?: string) => {
    if (provider === undefined) modelStates.clear()
    else modelStates.delete(provider)
    modelsVersion += 1
    signatures.mode = ""
  }
  const backdrop = el("div", "session-backdrop")
  backdrop.hidden = true
  const dialog = el("div", "session")
  dialog.setAttribute("role", "dialog")
  dialog.setAttribute("aria-modal", "false")
  dialog.setAttribute("aria-labelledby", "session-title")
  const head = el("header", "s-head")
  const back = el("button", "s-back")
  back.type = "button"
  const icon = el("span", "s-icon")
  const titles = el("div", "s-titles")
  const title = el("h2", "s-title")
  title.id = "session-title"
  const meta = el("div", "s-meta")
  const stateEl = el("span", "s-state")
  const ctx = el("span", "s-ctx")
  const schedChip = el("button", "s-sched-chip")
  schedChip.type = "button"
  schedChip.hidden = true
  const backSep = el("span", "s-back-sep", "·")
  backSep.setAttribute("aria-hidden", "true")
  meta.append(back, backSep, stateEl, ctx, schedChip)
  const model = el("span", "s-model")
  const pickButton = (label: string): HTMLButtonElement => {
    const button = el("button", "s-pick")
    button.type = "button"
    button.setAttribute("aria-haspopup", "listbox")
    button.setAttribute("aria-expanded", "false")
    button.setAttribute("aria-label", label)
    return button
  }
  const pickText = (button: HTMLElement, text: string, next = false) => {
    button.replaceChildren(...(next ? [el("span", "s-pick-tag", t("modal.nextTag"))] : []), el("span", "s-pick-text", text))
  }
  const modelPick = pickButton(t("modal.nextModelLabel"))
  const levelPick = pickButton(t("modal.nextLevelLabel"))
  const modePick = pickButton(t("modal.nextModeLabel"))
  const choosingMode = new Set<string>()
  const sessionModes = (): readonly ModeInfo[] => (lastSession?.agent ? modeList(core.modes(), lastSession.agent.provider) : [])
  const modeName = (mode: ModeInfo) => (mode.danger ? `⚠ ${mode.title}` : mode.title)
  const modeMenu = createChoiceMenu({
    label: t("modal.permissionMode"),
    items: () => {
      const agent = lastSession?.agent
      const chosen = agent ? nextMode(agent) : undefined
      return {
        items: [
          ...(agent && chosen === undefined ? [{ value: "", label: t("modal.modeSettings"), detail: t("modal.modeSettingsDetail", { harness: harnessLabel(agent.provider) }), current: true }] : []),
          ...sessionModes().map((mode) => ({
          value: mode.ref,
          label: modeName(mode),
          ...(mode.description ? { detail: mode.danger ? t("modal.modeDangerMeta", { description: mode.description }) : mode.description } : {}),
          current: mode.ref === chosen,
          ...(mode.danger ? { section: t("modal.modeDangerSection") } : {}),
        })),
        ],
        note: "",
      }
    },
    onPick: (value) => {
      const id = current
      const agent = lastSession?.agent
      if (!id || !agent || value === "" || choosingMode.has(id) || agent.modeChoice === value) return
      choosingMode.add(id)
      if (!dispatch({ type: "selectMode", id, mode: value })) choosingMode.delete(id)
      refresh()
    },
  })
  const composerChoice = (): Choice | null => (lastSession?.agent ? nextChoice(lastSession.agent) : null)
  const select = (choice: Choice) => {
    const id = current
    if (!id || selecting.has(id)) return
    selecting.add(id)
    if (!dispatch({ type: "selectModel", id, ...choice })) selecting.delete(id)
    refresh()
  }
  const modelMenu = createChoiceMenu({
    label: t("modal.model"),
    search: t("modal.searchModel"),
    items: (search) => modelItems(sessionList, composerChoice)(search),
    onPick: (ref) => {
      const now = composerChoice()
      if (!now) return
      const next = withModel(sessionList(), now, ref)
      select(next)
      if (now.reasoning !== undefined && next.reasoning === undefined) say(t("modal.levelMissing", { level: levelLabel(now.reasoning), model: modelLabel(sessionList(), ref) }), "info")
    },
  })
  const levelItems = (choice: () => Choice | null) => (): { items: MenuItem[]; note: string } => {
    const now = choice()
    const levels = now ? levelsOf(sessionList(), now.model) : []
    const agent = lastSession?.agent
    const keeps = agent?.reasoning !== undefined && now?.model === agent.model
    return {
      items: [
        ...(keeps ? [] : [{ value: "", label: levelLabel(undefined), meta: t("modal.modelDefault"), current: now?.reasoning === undefined }]),
        ...levels.map((id) => ({ value: id, label: levelLabel(id), current: now?.reasoning === id })),
      ],
      note: "",
    }
  }
  const levelMenu = createChoiceMenu({
    label: t("modal.reasoningLevel"),
    items: levelItems(composerChoice),
    onPick: (value) => {
      const now = composerChoice()
      if (now) select(value ? { model: now.model, reasoning: value } : { model: now.model })
    },
  })
  let pickedFor = ""
  const toggle = (menu: ReturnType<typeof createChoiceMenu>, others: ReturnType<typeof createChoiceMenu>[], button: HTMLElement) => {
    others.forEach((other) => other.close())
    if (menu.isOpen()) menu.close()
    else {
      pickedFor = JSON.stringify(composerChoice())
      menu.open(button)
    }
  }
  const startMenu = createChoiceMenu({
    label: t("modal.model"),
    search: t("modal.searchModel"),
    items: (search) => modelItems(() => listOf(startProvider), () => (current ? startChoices.get(startKey(current)) ?? null : null))(search),
    onPick: (ref) => {
      if (!current) return
      const before = startChoices.get(startKey(current))
      const next = withModel(listOf(startProvider), before ?? { model: ref }, ref)
      startChoices.set(startKey(current), next)
      if (before?.reasoning !== undefined && next.reasoning === undefined) say(t("modal.levelMissing", { level: levelLabel(before.reasoning), model: modelLabel(listOf(startProvider), ref) }), "info")
      signatures.mode = ""
      refresh()
      start.querySelector<HTMLElement>('[data-focus="model"]')?.focus({ preventScroll: true })
    },
  })
  const folderProvider = (mode: "start" | "session") => (mode === "start" ? startProvider : (lastSession?.agent?.provider ?? ""))
  const folderNow = (mode: "start" | "session"): string | undefined => {
    if (mode === "session") return lastSession?.agent?.harness?.folder ?? lastSession?.agent?.harness?.group?.key
    return lastSession?.folder ?? undefined
  }
  const knownHome = () => homeFrom(Object.values(deps.map()?.nodes ?? {}).flatMap((node) => [node.folder ?? undefined, node.agent?.harness?.folder, node.agent?.harness?.group?.key]))
  const folderTarget = (mode: "start" | "session") => (mode === "start" ? start.querySelector<HTMLElement>('[data-focus="folder"]') : side.querySelector<HTMLElement>(".s-folder-change"))
  const openFolderEdit = (mode: "start" | "session") => {
    const id = current
    if (!id) return
    folderEdit = { mode, id, value: folderNow(mode) ?? "" }
    factsSignature = ""
    if (mode === "session") showSide(true)
    refresh()
    const input = (mode === "start" ? start : side).querySelector<HTMLInputElement>(".s-folder-input")
    input?.focus({ preventScroll: true })
    input?.select()
  }
  const endFolderEdit = (focus: boolean) => {
    const mode = folderEdit?.mode
    folderEdit = null
    factsSignature = ""
    refresh()
    if (focus && mode) folderTarget(mode)?.focus({ preventScroll: true })
  }
  const folderInput = (mode: "start" | "session"): HTMLElement => {
    const form = el("form", "s-folder-edit")
    const input = el("input", "s-control s-folder-input")
    input.type = "text"
    input.spellcheck = false
    input.autocomplete = "off"
    input.setAttribute("autocapitalize", "off")
    input.setAttribute("aria-label", t("modal.folderAria"))
    input.placeholder = t("modal.folderPlaceholder")
    input.dataset.focus = "folder-input"
    input.value = folderEdit?.value ?? ""
    const error = folderEdit?.error
    const note = el("div", `s-hint${error ? " error" : ""}`, error ?? t("modal.folderKeys"))
    if (error) input.setAttribute("aria-invalid", "true")
    input.addEventListener("input", () => {
      if (folderEdit) folderEdit.value = input.value
    })
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      endFolderEdit(true)
    })
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (folderEdit?.mode === mode && form.isConnected && !form.contains(document.activeElement)) endFolderEdit(false)
      }, 0)
    })
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      if (!folderEdit) return
      const parsed = typedPath(input.value, knownHome())
      if (!parsed.ok) {
        folderEdit = { ...folderEdit, value: input.value, error: parsed.error }
        factsSignature = ""
        refresh()
        const again = form.isConnected ? input : (mode === "start" ? start : side).querySelector<HTMLInputElement>(".s-folder-input")
        again?.focus({ preventScroll: true })
        return
      }
      folderEdit = null
      factsSignature = ""
      refocusFolder = mode === "session"
      pickFolder(mode, parsed.path)
      folderTarget(mode)?.focus({ preventScroll: true })
    })
    form.append(input, note)
    return form
  }
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
  const pickFolder = (mode: "start" | "session", typed: string) => {
    const id = current
    const provider = folderProvider(mode)
    if (!id || !provider) return refresh()
    if (typed === folderNow(mode)) return refresh()
    const settle = (place: { folder?: string; group: { key: string; title: string } }) => {
      if (current !== id) return
      const folder = place.folder ?? place.group.key
      projectTitles.set(folder, place.group.title)
      if (mode === "start") {
        groupNote = null
        dispatch({ type: "changeFolder", id, folder })
        refresh()
        start.querySelector<HTMLElement>('[data-focus="folder"]')?.focus({ preventScroll: true })
        return
      }
      const from = folderNow("session")
      if (folder === from) return say(t("modal.alreadyRunsIn", { folder }), "info")
      pendingFolders.set(id, { ...(from !== undefined ? { from } : {}), to: folder })
      if (!dispatch({ type: "changeFolder", id, folder })) pendingFolders.delete(id)
      else say(t("modal.folderRequested", { folder }), "info")
      signatures.head = ""
      refresh()
    }
    if (mode === "start") {
      groupNote = { text: t("modal.checking", { path: typed }), tone: "info" }
      refresh()
    } else say(t("modal.checking", { path: typed }), "info")
    void core.folder(typed, harnesses().length > 1 ? provider : undefined).then((result) => {
      if (current !== id) return
      if (result.ok) return settle(result.place)
      if (mode === "session") return say(t("modal.sentence", { text: capital(result.error) }), "error")
      groupNote = { text: t(result.code === "folder-unsupported" ? "modal.sentence" : "modal.writeAnotherFolder", { text: capital(result.error) }), tone: "error" }
      refresh()
    })
  }
  modelPick.addEventListener("click", () => toggle(modelMenu, [levelMenu, modeMenu], modelPick))
  levelPick.addEventListener("click", () => toggle(levelMenu, [modelMenu, modeMenu], levelPick))
  modePick.addEventListener("click", () => toggle(modeMenu, [modelMenu, levelMenu], modePick))
  titles.append(title, meta)
  const actions = el("div", "s-actions")
  const moveButton = el("button", "s-menu-item", t("modal.moveToNode"))
  moveButton.type = "button"
  moveButton.setAttribute("role", "menuitem")
  const stopButton = el("button", "s-stop", t("modal.stop"))
  stopButton.type = "button"
  const untrackButton = el("button", "s-menu-item s-untrack", t("modal.untrack"))
  untrackButton.type = "button"
  const menuButton = el("button", "s-icon-button")
  menuButton.type = "button"
  menuButton.innerHTML = icons.more
  menuButton.title = t("modal.moreActions")
  menuButton.setAttribute("aria-label", menuButton.title)
  menuButton.setAttribute("aria-haspopup", "menu")
  menuButton.setAttribute("aria-expanded", "false")
  const menu = el("div", "s-menu")
  menu.setAttribute("role", "menu")
  menu.hidden = true
  const scheduleButton = el("button", "s-menu-item", t("modal.schedule"))
  scheduleButton.type = "button"
  scheduleButton.setAttribute("role", "menuitem")
  menu.append(scheduleButton, moveButton, untrackButton)
  actions.append(stopButton, menuButton)
  const closeButton = el("button", "s-icon-button s-close", "×")
  closeButton.type = "button"
  closeButton.setAttribute("aria-label", t("modal.close"))
  closeButton.title = t("modal.close")
  head.append(icon, titles, actions, closeButton, menu)
  const noticeEl = el("div", "s-notice")
  noticeEl.setAttribute("role", "status")
  noticeEl.setAttribute("aria-live", "assertive")
  const body = el("div", "s-body")
  const main = el("section", "s-main")
  const needs = el("div", "s-needs")
  const history = el("div", "s-history")
  history.setAttribute("role", "status")
  const chat = el("div", "s-chat")
  chat.setAttribute("aria-live", "polite")
  const tail = el("div", "s-tail")
  const stream = el("div", "s-msg from-agent s-stream")
  const streamText = el("div", "s-text s-md")
  stream.append(el("div", "s-who", t("modal.agent")), streamText)
  stream.hidden = true
  const activityEl = el("div", "s-activity")
  activityEl.hidden = true
  tail.append(stream, activityEl)
  let streamFor: string | null = null
  let streamShown = ""
  let settleTimer = 0
  let paintQueued = false
  let activitySig = ""
  let chatFor: string | null = null
  let justSent: string | null = null
  const plainLimit = 20000
  const composer = el("form", "s-composer")
  const draft = el("textarea", "s-input")
  draft.rows = 1
  draft.setAttribute("aria-label", t("modal.messageAria"))
  const send = el("button", "s-send")
  send.type = "submit"
  send.innerHTML = icons.send
  send.setAttribute("aria-label", t("modal.send"))
  send.title = t("modal.send")
  const fit = (area: HTMLTextAreaElement, lines: number) => {
    const style = getComputedStyle(area)
    const line = parseFloat(style.lineHeight) || 24
    const frame = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + frame
    const cap = Math.max(line + pad, Math.min(lines * line + pad, (chatPane.clientHeight || dialog.clientHeight) * 0.3))
    area.style.height = "auto"
    const want = area.scrollHeight + frame
    area.style.height = `${Math.min(cap, want)}px`
    area.style.overflowY = want > cap ? "auto" : "hidden"
  }
  const grow = () => {
    const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    fit(draft, 10)
    if (stick) chat.scrollTop = chat.scrollHeight
  }
  const say = (text: string, tone: "info" | "error") => {
    notice = { text, tone }
    renderNotice()
  }
  const picker = createPicker({ onNotice: say, onChange: () => refresh() })
  const viewer = createViewer()
  const dictation = createDictation({
    onNotice: say,
    onStart: () => {
      notice = null
      renderNotice()
    },
    onText: (text) => {
      const typed = insertText(draft.value, draft.selectionStart, draft.selectionEnd, text)
      draft.value = typed.value
      grow()
      if (current) drafts.set(current, draft.value)
      if (lastSession) paintSend(lastSession)
      draft.focus({ preventScroll: true })
      draft.setSelectionRange(typed.caret, typed.caret)
    },
  })
  const plusWrap = el("div", "s-plus-wrap")
  const plus = el("button", "s-icon-button")
  plus.type = "button"
  plus.innerHTML = icons.plus
  plus.title = t("modal.attach")
  plus.setAttribute("aria-label", t("modal.attach"))
  plus.setAttribute("aria-haspopup", "menu")
  plus.setAttribute("aria-expanded", "false")
  const kinds = el("div", "s-kinds")
  kinds.setAttribute("role", "menu")
  kinds.hidden = true
  const attachKinds = [{ label: t("modal.file"), hint: picker.button.title, run: () => picker.button.click() }]
  for (const kind of attachKinds) {
    const item = el("button", "s-menu-item", kind.label)
    item.type = "button"
    item.setAttribute("role", "menuitem")
    item.title = kind.hint
    item.addEventListener("click", () => {
      setKinds(false)
      kind.run()
    })
    kinds.append(item)
  }
  plusWrap.append(plus, kinds)
  const tools = el("div", "s-tools")
  const choices = el("span", "s-choices")
  choices.append(model, modelPick, levelPick, modePick)
  const noFilesNote = el("span", "s-no-files")
  noFilesNote.hidden = true
  tools.append(plusWrap, noFilesNote, el("span", "s-tools-gap"), choices, dictation.button, send)
  composer.append(picker.list, draft, tools, modelMenu.element, levelMenu.element, modeMenu.element)
  const keys = el("div", "s-keys", t("modal.composerKeys"))
  const dock = el("div", "s-dock")
  const viewOnly = el("div", "s-view-only")
  viewOnly.setAttribute("role", "status")
  const viewOnlyText = el("span", "")
  const viewOnlyRetry = el("button", "views-link", t("modal.writeAnyway"))
  viewOnlyRetry.type = "button"
  viewOnlyRetry.addEventListener("click", () => {
    if (current) dismissedElsewhere.set(current, lastSession?.messages.length ?? 0)
    if (current) elsewhere.delete(current)
    refresh()
    draft.focus({ preventScroll: true })
  })
  viewOnly.append(el("strong", "", t("modal.viewOnly")), viewOnlyText, document.createTextNode(" "), viewOnlyRetry)
  viewOnly.hidden = true
  dock.append(viewOnly, composer, keys)
  const start = el("form", "s-start")
  let chatTop = 0
  const tabs = createTabs(t("modal.tabsLabel"), [{ id: "chat", label: t("modal.tabChat") }, { id: "refs", label: t("modal.tabRefs") }], (id) => {
    if (id === "chat") chat.scrollTop = atBottom ? chat.scrollHeight : chatTop
  })
  const chatPane = tabs.panel("chat")
  chatPane.append(needs, history, chat, dock, start)
  new ResizeObserver(() => {
    const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    body.style.setProperty("--dock-h", `${dock.offsetHeight}px`)
    if (stick) chat.scrollTop = chat.scrollHeight
  }).observe(dock)
  const refsPanel = createRefsPanel(tabs.panel("refs"), { dispatch: (action) => dispatch(action), say: (text, tone) => say(text, tone) })
  main.append(chatPane, tabs.panel("refs"))
  const side = el("aside", "s-side")
  const section = (name: string) => {
    const box = el("details", "s-sec")
    const summary = el("summary")
    const sum = el("span", "s-sec-sum")
    summary.append(el("span", "s-sec-title", name), sum)
    const content = el("div", "s-sec-body")
    box.append(summary, content)
    box.open = true
    return { box, sum, content }
  }
  const schedSec = section(t("modal.sectionSchedule"))
  const tasksSec = section(t("modal.sectionTasks"))
  const tasksList = el("ul", "s-tasks")
  tasksSec.content.append(tasksList)
  const subsSec = section(t("modal.sectionSubagents"))
  const subsList = el("ul", "s-subs")
  const idleSec = section(t("modal.sectionIdle"))
  idleSec.box.classList.add("nested")
  idleSec.box.open = false
  const idleList = el("ul", "s-subs")
  idleSec.content.append(idleList)
  subsSec.content.append(subsList, idleSec.box)
  const skillsSec = section("Skills")
  const mcpSec = section("MCP")
  skillsSec.box.open = false
  mcpSec.box.open = false
  skillsSec.box.classList.add("nested")
  mcpSec.box.classList.add("nested")
  const ctxCard = el("div", "s-sec s-ctx-card")
  const ctxTitle = el("span", "s-sec-title", t("modal.sectionContext"))
  const ctxBar = el("span", "s-ctx-bar")
  const ctxFill = el("span", "s-ctx-fill")
  ctxBar.append(ctxFill)
  ctxBar.setAttribute("role", "meter")
  ctxBar.setAttribute("aria-label", t("modal.contextUsed"))
  ctxBar.setAttribute("aria-valuemin", "0")
  ctxBar.setAttribute("aria-valuemax", "100")
  const ctxValue = el("span", "s-ctx-value")
  const ctxNote = el("div", "s-hint")
  const ctxRow = el("div", "s-ctx-row")
  ctxRow.append(ctxTitle, ctxBar, ctxValue)
  ctxCard.append(ctxRow, ctxNote)
  const sessionSec = section(t("modal.sectionSession"))
  const sessionFacts = el("dl", "s-kv")
  let factsSignature = ""
  sessionSec.content.append(sessionFacts)
  const sourcesSec = section(t("modal.sectionSources"))
  sourcesSec.box.open = false
  sourcesSec.content.append(skillsSec.box, mcpSec.box)
  side.append(ctxCard, sessionSec.box, schedSec.box, tasksSec.box, subsSec.box, sourcesSec.box)
  side.id = "s-side"
  const sideBar = el("button", "s-side-bar")
  sideBar.type = "button"
  sideBar.setAttribute("aria-controls", side.id)
  sideBar.setAttribute("aria-expanded", "false")
  const sideFolded = () => getComputedStyle(sideBar).display !== "none"
  const showSide = (open: boolean) => {
    body.classList.toggle("side-open", open)
    sideBar.setAttribute("aria-expanded", String(open))
  }
  sideBar.addEventListener("click", () => showSide(!body.classList.contains("side-open")))
  main.addEventListener("pointerdown", () => showSide(false))
  body.append(sideBar, main, side)
  dialog.append(head, tabs.element, noticeEl, body, viewer.element)
  const grip = el("div", "s-grip")
  grip.tabIndex = 0
  grip.setAttribute("role", "separator")
  grip.setAttribute("aria-orientation", "vertical")
  grip.setAttribute("aria-label", t("modal.gripAria"))
  grip.title = t("modal.gripTitle")
  backdrop.append(grip, dialog)
  document.body.append(backdrop)
  for (const box of [backdrop, dialog]) box.addEventListener("scroll", () => box.scrollTop !== 0 && (box.scrollTop = 0))
  const readWidth = (): string | null => {
    try {
      return window.localStorage.getItem(panelKey)
    } catch {
      return null
    }
  }
  let preferred = preferredPanel(readWidth())
  let inside = false
  backdrop.addEventListener("focusin", () => (inside = true))
  backdrop.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !backdrop.contains(event.relatedTarget)) inside = false
  })
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof Node) || !backdrop.contains(event.target)) inside = false
    },
    true,
  )
  let shown = false
  let hideTimer = 0
  const still = window.matchMedia("(prefers-reduced-motion: reduce)")
  const width = () => (fullPanel(window.innerWidth) ? window.innerWidth : shownPanel(preferred, window.innerWidth))
  const paintWidth = () => {
    const now = width()
    document.documentElement.style.setProperty("--panel-w", `${now}px`)
    grip.setAttribute("aria-valuenow", String(now))
    grip.setAttribute("aria-valuemin", String(clampPanel(0, window.innerWidth)))
    grip.setAttribute("aria-valuemax", String(clampPanel(window.innerWidth, window.innerWidth)))
    return now
  }
  const resizeTo = (next: number, save: boolean) => {
    preferred = clampPanel(next, window.innerWidth)
    const now = paintWidth()
    if (save) {
      try {
        window.localStorage.setItem(panelKey, String(preferred))
      } catch {}
    }
    if (shown) deps.onResize(now)
  }
  paintWidth()
  const keyboard = () => {
    const visible = window.visualViewport
    backdrop.style.setProperty("--kb", `${visible ? keyboardInset(window.innerHeight, visible.height, visible.offsetTop) : 0}px`)
  }
  window.visualViewport?.addEventListener("resize", keyboard)
  window.visualViewport?.addEventListener("scroll", keyboard)
  let gripDrag: number | null = null
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || fullPanel(window.innerWidth)) return
    event.preventDefault()
    gripDrag = event.pointerId
    try {
      grip.setPointerCapture(event.pointerId)
    } catch {}
    backdrop.classList.add("resizing")
  })
  grip.addEventListener("pointermove", (event) => {
    if (gripDrag !== event.pointerId) return
    resizeTo(window.innerWidth - event.clientX, false)
  })
  const endGrip = (event: PointerEvent) => {
    if (gripDrag !== event.pointerId) return
    gripDrag = null
    backdrop.classList.remove("resizing")
    resizeTo(width(), true)
  }
  grip.addEventListener("pointerup", endGrip)
  grip.addEventListener("pointercancel", endGrip)
  grip.addEventListener("keydown", (event) => {
    const delta = event.key === "ArrowLeft" ? panelStep : event.key === "ArrowRight" ? -panelStep : 0
    if (delta === 0) return
    event.preventDefault()
    resizeTo(width() + delta, true)
  })
  window.addEventListener("resize", () => paintWidth())
  backdrop.addEventListener("transitionend", (event) => {
    if (event.target === backdrop && !shown) backdrop.hidden = true
  })

  const dispatch = (action: Action): boolean => {
    notice = null
    renderNotice()
    return core.dispatch(action)
  }

  const lists = createHarnessLists({
    skillsSec,
    mcpSec,
    skills: (node) => core.skills(node),
    mcps: (node) => core.mcps(node),
    refOf: (node) => deps.map()?.nodes[node]?.agent?.ref,
    onChange: () => refresh(),
  })
  const schedule = createSchedulePanel({ section: schedSec, skills: lists.skills, dispatch, zone: () => core.zone(), onChange: () => refresh() })
  window.setInterval(() => {
    if (current && lastSession?.agent && (lastSession.schedule || schedule.editing())) {
      renderChip(lastSession)
      schedule.render(lastSession.id, lastSession.agent.ref, lastSession.schedule, online(), Date.now())
    }
  }, 1000)

  const renderNotice = () => {
    const offline = !core.live
      ? t("modal.offlineDemo")
      : status !== "open"
        ? t("modal.offlineLost")
        : ""
    const shown = notice ?? (offline ? { text: offline, tone: "info" as const } : null)
    noticeEl.textContent = shown?.text ?? ""
    noticeEl.className = `s-notice${shown ? ` ${shown.tone}` : ""}`
  }

  const disarm = () => {
    window.clearTimeout(armTimer)
    armed = false
  }

  const lockOf = (session: Session): string | undefined =>
    session.agent && !can(session.agent.provider, "sendMessage") ? t("modal.readOnlyHarness", { harness: harnessLabel(session.agent.provider) }) : quietSubagent(session)

  const interruptOffered = (session: Session): boolean => {
    const agent = session.agent
    const asking = agent?.state === "waiting_user"
    if (!agent || !(agent.state === "working" || asking)) return false
    return (asking || quietSubagent(session) === undefined) && foreignOf(session) === undefined && can(agent.provider, "interrupt")
  }

  const paintSend = (session: Session) => {
    const agent = session.agent
    const ended = agent?.state === "done" || agent?.state === "failed"
    const waiting = sending.has(session.id)
    const stopping = interrupting.has(session.id)
    const stop = !waiting && interruptOffered(session) && draft.value.trim() === "" && picker.ready(session.id).length === 0 && !picker.busy(session.id)
    composer.classList.toggle("sending", waiting)
    send.dataset.mode = stop ? "stop" : "send"
    send.type = stop ? "button" : "submit"
    send.disabled = stop ? !online() || stopping : !online() || ended || waiting || selecting.has(session.id)
    send.classList.toggle("busy", waiting)
    send.classList.toggle("stop", stop)
    send.classList.toggle("armed", stop && armed)
    send.innerHTML = waiting ? icons.busy : stop ? icons.stop : icons.send
    const label = waiting ? t("modal.sending") : !stop ? t("modal.send") : stopping ? t("modal.stopping") : armed ? t("modal.confirm") : t("modal.stop")
    send.setAttribute("aria-label", label)
    send.title = !stop ? label : armed ? t("modal.stopArmedTitle") : t("modal.stopTitle")
    send.setAttribute("aria-busy", String(waiting || (stop && stopping)))
  }

  const paintStops = () => {
    if (!lastSession) return
    renderActions(lastSession)
    paintSend(lastSession)
  }

  const renderActions = (session: Session) => {
    const agent = session.agent
    scheduleButton.hidden = !agent || !core.live
    scheduleButton.textContent = session.schedule ? t("modal.editSchedule") : t("modal.schedule")
    scheduleButton.disabled = !online()
    moveButton.hidden = !agent
    moveButton.disabled = !online() || moving
    moveButton.title = t("modal.moveTitle")
    const asking = agent?.state === "waiting_user"
    const working = agent?.state === "working" || asking
    if (!working) {
      interrupting.delete(session.id)
      disarm()
    }
    const stopping = interrupting.has(session.id)
    stopButton.hidden = !interruptOffered(session) || (lockOf(session) ?? foreignOf(session)) === undefined
    stopButton.disabled = !online() || stopping
    stopButton.classList.toggle("armed", armed)
    stopButton.textContent = stopping ? t("modal.stopping") : armed ? t("modal.confirm") : t("modal.stop")
    stopButton.title = armed ? t("modal.stopArmedTitle") : t("modal.stopTitle")
    const leaving = untracking.has(session.id)
    untrackButton.hidden = session.tracked === 0 || !core.live
    untrackButton.disabled = !online() || leaving
    untrackButton.classList.toggle("armed", untrackArmed)
    const hiddenBelow = untrackArmed ? deps.hiddenSessions(session.id) : 0
    untrackButton.textContent = leaving
      ? t("modal.untracking")
      : untrackArmed
        ? hiddenBelow > 0
          ? hiddenBelow === 1
            ? t("modal.untrackAgainHiddenOne", { n: hiddenBelow })
            : t("modal.untrackAgainHiddenMany", { n: hiddenBelow })
          : t("modal.untrackAgain")
        : t("modal.untrack")
    untrackButton.title = untrackArmed
      ? session.tracked === 1
        ? t("modal.untrackArmedTitleOne")
        : t("modal.untrackArmedTitleMany", { n: session.tracked })
      : t("modal.untrackTitle")
    const place = agent ? menu : start
    if (untrackButton.parentElement !== place) place.append(untrackButton)
    untrackButton.classList.toggle("s-menu-item", place === menu)
    if (place === menu) untrackButton.setAttribute("role", "menuitem")
    else untrackButton.removeAttribute("role")
    menuButton.hidden = moveButton.hidden && (untrackButton.hidden || place !== menu)
    if (menuButton.hidden) setMenu(false)
  }

  const disarmUntrack = () => {
    window.clearTimeout(untrackTimer)
    untrackArmed = false
  }

  const requestLoad = (id: string, limit: number | undefined, auto: boolean) => {
    loads.set(id, auto)
    limits.set(id, limit ?? firstLoad)
    loadFailed.delete(id)
    if (!dispatch({ type: "loadConversation", id, limit: limit ?? firstLoad })) {
      loads.delete(id)
      loadFailed.set(id, "")
    }
  }

  const renderHistory = (session: Session) => {
    const id = session.id
    const last = limits.get(id) ?? firstLoad
    const state = !session.agent || !core.live || !can(session.agent.provider, "loadConversation")
      ? "none"
      : loads.has(id)
        ? "loading"
        : loadFailed.has(id)
          ? "failed"
          : core.more(id) === true
            ? last >= maxLoad
              ? "capped"
              : "more"
            : "none"
    history.hidden = state === "none" || state === "more"
    if (state === history.dataset.state) return
    history.dataset.state = state
    history.replaceChildren()
    history.setAttribute("aria-busy", String(state === "loading"))
    const button = (label: string, run: () => void) => {
      const control = el("button", "s-older", label)
      control.type = "button"
      control.addEventListener("click", run)
      return control
    }
    if (state === "loading") history.append(el("span", "", t("modal.loadingConversation")))
    else if (state === "capped") history.append(el("span", "", t("modal.olderBeyond", { n: maxLoad })))
    else if (state === "failed")
      history.append(el("span", "s-bad", [t("modal.conversationFailed"), loadFailed.get(id)].filter(Boolean).join(" ")), button(t("modal.retry"), () => {
          if (loads.has(id)) return
          keepScroll = last > firstLoad
          requestLoad(id, last, false)
          refresh()
        }))

  }

  const loadOlder = () => {
    const id = current
    if (!id || !online() || loads.has(id) || loadFailed.has(id) || core.more(id) !== true) return
    const last = limits.get(id) ?? firstLoad
    if (last >= maxLoad) return
    keepScroll = true
    requestLoad(id, Math.min(maxLoad, last * 2), false)
    refresh()
  }
  for (const box of [chat, side]) {
    let still = 0
    box.addEventListener(
      "scroll",
      () => {
        box.classList.add("scrolling")
        window.clearTimeout(still)
        still = window.setTimeout(() => box.classList.remove("scrolling"), 800)
      },
      { passive: true },
    )
  }
  let atBottom = true
  chat.addEventListener("click", (event) => {
    if (markdownClick(event.target)) event.stopPropagation()
  })
  chat.addEventListener("scroll", () => {
    if (chatPane.hidden) return
    chatTop = chat.scrollTop
    atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    if (chat.scrollTop < 96) loadOlder()
  })
  new ResizeObserver(() => {
    if (atBottom && !chatPane.hidden) chat.scrollTop = chat.scrollHeight
  }).observe(chat)
  chat.addEventListener(
    "load",
    () => {
      if (atBottom) chat.scrollTop = chat.scrollHeight
    },
    true,
  )

  const ensureLoaded = (session: Session) => {
    const id = session.id
    if (!session.agent || !core.live || !online() || core.more(id) !== undefined || loads.has(id) || loadFailed.has(id)) return
    if (!can(session.agent.provider, "loadConversation")) return
    requestLoad(id, undefined, true)
  }

  const renderHead = (session: Session) => {
    const agent = session.agent
    const helpers = agent ? deps.helpers(session.id) : 0
    const where = agent?.harness?.folder ?? agent?.harness?.group?.key
    const pending = pendingFolders.get(session.id)
    if (pending && pending.from !== where) {
      pendingFolders.delete(session.id)
      if (where !== undefined) notice = { text: t("modal.folderConfirmed", { folder: where }), tone: "info" }
    }
    const asked = pendingFolders.get(session.id)?.to
    const movable = !!agent && agent.owner === undefined && can(agent.provider, "regroup") && can(agent.provider, "folder")
    const parts = agent ? [agent.provider, agent.model, agent.reasoning, agent.harness?.group?.key, where, asked, movable && online(), contextLabel(agent), moodOf(agent, helpers), helpers] : []
    const editing = folderEdit?.mode === "session" && folderEdit.id === session.id ? (folderEdit.error ?? "editing") : null
    const signature = JSON.stringify([session.title, session.icon, agent?.state, agent?.role, parts, session.parent, deps.colorOf(session.id), modelsVersion, editing])
    if (signature === signatures.head) return
    signatures.head = signature
    dialog.style.setProperty("--c", deps.colorOf(session.id))
    dialog.style.setProperty("--on-c", inkOn(deps.colorOf(session.id)))
    back.hidden = session.parent === null
    backSep.hidden = session.parent === null
    back.textContent = session.parent ? `← ${session.parent.title}` : ""
    back.title = session.parent ? t("modal.backTo", { title: session.parent.title }) : ""
    icon.textContent = session.icon ?? ""
    icon.hidden = !session.icon
    title.textContent = session.title.trim() || t("modal.untitled")
    stateEl.replaceChildren()
    ctx.hidden = !agent
    stateEl.hidden = Boolean(agent)
    if (agent) {
      const role = roleLabel(agent.role, deps.roles)
      const used = Math.round(agent.contextUsed * 100)
      const tired = moodOf(agent) === "tired"
      const state = stateText(agent.state, helpers, deps.states, deps.waiting(session.id))
      ctx.replaceChildren(robotIcon(agent.state, moodOf(agent, helpers), helpers), document.createTextNode(used > 0 ? `${state} · ${used}%` : state))
      ctx.title = tired ? t("modal.contextNearlyFull") : ""
      ctxFill.style.width = `${Math.min(100, Math.max(0, agent.contextUsed * 100))}%`
      ctxCard.classList.toggle("tired", tired)
      ctxBar.setAttribute("aria-valuenow", String(used))
      ctxValue.textContent = used > 0 ? `${used}%` : "—"
      ctxValue.title = used > 0 ? "" : t("modal.contextUnknown")
      ctxNote.textContent = tired ? t("modal.contextTired") : ""
      ctxNote.hidden = !tired
      const list = listOf(agent.provider)
      const rows = sessionRows({
        harness: harnessLabel(agent.provider),
        folder: where,
        project: agent.harness?.group && agent.harness.group.key !== where ? agent.harness.group.title : undefined,
        model: modelLabel(list, agent.model),
        provider: agent.model.includes("/") ? agent.model.slice(0, agent.model.indexOf("/")) : agent.provider,
        reasoning: levelLabel(agent.reasoning),
        role: role ?? undefined,
      })
      const factsKey = JSON.stringify([session.id, agent.provider, rows, movable, online(), asked, editing])
      if (factsKey !== factsSignature) {
      factsSignature = factsKey
      const keep = document.activeElement instanceof HTMLElement && document.activeElement.matches(".s-folder-change") && sessionFacts.contains(document.activeElement)
      sessionFacts.replaceChildren()
      for (const [rowIndex, [name, value]] of rows.entries()) {
        const isFolder = rowIndex === 1
        if (!value && !(isFolder && movable)) continue
        const dd = el("dd")
        if (isFolder && value) {
          const path = el("span", "s-path")
          path.append(el("bdi", "", value))
          dd.append(path)
        } else dd.textContent = value ?? ""
        if (value) dd.title = value
        if (isFolder && asked) dd.append(el("div", "s-hint", t("modal.folderAsked", { folder: asked })))
        if (isFolder && movable && editing !== null) {
          dd.replaceChildren(folderInput("session"))
          dd.removeAttribute("title")
        } else if (isFolder && movable) {
          const change = el("button", "s-older s-folder-change", t("modal.changeFolder"))
          change.type = "button"
          change.disabled = !online() || asked !== undefined
          change.addEventListener("click", () => {
            openFolderEdit("session")
          })
          dd.append(change)
        }
        sessionFacts.append(el("dt", "", name), dd)
      }
      if ((refocusFolder || keep) && editing === null) {
        refocusFolder = false
        sessionFacts.querySelector<HTMLElement>(".s-folder-change")?.focus({ preventScroll: true })
      }
      }
    } else {
      stateEl.append(document.createTextNode(t("modal.noAgent")))
      factsSignature = ""
      sessionFacts.replaceChildren()
    }
  }

  const answerCard = (request: Pending): HTMLElement => {
    const card = el("div", `s-ask ${request.kind}`)
    const sent = sentAnswers.has(request.id)
    const unknown = request.text.trim() === ""
    card.append(
      el("div", "s-ask-kind", request.from !== undefined ? t(request.kind === "permission" ? "modal.askPermissionFrom" : "modal.askQuestionFrom", { name: request.from }) : request.kind === "permission" ? t("modal.askPermission") : t("modal.askQuestion")),
      el("div", `s-ask-text${unknown ? " missing" : ""}`, unknown ? t("modal.requestMissing") : request.text),
      ...(unknown || request.note === undefined ? [] : [el("div", "s-ask-note", request.note)]),
    )
    const answer = (value: string) => {
      if (!current || value.trim() === "" || (lastSession?.agent !== undefined && !can(lastSession.agent.provider, "answerRequest"))) return
      sentAnswers.add(request.id)
      signatures.needs = ""
      if (!dispatch({ type: "answerRequest", id: request.node ?? current, requestId: request.id, answer: value })) sentAnswers.delete(request.id)
      refresh()
    }
    if (request.kind === "permission") {
      const row = el("div", "s-ask-row")
      const allow = el("button", "s-choice allow", t("modal.allow"))
      const always = el("button", "s-choice allow always", t("modal.allowAlways"))
      always.title = t("modal.allowAlwaysTitle")
      const deny = el("button", "s-choice deny", t("modal.deny"))
      const buttons = [[allow, "allow"], ...(request.always ? [[always, "always"] as const] : []), [deny, "deny"]] as const
      for (const [button, value] of buttons) {
        button.type = "button"
        button.disabled = sent || !online() || unknown || (lastSession?.agent !== undefined && !can(lastSession.agent.provider, "answerRequest"))
        button.addEventListener("click", () => answer(value))
      }
      row.append(...buttons.map(([button]) => button))
      card.append(row)
    } else {
      const form = el("form", "s-ask-row")
      const input = el("textarea", "s-input")
      input.rows = 1
      input.placeholder = t("modal.yourAnswer")
      input.setAttribute("aria-label", t("modal.answerAria", { text: request.text || t("modal.questionFallback") }))
      input.dataset.request = request.id
      input.value = answers.get(`${current}|${request.id}`) ?? ""
      input.disabled = sent || !online() || unknown || (lastSession?.agent !== undefined && !can(lastSession.agent.provider, "answerRequest"))
      input.addEventListener("input", () => {
        answers.set(`${current}|${request.id}`, input.value)
        fit(input, 6)
      })
      window.requestAnimationFrame(() => input.isConnected && fit(input, 6))
      const reply = el("button", "s-primary", t("modal.reply"))
      reply.type = "submit"
      reply.disabled = input.disabled
      form.append(input, reply)
      form.addEventListener("submit", (event) => {
        event.preventDefault()
        answer(input.value)
      })
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault()
          answer(input.value)
        }
      })
      card.append(form)
    }
    if (sent) card.append(el("div", "s-ask-sent", t("modal.answerSent")))
    return card
  }

  const renderNeeds = (session: Session) => {
    const signature = JSON.stringify([session.pending, [...sentAnswers], online()])
    if (signature === signatures.needs) return
    const focused = document.activeElement instanceof HTMLTextAreaElement && needs.contains(document.activeElement) ? document.activeElement : null
    const caret = focused ? { id: focused.dataset.request!, start: focused.selectionStart, end: focused.selectionEnd } : null
    const known = new Set(lastPending)
    const answerable = session.pending.filter((request) => request.text.trim() !== "")
    lastPending = answerable.map((request) => request.id)
    const arrived = answerable.find((request) => !known.has(request.id))
    const idle = !dialog.contains(document.activeElement) || (document.activeElement === draft && draft.value.trim() === "")
    signatures.needs = signature
    needs.replaceChildren()
    needs.hidden = session.pending.length === 0
    chatPane.classList.toggle("needs-open", !needs.hidden)
    if (session.pending.length === 0) return
    needs.append(el("h3", "", t("modal.needsYou")), ...session.pending.map(answerCard))
    const again = caret ? needs.querySelector<HTMLTextAreaElement>(`textarea[data-request="${CSS.escape(caret.id)}"]:not(:disabled)`) : null
    if (again && caret) {
      again.focus({ preventScroll: true })
      again.setSelectionRange(caret.start, caret.end)
    }
    if (arrived?.kind === "question" && idle && primed) needs.querySelector<HTMLElement>(`textarea[data-request="${CSS.escape(arrived.id)}"]:not(:disabled)`)?.focus({ preventScroll: true })
  }

  const bubble = (message: Session["messages"][number], messages: Session["messages"]): HTMLElement => {
    const item = el("div", `s-msg from-${message.from}${message.request ? " asks" : ""}`)
    if (message.from === "system") {
      const note = systemNote(message)
      item.append(el("div", "s-who", whoLabel(message)), el("div", "s-text", note.title))
      if (note.detail) item.append(el("div", "s-detail", note.detail))
      return item
    }
    const text = el("div", "s-text s-md")
    text.append(renderMarkdown(document, shownText(message, messages)))
    placePaths(text)
    item.append(el("div", "s-who", whoLabel(message)), text)
    if (message.attachments?.length) item.append(attachmentsView(message.attachments, viewer.open))
    return item
  }

  const placeTail = () => {
    if (chat.lastElementChild !== tail) chat.append(tail)
  }

  const turnsOf = new Map<string, Turn[]>()
  const seenAgents = new Map<string, Seen>()
  let turnNodes: HTMLElement[] = []
  let turnsSig = ""
  const sessionKey = (agent: Pick<Agent, "provider" | "ref">) => `${agent.provider}|${agent.ref}`

  const toolLines = 12
  const toolMark: Record<ToolCall["state"] | "stale", string> = { running: "", done: "✓", failed: "✕", stale: "–" }
  const openOutputs = new Set<string>()
  const openTools = new Set<string>()
  let toolsLive = false
  const toolEntry = (tool: ToolCall, index: number): HTMLElement => {
    const deep = tool.detail !== undefined || tool.output !== undefined || tool.exit !== undefined
    const item = el("li", "s-tool")
    const shown = tool.state === "running" && !toolsLive ? "stale" : tool.state
    item.dataset.state = shown
    item.dataset.toolId = tool.id
    item.dataset.kind = tool.kind
    item.dataset.toolIndex = String(index)
    const mark = el("span", "s-tool-mark", toolMark[shown])
    mark.setAttribute("role", "img")
    mark.setAttribute("aria-label", t(shown === "running" ? "modal.toolRunning" : shown === "failed" ? "modal.toolFailed" : shown === "stale" ? "modal.toolNoResult" : "modal.toolDone"))
    const line = el("span", "s-tool-line")
    if (tool.kind === "command") {
      if (tool.description) line.append(el("span", "s-tool-desc", tool.description))
      line.append(el("code", "s-tool-cmd", tool.summary))
    } else {
      line.append(el("span", "s-tool-name", tool.name.startsWith("mcp__") ? "mcp" : tool.name), el("span", "s-tool-text", tool.summary))
    }
    line.title = tool.description ? `${tool.description}\n${tool.summary}` : tool.summary
    const row = el(deep ? "summary" : "div", "s-tool-row")
    row.append(mark, line)
    if (tool.exit !== undefined) row.append(el("span", "s-tool-exit", t("modal.toolExit", { code: tool.exit })))
    if (!deep) {
      item.append(row)
      return item
    }
    const box = el("details", "s-tool-box")
    const body = el("div", "s-tool-body")
    if (tool.detail !== undefined || tool.kind === "command") body.append(el("pre", "s-tool-full", tool.detail ?? tool.summary))
    if (tool.output !== undefined) {
      const preview = outputPreview(tool.output, toolLines)
      const expanded = () => openOutputs.has(tool.id)
      const out = el("pre", "s-tool-out", preview.hidden > 0 && expanded() ? tool.output : preview.shown)
      body.append(out)
      if (preview.hidden > 0) {
        const more = el("button", "s-older s-tool-more", expanded() ? t("modal.toolShowLess") : t("modal.toolShowMore", { n: preview.hidden }))
        more.type = "button"
        more.setAttribute("aria-expanded", String(expanded()))
        more.addEventListener("click", () => {
          if (expanded()) openOutputs.delete(tool.id)
          else openOutputs.add(tool.id)
          out.textContent = expanded() ? tool.output! : preview.shown
          more.textContent = expanded() ? t("modal.toolShowLess") : t("modal.toolShowMore", { n: preview.hidden })
          more.setAttribute("aria-expanded", String(expanded()))
        })
        body.append(more)
      }
      if (tool.more) body.append(el("div", "s-hint", t("modal.toolOutputCut")))
    } else if (tool.state !== "running" && tool.kind === "command") body.append(el("div", "s-hint", t("modal.toolNoOutput")))
    box.append(row, body)
    item.append(box)
    return item
  }

  const toolGroup = (key: string): HTMLElement => {
    const group = el("details", "s-used s-tool-group")
    group.dataset.key = key
    group.addEventListener("toggle", () => {
      for (const item of group.querySelectorAll<HTMLElement>(".s-tool")) {
        if (group.open) openTools.add(item.dataset.toolId!)
        else openTools.delete(item.dataset.toolId!)
      }
    })
    group.append(el("summary", "s-used-sum"), el("ul", "s-used-list s-tool-list"))
    return group
  }

  const titleGroup = (group: HTMLElement, messages: Session["messages"]) => {
    const tools = [...group.querySelectorAll<HTMLElement>(".s-tool")].map((item) => messages[Number(item.dataset.toolIndex)]?.tool).filter((tool): tool is ToolCall => tool !== undefined)
    group.querySelector(".s-used-sum")!.textContent = toolSummary(tools)
    const opened = tools.some((tool) => openTools.has(tool.id))
    if ((group as HTMLDetailsElement).open !== opened) (group as HTMLDetailsElement).open = opened
    group.classList.toggle("has-running", tools.some((tool) => tool.state === "running"))
    group.classList.toggle("has-failed", tools.some((tool) => tool.state === "failed"))
  }

  const patchTools = (messages: Session["messages"], changed: number[]): boolean => {
    for (const index of changed) {
      const old = chat.querySelector<HTMLElement>(`.s-tool[data-tool-index="${index}"]`)
      const tool = messages[index]?.tool
      if (!old || !tool) return false
      const wasOpen = old.querySelector<HTMLDetailsElement>(".s-tool-box")?.open ?? false
      const focused = old.contains(document.activeElement) ? (document.activeElement as HTMLElement).classList.contains("s-tool-more") ? ".s-tool-more" : ".s-tool-row" : null
      const fresh = toolEntry(tool, index)
      const box = fresh.querySelector<HTMLDetailsElement>(".s-tool-box")
      if (box) box.open = wasOpen
      old.replaceWith(fresh)
      if (focused) (fresh.querySelector<HTMLElement>(focused) ?? fresh.querySelector<HTMLElement>(".s-tool-row"))?.focus({ preventScroll: true })
      const group = fresh.closest<HTMLElement>(".s-tool-group")
      if (group) titleGroup(group, messages)
    }
    return true
  }

  const turnFoot = (turn: Turn): HTMLElement | null => {
    const parts = [
      ...(turn.model ? [modelLabel(sessionList(), turn.model)] : []),
      ...(turn.started !== undefined && turn.ended !== undefined ? [durationLabel(turn.ended - turn.started)] : []),
    ]
    if (parts.length === 0) return null
    const foot = el("div", "s-foot", parts.join(" · "))
    if (turn.model) foot.title = t("modal.turnModel", { model: turn.model })
    return foot
  }

  const placeTurns = () => {
    if (!current) return
    const agent = lastSession?.id === current ? lastSession.agent : undefined
    const key = agent ? sessionKey(agent) : ""
    const messages = (lastSession?.id === current ? lastSession.messages : []).slice(0, shownMessages)
    const known = turnsOf.get(key) ?? []
    const turns = shownMessages > 0 ? resolvePending(known, messages) : known
    if (turns !== known) turnsOf.set(key, turns)
    const sig = JSON.stringify([current, key, shownKeys.slice(0, shownMessages), turns, sessionList()?.length ?? 0])
    if (sig === turnsSig && turnNodes.every((node) => node.isConnected)) return
    turnsSig = sig
    followEnd(() => {
      const placed: HTMLElement[] = []
      const bubbleAt = (index: number) => chat.querySelector<HTMLElement>(`:scope > .s-msg[data-index="${index}"]`)
      for (const { turn, footer } of turnPlaces(turns, messages)) {
        const foot = footer === null ? null : turnFoot(turn)
        const after = footer === null ? null : bubbleAt(footer)
        if (foot && after) {
          after.after(foot)
          placed.push(foot)
        }
      }
      for (const node of turnNodes) if (!placed.includes(node)) node.remove()
      turnNodes = placed
    })
  }

  const nodeSession = new Map<string, string>()

  const observeAgent = (id: string, agent: Agent | undefined): boolean => {
    if (!agent) {
      nodeSession.delete(id)
      return false
    }
    const key = sessionKey(agent)
    nodeSession.set(id, key)
    const before = seenAgents.get(key)
    const turns = turnsOf.get(key) ?? []
    const messages = core.conversations()[id]
    seenAgents.set(key, { state: agent.state, activity: agent.activity, activityKind: agent.activityKind, model: agent.model })
    const next = observeTurn(turns, before, agent, messages === undefined ? undefined : anchorOf(messages), Date.now())
    if (next === turns) return false
    turnsOf.set(key, next)
    return id === current
  }

  core.subscribe((events) => {
    let touched = false
    for (const event of events) {
      if (event.type === "snapshot") {
        nodeSession.clear()
        for (const node of Object.values(event.map.nodes)) touched = observeAgent(node.id, node.agent) || touched
      }
      else if (event.type === "nodeAdded") touched = observeAgent(event.node.id, event.node.agent) || touched
      else if (event.type === "nodeChanged" && "agent" in event.changes) touched = observeAgent(event.id, event.changes.agent ?? undefined) || touched
      else if (event.type === "nodeRemoved") nodeSession.delete(event.id)
    }
    const alive = new Set(nodeSession.values())
    for (const key of new Set([...turnsOf.keys(), ...seenAgents.keys()])) {
      if (alive.has(key)) continue
      turnsOf.delete(key)
      seenAgents.delete(key)
    }
    if (touched) placeTurns()
  })

  const followEnd = (run: () => void) => {
    const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    run()
    if (stick) chat.scrollTop = chat.scrollHeight
  }

  const endStream = () => {
    window.clearTimeout(settleTimer)
    stream.hidden = true
    streamText.replaceChildren()
    streamFor = null
    streamShown = ""
  }

  const renderActivity = (session: Session | null) => {
    const line = session?.agent ? activityLine(session.agent) : null
    const hide = !line || (line.kind === "writing" && !stream.hidden)
    const sig = hide || !line ? "" : JSON.stringify(line)
    if (sig === activitySig) return
    activitySig = sig
    followEnd(() => {
      activityEl.hidden = hide
      if (hide || !line) return activityEl.replaceChildren()
      activityEl.dataset.kind = line.kind
      activityEl.title = line.label ? `${line.name}: ${line.label}` : line.name
      activityEl.replaceChildren(el("span", "s-activity-dot"), el("span", "s-activity-name", line.name), ...(line.label ? [el("span", "s-activity-label", line.label)] : []))
      placeTail()
    })
  }

  const paintStream = () => {
    paintQueued = false
    if (!current) return
    const now = core.partial(current)
    if (!now) {
      if (streamFor !== null) {
        window.clearTimeout(settleTimer)
        settleTimer = window.setTimeout(() => {
          followEnd(endStream)
          renderActivity(lastSession)
        }, 2000)
      }
      return
    }
    window.clearTimeout(settleTimer)
    if (now.messageId === streamFor && now.text === streamShown) return
    followEnd(() => {
      streamFor = now.messageId
      streamShown = now.text
      if (now.text.length <= plainLimit) {
        streamText.replaceChildren(renderMarkdown(document, now.text))
        placePaths(streamText)
      }
      else if (streamText.firstChild?.nodeType === Node.TEXT_NODE && streamText.childNodes.length === 1) streamText.firstChild.textContent = now.text
      else streamText.replaceChildren(document.createTextNode(now.text))
      streamText.classList.toggle("s-md", now.text.length <= plainLimit)
      stream.hidden = false
      placeTail()
    })
    renderActivity(lastSession)
  }

  core.onPartial((id) => {
    if (id !== current || paintQueued) return
    paintQueued = true
    window.requestAnimationFrame(paintStream)
  })

  let pathsFolder: string | undefined
  const folderOfSession = (session: Session | null | undefined) => session?.agent?.harness?.folder ?? session?.folder ?? undefined
  const placePaths = (box: HTMLElement, session = lastSession) => {
    pathsFolder = folderOfSession(session)
    for (const path of box.querySelectorAll<HTMLElement>(".md-path")) {
      path.title = resolvePath(path.dataset.path ?? "", pathsFolder)
      path.setAttribute("aria-label", `${path.textContent ?? ""} (${path.title})`)
      if (path.nextElementSibling?.classList.contains("md-path-full")) path.nextElementSibling.textContent = path.title
    }
  }
  const renderChat = (session: Session) => {
    if (folderOfSession(session) !== pathsFolder) placePaths(chat, session)
    chat.hidden = !session.agent
    const messages = session.messages
    const live = session.agent?.state === "working" || session.agent?.state === "waiting_user"
    if (live !== toolsLive) {
      toolsLive = live
      if (chatFor === session.id) {
        const pending = [...chat.querySelectorAll<HTMLElement>('.s-tool[data-state="running"], .s-tool[data-state="stale"]')].map((item) => Number(item.dataset.toolIndex))
        if (pending.length > 0) followEnd(() => patchTools(messages, pending))
      }
    }
    const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    const keyOf = (message: Session["messages"][number]) => JSON.stringify(message)
    const changed = messages.length >= shownMessages ? shownKeys.slice(0, shownMessages).flatMap((key, index) => (key !== keyOf(messages[index]!) ? [index] : [])) : []
    const onlyTools =
      changed.length > 0 &&
      chatFor === session.id &&
      changed.every((index) => messages[index]?.tool && shownList[index]?.tool?.id === messages[index]!.tool!.id) &&
      (() => {
        let patched = false
        followEnd(() => (patched = patchTools(messages, changed)))
        return patched
      })()
    if (onlyTools) {
      for (const index of changed) shownKeys[index] = keyOf(messages[index]!)
      shownList = messages
    }
    const replaced = !onlyTools && shownKeys.slice(0, shownMessages).some((key, index) => key !== keyOf(messages[index]!))
    const fresh = messages.length < shownMessages || replaced || chat.querySelector(".s-empty") !== null || shownMessages === 0
    if (replaced && chatFor === session.id && session.agent) {
      const prefix = prependedCount(shownList, messages)
      const key = sessionKey(session.agent)
      const turns = turnsOf.get(key)
      if (prefix !== undefined && turns) turnsOf.set(key, shiftAnchors(turns, messages.slice(0, prefix)))
    }
    const reading = chatFor === session.id && !nearBottom
    const fromBottom = fresh && (keepScroll || reading) && messages.length > 0 ? chat.scrollHeight - chat.scrollTop : null
    if (fresh) {
      chat.replaceChildren()
      shownMessages = 0
    }
    if (messages.length === 0) {
      chat.append(
        el(
          "div",
          "s-empty",
          !core.live ? t("modal.chatNeedsServer") : session.agent ? t("modal.chatEmpty") : t("modal.chatStartsWhenAgent"),
        ),
      )
      placeTail()
      chatFor = session.id
      placeTurns()
      return
    }
    const added = messages.slice(shownMessages)
    if (added.length === 0) return placeTail()
    if (streamFor !== null && !core.partial(session.id) && added.some((message) => message.from === "agent")) endStream()
    const touchedGroups = new Set<HTMLElement>()
    added.forEach((message, offset) => {
      const index = shownMessages + offset
      if (message.tool) {
        const before = tail.parentElement === chat ? tail.previousElementSibling : chat.lastElementChild
        const last = before instanceof HTMLElement && before.classList.contains("s-tool-group") && before.dataset.last === String(index - 1) ? before : null
        const group = last ?? toolGroup(message.tool.id)
        group.dataset.last = String(index)
        group.querySelector(".s-tool-list")!.append(toolEntry(message.tool, index))
        if (!last) chat.insertBefore(group, tail.parentElement === chat ? tail : null)
        touchedGroups.add(group)
        return
      }
      const item = bubble(message, messages)
      item.dataset.index = String(index)
      chat.insertBefore(item, tail.parentElement === chat ? tail : null)
    })
    for (const group of touchedGroups) titleGroup(group, messages)
    placeTail()
    shownMessages = messages.length
    shownKeys = messages.map(keyOf)
    shownList = messages
    if (fromBottom !== null) {
      chat.scrollTop = chat.scrollHeight - fromBottom
      keepScroll = false
    } else if (fresh || nearBottom || (justSent === session.id && added.some((message) => message.from === "user"))) chat.scrollTop = chat.scrollHeight
    if (added.some((message) => message.from === "user")) justSent = null
    chatFor = session.id
    placeTurns()
  }

  const renderModePick = (session: Session) => {
    const agent = session.agent
    const modes = agent ? modeList(core.modes(), agent.provider) : []
    modePick.hidden = !agent || !core.live || modes.length === 0 || !can(agent.provider, "modes")
    if (!agent || modePick.hidden) return modeMenu.close()
    const next = nextMode(agent)
    const info = modeInfo(modes, next)
    const moved = modeChanged(agent)
    const name = next === undefined ? t("modal.modeSettings") : info ? modeName(info) : modeTitle(modes, next)
    pickText(modePick, name, moved)
    modePick.disabled = !online() || choosingMode.has(session.id)
    if (modePick.disabled) modeMenu.close()
    modePick.classList.toggle("next", moved)
    modePick.classList.toggle("danger", info?.danger === true)
    const detail = next === undefined ? `${t("modal.modeSettingsDetail", { harness: harnessLabel(agent.provider) })}${agent.mode !== undefined ? ` ${t("modal.modeSettingsInUse", { used: modeTitle(modes, agent.mode) })}` : ""}` : info?.description
    const label = `${t("modal.nextModeLabel")}: ${name}${detail ? ` — ${detail}` : ""}`
    const inUse = moved ? t("modal.modeInUse", { used: modeTitle(modes, agent.mode), next: name }) : ""
    modePick.title = moved ? inUse : label
    modePick.setAttribute("aria-label", moved ? `${label}. ${inUse}` : label)
  }

  const renderPicks = (session: Session) => {
    renderModePick(session)
    const agent = session.agent
    if (agent) ensureModels(agent.provider)
    const models = agent ? listOf(agent.provider) : null
    const selectable = agent !== undefined && core.live && modeOf(agent.provider) !== "unsupported"
    model.hidden = selectable || !agent?.model
    model.textContent = agent?.model ? modelLabel(models, agent.model) : ""
    model.title = agent?.model ? t("modal.sessionModel", { model: agent.model }) : ""
    modelPick.hidden = !selectable
    levelPick.hidden = !selectable
    if (!agent || !selectable) {
      modelMenu.close()
      levelMenu.close()
      return
    }
    const next = nextChoice(agent)
    if (JSON.stringify(next) !== pickedFor) {
      modelMenu.close()
      levelMenu.close()
    }
    const changed = diverges(agent)
    pickText(modelPick, modelLabel(models, next.model), changed.model)
    modelPick.title = t("modal.nextModelTitle", { model: next.model })
    modelPick.disabled = !online() || models === null || selecting.has(session.id)
    levelPick.hidden = levelsOf(models, next.model).length === 0 && next.reasoning === undefined
    pickText(levelPick, levelLabel(next.reasoning), changed.reasoning)
    levelPick.title = t("modal.nextLevelLabel")
    levelPick.disabled = modelPick.disabled
    if (modelPick.disabled) modelMenu.close()
    if (levelPick.disabled || levelPick.hidden) levelMenu.close()
    modelPick.classList.toggle("next", changed.model)
    levelPick.classList.toggle("next", changed.reasoning)
    const used = `${modelLabel(models, agent.model)}${agent.reasoning ? ` · ${levelLabel(agent.reasoning)}` : ""}`
    const inUse = t("modal.inUseNow", { used, next: `${modelLabel(models, next.model)}${next.reasoning ? ` · ${levelLabel(next.reasoning)}` : ""}` })
    for (const [pick, label, value, moved] of [
      [modelPick, t("modal.nextModelLabel"), modelLabel(models, next.model), changed.model],
      [levelPick, t("modal.nextLevelLabel"), levelLabel(next.reasoning), changed.reasoning],
    ] as const) {
      pick.setAttribute("aria-label", moved ? `${label}: ${value}. ${inUse}` : `${label}: ${value}`)
      if (moved) pick.title = inUse
    }
  }

  const renderComposer = (session: Session) => {
    renderPicks(session)
    const agent = session.agent
    const ended = agent?.state === "done" || agent?.state === "failed"
    const locked = lockOf(session)
    const foreign = locked ?? foreignOf(session)
    viewOnlyRetry.hidden = locked !== undefined
    viewOnly.hidden = !agent || foreign === undefined
    viewOnlyText.textContent = foreign ?? ""
    composer.hidden = !agent || foreign !== undefined
    keys.hidden = composer.hidden
    plusWrap.hidden = agent !== undefined && (noFiles.has(agent.provider) || !can(agent.provider, "attachFiles"))
    noFilesNote.hidden = !plusWrap.hidden
    noFilesNote.textContent = agent && plusWrap.hidden ? t("modal.noFilesNote", { harness: harnessLabel(agent.provider) }) : ""
    if (!agent) dictation.cancel()
    const waiting = sending.has(session.id)
    draft.disabled = !online() || ended
    draft.readOnly = waiting
    picker.setEnabled(online() && !ended && !waiting)
    plus.disabled = !online() || ended || waiting
    if (plus.disabled) setKinds(false)
    dictation.setEnabled(online() && !ended)
    paintSend(session)
    draft.placeholder = !core.live ? t("modal.noServerSend") : !online() ? t("modal.noConnection") : ended ? t("modal.agentEnded") : t("modal.message")
    grow()
  }

  const inUse = (): string[] => {
    const nodes = Object.values(deps.map()?.nodes ?? {})
    const own = current ? deps.map()?.nodes[current]?.agent?.model : undefined
    return [...(own ? [own] : []), ...nodes.flatMap((node) => (node.agent ? [node.agent.model] : []))]
  }
  const modelItems = (list: () => ModelInfo[] | null, choice: () => Choice | null) => (search: string): { items: MenuItem[]; note: string } => {
    const now = choice()
    const found = orderModels(filterModels(list() ?? [], search), inUse())
    const marked = found.findIndex((entry) => entry.model.ref === now?.model)
    return {
      items: found.slice(0, shownModels).map((entry, index) => ({
        value: entry.model.ref,
        label: entry.model.title || entry.model.ref,
        meta: entry.model.ref.includes("/") ? entry.model.ref.slice(0, entry.model.ref.indexOf("/")) : "",
        current: index === marked,
        section: entry.used ? t("modal.inUseOnMap") : t("modal.allModels"),
      })),
      note:
        found.length === 0
          ? search
            ? t("modal.noModelMatches", { search })
            : t("modal.noModelsListed")
          : found.length > shownModels
            ? t("modal.moreModels", { n: found.length - shownModels })
            : "",
    }
  }

  const projectNote = (): HTMLElement => el("div", `s-hint${groupNote?.tone === "error" ? " error" : ""}`, groupNote ? groupNote.text : "")

  const folderField = (session: Session): HTMLElement[] => {
    const path = session.folder ?? undefined
    const project = path === undefined ? undefined : projectTitles.get(path)
    const wrap = el("div", "s-field-pick s-folder")
    const button = el("button", "s-control s-group-choice")
    button.type = "button"
    button.dataset.focus = "folder"
    button.append(el("span", "s-pick-text", `\u200e${path ?? t("modal.chooseFolder")}\u200e`))
    button.title = path ? t("modal.folderTitleSet", { path }) : t("modal.folderTitleUnset")
    button.disabled = !online() || starting.has(session.id)
    button.addEventListener("click", () => openFolderEdit("start"))
    if (folderEdit?.mode === "start" && folderEdit.id === session.id) wrap.append(folderInput("start"))
    else wrap.append(button)
    const hint = path === undefined ? t("modal.folderHintUnset") : `${project ? t("modal.folderProject", { project }) : ""}${t("modal.folderHintSet")}`
    return [wrap, el("div", "s-hint", hint)]
  }

  const renderProject = (session: Session, holder: HTMLElement) => {
    const had = holder.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined
    const signature = JSON.stringify(["folder", session.id, startProvider, session.folder, groupNote, online(), starting.has(session.id), folderEdit?.mode === "start" ? folderEdit.error ?? "editing" : null])
    if (holder.dataset.sig === signature && holder.childElementCount > 0) return
    holder.dataset.sig = signature
    holder.replaceChildren(el("span", "s-label", t("modal.folder")), ...folderField(session), projectNote())
    if (had) holder.querySelector<HTMLElement>(`[data-focus="${had}"]`)?.focus({ preventScroll: true })
  }

  const renderStart = (session: Session) => {
    dialog.classList.toggle("starting", !session.agent)
    if (session.agent) {
      startMenu.close()
      start.hidden = true
      starting.delete(session.id)
      return
    }
    start.hidden = false
    const failure = [...session.messages].slice(starting.get(session.id) ?? 0).reverse().find((message) => message.from === "system")
    if (failure) starting.delete(session.id)
    const blocked =
      session.startProblem ??
      (!online()
        ? t("modal.startNeedsServer")
        : harnesses().length > 0 && !harnesses().some((name) => can(name, "startSession"))
          ? t("modal.noHarnessStarts")
          : "")
    const defaultsNow = startDefaults(deps.map()!, ["opencode", "simulated"])
    const typed = startFor === session.id ? start.querySelector<HTMLInputElement | HTMLSelectElement>('[name="provider"]')?.value.trim() : undefined
    const offered = harnesses().filter((name) => can(name, "startSession"))
    const fallback = offered.length > 0 && !offered.includes(defaultsNow.provider) ? offered[0]! : defaultsNow.provider
    const providerNow = (typed && (harnesses().length < 2 || offered.includes(typed)) ? typed : "") || fallback
    ensureModels(providerNow)
    const models = listOf(providerNow)
    const listed = models !== null && models.length > 0
    if (harnesses().length > 0 && !harnesses().some((name) => can(name, "startSession"))) {
      startMenu.close()
      const signatureNone = JSON.stringify(["none", session.id, session.title])
      if (signatureNone !== signatures.mode) {
        signatures.mode = signatureNone
        startFor = session.id
        const request = el("div", "s-request")
        request.append(el("div", "s-label", t("modal.initialRequest")), el("blockquote", "s-quote", session.title.trim() || t("modal.empty")))
        start.replaceChildren(el("h3", "", t("modal.startHeading")), request, el("div", "s-hint", t("modal.noHarnessStarts")), untrackButton)
      }
      return
    }
    const signature = JSON.stringify([session.id, blocked, providerNow, listed, modelsVersion])
    if (signature !== signatures.mode) {
      startMenu.close()
      const sameProvider = startProvider === providerNow
      startProvider = providerNow
      signatures.mode = signature
      const defaults = startDefaults(deps.map()!, ["opencode", "simulated"])
      const kept = ["role", "provider", "model", "mode"].map((name) => start.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)?.value)
      const sameSession = startFor === session.id
      startFor = session.id
      start.replaceChildren()
      start.append(el("h3", "", t("modal.startHeading")))
      const request = el("div", "s-request")
      request.append(el("div", "s-label", t("modal.initialRequest")), el("blockquote", "s-quote"))
      start.append(request)
      const projectArea = el("div", "s-project-area")
      const field = (label: string, control: HTMLElement): HTMLElement => {
        const wrap = el("label", "s-field")
        wrap.append(el("span", "s-label", label), control)
        return wrap
      }
      const role = el("select", "s-control")
      role.name = "role"
      for (const value of ["lead", "orchestrator"] as const) {
        const option = el("option", "", deps.roles[value])
        option.value = value
        option.selected = value === defaults.role
        role.append(option)
      }
      const list = (id: string, values: string[]): HTMLDataListElement => {
        const data = el("datalist")
        data.id = id
        for (const value of values) {
          const option = el("option")
          option.value = value
          data.append(option)
        }
        return data
      }
      if (sameSession && kept[0]) role.value = kept[0]
      const choosing = harnesses().length > 1 && offered.length > 0
      const provider = choosing ? el("select", "s-control") : el("input", "s-control")
      provider.name = "provider"
      if (provider instanceof HTMLSelectElement)
        for (const name of offered) {
          const option = el("option", "", harnessLabel(name))
          option.value = name
          provider.append(option)
        }
      else provider.setAttribute("list", "s-providers")
      provider.value = providerNow
      const model = el("input", "s-control")
      model.name = "model"
      model.value = sameSession && sameProvider && kept[2] !== undefined ? kept[2] : usualModel(deps.map()!, providerNow)
      provider.addEventListener("change", () => {
        signatures.mode = ""
        refresh()
      })
      model.placeholder = t("modal.modelPlaceholder")
      model.setAttribute("list", "s-models")
      const row = el("div", "s-fields")
      const go = el("button", "s-primary", t("modal.startAgent"))
      go.type = "submit"
      const startModes = can(providerNow, "modes") ? modeList(core.modes(), providerNow) : []
      const modeSelect = el("select", "s-control")
      modeSelect.name = "mode"
      const fromSettings = el("option", "", t("modal.modeFromSettings", { harness: harnessLabel(providerNow) }))
      fromSettings.value = ""
      fromSettings.title = t("modal.modeSettingsDetail", { harness: harnessLabel(providerNow) })
      modeSelect.append(fromSettings)
      startModes.forEach((mode) => {
        const option = el("option", "", mode.danger ? t("modal.modeDangerOption", { mode: modeName(mode) }) : modeName(mode))
        option.value = mode.ref
        if (mode.description) option.title = mode.description
        modeSelect.append(option)
      })
      if (sameSession && sameProvider && kept[3] !== undefined && [...modeSelect.options].some((option) => option.value === kept[3])) modeSelect.value = kept[3]
      modeSelect.disabled = blocked !== ""
      const modeFields = startModes.length > 0 ? [field(t("modal.permissionMode"), modeSelect)] : []
      if (listed) {
        const known = (ref: string | undefined) => ref !== undefined && models!.some((info) => info.ref === ref)
        const saved = startChoices.get(startKey(session.id))
        const chosen = saved && known(saved.model) && (saved.reasoning === undefined || levelsOf(models, saved.model).includes(saved.reasoning))
          ? saved
          : { model: sameSession && sameProvider && known(kept[2]) ? kept[2]! : known(usualModel(deps.map()!, providerNow)) ? usualModel(deps.map()!, providerNow) : models![0]!.ref }
        startChoices.set(startKey(session.id), chosen)
        const value = el("input")
        value.type = "hidden"
        value.name = "model"
        value.value = chosen.model
        const pick = el("button", "s-control s-model-choice")
        pick.append(el("span", "s-pick-text", modelLabel(models, chosen.model)))
        pick.type = "button"
        pick.title = `${modelLabel(models, chosen.model)} (${chosen.model})`
        pick.dataset.focus = "model"
        pick.setAttribute("aria-haspopup", "listbox")
        pick.setAttribute("aria-expanded", "false")
        pick.addEventListener("click", () => (startMenu.isOpen() ? startMenu.close() : startMenu.open(pick)))
        const wrap = el("div", "s-field s-field-pick")
        wrap.append(el("span", "s-label", t("modal.model")), pick, value, startMenu.element)
        const levels = levelsOf(models, chosen.model)
        const level = el("select", "s-control")
        level.name = "reasoning"
        for (const id of ["", ...levels]) {
          const option = el("option", "", id ? levelLabel(id) : levels.length ? t("modal.default") : t("modal.noLevels"))
          option.value = id
          option.selected = id === (chosen.reasoning ?? "")
          level.append(option)
        }
        level.addEventListener("change", () => {
          const now = startChoices.get(startKey(session.id))
          if (now) startChoices.set(startKey(session.id), level.value ? { model: now.model, reasoning: level.value } : { model: now.model })
        })
        row.append(field(t("modal.role"), role), field(choosing ? t("modal.harness") : t("modal.provider"), provider), wrap, field(t("modal.reasoning"), level), ...modeFields)
        for (const control of [role, provider, pick, level, go]) control.disabled = blocked !== ""
        level.disabled = level.disabled || levels.length === 0
      } else {
        row.append(field(t("modal.role"), role), field(choosing ? t("modal.harness") : t("modal.provider"), provider), field(t("modal.model"), model), ...modeFields)
        for (const control of [role, provider, model, go]) control.disabled = blocked !== ""
      }
      start.append(...(choosing ? [row, projectArea] : [projectArea, row]), list("s-providers", defaults.providers), list("s-models", defaults.models), go, el("div", "s-hint s-start-hint"), untrackButton)
    }
    start.querySelector(".s-quote")!.textContent = session.title.trim() || t("modal.empty")
    renderProject(session, start.querySelector<HTMLElement>(".s-project-area")!)
    const go = start.querySelector<HTMLButtonElement>(".s-primary")!
    go.disabled = blocked !== "" || starting.has(session.id) || (offered.length > 0 && modeOf(providerNow) === "loading")
    go.textContent = starting.has(session.id) ? t("modal.starting") : t("modal.startAgent")
    const hint = start.querySelector<HTMLElement>(".s-start-hint")!
    const note = failure ? systemNote(failure) : null
    hint.textContent = blocked || (note ? `${note.title} ${note.detail}`.trim() : "")
    hint.className = `s-hint s-start-hint${note && !blocked ? " error" : ""}`
  }

  const subItem = (sub: Session["subagents"][number]): HTMLElement => {
    const item = el("li")
    const button = el("button", "s-sub")
    button.type = "button"
    button.dataset.id = sub.id
    button.append(robotIcon(sub.state, sub.mood), el("span", "s-sub-title", sub.title || t("modal.untitled")), el("span", "s-sub-state", deps.states[sub.state]))
    if (sub.activity) button.append(el("span", "s-sub-activity", sub.activity))
    button.addEventListener("click", () => open(sub.id))
    item.append(button)
    return item
  }

  const renderChip = (session: Session) => {
    const plan = session.agent ? session.schedule : undefined
    schedChip.hidden = !plan
    if (!plan) return
    const state = clockState(plan)
    const label = shortLabel(plan, Date.now())
    const sig = JSON.stringify([state, label, plan.runs?.at(-1)])
    if (schedChip.dataset.sig === sig) return
    schedChip.dataset.sig = sig
    const icon = el("span", `clock-icon c-${state}`)
    icon.innerHTML = clockSvg(state, plan.runs?.at(-1))
    schedChip.replaceChildren(icon, document.createTextNode(label))
    schedChip.title = t("modal.scheduleChipTitle", { next: nextLabel(plan, Date.now()) })
  }

  const showSchedule = () => {
    schedSec.box.open = true
    side.hidden = false
    showSide(true)
    schedSec.box.scrollIntoView({ block: "nearest" })
    schedSec.box.querySelector<HTMLElement>(".s-sched-actions button")?.focus({ preventScroll: true })
  }

  const renderSide = (session: Session) => {
    const tasks = JSON.stringify(session.tasks)
    if (tasks !== signatures.tasks) {
      signatures.tasks = tasks
      tasksList.replaceChildren(
        ...session.tasks.map((task) => {
          const item = el("li", `s-task ${task.status}`)
          item.append(el("span", "s-mark", taskMarks[task.status]), el("span", "s-task-title", task.title), el("span", "s-task-state", taskLabel(task.status)))
          return item
        }),
      )
      const finished = session.tasks.filter((task) => task.status === "done").length
      tasksSec.sum.textContent = t("modal.tasksDone", { done: finished, total: session.tasks.length })
    }
    tasksSec.box.hidden = session.tasks.length === 0
    const subs = JSON.stringify(session.subagents)
    if (subs !== signatures.subs) {
      signatures.subs = subs
      const focusedSub = document.activeElement instanceof HTMLElement && side.contains(document.activeElement) ? document.activeElement.dataset.id : undefined
      const busy = session.subagents.filter((sub) => sub.state === "working" || sub.state === "waiting_user" || sub.state === "failed")
      const rest = session.subagents.filter((sub) => !busy.includes(sub))
      subsList.replaceChildren(...busy.map(subItem))
      subsList.hidden = busy.length === 0
      idleList.replaceChildren(...rest.map(subItem))
      idleSec.box.hidden = rest.length === 0
      idleSec.sum.textContent = String(rest.length)
      subsSec.sum.textContent = [busy.length ? (busy.length === 1 ? t("modal.activeOne", { n: busy.length }) : t("modal.activeMany", { n: busy.length })) : "", rest.length ? (rest.length === 1 ? t("modal.idleOne", { n: rest.length }) : t("modal.idleMany", { n: rest.length })) : ""].filter(Boolean).join(" · ")
      if (focusedSub) side.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusedSub)}"]`)?.focus({ preventScroll: true })
    }
    subsSec.box.hidden = session.subagents.length === 0
    if (session.agent) schedule.render(session.id, session.agent.ref, session.schedule, online(), Date.now())
    else schedSec.box.hidden = true
    const agent = session.agent
    lists.render(session.id, agent?.ref ?? "", !!agent && core.live && can(agent.provider, "skills"), !!agent && core.live && can(agent.provider, "mcp"))
    sourcesSec.box.hidden = !lists.shown()
    sourcesSec.sum.textContent = sourcesLine(skillsSec.box.hidden ? null : skillsSec.sum.textContent, mcpSec.box.hidden ? null : mcpSec.sum.textContent)
    side.hidden = !session.agent
    sideBar.hidden = side.hidden
    if (agent) {
      const used = Math.round(agent.contextUsed * 100)
      const models = listOf(agent.provider)
      const modes = modeList(core.modes(), agent.provider)
      const mode = modes.length > 0 ? (agent.mode ?? nextMode(agent)) === undefined ? t("modal.modeSettings") : modeTitle(modes, agent.mode ?? nextMode(agent)) : null
      const summary = [used > 0 ? t("modal.sideContext", { n: used }) : null, modelLabel(models, agent.model), agent.reasoning ? levelLabel(agent.reasoning) : null, mode].filter(Boolean).join(" · ")
      sideBar.replaceChildren(el("span", "s-side-bar-title", t("modal.sectionSession")), el("span", "s-side-bar-sum", summary))
      sideBar.setAttribute("aria-label", t("modal.sideDetails", { summary }))
    }
    renderChip(session)
  }

  const renderTabs = (session: Session) => {
    const node = deps.map()?.nodes[session.id]
    const shown = node !== undefined && (session.agent !== undefined || hasReferences(node))
    const count = node?.references?.length ?? 0
    tabs.show("chat", session.agent ? t("modal.tabChat") : t("modal.tabSession"), null, true)
    tabs.show("refs", t("modal.tabRefs"), count > 0 ? count : null, shown)
    if (shown && node) refsPanel.render(node)
  }

  const refresh = () => {
    if (!current) return
    const stick = !keepScroll && chat.scrollHeight - chat.scrollTop - chat.clientHeight < 48
    const map = deps.map()
    const session = map ? sessionOf(map, core.conversations(), current) : null
    if (!session) {
      close()
      return
    }
    const hadAgent = lastSession?.id === session.id && lastSession.agent !== undefined
    if (lastSession?.id === session.id && !hadAgent && session.agent) {
      shownMessages = 0
      signatures = { head: "", needs: "", tasks: "", subs: "", mode: "" }
    }
    for (const id of [...sentAnswers]) if (!session.pending.some((request) => request.id === id)) sentAnswers.delete(id)
    lastSession = session
    renderHead(session)
    renderActions(session)
    renderNotice()
    renderNeeds(session)
    renderChat(session)
    renderComposer(session)
    renderActivity(session)
    renderStart(session)
    renderSide(session)
    renderTabs(session)
    ensureLoaded(session)
    renderHistory(session)
    if (session.agent && core.more(session.id) === true && chat.scrollHeight <= chat.clientHeight + 8) loadOlder()
    if (inside && !backdrop.contains(document.activeElement)) focusFirst()
    if (stick) chat.scrollTop = chat.scrollHeight
    primed = true
  }

  const focusFirst = () => {
    if (tabs.current() === "refs") {
      if (!refsPanel.focusFirst()) tabs.select("refs", true)
      return
    }
    const target =
      needs.querySelector<HTMLElement>("textarea:not(:disabled)") ??
      (!composer.hidden && !draft.disabled ? draft : null) ??
      (!start.hidden ? start.querySelector<HTMLElement>("select:not(:disabled), button:not(:disabled)") : null) ??
      closeButton
    target.focus({ preventScroll: true })
  }

  const open = (id: string, focus = true) => {
    const switching = current !== null && current !== id
    for (const [provider, state] of [...modelStates]) if (state.mode === "failed") modelStates.delete(provider)
    if (current !== id) {
      closePopups()
      modelMenu.close()
      levelMenu.close()
      modeMenu.close()
      startMenu.close()
      folderEdit = null
      groupNote = null
      showSide(false)
      const narrow = window.matchMedia("(max-width: 760px)").matches
      tasksSec.box.open = !narrow
      subsSec.box.open = !narrow
      lists.forget()
      disarmUntrack()
      if (current !== null) drafts.set(current, draft.value)
      current = id
      core.watch(id)
      endStream()
      activitySig = ""
      activityEl.hidden = true
      activityEl.replaceChildren()
      pickAfterLoad = null
      chatFor = null
      lastSession = null
      shownMessages = 0
      signatures = { head: "", needs: "", tasks: "", subs: "", mode: "" }
      sentAnswers.clear()
      notice = null
      keepScroll = false
      disarm()
      history.dataset.state = ""
      draft.value = drafts.get(id) ?? ""
      dictation.cancel()
      viewer.close()
      picker.show(id)
      lastPending = []
      primed = false
      needs.replaceChildren()
      refsPanel.reset()
      tabs.select("chat")
    }
    const entering = !shown
    if (entering) {
      window.clearTimeout(hideTimer)
      backdrop.inert = false
      backdrop.hidden = false
      backdrop.classList.remove("shown")
      void backdrop.offsetWidth
      backdrop.classList.add("shown")
      shown = true
    }
    deps.onOpen(current ?? id, paintWidth(), entering)
    document.body.classList.add("session-open")
    refresh()
    if (current && (focus || entering)) focusFirst()
    if (switching) chat.scrollTop = chat.scrollHeight
  }

  const close = () => {
    closePopups()
    const id = current
    if (id) drafts.set(id, draft.value)
    dictation.cancel()
    viewer.close()
    if (dialog.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
    current = null
    lastSession = null
    pickAfterLoad = null
    core.watch(null)
    endStream()
    shown = false
    inside = false
    backdrop.inert = true
    backdrop.classList.remove("shown")
    window.clearTimeout(hideTimer)
    hideTimer = window.setTimeout(() => (backdrop.hidden = true), still.matches ? 0 : glideMs * 4)
    document.body.classList.remove("session-open")
    if (id) deps.onClose(id, width())
  }

  const takeBack = (id: string) => {
    const text = sending.get(id)
    if (text === undefined) return
    sending.delete(id)
    restoreDraft(id, text)
  }
  const restoreDraft = (id: string, text: string) => {
    const typed = id === current ? draft.value : (drafts.get(id) ?? "")
    const back = typed.trim() === "" ? text : `${text}\n${typed}`
    drafts.set(id, back)
    if (id === current) {
      draft.value = back
      grow()
    }
  }
  composer.addEventListener("submit", (event) => {
    event.preventDefault()
    const text = draft.value
    if (!current || sending.has(current) || selecting.has(current)) return
    if (picker.busy(current)) return say(t("modal.waitUploads"), "info")
    const attachments = picker.ready(current)
    if (text.trim() === "" && attachments.length === 0) return
    const node = current
    sending.set(node, text)
    justSent = node
    draft.value = ""
    drafts.delete(node)
    if (!dispatch({ type: "sendMessage", id: node, text, ...(attachments.length > 0 ? { attachments } : {}) })) {
      justSent = null
      takeBack(node)
    }
    refresh()
  })
  draft.addEventListener("paste", (event) => {
    const data = event.clipboardData
    if (!data) return
    const pasted = readClipboard({ files: data.files, items: data.items, text: data.getData("text/plain") })
    if (pasted.files.length === 0) return
    event.preventDefault()
    if (pasted.text !== "") {
      const typed = insertText(draft.value, draft.selectionStart, draft.selectionEnd, pasted.text)
      draft.value = typed.value
      grow()
      if (current) drafts.set(current, draft.value)
      draft.setSelectionRange(typed.caret, typed.caret)
    }
    const map = deps.map()
    const agent = current && map ? sessionOf(map, core.conversations(), current)?.agent : undefined
    if (agent && (plusWrap.hidden || !picker.enabled())) {
      if (plusWrap.hidden) say(t("modal.pasteNoFiles", { harness: harnessLabel(agent.provider) }), "error")
      else say(t("modal.pasteUnavailable"), "error")
      return
    }
    picker.add(pasted.files)
  })
  draft.addEventListener("input", () => {
    grow()
    if (current) drafts.set(current, draft.value)
    if (lastSession) paintSend(lastSession)
  })
  const setMenu = (open: boolean) => {
    menu.hidden = !open
    menuButton.setAttribute("aria-expanded", String(open))
    if (!open && untrackArmed && untrackButton.parentElement === menu) {
      disarmUntrack()
      if (lastSession) renderActions(lastSession)
    }
  }
  const setKinds = (open: boolean) => {
    kinds.hidden = !open
    plus.setAttribute("aria-expanded", String(open))
  }
  const menuKeys = (box: HTMLElement) =>
    box.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
      event.preventDefault()
      const items = [...box.querySelectorAll<HTMLElement>("button:not([hidden]):not(:disabled)")]
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
    })
  menuKeys(menu)
  menuKeys(kinds)
  const closePopups = () => {
    setMenu(false)
    setKinds(false)
    modelMenu.close()
    levelMenu.close()
    modeMenu.close()
    startMenu.close()
    schedule.close()
  }
  menuButton.addEventListener("click", () => {
    setMenu(menu.hidden === true)
    if (!menu.hidden) menu.querySelector<HTMLElement>("button:not([hidden]):not(:disabled)")?.focus({ preventScroll: true })
  })
  plus.addEventListener("click", () => {
    setKinds(kinds.hidden === true)
    if (!kinds.hidden) kinds.querySelector<HTMLElement>("button")?.focus({ preventScroll: true })
  })
  dialog.addEventListener("mousedown", (event) => {
    const target = event.target as Node
    if (!menu.hidden && !menu.contains(target) && !menuButton.contains(target)) setMenu(false)
    if (!kinds.hidden && !plusWrap.contains(target)) setKinds(false)
  })
  draft.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      composer.requestSubmit()
    }
  })
  start.addEventListener("submit", (event) => {
    event.preventDefault()
    if (!current || starting.has(current)) return
    const data = new FormData(start)
    if (listOf(startProvider) && String(data.get("provider") ?? "").trim() !== startProvider) {
      signatures.mode = ""
      refresh()
      return
    }
    const node = current
    starting.set(node, lastSession?.messages.length ?? 0)
    groupNote = null
    const ok = dispatch({
      type: "startAgent",
      id: current,
      role: String(data.get("role")) as AgentRole,
      provider: String(data.get("provider") ?? "").trim(),
      model: String(data.get("model") ?? "").trim(),
      ...(String(data.get("reasoning") ?? "") ? { reasoning: String(data.get("reasoning")) } : {}),
      ...(String(data.get("mode") ?? "") ? { mode: String(data.get("mode")) } : {}),
    })
    if (!ok) starting.delete(node)
    refresh()
  })
  moveButton.addEventListener("click", () => {
    const from = current
    if (!from || !online()) return
    close()
    deps.pickTarget(from, (to) => {
      if (to === null) return open(from)
      moving = true
      if (!dispatch({ type: "moveAgent", id: from, to })) {
        moving = false
        if (current === null) open(from)
      }
    })
  })
  const interrupt = () => {
    const id = current
    if (!id || interrupting.has(id)) return
    if (!armed) {
      armed = true
      armTimer = window.setTimeout(() => {
        disarm()
        paintStops()
      }, armMs)
      paintStops()
      return
    }
    disarm()
    interrupting.add(id)
    if (!dispatch({ type: "interruptAgent", id })) interrupting.delete(id)
    refresh()
  }
  stopButton.addEventListener("click", interrupt)
  send.addEventListener("click", (event) => {
    if (send.dataset.mode !== "stop") return
    event.preventDefault()
    interrupt()
  })
  untrackButton.addEventListener("click", () => {
    const id = current
    if (!id || untracking.has(id)) return
    if (!untrackArmed) {
      untrackArmed = true
      untrackTimer = window.setTimeout(() => {
        disarmUntrack()
        if (lastSession) renderActions(lastSession)
      }, armMs)
      if (lastSession) renderActions(lastSession)
      return
    }
    disarmUntrack()
    untracking.add(id)
    if (!dispatch({ type: "untrack", id })) untracking.delete(id)
    refresh()
  })
  for (const button of [untrackButton, stopButton, send]) {
    button.addEventListener("keydown", (event) => {
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault()
    })
  }
  untrackButton.addEventListener("blur", () => {
    if (!untrackArmed) return
    disarmUntrack()
    if (lastSession) renderActions(lastSession)
  })
  for (const button of [stopButton, send])
    button.addEventListener("blur", () => {
      if (!armed) return
      disarm()
      paintStops()
    })
  back.addEventListener("click", () => lastSession?.parent && open(lastSession.parent.id))
  closeButton.addEventListener("click", close)
  backdrop.addEventListener("keydown", (event) => {
    event.stopPropagation()
    if (event.key === "Escape") {
      event.preventDefault()
      if (!menu.hidden || !kinds.hidden) {
        const back = !menu.hidden ? menuButton : plus
        closePopups()
        back.focus({ preventScroll: true })
        return
      }
      if (body.classList.contains("side-open") && sideFolded()) {
        showSide(false)
        sideBar.focus({ preventScroll: true })
        return
      }
      close()
    } else if (event.key === "Tab") {
      if (!menu.hidden || !kinds.hidden) closePopups()
    }
  })

  core.onApplied((action, ok) => {
    schedule.applied(action, ok)
    if (action.type === "selectModel") selecting.delete(action.id)
    if (action.type === "selectMode") choosingMode.delete(action.id)
    if (action.type === "sendMessage") {
      const text = sending.get(action.id)
      if (text === undefined || text !== action.text) return
      sending.delete(action.id)
      if (ok) picker.clear(action.id, action.attachments ?? [])
      else restoreDraft(action.id, text)
    } else if (action.type === "loadConversation") {
      loads.delete(action.id)
      if (action.id === current) keepScroll = false
      if (!ok || core.more(action.id) === undefined) loadFailed.set(action.id, loadFailed.get(action.id) ?? "")
    } else if (action.type === "interruptAgent") interrupting.delete(action.id)
    else if (action.type === "untrack") untracking.delete(action.id)
    else if (action.type === "moveAgent") {
      moving = false
      if (ok) {
        const carried = limits.get(action.id)
        if (carried !== undefined) limits.set(action.to, carried)
        if (current === null) return open(action.to)
      }
    }
    refresh()
  })
  core.onStatus((next) => {
    if (next === status) return
    status = next
    if (next === "open") shownMessages = 0
    if (next === "open") reloadModels()
    if (next !== "open") {
      schedule.lost()
      selecting.clear()
      choosingMode.clear()
      justSent = null
      starting.clear()
      sentAnswers.clear()
      loads.clear()
      loadFailed.clear()
      interrupting.clear()
      untracking.clear()
      disarmUntrack()
      moving = false
      keepScroll = false
      disarm()
    }
    if (next !== "open" && sending.size > 0) {
      if (current && sending.has(current)) notice = { text: t("modal.unconfirmed"), tone: "error" }
      for (const id of [...sending.keys()]) takeBack(id)
    }
    signatures.needs = ""
    signatures.mode = ""
    refresh()
  })
  dialog.tabIndex = -1

  const refused = (error: string, action?: Action, code?: string): boolean => {
    if (action && current && "id" in action && action.id === current && refsPanel.refused(action, error)) return true
    if (!action || !sessionActions.has(action.type) || !("id" in action)) return false
    if (schedule.refused(action, error, code)) {
      refresh()
      return true
    }
    if (action.type === "startAgent") starting.delete(action.id)
    if (action.type === "selectModel") selecting.delete(action.id)
    if (action.type === "selectMode") choosingMode.delete(action.id)
    const provider = action.type === "startAgent" ? action.provider : deps.map()?.nodes[action.id]?.agent?.provider
    if (provider && code === "models-unsupported") {
      modelStates.set(provider, { mode: "unsupported", list: [] })
      signatures.mode = ""
    } else if (provider && (code === "model-unknown" || code === "reasoning-unknown")) {
      reloadModels(provider)
      if (action.type !== "startAgent" && action.id === current) pickAfterLoad = { id: action.id, provider }
    }
    if (action.type === "changeFolder") {
      pendingFolders.delete(action.id)
      signatures.head = ""
    }
    if (action.type === "startAgent" && current === action.id) {
      const plain = error.replace(/^(Recusado pelo servidor|Refused by the server): /, "")
      const clean = plain.charAt(0).toUpperCase() + plain.slice(1)
      if (code === "group-required") {
        groupNote = { text: t("modal.writeFolder"), tone: "info" }
        openFolderEdit("start")
        return true
      } else if (code === "group-unknown" || code === "folder-unknown") {
        groupNote = { text: t("modal.writeAnotherFolder", { text: clean }), tone: "error" }
        openFolderEdit("start")
        return true
      } else groupNote = { text: clean, tone: "error" }
      refresh()
      return true
    }
    if (action.type === "sendMessage") takeBack(action.id)
    if (action.type === "sendMessage" && justSent === action.id) justSent = null
    if (action.type === "interruptAgent") interrupting.delete(action.id)
    const plain = error.replace(/^(Recusado pelo servidor|Refused by the server): /, "")
    const foreignText = busyElsewhere(plain)
    if ((action.type === "sendMessage" || action.type === "interruptAgent") && foreignText) {
      elsewhere.set(action.id, foreignText)
      dismissedElsewhere.delete(action.id)
      if (action.id === current) {
        notice = null
        refresh()
        return true
      }
    }
    if (action.type === "sendMessage" && provider && (action.attachments?.length ?? 0) > 0 && /does not support sending files/.test(plain)) {
      noFiles.add(provider)
      if (action.id === current) {
        notice = { text: t("modal.removeAttachments", { harness: harnessLabel(provider) }), tone: "error" }
        refresh()
        return true
      }
    }
    if (action.type === "untrack") untracking.delete(action.id)
    if (action.type === "loadConversation") {
      loads.delete(action.id)
      loadFailed.set(action.id, plain.replace(/^loadConversation: /, ""))
      if (action.id === current) keepScroll = false
      refresh()
      return true
    }
    if (action.type === "moveAgent") {
      moving = false
      if (current !== null) {
        refresh()
        return false
      }
      open(action.id)
      notice = { text: error, tone: "error" }
      refresh()
      return true
    }
    if (action.type === "answerRequest" && sentAnswers.delete(action.requestId)) {
      signatures.needs = ""
      if (current && action.id !== current) {
        notice = { text: error, tone: "error" }
        refresh()
        return true
      }
    }
    if (!current || action.id !== current) return false
    if (action.type === "untrack" && /follows its folder|acompanhad[ao] pelo grupo/.test(error)) {
      notice = { text: t("modal.untrackGroup", { error }), tone: "error" }
      refresh()
      return true
    }
    if (action.type === "untrack" && /sess.o pai|parent session/.test(error)) {
      notice = { text: t("modal.untrackParent", { error }), tone: "error" }
      refresh()
      return true
    }
    if (action.type === "answerRequest") {
      sentAnswers.delete(action.requestId)
      signatures.needs = ""
    }
    notice = { text: error, tone: "error" }
    refresh()
    return true
  }

  const editSchedule = () => {
    showSide(true)
    schedule.edit()
  }
  scheduleButton.addEventListener("click", () => {
    setMenu(false)
    editSchedule()
  })
  schedChip.addEventListener("click", showSchedule)
  const openSchedule = (id: string) => {
    if (current !== id) open(id)
    if (current !== id || !lastSession?.agent) return
    if (lastSession.schedule) showSchedule()
    else editSchedule()
  }

  const openReferences = (id: string) => {
    open(id)
    if (current === id) tabs.select("refs", true)
  }

  return { open, openSchedule, openReferences, close, current: () => current, holds: (node) => node instanceof Node && backdrop.contains(node), width, refresh, refused }
}

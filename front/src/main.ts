import {
  agentNodeId,
  applyAction,
  applyMapEvent,
  archivedNodes,
  childrenOf,
  GROUP_COLORS,
  isEmoji,
  isLink,
  folderOf,
  type Action,
  type Agent,
  type AgentRole,
  type AgentState,
  type GroupColor,
  type MapEvent,
  type MapNode,
  type MindMap,
  type Side,
  withSides,
} from "./core"
import { draftAction, draftOf, overlayDraft, settleEdit, type Draft } from "./draft"
import { createCore, type Core, type Status } from "./core-adapter"
import { pastedTargets, shownTitle, urlOf } from "./link"
import { resolvePath } from "./ref-line"
import { linkTarget } from "./markdown"
import { dropActions, findDrop, type Drop } from "./drop"
import { active, applyFilters, failedAlone, isSilent, parseFilters, withoutArchived, type Filtered, type Filters, type Tally, type Toggle } from "./filters"
import { agentHeight, balancedRoom, bends, breakLines, branchPath, branchShape, depthOf, layoutSides, rootStroke, strokeOf, type Box, type Size } from "./layout"
import { navigate, type Direction } from "./navigation"
import { createImporter } from "./importer"
import { createSessionModal } from "./modal"
import { centeredOn, easeInOut, fullPanel, glideMs } from "./panel"
import { createRemoteCore, type SocketLike } from "./remote-core"
import { sampleMap } from "./sample"
import { activityText, canOpen, roleLabel, trackedUnder } from "./session"
import { helpersOf, moodOf, robotSvg, stateText } from "./robot"
import { pickTargets } from "./pick"
import { cadenceLabel, clockState, clockSvg, nextLabel, pausable, runLabel, taskLabel } from "./schedule"
import { belowBySide, buildView, nearestVisible, quietBranches, originOf, shelfId, shelvedId, whatOf, type View } from "./view-tree"
import { clampZoom, farScale, keepRoot, stageScale, stepZoom, wheelFactor, wheelPan, zoomAt, type Camera } from "./zoom"
import { notchFactor, wheelKind, type WheelMemory, type WheelSample } from "./wheel"
import { colorable, dotShown, groupColorNames, projectColors, toneOf } from "./colors"
import { flowEdges } from "./flow"
import { harnessLabel, offers } from "./catalog"
import { callsOutside, crumbs, focusKey, focusMap, parseFocus, pathTo, resolveFocus } from "./focus"
import { inkOn, inks, mix, parseTheme, resolveTheme, themeColors, themeKey, type Ink, type ThemeChoice } from "./theme"
import { holdDelay, pinchView, touchMode, touchSlop, type PinchStart, type Point } from "./touch"
import { t } from "./i18n"

const themeChoiceRead = (): ThemeChoice => {
  try {
    return parseTheme(localStorage.getItem(themeKey))
  } catch {
    return "system"
  }
}
let themeChoice = themeChoiceRead()
const systemDark = window.matchMedia("(prefers-color-scheme: dark)")
let ink: Ink = inks[resolveTheme(themeChoice, systemDark.matches)]
document.documentElement.dataset.theme = resolveTheme(themeChoice, systemDark.matches)
const tintOf = (hex: string): string => mix(hex, ink.base, ink.tint)
const roles: Record<AgentRole, string> = { orchestrator: t("main.roleOrchestrator"), lead: t("main.roleLead"), subagent: t("main.roleSubagent") }
const states: Record<AgentState, string> = {
  working: t("main.stateWorking"),
  waiting_user: t("main.stateWaitingUser"),
  idle: t("main.stateIdle"),
  done: t("main.stateDone"),
  failed: t("main.stateFailed"),
}
const emojis = [
  "📁", "📄", "🔗", "✅", "⚠️", "❗", "❓", "💡",
  "⭐", "🔥", "🚀", "🎯", "🐛", "🔧", "⚙️", "🧪",
  "📦", "🔒", "🔑", "💬", "📝", "📌", "📅", "⏰",
  "💰", "📈", "🎨", "🖥️", "📱", "🌐", "🧠", "🤖",
  "👤", "👥", "🏁", "🛑", "✨", "🎮", "🧩", "🏷️",
]
const hintEl = document.getElementById("hint") as HTMLElement
const coarse = window.matchMedia("(pointer: coarse)").matches
const hintText = coarse
  ? t("main.hintTouch")
  : t("page.hint")
let hintShown = ""
const setHint = (text: string) => {
  if (text === hintShown) return
  hintShown = text
  hintEl.replaceChildren(...text.split(" · ").map((part) => el("span", "", part)))
}
const hintEditing = t("main.hintEditing")
const iconW = 26
const stateW = 24
const picks = 8
const still = window.matchMedia("(prefers-reduced-motion: reduce)")

const viewport = document.getElementById("viewport") as HTMLElement
const scaler = document.getElementById("scaler") as HTMLElement
const stage = document.getElementById("stage") as HTMLElement
const svg = document.getElementById("edges") as unknown as SVGSVGElement

const preview = document.createElementNS("http://www.w3.org/2000/svg", "path")
preview.setAttribute("class", "preview")
preview.setAttribute("fill", "none")
preview.setAttribute("stroke-linecap", "round")
preview.style.display = "none"
svg.append(preview)
const flowLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg")
flowLayer.id = "flows"
svg.after(flowLayer)
const flows = new Map<string, { path: SVGPathElement; key: string; leaving: number }>()

const el = (tag: string, cls = "", text = ""): HTMLElement => {
  const element = document.createElement(tag)
  if (cls) element.className = cls
  if (text) element.textContent = text
  return element
}

const measurer = el("div", "measure")
document.body.append(measurer)
const measured = new Map<string, Size2>()
type Size2 = { w: number; h: number; lines: number }
const broken = new Map<string, string[] | null>()
const rightToLeft = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/
const plannedLines = (text: string, cls: string): string[] | null => {
  if (rightToLeft.test(text)) return null
  if (measure(text, cls).lines <= 1 && !text.includes("\n")) return [text]
  const key = `${cls}|${text}`
  const hit = broken.get(key)
  if (hit !== undefined) return hit
  if (broken.size > 2000) broken.clear()
  measurer.className = `measure ${cls}`
  measurer.textContent = text
  const node = measurer.firstChild!
  const range = document.createRange()
  let offset = 0
  let top: number | null = null
  const tops = (from: number, to: number): number[] => {
    range.setStart(node, from)
    range.setEnd(node, to)
    return [...range.getClientRects()].map((rect) => rect.top)
  }
  const pieces = (text.match(/\n|[^\S\n]+|\S+/g) ?? []).flatMap((token): { text: string; top: number | null }[] => {
    const start = offset
    offset += token.length
    if (token === "\n") return [{ text: token, top: null }]
    const seen = tops(start, offset)
    if (new Set(seen.map(Math.round)).size <= 1) {
      top = seen[0] ?? top
      return [{ text: token, top: top ?? 0 }]
    }
    let inner = start
    return [...token].map((char) => {
      top = tops(inner, inner + char.length)[0] ?? top
      inner += char.length
      return { text: char, top: top ?? 0 }
    })
  })
  const lines = breakLines(pieces)
  broken.set(key, lines)
  return lines
}

const measure = (text: string, cls: string, empty = placeholder): Size2 => {
  const content = text === "" ? empty : text
  const key = `${cls}|${content}`
  const hit = measured.get(key)
  if (hit) return hit
  if (measured.size > 2000) measured.clear()
  measurer.className = `measure ${cls}`
  measurer.textContent = content
  const box = measurer.getBoundingClientRect()
  const range = document.createRange()
  range.selectNodeContents(measurer)
  const lines = new Map<number, { left: number; right: number }>()
  for (const rect of range.getClientRects()) {
    const key = Math.round(rect.top)
    const line = lines.get(key)
    lines.set(key, { left: Math.min(line?.left ?? rect.left, rect.left), right: Math.max(line?.right ?? rect.right, rect.right) })
  }
  const widest = lines.size > 1 ? Math.max(...[...lines.values()].map((line) => line.right - line.left)) : box.width
  const result = { w: Math.ceil(Math.min(box.width, widest)), h: Math.ceil(box.height), lines: lines.size }
  measured.set(key, result)
  return result
}

const newId = (): string => {
  let id = `n-${Math.random().toString(36).slice(2, 10)}`
  while (map?.nodes[id]) id = `n-${Math.random().toString(36).slice(2, 10)}`
  return id
}

type Editing = { id: string; draft: string; fresh: boolean }
type Drag = { id: string; sx: number; sy: number; active: boolean; ghost: HTMLElement | null; drop: Drop | null }
type Picker = { id: string; index: number; kind: "icon" | "color" | "link" }
type Rec = {
  root: HTMLElement
  row: HTMLElement
  handle: HTMLElement
  handle2: HTMLElement
  icon: HTMLElement
  state: HTMLElement
  title: HTMLElement
  area: HTMLTextAreaElement | null
  extra: HTMLElement
  addIcon: HTMLElement
  chip: HTMLElement
  link: HTMLElement
  follow: HTMLElement
  tint: HTMLElement
  clock: HTMLElement
  subs: HTMLElement
  tally: HTMLElement
  go: HTMLElement
  path: SVGPathElement
  sig: string
  shape: string
}

const ligado = (window as unknown as { MV_LIVE?: boolean }).MV_LIVE === true

const makeCore = (): Core => {
  if (!ligado) return createCore(sampleMap)
  const protocol = location.protocol === "https:" ? "wss" : "ws"
  const connect = () => new WebSocket(`${protocol}://${location.host}/ws`) as unknown as SocketLike
  return createRemoteCore(connect, Math.random().toString(36).slice(2, 6))
}

const core = makeCore()
const modal = createSessionModal({
  core,
  map: () => map,
  colorOf: (id) => colorOf(id),
  states,
  roles,
  onClose: (id, width) => {
    const midway = insetPending ? enteredFrom : null
    insetPending = false
    const half = fullPanel(window.innerWidth) ? 0 : width / 2
    panelNow = 0
    insetOn = false
    applyInset()
    coverMap(false)
    const back = midway ?? (half ? { x: camera.x + half, y: camera.y } : null)
    if (back) glide(() => back)
    if (map && (selected === null || !view.map.nodes[selected])) select(nearestVisible(view, map, map.nodes[id] ? id : null, shownUp))
  },
  onOpen: (id, width, entering) => {
    panelNow = width
    if (!map) return
    const near = nearestVisible(view, map, map.nodes[id] ? id : null, shownUp)
    if (selected !== near) select(near)
    insetPending = false
    if (entering && !still.matches && !fullPanel(window.innerWidth)) {
      insetOn = false
      insetPending = true
      enteredFrom = camera
    } else insetOn = true
    applyInset()
    coverMap(fullPanel(window.innerWidth))
    if (fullPanel(window.innerWidth)) return
    glide(() => {
      const box = boxes[near]
      return box ? centeredOn(box, zoom, { w: window.innerWidth - (fullPanel(window.innerWidth) ? 0 : panelNow), h: viewport.clientHeight }) : camera
    })
  },
  onResize: (width) => {
    const shift = insetOn && !fullPanel(window.innerWidth) ? (width - panelNow) / 2 : 0
    panelNow = width
    applyInset()
    if (shift) {
      camera = { x: camera.x - shift, y: camera.y }
      applyCamera()
    }
  },
  pickTarget: (from, done) => {
    picking = { done, from }
    pickingEl.textContent = t("main.pickingText", { title: titleOf(from) || t("main.session") })
    viewport.classList.add("picking")
    render(false)
  },
  helpers: (id) => (map ? helpersOf(filterMap(map).alerts, id) : 0),
  waiting: (id) => (map ? (filterMap(map).waiting[id] ?? 0) : 0),
  hiddenSessions: (id) => {
    if (!map?.nodes[id]) return 0
    const below = (from: string): string[] => childrenOf(map!, from).flatMap((child) => [child.id, ...below(child.id)])
    return below(id).filter((each) => map!.nodes[each]?.agent && !view.map.nodes[each]).length
  },
  showNode: (id) => {
    if (!map?.nodes[id]) return
    if (map.nodes[id].parent) openPath(map.nodes[id].parent!)
    select(id, true)
  },
})
let picking: { done: (to: string | null) => void; from: string } | null = null
let destinations: { map: MindMap; from: string; targets: Set<string> } | null = null
const pickable = (id: string): boolean => {
  if (!picking || !map) return false
  if (!destinations || destinations.map !== map || destinations.from !== picking.from) destinations = { map, from: picking.from, targets: pickTargets(map, picking.from) }
  return destinations.targets.has(id)
}
const pickingEl = document.getElementById("picking") as HTMLElement
const endPicking = (to: string | null) => {
  const current = picking
  if (!current) return
  picking = null
  destinations = null
  pickingEl.textContent = ""
  viewport.classList.remove("picking")
  render(false)
  current.done(to)
}
document.addEventListener(
  "mousedown",
  (event) => {
    if (!picking || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
  },
  true,
)
document.addEventListener(
  "click",
  (event) => {
    if (!picking) return
    event.preventDefault()
    event.stopPropagation()
    const id = (event.target as HTMLElement).closest<HTMLElement>(".node")?.dataset.id
    if (id && isRealId(id) && pickable(id)) endPicking(id)
  },
  true,
)
document.addEventListener(
  "keydown",
  (event) => {
    if (!picking) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === "Escape") endPicking(null)
  },
  true,
)
let importedReveal: string | null = null
const importer = createImporter({
  core,
  map: () => map,
  selected: () => selected,
  states,
  onImported: (nodeId) => {
    importedReveal = nodeId
    oldToggles.set(nodeId, true)
    const parent = map?.nodes[nodeId]?.parent
    if (parent) {
      oldToggles.set(parent, true)
      openPath(parent)
    }
    render()
  },
  onClose: () => {},
  notify: (text) => showToast(text),
})

const invite = el("div", "invite")
const inviteImport = el("button", "invite-link", t("main.import")) as HTMLButtonElement
inviteImport.type = "button"
inviteImport.addEventListener("click", () => importer.open())
inviteImport.addEventListener("mousedown", (event) => event.stopPropagation())
const inviteProject = el("button", "invite-link", t("main.newProject")) as HTMLButtonElement
inviteProject.type = "button"
inviteProject.addEventListener("click", () => createChild(map?.rootId ?? ""))
inviteProject.addEventListener("mousedown", (event) => event.stopPropagation())
invite.append(
  el("div", "invite-title", t("main.emptyMap")),
  (() => {
    const line = el("div", "")
    line.append(inviteProject, document.createTextNode(t("main.inviteProjectLine")))
    return line
  })(),
  (() => {
    const line = el("div", "")
    line.append(inviteImport, document.createTextNode(t("main.inviteImportLine")))
    return line
  })(),
)
const renderInvite = () => {
  const lonely = map !== null && Object.keys(map.nodes).length === 1 && boxes[map.rootId] !== undefined
  if (!lonely) {
    invite.remove()
    return
  }
  const box = boxes[map!.rootId]
  if (invite.parentElement !== stage) stage.append(invite)
  invite.style.left = `${box.x + box.w / 2}px`
  invite.style.top = `${box.y + box.h + 26}px`
}

const openSession = (id: string, focus = true) => {
  if (!map || !canOpen(map, id)) return
  if (editing) commitEdit()
  closePicker()
  if (pan) endPan()
  if (drag) finishDrag(false)
  press = null
  importer.close()
  window.clearTimeout(toastTimer)
  toast.textContent = ""
  modal.open(id, focus)
}
const openSchedule = (id: string) => {
  hideClockPop()
  openSession(id)
  modal.openSchedule(id)
}
let clockPointer = ""
let quietClock = false
const clockPop = document.createElement("div")
clockPop.className = "clock-pop"
clockPop.hidden = true
clockPop.setAttribute("role", "group")
clockPop.setAttribute("aria-label", t("main.schedule"))
document.body.append(clockPop)
let clockFor: { id: string; anchor: HTMLElement; pinned: boolean } | null = null
let clockHide = 0
let clockTexts: { next: HTMLElement; last: HTMLElement | null } | null = null
const paintClockPop = () => {
  if (!clockFor || !map) return
  const plan = map.nodes[clockFor.id]?.agent ? map.nodes[clockFor.id]?.schedule : undefined
  if (!plan || !clockFor.anchor.isConnected) return hideClockPop()
  const now = Date.now()
  const last = plan.runs?.at(-1)
  const sig = JSON.stringify([clockFor.id, plan])
  if (clockPop.dataset.sig === sig && clockTexts) {
    clockTexts.next.textContent = nextLabel(plan, now)
    if (clockTexts.last && last) clockTexts.last.textContent = runLabel(last, now)
    return
  }
  const hadFocus = clockPop.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.act : undefined
  clockPop.dataset.sig = sig
  const line = (label: string, value: string, cls = "") => {
    const row = document.createElement("div")
    row.className = `clock-pop-row${cls ? ` ${cls}` : ""}`
    const name = document.createElement("span")
    name.className = "clock-pop-name"
    name.textContent = label
    const text = document.createElement("span")
    text.textContent = value
    row.append(name, text)
    return { row, text }
  }
  const act = (name: string, text: string, run: (button: HTMLButtonElement) => void) => {
    const button = document.createElement("button")
    button.type = "button"
    button.dataset.act = name
    button.textContent = text
    button.addEventListener("click", () => run(button))
    return button
  }
  const actions = document.createElement("div")
  actions.className = "clock-pop-actions"
  const id = clockFor.id
  if (clockState(plan) !== "finished" && (plan.paused || pausable(plan)))
    actions.append(
      act("toggle", plan.paused ? t("main.resume") : t("main.pause"), () => {
        const fresh = map?.nodes[id]?.schedule
        if (!fresh || Boolean(fresh.paused) !== Boolean(plan.paused) || (!fresh.paused && !pausable(fresh))) {
          clockPop.dataset.sig = ""
          return paintClockPop()
        }
        core.dispatch({ type: fresh.paused ? "resumeSchedule" : "pauseSchedule", id })
      }),
    )
  actions.append(act("edit", t("main.editEllipsis"), () => openSchedule(id)))
  let armedAt = 0
  let armTimer = 0
  const disarmRemove = () => {
    armedAt = 0
    window.clearTimeout(armTimer)
    remove.textContent = t("main.delete")
    remove.classList.remove("armed")
  }
  const remove = act("remove", t("main.delete"), (button) => {
    if (Date.now() - armedAt > 4000) {
      armedAt = Date.now()
      button.textContent = t("main.deleteAgain")
      button.classList.add("armed")
      armTimer = window.setTimeout(disarmRemove, 4000)
      return
    }
    disarmRemove()
    if (JSON.stringify(map?.nodes[id]?.schedule) !== JSON.stringify(plan)) {
      clockPop.dataset.sig = ""
      return paintClockPop()
    }
    core.dispatch({ type: "removeSchedule", id })
  })
  remove.addEventListener("keydown", (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault()
  })
  remove.addEventListener("blur", disarmRemove)
  actions.append(remove)
  const next = line(t("main.clockNext"), nextLabel(plan, now), clockState(plan) === "waiting" ? "wait" : "")
  const lastLine = last ? line(t("main.clockLast"), runLabel(last, now), last.outcome) : null
  clockPop.replaceChildren(line(t("main.clockRuns"), taskLabel(plan.task, null)).row, next.row, line(t("main.clockCadence"), cadenceLabel(plan, now)).row, ...(lastLine ? [lastLine.row] : []), actions)
  clockTexts = { next: next.text, last: lastLine?.text ?? null }
  if (hadFocus) clockPop.querySelector<HTMLElement>(`[data-act="${hadFocus}"]`)?.focus({ preventScroll: true })
}
const placeClockPop = () => {
  if (!clockFor) return
  const r = clockFor.anchor.getBoundingClientRect()
  if (!r.width || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return hideClockPop()
  const w = clockPop.offsetWidth
  const h = clockPop.offsetHeight
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))
  const below = r.bottom + 8 + h <= window.innerHeight - 8
  const top = below ? r.bottom + 8 : r.top - 8 - h
  clockPop.style.left = `${Math.round(left)}px`
  clockPop.style.top = `${Math.round(Math.max(8, Math.min(window.innerHeight - h - 8, top)))}px`
}
const showClockPop = (id: string, anchor: HTMLElement, pinned: boolean) => {
  window.clearTimeout(clockHide)
  clockFor = { id, anchor, pinned: pinned || (clockFor?.id === id && clockFor.pinned) }
  clockPop.dataset.sig = ""
  clockPop.hidden = false
  paintClockPop()
  placeClockPop()
}
const hideClockPop = () => {
  window.clearTimeout(clockHide)
  clockFor = null
  clockPop.hidden = true
}
const hideClockPopSoon = () => {
  if (clockFor?.pinned) return
  window.clearTimeout(clockHide)
  clockHide = window.setTimeout(hideClockPop, 240)
}
const toggleClockPop = (id: string, anchor: HTMLElement) => {
  if (clockFor?.id === id && !clockPop.hidden) hideClockPop()
  else showClockPop(id, anchor, true)
}
clockPop.addEventListener("pointerenter", () => window.clearTimeout(clockHide))
clockPop.addEventListener("pointerleave", (event) => {
  if (event.pointerType === "mouse") hideClockPopSoon()
})
clockPop.addEventListener("focusout", (event) => {
  if (!clockFor?.pinned && !clockPop.contains(event.relatedTarget as Node | null) && event.relatedTarget !== clockFor?.anchor) hideClockPop()
})
clockPop.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return
  event.stopPropagation()
  const back = clockFor?.anchor
  hideClockPop()
  quietClock = Boolean(back)
  back?.focus({ preventScroll: true })
})
document.addEventListener(
  "pointerdown",
  (event) => {
    const target = event.target as Node
    if (!clockPop.hidden && !clockPop.contains(target) && !clockFor?.anchor.contains(target)) hideClockPop()
  },
  true,
)
window.setInterval(() => {
  if (clockPop.hidden) return
  paintClockPop()
  placeClockPop()
}, 1000)
window.addEventListener(
  "wheel",
  (event) => {
    if (!clockPop.contains(event.target as Node)) hideClockPop()
  },
  { passive: true },
)
clockPop.addEventListener("focusin", (event) => (event.target as HTMLElement).scrollIntoView({ block: "nearest" }))
window.addEventListener("resize", () => hideClockPop())
let dragEnded = false
const banner = document.getElementById("banner") as HTMLElement
const toast = document.getElementById("toast") as HTMLElement
let toastTimer = 0
let renderQueued = 0
let map: MindMap | null = null
let view: View = { map: { rootId: "", nodes: {} }, virtual: {}, hidden: {}, expandable: new Set() }
let boxes: Record<string, Box> = {}
let painted: Record<string, Box> = {}
let projects: Record<string, number> = {}
let projectsFor: MindMap | null = null
let selected: string | null = null
let editing: Editing | null = null
let editFocus: "end" | "all" | null = null
let coreMap: MindMap | null = null
let draft: Draft | null = null
let chain: { id: string } | null = null
let revealNew: string | null = null
let needReveal = false
let opening = false
let camera: Camera = { x: 0, y: 0 }
let framed = false
let sides: Record<string, Side> = Object.create(null)
let pickerAnchor: string | null = null
let initialized = false
let drag: Drag | null = null
let picker: Picker | null = null
let pickerEl: HTMLElement | null = null
let frame = 0
let zoom = 1
type Pan = { sx: number; sy: number; lx: number; ly: number; moved: boolean; bit: number }
const onMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
let pan: Pan | null = null
let press: { sx: number; sy: number } | null = null
const filtersKey = "mv.filtros"
const readFilters = (): Filters => {
  try {
    return parseFilters(localStorage.getItem(filtersKey))
  } catch {
    return parseFilters(null)
  }
}
let filters = readFilters()
const peek = { dynamic: false, old: false, silent: false }
const oldToggles = new Map<string, boolean>()
const silentToggles = new Map<string, boolean>()
const openSections = new Set<string>()
const resetToggles = () => {
  oldToggles.clear()
  silentToggles.clear()
}
let filtered: Filtered = { map: { rootId: "", nodes: {} }, donos: {}, sections: {}, alerts: {}, old: {}, silent: {}, moved: new Set(), hidden: { dynamic: 0, old: 0, silent: 0 }, waiting: {} }
const dynamicShown = (): boolean => filters.dynamic || peek.dynamic
const filterMap = (real: MindMap): Filtered =>
  applyFilters(
    real,
    { ...filters, dynamic: dynamicShown(), old: filters.old && !peek.old, silent: filters.silent && !peek.silent },
    Date.now(),
    { old: oldToggles, silent: silentToggles, keep: editing?.id ?? null },
  )
const shownUp = (id: string): string | null | undefined => (filtered.map.nodes[id] ? filtered.map.nodes[id].parent : filtered.donos[id])
const quietOf = (result: Filtered): string[] => quietBranches(result.map, (id) => !dynamicShown() && active(result.alerts[id]))
const collapsed = new Set<string>()
const quiet = new Set<string>()
const openGroups = new Set<string>()
const recs = new Map<string, Rec>()

const isRealId = (id: string | null): id is string => id !== null && map !== null && map.nodes[id] !== undefined

const variantOf = (id: string): "root" | "structure" | "text" | "group" | "section" | "ref" => {
  const virtual = view.virtual[id]
  if (virtual) return virtual.type === "shelved" ? "ref" : virtual.type === "shelf" ? "group" : virtual.type
  if (id === view.map.rootId) return "root"
  const node = view.map.nodes[id]
  return node.parent === view.map.rootId && !node.agent ? "structure" : "text"
}

const placeholder = t("main.placeholder")

const textOf = (node: MapNode): string => (editing?.id === node.id ? editing.draft : shownTitle(node.title))

const linkOf = (node: MapNode): string | null => (view.virtual[node.id] || editing?.id === node.id ? null : (node.link ?? urlOf(node.title)))

const isWeb = (link: string): boolean => /^(https?:\/\/|mailto:)/i.test(link)

const linkPath = (id: string, link: string): string => {
  const target = linkTarget(link)
  if (target?.type !== "path") return link
  let node: MapNode | undefined = map?.nodes[id]
  while (node && folderOf(node) === undefined) node = node.parent === null ? undefined : map?.nodes[node.parent]
  return resolvePath(target.path, folderOf(node))
}

const openLink = (id: string) => {
  const node = map?.nodes[id]
  const link = node ? (node.link ?? urlOf(node.title)) : null
  if (!link) return
  if (isWeb(link)) openUrl(link)
  else showToast(linkPath(id, link))
}

const openUrl = (url: string) => window.open(url, "_blank", "noopener,noreferrer")

const countLabel = (hidden: number): string => (hidden > 99 ? "99+" : String(hidden))

const chipPart = (toggle: Toggle | undefined, one: string, many: string): string =>
  toggle ? `${toggle.hidden ? "+" : ""}${toggle.count} ${toggle.count === 1 ? one : many}` : ""

const chipLabel = (id: string): string =>
  [filtered.silent[id] ? `${filtered.silent[id].hidden ? "+" : ""}${filtered.silent[id].count}` : "", chipPart(filtered.old[id], t("main.chipOld"), t("main.chipOlds"))].filter(Boolean).join(" · ")

const chipTitle = (id: string): string => {
  const silent = filtered.silent[id]
  const old = filtered.old[id]
  const parts = [
    silent
      ? t(silent.count === 1 ? "main.chipSilentOne" : "main.chipSilentMany", { n: silent.count, state: silent.hidden ? t("main.chipHidden") : t("main.chipShown") })
      : "",
    old ? t(old.count === 1 ? "main.chipOldOne" : "main.chipOldMany", { n: old.count, state: old.hidden ? t("main.chipHidden") : t("main.chipShown") }) : "",
  ].filter(Boolean)
  return parts.length ? t("main.chipClick", { parts: parts.join("; "), action: hidClosed(id) ? t("main.chipShowHere") : t("main.hideAgain") }) : ""
}

const hidClosed = (id: string): boolean => (filtered.old[id]?.hidden ?? false) || (filtered.silent[id]?.hidden ?? false)

const alertOf = (id: string): Tally | undefined => {
  const tally = dynamicShown() || view.hidden[id] === undefined ? undefined : filtered.alerts[id]
  if (!tally || tally.working + tally.needs === 0) return undefined
  return tally.needs === 0 && map?.nodes[id]?.agent?.state === "idle" ? undefined : tally
}

const subsLabel = (id: string): string => {
  const tally = alertOf(id)
  return tally ? (tally.needs ? needsText(tally.needs) : workingText(tally.working)) : ""
}

const needsText = (count: number): string => t(count === 1 ? "main.needsOne" : "main.needsMany", { n: count })

const workingText = (count: number): string => t("main.workingCount", { n: count })

const tallyParts = (tally: Tally): string[] => [tally.working ? workingText(tally.working) : "", tally.needs ? needsText(tally.needs) : ""].filter(Boolean)

const tallyTitle = (tally: Tally): string =>
  [
    t(tally.total === 1 ? "main.tallyCreatedOne" : "main.tallyCreatedMany", { n: tally.total }),
    tally.working ? workingText(tally.working) : "",
    tally.needs ? needsText(tally.needs) : "",
  ]
    .filter(Boolean)
    .join(" · ")

const tallyWidth = (tally: Tally): number =>
  tallyParts(tally).length === 0 ? 0 : tallyParts(tally).reduce((sum, part, index) => sum + Math.ceil(measure(part, index === 0 && tally.working ? "t-tally-w" : "t-tally").w) + (index === 0 && tally.working ? 22 : index === 0 ? 24 : 20), 2)

const toggleChip = (id: string): boolean => {
  const olds = filtered.old[id]
  const silents = filtered.silent[id]
  if (!olds && !silents) return false
  const open = hidClosed(id)
  if (olds) oldToggles.set(id, open)
  if (silents) silentToggles.set(id, open)
  if (open) openPath(id)
  render()
  return true
}

const chipWidth = (id: string): number => {
  const label = chipLabel(id)
  return label ? Math.ceil(measure(label, "t-chip").w) + 14 + 2 + 6 + 1 : 0
}

const subsWidth = (id: string): number => {
  const label = subsLabel(id)
  return label ? Math.max(18, Math.ceil(measure(label, alertOf(id) ? "t-tally" : "t-subs").w) + 17) + 5 : 0
}

const typeOf = (id: string): string => {
  const variant = variantOf(id)
  if ((variant === "text" || variant === "structure") && depthOf(view.map, id) === 1) return "t-branch"
  return variant === "section" ? "t-group" : `t-${variant}`
}

const compact = (node: MapNode): boolean => node.agent !== undefined && (node.agent.state === "idle" || node.agent.state === "done") && (filtered.waiting[node.id] ?? 0) === 0

type Handles = { left: number | null; right: number | null }

let sided: MindMap | null = null
const readFocus = (): string[] => {
  try {
    return parseFocus(localStorage.getItem(focusKey))
  } catch {
    return []
  }
}
let focusPath = readFocus()
let focused: string | null = null
let focusAnchor: string | null = null
let focusIntent = false
let focusTitle = ""
let framing = false
let shifting = false
const saveFocus = () => {
  try {
    if (focusPath.length) localStorage.setItem(focusKey, JSON.stringify(focusPath))
    else localStorage.removeItem(focusKey)
  } catch {
    return
  }
}
let rootCount = { left: 0, right: 0 }
const closedSides = new Set<Side>()

const rootSideOf = (id: string): Side => sided?.nodes[id]?.side ?? "right"

const handlesOf = (id: string): Handles => {
  if (!view.expandable.has(id)) return { left: null, right: null }
  const hidden = view.hidden[id] ?? 0
  if (id !== view.map.rootId) return sides[id] === "left" ? { left: hidden, right: null } : { left: null, right: hidden }
  const shown = (side: Side): number | null => (rootCount[side] > 0 ? (closedSides.has(side) ? rootCount[side] : 0) : null)
  return { left: shown("left"), right: shown("right") }
}

const handleWidth = (hidden: number): number => {
  const label = hidden ? countLabel(hidden) : ""
  return label.length > 1 ? measure(label, "t-count").w + 12 : 18
}

const roomOf = (id: string): { left: number; right: number } => {
  const handles = handlesOf(id)
  const one = (hidden: number | null): number => (hidden === null ? 0 : Math.ceil(handleWidth(hidden) / 2))
  const room = { left: one(handles.left), right: one(handles.right) }
  return variantOf(id) !== "text" && !map?.nodes[id]?.icon ? balancedRoom(room) : room
}

const padOf = (variant: string): number => (variant === "root" ? 14 : variant === "text" ? 8 : 12)

let pickerSize = { w: 286, h: 250 }

const reserveOf = (id: string): { w: number; h: number } | undefined =>
  picker?.id === id ? { w: (pickerSize.w + 8) / zoom, h: (pickerSize.h + 16) / zoom } : undefined

const shelvedNote = (what: string, inside: number): string => (inside === 0 ? what : t("main.shelvedInside", { what, n: inside }))

const shelvedName = (id: string): string => map?.nodes[id]?.title.trim() || t("main.untitled")

const sizeOf = (node: MapNode): Size => {
  const variant = variantOf(node.id)
  const virtual = view.virtual[node.id]
  const below = reserveOf(node.id)
  if (virtual?.type === "shelved") {
    const folder = virtual.from ? 6 + measure(virtual.from, "t-refd").w : 0
    const tag = 6 + measure(shelvedNote(virtual.what, virtual.inside), "t-refo").w
    return { w: Math.min(560, Math.max(166, measure(shelvedName(virtual.id), "t-reft").w + folder + tag + 24 + 3 + 16)), h: 28, line: 14, filled: true }
  }
  const isRoot = variant === "root"
  const isGroup = variant === "group" || variant === "section"
  const isText = variant === "text"
  const text = measure(variant === "group" ? t("main.archivedGroup") : variant === "section" ? t("main.subagentsGroup") : textOf(node), typeOf(node.id), placeholder)
  const padX = padOf(variant) * 2
  const py = isRoot ? 9 : isGroup ? 7 : 8
  const room = roomOf(node.id)
  const icon = node.icon ? iconW : 0
  const card = node.agent && !compact(node) ? node.agent : null
  const w = Math.max(
    isRoot ? 92 : isGroup ? 100 : isText ? 44 : 72,
    padX + room.left + room.right + icon + (node.agent ? stateW : 0) + subsWidth(node.id) + text.w + (isGroup ? 3 : 0) + chipWidth(node.id) + (linkOf(node) ? 24 : 0) + (virtual?.type === "section" ? tallyWidth(virtual) : 0) + (!view.virtual[node.id] && node.followed ? 24 : 0) + (!view.virtual[node.id] && node.agent && node.schedule ? 24 : 0) + (!view.virtual[node.id] && map && dotShown(map, node.id) ? 24 : 0),
    card ? 270 : 0,
  )
  const minH = isRoot ? 44 : isGroup ? 32 : isText ? 34 : 36
  const rowH = Math.max(minH, isText ? 14 + text.h : py * 2 + text.h)
  if (!isText) return { w, h: rowH, line: Math.round(rowH / 2), filled: true, below }
  return { w, h: rowH + (card ? agentHeight(card) : 0), line: rowH - 2, filled: false, below }
}


const colorOf = (id: string): string => {
  const shelved = view.virtual[id]
  let real: string | null = shelved?.type === "shelved" ? shelved.id : id
  while (real !== null && !map?.nodes[real]) real = view.map.nodes[real]?.parent ?? null
  if (map && projectsFor !== map) {
    projects = projectColors(map, ink.palette.length)
    projectsFor = map
  }
  return (real !== null && map ? toneOf(map, real, projects, ink.palette, ink.groups) : null) ?? ink.outside
}

const edgeColorOf = (id: string): string => {
  const color = colorOf(id)
  return color === ink.outside ? ink.outsideLine : color
}

const control = (cls: string): HTMLElement => {
  const node = el("span", cls)
  node.setAttribute("role", "button")
  node.tabIndex = 0
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) node.click()
  })
  return node
}

const createRec = (id: string): Rec => {
  const root = el("div", "node")
  root.dataset.id = id
  const row = el("div", "row")
  const handle = control("handle")
  const handle2 = control("handle at-left")
  const icon = el("span", "icon")
  const state = el("span", "sig")
  state.append(el("i"))
  const subs = control("subs")
  const title = el("div", "title")
  const chip = control("hid")
  const link = control("openlink")
  link.innerHTML = linkIcon
  const go = control("go")
  const extra = el("div", "extra")
  const addIcon = el("button", "addicon")
  addIcon.innerHTML =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6.3"/><path d="M5.4 9.6c.7.9 1.6 1.3 2.6 1.3s1.9-.4 2.6-1.3"/><path d="M6 6.2v.4M10 6.2v.4" stroke-width="1.7"/></svg>'
  addIcon.title = t("main.chooseIcon")
  const follow = control("follow")
  const tint = control("tintdot")
  const tally = el("span", "tally")
  const clock = control("clock")
  row.append(icon, state, subs, tint, title, link, clock, tally, follow, chip)
  root.append(row, extra, addIcon, go, handle, handle2)
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
  path.dataset.edge = id
  stage.append(root)
  svg.append(path)
  const rec: Rec = { root, row, handle, handle2, icon, state, title, area: null, extra, addIcon, chip, link, follow, tint, clock, subs, tally, go, path, sig: "", shape: "" }

  root.addEventListener("mousedown", (event) => {
    const target = event.target as HTMLElement
    if (target.tagName === "TEXTAREA") return
    event.preventDefault()
    if (event.button !== 0 || touch) return
    if (target.closest(".handle, .addicon, .hid, .subs, .go, .refx, .follow, .tintdot, .clock, .openlink")) return
    if (target.closest(".sig") || view.virtual[id]?.type === "section") {
      select(id)
      return
    }
    select(id)
    if (isRealId(id) && map!.nodes[id].parent !== null && id !== view.map.rootId && map!.nodes[id].agent?.owner === undefined) {
      drag = { id, sx: event.clientX, sy: event.clientY, active: false, ghost: null, drop: null }
    }
  })
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement
    if (view.virtual[id]?.type === "section" && !target.closest(".handle")) toggle(id)
    else if ((target.closest(".agent") || target.closest(".sig")) && !dragEnded) openSession(id)
    else if (!dragEnded && modal.current() !== null && modal.current() !== id && isRealId(id) && map && !target.closest(".handle, .addicon, .hid, .subs, .go, .refx, .follow, .tintdot, .clock, .openlink, textarea")) {
      if (map.nodes[id]?.agent && canOpen(map, id)) openSession(id, false)
      else modal.close()
    }
  })
  root.addEventListener("dblclick", (event) => {
    if (importer.isOpen() || (event.target as HTMLElement).closest("textarea, .handle, .addicon, .hid, .subs, .go, .icon, .refx, .follow, .tintdot, .clock, .openlink")) return
    if (isRealId(id) && map?.nodes[id]?.agent) openSession(id)
    else if (isRealId(id)) startEdit(id, "all")
    else if (view.virtual[id]?.type === "shelf") toggle(id)
  })
  link.addEventListener("click", (event) => {
    event.stopPropagation()
    openLink(id)
  })
  clock.addEventListener("pointerdown", (event) => {
    clockPointer = event.pointerType
  })
  clock.addEventListener("click", (event) => {
    event.stopPropagation()
    if (clockPointer === "mouse" || clockPointer === "pen") openSchedule(id)
    else if (clockPointer === "touch") toggleClockPop(id, clock)
    else {
      showClockPop(id, clock, true)
      clockPop.querySelector<HTMLElement>("button")?.focus({ preventScroll: true })
    }
    clockPointer = ""
  })
  clock.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") showClockPop(id, clock, false)
  })
  clock.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") hideClockPopSoon()
  })
  clock.addEventListener("focus", () => {
    if (quietClock) {
      quietClock = false
      return
    }
    if (clock.matches(":focus-visible")) showClockPop(id, clock, false)
  })
  clock.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || clockPop.hidden) return
    event.stopPropagation()
    hideClockPop()
  })
  clock.addEventListener("blur", (event) => {
    if (!clockPop.contains(event.relatedTarget as Node | null)) hideClockPop()
  })
  handle2.addEventListener("click", (event) => {
    event.stopPropagation()
    toggle(id, "left")
  })
  handle.addEventListener("click", (event) => {
    event.stopPropagation()
    toggle(id, "right")
  })
  chip.addEventListener("click", (event) => {
    event.stopPropagation()
    toggleChip(id)
  })
  subs.addEventListener("click", (event) => {
    event.stopPropagation()
    openSession(id)
  })
  tint.addEventListener("click", (event) => {
    event.stopPropagation()
    if (picker?.kind === "color" && picker.id === id) closePicker()
    else openColors(id)
  })
  follow.addEventListener("click", (event) => {
    event.stopPropagation()
    toggleFollow(id)
  })
  go.addEventListener("click", (event) => {
    event.stopPropagation()
    openSession(id)
  })
  icon.addEventListener("click", (event) => {
    event.stopPropagation()
    openPicker(id)
  })
  addIcon.addEventListener("click", (event) => {
    event.stopPropagation()
    openPicker(id)
  })
  return rec
}

const helping = (id: string): number => helpersOf(filtered.alerts, id)

const waitingFor = (id: string): number => filtered.waiting[id] ?? 0

const headOf = (agent: Agent, helpers = 0, waiting = 0): string => {
  const role = roleLabel(agent.role, roles)
  const state = stateText(agent.state, helpers, states, waiting)
  return role ? `${role} · ${state}` : state
}

const detailOf = (agent: Agent): string => {
  const model = core.providers().length > 1 ? `${harnessLabel(agent.provider)} · ${agent.model}` : agent.model
  return Math.round(agent.contextUsed * 100) > 0 ? `${model} · ${t("main.context", { n: Math.round(agent.contextUsed * 100) })}` : model
}

const buildAgent = (node: MapNode): HTMLElement => {
  const agent = node.agent!
  const box = el("div", `agent st-${agent.state}`)
  box.style.height = `${agentHeight(agent)}px`
  const head = el("div", "line head")
  head.append(el("span", `dot ${agent.state}`), document.createTextNode(headOf(agent, helping(node.id), waitingFor(node.id))))
  box.append(head, el("div", "line model", detailOf(agent)))
  const tasks = agent.tasks ?? []
  if (tasks.length) {
    const finished = tasks.filter((task) => task.status === "done").length
    const bar = el("div", "bar")
    const fill = el("i")
    fill.style.width = `${Math.round((finished / tasks.length) * 100)}%`
    bar.append(fill)
    const progress = el("div", "progress")
    progress.append(bar, el("span", "", t("main.progress", { done: finished, total: tasks.length })))
    box.append(progress)
  }
  const activity = activityText(agent)
  if (activity) box.append(el("div", "line activity", activity))
  return box
}

const restoreShelved = (id: string) => {
  const virtual = view.virtual[id]
  if (virtual?.type === "shelved") core.dispatch({ type: "restoreNode", id: virtual.id })
}

const buildRestore = (id: string, title: string): HTMLElement => {
  const back = control("refx back")
  back.textContent = "↺"
  back.title = t("main.restoreTitle", { title })
  back.setAttribute("aria-label", back.title)
  back.addEventListener("click", (event) => {
    event.stopPropagation()
    restoreShelved(id)
  })
  return back
}

const buildShelved = (title: string, from: string, note: string): HTMLElement => {
  const body = el("div", "refbody")
  body.append(el("span", "reft", title))
  if (from) body.append(el("span", "refd", from))
  body.append(el("span", "refo", note))
  return body
}

const syncRec = (rec: Rec, node: MapNode) => {
  const id = node.id
  const variant = variantOf(id)
  const virtual = view.virtual[id]
  const isEditing = editing?.id === id
  const filled = variant !== "text"
  const color = colorOf(id)
  rec.root.className = `node ${variant}${virtual?.type === "shelved" ? " shelved" : ""}${filled ? " filled" : ""}${!virtual && isSilent(node) ? " silent" : ""}${selected === id ? " selected" : ""}${isEditing ? " editing" : ""}${
    drag?.active && dragIds.has(id) ? " dim" : ""
  }${drag?.active && drag.drop?.kind === "into" && drag.drop.id === id ? " drop-into" : ""}${sides[id] === "left" ? " left" : ""}${picking && !virtual && pickable(id) ? " pickable" : ""}`
  rec.root.style.setProperty("--c", variant === "root" ? ink.root : color)
  rec.root.style.setProperty("--t", tintOf(color))
  rec.root.style.setProperty("--on-c", inkOn(variant === "root" ? ink.root : color))
  rec.root.style.setProperty("--s", `${color}26`)
  rec.root.style.setProperty("--sw", `${widthOf[id]}px`)
  rec.path.style.opacity = drag?.active && dragIds.has(id) ? ".35" : "1"
  rec.path.setAttribute("fill", edgeColorOf(id))
  rec.path.style.display = node.parent === null ? "none" : ""

  if (virtual?.type === "shelved") {
    rec.row.style.display = "none"
    const title = shelvedName(virtual.id)
    const note = shelvedNote(virtual.what, virtual.inside)
    const sig = `shelved|${title}|${note}|${virtual.from}`
    if (rec.sig !== sig) {
      rec.extra.replaceChildren(buildShelved(title, virtual.from, note), buildRestore(id, title))
      rec.sig = sig
    }
    rec.root.title = t("main.shelvedTitle", { title, from: virtual.from ? t("main.shelvedFrom", { from: virtual.from }) : "" })
    rec.handle.style.display = "none"
    rec.handle2.style.display = "none"
    rec.addIcon.classList.remove("show")
    rec.go.style.display = "none"
    return
  }
  rec.row.style.display = ""
  const handles = handlesOf(id)
  const syncHandle = (handle: HTMLElement, hidden: number | null, left: boolean) => {
    handle.style.display = hidden === null ? "none" : ""
    if (hidden === null) return
    handle.className = `handle${left ? " at-left" : ""}${hidden ? " collapsed" : ""}`
    const label = hidden ? countLabel(hidden) : ""
    if (handle.textContent !== label) handle.textContent = label
    handle.style.minWidth = `${handleWidth(hidden)}px`
    const where = variant === "root" ? (left ? t("main.handleLeft") : t("main.handleRight")) : ""
    const what = hidden ? t(hidden === 1 ? "main.handleExpandOne" : "main.handleExpandMany", { n: hidden, where }) : t("main.handleCollapse", { where })
    handle.title = t("main.handleTitle", { what })
    handle.setAttribute("aria-label", what)
    handle.setAttribute("aria-expanded", String(!hidden))
  }
  syncHandle(rec.handle, handles.right, false)
  syncHandle(rec.handle2, handles.left, true)
  const room = roomOf(id)
  rec.row.style.paddingLeft = room.left ? `${padOf(variant) + room.left}px` : ""
  rec.row.style.paddingRight = room.right ? `${padOf(variant) + room.right}px` : ""
  rec.root.style.setProperty("--hy", `${(boxes[id]?.line ?? 10) - 9}px`)
  rec.icon.style.display = node.icon ? "" : "none"
  rec.row.classList.toggle("bare", !node.icon)
  const chipText = chipLabel(id)
  const url = linkOf(node)
  rec.link.style.display = url ? "" : "none"
  if (url) {
    rec.link.title = isWeb(url) ? t("main.linkTitle", { url }) : t("main.linkPathTitle", { path: linkPath(id, url) })
    rec.link.setAttribute("aria-label", rec.link.title)
  }
  rec.chip.style.display = chipText ? "" : "none"
  if (rec.chip.textContent !== chipText) rec.chip.textContent = chipText
  const closed = chipText !== "" && hidClosed(id)
  rec.chip.classList.toggle("open", chipText !== "" && !closed)
  rec.chip.setAttribute("aria-pressed", String(chipText !== "" && !closed))
  rec.chip.title = chipText ? chipTitle(id) : ""
  const alert = virtual ? undefined : alertOf(id)
  const subsText = alert ? subsLabel(id) : ""
  rec.subs.style.display = subsText ? "" : "none"
  if (rec.subs.textContent !== subsText) rec.subs.replaceChildren(el("span", "", subsText))
  rec.subs.classList.toggle("needs", (alert?.needs ?? 0) > 0)
  rec.subs.title = alert ? t("main.subsTitle", { tally: tallyTitle(alert) }) : ""
  rec.subs.setAttribute("aria-label", rec.subs.title)
  const section = virtual?.type === "section" ? virtual : undefined
  rec.tally.style.display = section && section.working + section.needs > 0 ? "" : "none"
  const tallySig = section ? `${section.total}|${section.working}|${section.needs}` : ""
  if (rec.tally.dataset.sig !== tallySig) {
    rec.tally.dataset.sig = tallySig
    rec.tally.replaceChildren(
      ...(section
        ? [
            ...(section.working ? [el("span", "w", workingText(section.working))] : []),
            ...(section.needs ? [el("span", "a", needsText(section.needs))] : []),
          ]
        : []),
    )
  }
  if (section) {
    const open = !view.hidden[id]
    rec.root.title = t("main.sectionTitle", { tally: tallyTitle(section), action: open ? t("main.sectionCollapse") : t("main.sectionExpand") })
    rec.root.setAttribute("aria-expanded", String(open))
  } else if (rec.root.hasAttribute("aria-expanded")) rec.root.removeAttribute("aria-expanded")
  const agent = virtual ? undefined : node.agent
  rec.state.style.display = agent ? "" : "none"
  rec.state.className = agent ? `sig sig-${agent.state}` : "sig"
  const helpers = agent ? helping(id) : 0
  const mood = agent ? moodOf(agent, helpers) : ""
  const moodSig = mood === "delegating" ? `${mood}|${helpers}` : mood
  if (rec.state.dataset.mood !== moodSig) {
    rec.state.dataset.mood = moodSig
    rec.state.firstElementChild!.innerHTML = agent ? robotSvg(moodOf(agent, helpers), helpers) : ""
  }
  rec.state.title = agent ? t("main.stateTitle", { head: headOf(agent, helpers, waitingFor(id)), tired: moodOf(agent) === "tired" ? t("main.stateTired") : "" }) : ""
  rec.row.title = agent && compact(node) ? `${headOf(agent, helpers, waitingFor(id))} · ${detailOf(agent)}` : ""
  const goLabel = selected === id && !virtual ? openLabel(id) : ""
  const tintable = !virtual && map !== null && dotShown(map, id)
  rec.tint.style.display = tintable ? "" : "none"
  rec.tint.style.setProperty("--c", color)
  rec.tint.classList.toggle("set", tintable && node.color !== undefined)
  if (tintable) {
    const name = node.color ? groupColorNames[node.color] : t("main.tintAuto")
    rec.tint.title = t("main.tintTitle", { name })
    rec.tint.setAttribute("aria-label", t("main.tintLabel", { name }))
  }
  rec.go.style.display = goLabel ? "" : "none"
  if (rec.go.textContent !== goLabel) rec.go.textContent = goLabel
  const plan = !virtual && node.agent ? node.schedule : undefined
  rec.clock.style.display = plan ? "" : "none"
  if (plan) {
    const clockKind = clockState(plan)
    const clockSig = JSON.stringify([clockKind, plan.runs?.at(-1)?.outcome])
    if (rec.clock.dataset.sig !== clockSig) {
      rec.clock.dataset.sig = clockSig
      rec.clock.className = `clock c-${clockKind}`
      rec.clock.innerHTML = clockSvg(clockKind, plan.runs?.at(-1))
    }
    rec.clock.setAttribute("aria-label", t("main.clockLabel", { task: taskLabel(plan.task, null), next: nextLabel(plan, Date.now()) }))
  }
  const followed = !virtual && node.followed === true
  rec.follow.style.display = followed ? "" : "none"
  if (followed) {
    if (!rec.follow.firstChild) rec.follow.innerHTML = followIcon
    rec.follow.className = "follow on"
    rec.follow.setAttribute("role", "switch")
    rec.follow.setAttribute("aria-checked", "true")
    rec.follow.setAttribute("aria-label", t("main.followLabel"))
    rec.follow.title = t("main.followTitle", { folder: folderOf(node) ?? "" })
  }
  rec.go.title = goLabel ? `${goLabel} (⌘↩)` : ""
  rec.go.classList.toggle("compact", goLabel !== "" && Math.ceil(measure(goLabel, "t-chip").w) + 28 > (boxes[id]?.w ?? 0) - 24)
  rec.go.setAttribute("aria-label", goLabel)
  if (rec.icon.textContent !== (node.icon ?? "")) rec.icon.textContent = node.icon ?? ""
  rec.addIcon.classList.toggle("show", !node.icon && !virtual)

  const type = typeOf(id)
  rec.title.className = `title ${type}`
  const text = virtual?.type === "shelf" ? t("main.archivedGroup") : virtual?.type === "section" ? t("main.subagentsGroup") : shownTitle(node.title)
  const planned = isEditing || text === "" ? [text] : plannedLines(text, type)
  const drawn = planned ? planned.join("\n") : text
  rec.title.classList.toggle("free", planned === null)
  if (rec.title.textContent !== drawn) rec.title.textContent = drawn
  rec.title.title = !virtual && text !== node.title ? node.title : ""
  rec.title.style.display = isEditing ? "none" : ""
  if (isEditing) {
    if (!rec.area) {
      rec.area = document.createElement("textarea")
      rec.area.className = `title ${type}`
      rec.area.spellcheck = false
      rec.area.placeholder = placeholder
      rec.area.rows = 1
      bindArea(rec.area, id)
      rec.row.append(rec.area)
    }
    rec.area.className = `title ${type}`
    rec.area.style.display = ""
    rec.area.style.height = `${measure(editing!.draft, type, placeholder).h}px`
    if (rec.area.value !== editing!.draft) rec.area.value = editing!.draft
  } else if (rec.area) {
    rec.area.style.display = "none"
  }

  const small = compact(node)
  const sig = node.agent && !small ? `agent|${helping(id)}|${waitingFor(id)}|${JSON.stringify(node.agent)}` : "none"
  if (rec.sig !== sig) {
    rec.extra.replaceChildren(...(node.agent && !small ? [buildAgent(node)] : []))
    rec.sig = sig
  }
}

const bindArea = (area: HTMLTextAreaElement, id: string) => {
  area.addEventListener("input", () => {
    if (!editing || editing.id !== id) return
    const clean = area.value.replace(/\r?\n/g, " ")
    if (clean !== area.value) area.value = clean
    editing = { ...editing, draft: clean }
    render(false)
  })
  area.addEventListener("keydown", (event) => {
    if (event.isComposing || importer.isOpen()) return
    const mod = event.metaKey || event.ctrlKey
    if (event.key === "Enter" && mod) {
      event.preventDefault()
      openSession(id)
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (editing?.fresh && editing.draft.trim() === "") return
      commitEdit()
    } else if (event.key === "Tab") {
      event.preventDefault()
      if (event.shiftKey) return
      if (!editing?.fresh) createChild(id)
      else if (editing.draft.trim() !== "") {
        chain = { id }
        commitEdit()
      }
    } else if (event.key === "Escape") {
      event.preventDefault()
      cancelEdit()
    } else if (mod && event.key.toLowerCase() === "e") {
      event.preventDefault()
      commitEdit()
      openLook(id, event.shiftKey)
    } else if (mod && event.key.toLowerCase() === "k") {
      event.preventDefault()
      commitEdit()
      openLinkField(id)
    }
  })
  area.addEventListener("paste", (event) => {
    const pasted = (event.clipboardData?.getData("text/plain") ?? "").trim()
    if (area.selectionStart === area.selectionEnd || !/^(https?:\/\/|mailto:)\S+$/i.test(pasted) || !isLink(pasted) || editing?.fresh || !map?.nodes[id]) return
    event.preventDefault()
    if (!core.dispatch({ type: "setLink", id, link: pasted })) return
    showToast(t("main.linkSet"))
  })
  area.addEventListener("blur", () => {
    if (editing?.id === id) commitEdit()
  })
}

let dragIds = new Set<string>()

let bendFor: Record<string, number> = Object.create(null)
let widthOf: Record<string, number> = Object.create(null)

const bendsOf = (target: Record<string, Box>): Record<string, number> => {
  const kidsOf: Record<string, string[]> = Object.create(null)
  for (const node of Object.values(view.map.nodes))
    if (node.parent && target[node.id] && target[node.parent]) (kidsOf[`${node.parent}|${sides[node.id]}`] ??= []).push(node.id)
  const result: Record<string, number> = Object.create(null)
  for (const kids of Object.values(kidsOf)) {
    const parent = view.map.nodes[kids[0]].parent!
    const origin = target[parent].y + target[parent].line
    const values = bends(kids.map((kid) => target[kid].y + target[kid].line - origin))
    kids.forEach((kid, index) => (result[kid] = values[index]))
  }
  return result
}

const paint = (frameBoxes: Record<string, Box>) => {
  paintFlows(frameBoxes)
  for (const [id, rec] of recs) {
    const box = frameBoxes[id]
    if (!box) continue
    rec.root.style.transform = `translate(${box.x}px, ${box.y}px)`
    rec.root.style.width = `${box.w}px`
    rec.root.style.height = `${box.h}px`
    const parent = view.map.nodes[id]?.parent
    const parentBox = parent ? frameBoxes[parent] : undefined
    if (parent && parentBox) {
      const fromRoot = parent === view.map.rootId
      const to = widthOf[id] ?? 2
      const from = fromRoot ? rootStroke : Math.min(widthOf[parent] ?? 2, to + 1)
      const bend = bendFor[id] ?? 0.5
      const onLeft = sides[id] === "left"
      const key = `${parentBox.x} ${parentBox.y} ${parentBox.w} ${parentBox.line} ${box.x} ${box.y} ${box.w} ${box.line} ${box.filled} ${bend} ${from} ${to} ${onLeft}`
      if (rec.shape !== key) {
        rec.shape = key
        rec.path.setAttribute("d", branchShape(parentBox, box, bend, from, to, 0, onLeft))
      }
    }
  }
}

const syncFlows = () => {
  const wanted = map ? flowEdges(map, view.map, (id) => shownUp(id) ?? map?.nodes[id]?.parent ?? null) : new Set<string>()
  for (const id of wanted) {
    let flow = flows.get(id)
    if (!flow) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
      path.classList.add("flow")
      flowLayer.append(path)
      flow = { path, key: "", leaving: 0 }
      flows.set(id, flow)
    }
    if (flow.leaving) {
      window.clearTimeout(flow.leaving)
      flow.leaving = 0
      flow.path.classList.remove("leaving")
    }
    flow.path.setAttribute("stroke", mix(edgeColorOf(id), "#ffffff", ink.glint))
    flow.path.setAttribute("stroke-width", String(Math.max(1.2, (widthOf[id] ?? 2) - 0.6)))
  }
  for (const [id, flow] of flows) {
    flow.path.classList.toggle("dim", dragIds.has(id))
    if (wanted.has(id)) continue
    if (!view.map.nodes[id]) {
      window.clearTimeout(flow.leaving)
      flow.path.remove()
      flows.delete(id)
      continue
    }
    if (flow.leaving) continue
    flow.path.classList.add("leaving")
    flow.leaving = window.setTimeout(() => {
      flow.path.remove()
      flows.delete(id)
    }, 700)
  }
}

const paintFlows = (frameBoxes: Record<string, Box>) => {
  for (const [id, flow] of flows) {
    const box = frameBoxes[id]
    const parent = view.map.nodes[id]?.parent
    const parentBox = parent ? frameBoxes[parent] : undefined
    if (!box || !parentBox) continue
    const key = `${parentBox.x} ${parentBox.y} ${parentBox.w} ${parentBox.line} ${box.x} ${box.y} ${box.w} ${box.line} ${box.filled} ${bendFor[id] ?? 0.5} ${sides[id]}`
    if (flow.key === key) continue
    flow.key = key
    flow.path.setAttribute("d", branchPath(parentBox, box, bendFor[id] ?? 0.5, sides[id] === "left"))
  }
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k

const run = (target: Record<string, Box>, animate: boolean) => {
  cancelAnimationFrame(frame)
  const from: Record<string, Box> = {}
  for (const id of Object.keys(target)) {
    const parent = view.map.nodes[id].parent
    from[id] = painted[id] ?? (parent && painted[parent] ? { ...target[id], x: painted[parent].x, y: painted[parent].y } : target[id])
  }
  const same = Object.keys(target).every((id) => {
    const a = from[id]
    const b = target[id]
    return a.x === b.x && a.y === b.y
  })
  if (!animate || same || still.matches) {
    painted = target
    paint(target)
    return
  }
  const start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / 170)
    const k = 1 - Math.pow(1 - t, 3)
    const current: Record<string, Box> = {}
    for (const id of Object.keys(target)) {
      const a = from[id]
      const b = target[id]
      current[id] = { ...b, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) }
    }
    painted = t < 1 ? current : target
    paint(painted)
    if (t < 1) frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
}

const applyStageScale = () => {
  const { zoom: grow, scale } = stageScale(zoom)
  stage.style.zoom = String(grow)
  stage.style.transform = scale === 1 ? "" : `scale(${scale})`
  stage.style.setProperty("--far", String(farScale(zoom)))
  stage.classList.toggle("far", zoom < 0.65)
}

let movingTimer = 0
const moving = () => {
  if (!movingTimer) viewport.classList.add("moving")
  window.clearTimeout(movingTimer)
  movingTimer = window.setTimeout(() => {
    movingTimer = 0
    viewport.classList.remove("moving")
  }, 220)
}

const applyCamera = () => {
  scaler.style.transform = `translate(${camera.x}px, ${camera.y}px)`
  const grid = 24 * zoom * 2 ** Math.max(0, Math.ceil(Math.log2(16 / (24 * zoom))))
  viewport.style.backgroundSize = `${grid}px ${grid}px`
  viewport.style.backgroundPosition = `${camera.x}px ${camera.y}px`
}

const reveal = (box: Box) => {
  stopGlide()
  const margin = 60
  const w = viewport.clientWidth
  const h = viewport.clientHeight
  const left = camera.x + box.x * zoom
  const right = camera.x + (box.x + box.w) * zoom
  const top = camera.y + box.y * zoom
  const bottom = camera.y + (box.y + box.h) * zoom
  if (left < margin) camera = { ...camera, x: camera.x + margin - left }
  else if (right > w - margin) camera = { ...camera, x: camera.x - Math.min(right - (w - margin), left - margin) }
  if (top < margin) camera = { ...camera, y: camera.y + margin - top }
  else if (bottom > h - margin) camera = { ...camera, y: camera.y - Math.min(bottom - (h - margin), top - margin) }
  if (camera.x !== left - box.x * zoom || camera.y !== top - box.y * zoom) framed = false
  applyCamera()
}

let glideFrame = 0
let glideTo: (() => Camera) | null = null
let panelNow = 0
let insetOn = false
let insetPending = false
let enteredFrom: Camera | null = null
const coverMap = (on: boolean) => {
  viewport.inert = on
  for (const id of ["top", "hint"]) {
    const part = document.getElementById(id)
    if (part) part.inert = on
  }
}
const cancelGlide = () => {
  if (glideFrame) cancelAnimationFrame(glideFrame)
  glideFrame = 0
  glideTo = null
}
const stopGlide = () => {
  cancelGlide()
  if (!insetPending) return
  insetPending = false
  insetOn = true
  applyInset()
}
const glide = (to: () => Camera) => {
  cancelGlide()
  framed = false
  if (still.matches) {
    camera = to()
    applyCamera()
    return
  }
  glideTo = to
  const from = camera
  const start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / glideMs)
    const k = easeInOut(t)
    const target = glideTo ? glideTo() : camera
    camera = { x: lerp(from.x, target.x, k), y: lerp(from.y, target.y, k) }
    applyCamera()
    moving()
    if (t < 1) glideFrame = requestAnimationFrame(step)
    else stopGlide()
  }
  glideFrame = requestAnimationFrame(step)
}
const applyInset = () => {
  const width = panelNow && !fullPanel(window.innerWidth) ? panelNow : 0
  document.documentElement.style.setProperty("--panel-open", `${width}px`)
  viewport.style.right = insetOn && width ? `${width}px` : ""
  viewportSize = { w: viewport.clientWidth, h: viewport.clientHeight }
}
viewport.addEventListener(
  "pointerdown",
  () => {
    stopGlide()
    if (modal.holds(document.activeElement)) (document.activeElement as HTMLElement).blur()
  },
  true,
)
viewport.addEventListener("wheel", () => stopGlide(), { capture: true, passive: true })

const subtreeSize = (id: string): number => 1 + childrenOf(map!, id).reduce((sum, child) => sum + subtreeSize(child.id), 0)

const render = (animate = true) => {
  if (!map) return
  filtered = filterMap(map)
  if (revealNew !== null && filtered.map.nodes[revealNew]) {
    openPath(revealNew)
    revealNew = null
  }
  if (quiet.size) {
    const stillQuiet = new Set(quietOf(filtered))
    for (const id of quiet) if (!stillQuiet.has(id)) quiet.delete(id)
  }
  const unshelved = withoutArchived(map)
  const real = resolveFocus(unshelved, focusPath)
  const freshPath = real ? pathTo(unshelved, real) : []
  if (freshPath.join("\n") !== focusPath.join("\n")) {
    if (!focusIntent && focusTitle && real !== focused) showToast(t("main.focusToast", { title: focusTitle, what: focusPath.some((id) => map?.nodes[id]?.archived) ? t("main.focusArchived") : t("main.focusLeft"), to: real ? map.nodes[real].title.trim() || t("main.untitled") : t("main.map") }))
    focusPath = freshPath
    saveFocus()
  }
  const resolved = resolveFocus(filtered.map, freshPath)
  if (resolved !== focused) {
    focusAnchor = resolved ?? focused
    shifting = true
    closedSides.clear()
    if (focusIntent) framing = true
  }
  focusIntent = false
  focused = resolved
  focusTitle = focused ? titleOf(focused) : ""
  const shown = focused ? focusMap(filtered.map, focused) : filtered.map
  sided = withSides(focusMap(map, shown.rootId === map.rootId ? null : shown.rootId))
  rootCount = belowBySide(shown, shown.rootId, rootSideOf, filtered.sections)
  const closedSections = Object.keys(filtered.sections).filter((id) => !openSections.has(id))
  const shut = new Set([...collapsed, ...quiet, ...closedSections])
  shut.delete(shown.rootId)
  const shelved = focused || !openGroups.has(shelfId) ? [] : archivedNodes(map).map((node) => ({ node, inside: subtreeSize(node.id) - 1, from: originOf(map!, node.id), what: whatOf(map!, node) }))
  view = buildView(shown, shut, openGroups, closedSides, rootSideOf, filtered.sections, shelved)
  renderViews()
  renderCrumbs()
  if (selected !== null) {
    const near = nearestVisible(view, map, selected, shownUp)
    selected = view.map.nodes[near] ? near : view.map.rootId
  }
  if (editing && !map.nodes[editing.id]) editing = null
  if (picker && !view.map.nodes[picker.id]) picker = null
  widthOf = Object.create(null)
  for (const id of Object.keys(view.map.nodes)) widthOf[id] = strokeOf(depthOf(view.map, id))
  dragIds = new Set(drag?.active ? subtreeIds(drag.id) : [])

  if (pickerEl && (pickerEl.dataset.kind !== picker?.kind || (picker !== null && picker.kind !== "icon" && pickerEl.dataset.for !== picker.id))) {
    pickerEl.remove()
    pickerEl = null
  }
  if (picker && !pickerEl) (picker.kind === "color" ? buildColors : picker.kind === "link" ? buildLink : buildPicker)()
  if (pickerEl) pickerSize = { w: pickerEl.offsetWidth, h: pickerEl.offsetHeight }

  const placed = layoutSides(view.map, sizeOf, rootSideOf)
  sides = placed.sides
  const previous = boxes
  boxes = {}
  for (const [id, box] of Object.entries(placed.boxes)) {
    boxes[id] = { ...box, x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }
  }
  const anchorId = focusAnchor ?? picker?.id ?? pickerAnchor
  const shift = anchorId && boxes[anchorId] && previous[anchorId] ? { x: boxes[anchorId].x - previous[anchorId].x, y: boxes[anchorId].y - previous[anchorId].y } : null
  if (shift) {
    camera = { x: camera.x - shift.x * zoom, y: camera.y - shift.y * zoom }
    if (focusAnchor) for (const id of Object.keys(painted)) painted[id] = { ...painted[id], x: painted[id].x + shift.x, y: painted[id].y + shift.y }
  }
  focusAnchor = null
  pickerAnchor = picker?.id ?? null
  applyStageScale()
  applyCamera()

  const fading = shifting && !still.matches
  for (const [id, rec] of recs) {
    if (!view.map.nodes[id]) {
      if (fading) {
        const was = painted[id]
        if (was && shift) rec.root.style.transform = `translate(${was.x}px, ${was.y}px)`
        if (shift) rec.path.setAttribute("transform", `translate(${shift.x} ${shift.y})`)
        rec.root.inert = true
        rec.root.classList.add("leaving")
        rec.path.classList.add("leaving")
        rec.path.style.opacity = "0"
        window.setTimeout(() => {
          rec.root.remove()
          rec.path.remove()
        }, 220)
      } else {
        rec.root.remove()
        rec.path.remove()
      }
      recs.delete(id)
      delete painted[id]
    }
  }
  for (const node of Object.values(view.map.nodes)) {
    let rec = recs.get(node.id)
    if (!rec) {
      rec = createRec(node.id)
      recs.set(node.id, rec)
      syncRec(rec, node)
      if (fading) {
        rec.root.classList.add("entering")
        rec.path.classList.add("entering")
        const made = rec
        window.setTimeout(() => {
          made.root.classList.remove("entering")
          made.path.classList.remove("entering")
        }, 240)
      }
      continue
    }
    syncRec(rec, node)
  }
  shifting = false
  if (framing) {
    framing = false
    frameView()
  }
  bendFor = bendsOf(boxes)
  syncFlows()
  run(boxes, animate)
  renderPicker()
  if (!drag?.active) setHint(editing ? hintEditing : hintText)

  const rec = editing ? recs.get(editing.id) : null
  if (editing && rec?.area && document.activeElement !== rec.area && !modal.holds(document.activeElement)) {
    rec.area.focus({ preventScroll: true })
    if (editFocus === "all") rec.area.select()
    else rec.area.setSelectionRange(rec.area.value.length, rec.area.value.length)
    editFocus = null
  }
  if (opening && boxes[view.map.rootId]) {
    const rootId = view.map.rootId
    const pick = (states: string[]) => Object.keys(boxes).filter((id) => id === rootId || (states.includes(view.map.nodes[id].agent?.state ?? "") && (view.map.nodes[id].agent?.state !== "failed" || failedAlone(view.map.nodes[id].agent))))
    const frameOf = (ids: string[]) => {
      const left = Math.min(...ids.map((id) => boxes[id].x))
      const right = Math.max(...ids.map((id) => boxes[id].x + boxes[id].w))
      const top = Math.min(...ids.map((id) => boxes[id].y))
      const bottom = Math.max(...ids.map((id) => boxes[id].y + boxes[id].h))
      const fit = Math.min(1, (viewport.clientHeight - 120) / (bottom - top), (viewport.clientWidth - 120) / (right - left))
      return { x: (left + right) / 2, y: (top + bottom) / 2, fit }
    }
    const all = frameOf(ligado ? pick(["working", "waiting_user", "failed"]) : Object.keys(boxes))
    const frame = !ligado || all.fit >= 0.6 ? all : frameOf(pick(["waiting_user", "failed"]))
    const fit = clampZoom(ligado ? Math.max(0.6, frame.fit) : frame.fit)
    if (fit !== zoom) {
      zoom = fit
      applyStageScale()
    }
    camera = keepRoot(
      { x: viewport.clientWidth / 2 - frame.x * zoom, y: viewport.clientHeight / 2 - frame.y * zoom },
      zoom,
      boxes[rootId],
      viewport.clientWidth,
      viewport.clientHeight,
    )
    applyCamera()
    renderPicker()
    opening = false
    framed = true
  }
  if (importedReveal && boxes[importedReveal]) {
    reveal(boxes[importedReveal])
    importedReveal = null
  }
  renderInvite()
  importer.refresh()
  if (needReveal && selected && boxes[selected]) {
    const box = boxes[selected]
    const w = box.below ? Math.max(box.w, box.below.w) : box.w
    const x = sides[selected] === "left" ? box.x + box.w - w : box.x
    reveal(box.below ? { ...box, x, w, h: box.h + box.below.h } : box)
    needReveal = false
  }
}

const subtreeIds = (id: string): string[] => [id, ...childrenOf(view.map, id).flatMap((child) => subtreeIds(child.id))]

const syncMap = () => {
  if (!coreMap) return
  const shown = overlayDraft(coreMap, draft)
  draft = shown.draft
  map = shown.map
}

const dropDraft = () => {
  if (!draft) return
  if (selected === draft.id) selected = draft.from
  draft = null
  syncMap()
}

const sendDraft = (title: string) => {
  if (!draft) return
  const sent = { ...draft, title }
  draft = sent
  selected = sent.id
  revealNew = sent.id
  needReveal = true
  syncMap()
  if (!core.dispatch(draftAction(sent, title)) && draft?.id === sent.id) {
    chain = null
    dropDraft()
  }
}

const commitEdit = () => {
  if (!editing) return
  const { id, draft: text, fresh } = editing
  editing = null
  const settle = settleEdit(fresh, text)
  if (settle.type === "create" && draft?.id === id) sendDraft(settle.title)
  else if (settle.type === "drop") dropDraft()
  else if (settle.type === "rename" && map?.nodes[id]) core.dispatch({ type: "editTitle", id, title: settle.title })
  render()
}

const cancelEdit = () => {
  if (!editing?.fresh) {
    commitEdit()
    return
  }
  editing = null
  dropDraft()
  render()
}

const select = (id: string | null, scroll = false) => {
  if (editing && editing.id !== id) commitEdit()
  closePicker()
  selected = id
  needReveal = scroll
  render()
}

const startEdit = (id: string, focus: "end" | "all", replace?: string) => {
  if (!isRealId(id)) return
  const agent = map?.nodes[id]?.agent
  if (agent && id === agentNodeId(agent.ref) && core.live && !offers(core.capabilities(), agent.provider, "rename")) {
    showToast(t("main.renameUnsupported", { harness: harnessLabel(agent.provider) }))
    return
  }
  commitEdit()
  closePicker()
  selected = id
  editing = { id, draft: replace ?? map!.nodes[id].title, fresh: false }
  editFocus = replace !== undefined ? "end" : focus
  needReveal = true
  render(false)
}

const create = (parent: string, from: string, after?: string) => {
  if (!coreMap || draft) return
  const next = draftOf(newId(), parent, from, after)
  const shown = overlayDraft(coreMap, next)
  if (!shown.draft) return
  draft = next
  map = shown.map
  selected = next.id
  editing = { id: next.id, draft: "", fresh: true }
  editFocus = "end"
  needReveal = true
  revealNew = next.id
  render()
}

const createChild = (id: string) => {
  commitEdit()
  if (!isRealId(id)) return
  collapsed.delete(id)
  quiet.delete(id)
  if (id === view.map.rootId) closedSides.clear()
  create(id, id, undefined)
}

const createSibling = (id: string) => {
  commitEdit()
  if (!isRealId(id)) return
  const parent = map!.nodes[id].parent
  const shown = filtered.moved.has(id) ? filtered.map.nodes[id]?.parent : undefined
  if (parent === null || id === view.map.rootId) createChild(id)
  else if (shown && !Object.hasOwn(filtered.sections, shown)) create(shown, id, undefined)
  else if (shown) create(filtered.map.nodes[shown]?.parent ?? parent, id, undefined)
  else create(parent, id, id)
}

let warnedDelete: string | null = null

const openPath = (id: string) => {
  if (!map) return
  const shownPath: string[] = []
  for (let at: string | null = id; at !== null && !shownPath.includes(at); at = (filtered.map.nodes[at] ?? map.nodes[at])?.parent ?? null) shownPath.push(at)
  if (focused && !pathTo(map, id).includes(focused) && !shownPath.includes(focused)) setFocus(null)
  const top = focused ?? map.rootId
  let from: string | null = null
  for (let each: string | null = id; each !== null && (map.nodes[each] || Object.hasOwn(filtered.sections, each)); each = (filtered.map.nodes[each] ?? map.nodes[each])?.parent ?? null) {
    collapsed.delete(each)
    quiet.delete(each)
    if (Object.hasOwn(filtered.sections, each)) openSections.add(each)
    if (each === top) {
      if (from === null) closedSides.clear()
      else closedSides.delete(withSides(focusMap(map, focused)).nodes[from]?.side ?? "right")
      break
    }
    from = each
  }
}

const frameView = () => {
  const all = Object.values(boxes)
  if (!all.length || !focused) return
  const left = Math.min(...all.map((box) => box.x))
  const right = Math.max(...all.map((box) => box.x + box.w))
  const top = Math.min(...all.map((box) => box.y))
  const bottom = Math.max(...all.map((box) => box.y + box.h))
  const fit = clampZoom(Math.min(1, (viewport.clientWidth - 64) / (right - left), (viewport.clientHeight - 120) / (bottom - top)))
  const onScreen = (box: Box) => camera.x + box.x * zoom >= 0 && camera.x + (box.x + box.w) * zoom <= viewport.clientWidth && camera.y + box.y * zoom >= 0 && camera.y + (box.y + box.h) * zoom <= viewport.clientHeight
  if (zoom >= fit * 0.8 && all.every(onScreen)) return
  zoom = fit
  framed = false
  stopGlide()
  camera = { x: viewport.clientWidth / 2 - ((left + right) / 2) * zoom, y: viewport.clientHeight / 2 - ((top + bottom) / 2) * zoom }
  render(false)
}

const setFocus = (id: string | null) => {
  if (!map) return
  const next = id === null || id === map.rootId || !map.nodes[id] ? null : id
  if (next === focused) return
  commitEdit()
  closeMenu()
  closePicker()
  focusPath = next ? pathTo(map, next) : []
  focusIntent = true
  saveFocus()
  if (next) {
    collapsed.delete(next)
    quiet.delete(next)
  }
  selected = next ?? focused
  render()
}

const focusUp = () => {
  if (!focused || !map) return
  const path = pathTo(map, focused)
  setFocus(path.length > 2 ? path[path.length - 2] : null)
}

const revealUnder = (id: string) => {
  if (!map) return
  const walk = (from: string) => {
    oldToggles.set(from, true)
    if (!filtered.map.nodes[from]) openPath(from)
    childrenOf(map!, from).forEach((child) => walk(child.id))
  }
  openPath(id)
  walk(id)
}

const deleteNode = (id: string) => {
  if (!isRealId(id) || map!.nodes[id].parent === null) return
  if (id === focused) {
    showToast(t("main.deleteFocused", { title: titleOf(id) }))
    return
  }
  const node = map!.nodes[id]
  const sessions = trackedUnder(map!, id)
  if (sessions > 0) {
    const name = node.title.trim() || t("main.untitled")
    showToast(
      node.agent
        ? t("main.deleteHasSession", { name })
        : t(sessions === 1 ? "main.deleteBelowOne" : "main.deleteBelowMany", { name, n: sessions }),
    )
    return
  }
  const below = (real: MindMap, from: string): string[] => [from, ...childrenOf(real, from).flatMap((child) => below(real, child.id))]
  const all = below(map!, id)
  const unseen = all.filter((each) => !filtered.map.nodes[each])
  if (unseen.length > 0 && warnedDelete !== id) {
    warnedDelete = id
    revealUnder(id)
    showToast(t(unseen.length === 1 ? "main.deleteHiddenOne" : "main.deleteHiddenMany", { name: node.title || t("main.untitled"), n: unseen.length }))
    render()
    return
  }
  warnedDelete = null
  const siblings = childrenOf(view.map, node.parent!)
  const at = siblings.findIndex((sibling) => sibling.id === id)
  const next = siblings[at + 1] ?? siblings[at - 1]
  selected = next ? next.id : node.parent
  needReveal = true
  core.dispatch({ type: "removeNode", id })
}

const toggleRoot = (side?: Side) => {
  const present = (["left", "right"] as const).filter((each) => rootCount[each] > 0)
  if (side) {
    if (closedSides.has(side)) closedSides.delete(side)
    else closedSides.add(side)
  } else if (present.every((each) => closedSides.has(each))) closedSides.clear()
  else present.forEach((each) => closedSides.add(each))
  render()
}

const toggle = (id: string, side?: Side) => {
  if (id === view.map.rootId) {
    toggleRoot(side)
    return
  }
  const virtual = view.virtual[id]
  if (virtual?.type === "section") {
    if (openSections.has(id) && !quiet.has(id)) openSections.delete(id)
    else openSections.add(id)
    quiet.delete(id)
    render()
    return
  }
  const set = virtual?.type === "shelf" ? openGroups : collapsed
  if (quiet.has(id)) quiet.delete(id)
  else if (set.has(id)) set.delete(id)
  else set.add(id)
  render()
}

const expand = (id: string, side: Side): boolean => {
  if (!view.hidden[id]) return false
  if (id === view.map.rootId) {
    if (!closedSides.delete(side)) return false
    render()
    return true
  }
  const virtual = view.virtual[id]
  if (virtual?.type === "shelf") openGroups.add(shelfId)
  else if (virtual?.type === "section") {
    openSections.add(id)
    quiet.delete(id)
  } else {
    collapsed.delete(id)
    quiet.delete(id)
  }
  render()
  return true
}

const move = (direction: Direction) => {
  if (!selected) return
  const outward = selected === view.map.rootId ? direction === "left" || direction === "right" : direction === (sides[selected] ?? "right")
  if (outward && expand(selected, direction === "left" ? "left" : "right")) return
  const next = navigate(view.map, boxes, selected, direction)
  if (next) select(next, true)
}

const doUndo = (redo: boolean) => {
  commitEdit()
  closePicker()
  needReveal = true
  if (redo) core.redo()
  else core.undo()
}

const followIcon =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/><path d="M5.5 5.5a3.5 3.5 0 0 0 0 5M10.5 5.5a3.5 3.5 0 0 1 0 5M3.4 3.4a6.5 6.5 0 0 0 0 9.2M12.6 3.4a6.5 6.5 0 0 1 0 9.2"/></svg>'
const linkIcon =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H4a1 1 0 0 0-1 1V12a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V9.5"/><path d="M9 3h4v4M13 3 7.5 8.5"/></svg>'
const followNotes = new Map<string, string>()

const toggleFollow = (id: string) => {
  const node = map?.nodes[id]
  if (!node || !followable(id)) return
  const followed = node.followed === true
  const name = node.title.trim() || t("main.theNode")
  const note = t(followed ? "main.followStopped" : "main.followStarted", { name, folder: folderOf(node) ?? "" })
  if (core.live) followNotes.set(id, note)
  if (!core.dispatch({ type: followed ? "unfollowFolder" : "followFolder", id })) {
    followNotes.delete(id)
    return
  }
  if (!core.live) showUndoToast(note)
}

const showUndoToast = (text: string) => {
  const undo = el("button", "toast-undo", t("main.undo")) as HTMLButtonElement
  undo.type = "button"
  undo.addEventListener("click", () => {
    toast.textContent = ""
    doUndo(false)
  })
  toast.replaceChildren(document.createTextNode(`${text} · `), undo)
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.textContent = ""
  }, 7000)
}

const openLabel = (id: string): string => {
  const node = map?.nodes[id]
  if (!node || !map || view.virtual[id] || !canOpen(map, id)) return ""
  return node.agent ? t("main.openSession") : t("main.startSession")
}

const archivable = (real: MindMap, id: string): boolean => real.nodes[id]?.parent != null && !view.virtual[id]

const archiveKey = (id: string): string => `archive:${id}`

const archive = (id: string) => {
  const node = map?.nodes[id]
  if (!node || !archivable(map!, id)) return
  const note = t("main.archiveNote", { name: node.title.trim() || t("main.untitled") })
  if (core.live) followNotes.set(archiveKey(id), note)
  if (!core.dispatch({ type: "archiveNode", id })) {
    followNotes.delete(archiveKey(id))
    return
  }
  if (!core.live) showUndoToast(note)
}

type MenuItem = { label: string; hint: string; run: () => void }

let menuEl: HTMLElement | null = null
let menuIndex = 0

const menuItems = (id: string): MenuItem[] => {
  const node = map?.nodes[id]
  if (!node || !map) return []
  const items: MenuItem[] = []
  const deeper = childrenOf(filtered.map.nodes[id] ? filtered.map : map, id).length > 0
  if (id === view.map.rootId && focused) items.push({ label: t("main.menuBack"), hint: "Esc", run: focusUp })
  else if (id !== map.rootId && deeper) items.push({ label: t("main.menuFocus"), hint: "", run: () => setFocus(id) })
  const open = openLabel(id)
  if (open) items.push({ label: open, hint: "⌘↩", run: () => openSession(id) })
  if (node.agent && core.live) items.push({ label: node.schedule ? t("main.menuSchedule") : t("main.menuScheduleNew"), hint: "", run: () => openSchedule(id) })
  if (archivable(map, id)) items.push({ label: t("main.menuArchive"), hint: "", run: () => archive(id) })
  if (colorable(map, id)) items.push({ label: t("main.menuColor"), hint: "⇧⌘E", run: () => openColors(id) })
  items.push({ label: t("main.menuIcon"), hint: "⌘E", run: () => openPicker(id) })
  const url = linkOf(node)
  if (url) items.push({ label: t("main.menuOpenLink"), hint: "", run: () => openLink(id) })
  if (isRealId(id)) items.push({ label: node.link ? t("main.menuEditLink") : t("main.menuLink"), hint: "⌘K", run: () => openLinkField(id) })
  if (!node.agent && !view.virtual[id] && (node.references?.length ?? 0) > 0) items.push({ label: t("main.menuReferences", { n: node.references!.length }), hint: "", run: () => modal.openReferences(id) })
  if (node.link !== undefined) items.push({ label: t("main.menuRemoveLink"), hint: "", run: () => core.dispatch({ type: "removeLink", id }) })
  items.push({ label: t("main.menuEditTitle"), hint: "F2", run: () => startEdit(id, "all") })
  if (view.expandable.has(id)) items.push({ label: view.hidden[id] ? t("main.menuExpand") : t("main.menuCollapse"), hint: t("main.keySpace"), run: () => toggle(id) })
  return items
}

const closeMenu = () => {
  if (!menuEl) return
  menuEl.remove()
  menuEl = null
}

const markMenu = () => {
  menuEl?.querySelectorAll<HTMLElement>(".ctx-item").forEach((item, index) => {
    item.classList.toggle("active", index === menuIndex)
    if (index === menuIndex) item.focus({ preventScroll: true })
  })
}

const openMenu = (id: string, touched = false) => {
  const items = menuItems(id)
  if (!items.length) return
  closeMenu()
  closePicker()
  commitEdit()
  if (selected !== id) select(id)
  const root = el("div", `ctxmenu${touched ? " touched" : ""}`)
  root.setAttribute("role", "menu")
  root.setAttribute("aria-label", t("main.menuLabel", { title: titleOf(id) }))
  items.forEach((item, index) => {
    const button = el("button", "ctx-item") as HTMLButtonElement
    button.type = "button"
    button.tabIndex = -1
    button.setAttribute("role", "menuitem")
    button.append(el("span", "ctx-label", item.label), el("span", "ctx-hint", item.hint))
    button.addEventListener("click", () => {
      closeMenu()
      item.run()
    })
    button.addEventListener("mouseenter", () => {
      menuIndex = index
      markMenu()
    })
    root.append(button)
  })
  root.addEventListener("keydown", (event) => {
    event.stopPropagation()
    const count = items.length
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      menuIndex = (menuIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count
      markMenu()
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault()
      menuIndex = event.key === "Home" ? 0 : count - 1
      markMenu()
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      if (event.repeat) return
      const item = items[menuIndex]
      closeMenu()
      item.run()
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault()
      closeMenu()
    }
  })
  root.addEventListener("mousedown", (event) => event.preventDefault())
  document.body.append(root)
  menuEl = root
  const box = recs.get(id)?.row.getBoundingClientRect() ?? recs.get(id)?.root.getBoundingClientRect()
  const x = box ? (sides[id] === "left" ? box.right - root.offsetWidth : box.left) : 16
  const below = box ? box.bottom + 8 : 16
  const y = box && below + root.offsetHeight > window.innerHeight - 8 && box.top - 8 - root.offsetHeight >= 8 ? box.top - 8 - root.offsetHeight : below
  root.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - root.offsetWidth - 8, x)))}px`
  root.style.top = `${Math.round(Math.max(8, Math.min(window.innerHeight - root.offsetHeight - 8, y)))}px`
  menuIndex = 0
  markMenu()
}

document.addEventListener(
  "pointerdown",
  (event) => {
    if (menuEl && !menuEl.contains(event.target as Node)) closeMenu()
  },
  true,
)

const crumbsEl = el("nav", "crumbs")
crumbsEl.setAttribute("aria-label", t("main.focusLabel"))

let crumbsSig = ""

const renderCrumbs = () => {
  if (!map || !focused || view.map.rootId !== focused) {
    crumbsEl.hidden = true
    crumbsEl.replaceChildren()
    crumbsSig = ""
    return
  }
  const path = pathTo(map, focused)
  const calls = callsOutside(filtered.map, focused)
  const sig = JSON.stringify([path.map((id) => [id, map!.nodes[id].title]), calls])
  if (sig === crumbsSig) return
  crumbsSig = sig
  crumbsEl.hidden = false
  const up = path.length > 2 ? path[path.length - 2] : map.rootId
  const upName = up === map.rootId ? t("main.map") : titleOf(up)
  const back = el("button", "crumb-back") as HTMLButtonElement
  back.type = "button"
  back.append(el("span", "crumb-arrow", "‹"), el("span", "crumb-up", upName))
  const outside = [calls.waiting ? t(calls.waiting === 1 ? "main.callWaitingOne" : "main.callWaitingMany", { n: calls.waiting }) : "", calls.failed ? t(calls.failed === 1 ? "main.callFailedOne" : "main.callFailedMany", { n: calls.failed }) : ""].filter(Boolean).join(", ")
  if (outside) back.append(el("span", `crumb-call ${calls.failed ? "failed" : "waiting"}`))
  back.title = t("main.crumbBack", { name: upName, outside: outside ? t("main.crumbOutside", { text: outside }) : "" })
  back.setAttribute("aria-label", back.title)
  back.addEventListener("click", focusUp)
  const trail = el("span", "crumb-trail")
  crumbs(path, 4).forEach((id, index, list) => {
    if (index > 0) trail.append(el("span", "crumb-sep", "›"))
    const last = index === list.length - 1
    if (id === null) {
      trail.append(el("span", "crumb-gap", "…"))
      return
    }
    const name = map!.nodes[id].title.trim() || (id === map!.rootId ? t("main.map") : t("main.untitled"))
    if (last) {
      const here = el("span", "crumb here", name)
      here.setAttribute("aria-current", "location")
      trail.append(here)
      return
    }
    const step = el("button", "crumb", name) as HTMLButtonElement
    step.type = "button"
    step.title = id === map!.rootId ? t("main.crumbWhole") : t("main.crumbFocus", { name })
    step.addEventListener("click", () => setFocus(id))
    trail.append(step)
  })
  crumbsEl.replaceChildren(back, trail)
}

const followable = (id: string): boolean => map?.nodes[id] !== undefined && !view.virtual[id] && folderOf(map.nodes[id]) !== undefined

const openLook = (id: string, color: boolean) => (color && map && colorable(map, id) ? openColors(id) : openPicker(id))

const colorChoices = [...GROUP_COLORS, null] as const

const openColors = (id: string) => {
  if (!isRealId(id) || !colorable(map!, id)) return
  commitEdit()
  selected = id
  const current = map!.nodes[id].color ?? null
  picker = { id, index: colorChoices.indexOf(current), kind: "color" }
  needReveal = true
  render()
  pickerEl?.focus({ preventScroll: true })
}

const applyColor = (color: GroupColor | null) => {
  if (!picker) return
  const id = picker.id
  picker = null
  const action: Action = color === null ? { type: "removeGroupColor", id } : { type: "setGroupColor", id, color }
  if (!core.dispatch(action) && map && !core.live) {
    const result = applyAction(map, action)
    if (!result.ok) showToast(colorRefused(result.error))
  }
  render()
}

const colorRefused = (error: string): string => t("main.colorRefused", { error })

const applyFollow = () => {
  if (!picker) return
  const id = picker.id
  picker = null
  toggleFollow(id)
  render()
}

const buildColors = () => {
  const root = el("div", "picker colors")
  root.tabIndex = -1
  root.setAttribute("role", "listbox")
  root.setAttribute("aria-label", t("main.colorsLabel"))
  root.title = t("main.colorsHelp")
  const grid = el("div", "grid")
  colorChoices.forEach((color, index) => {
    const name = color ? groupColorNames[color] : t("main.colorAuto")
    const cell = el("button", color ? "swatch" : "swatch auto", color ? "" : t("main.colorAuto"))
    cell.tabIndex = -1
    cell.id = `cor-${color ?? "auto"}`
    cell.setAttribute("role", "option")
    cell.setAttribute("aria-label", name)
    cell.title = color ? name : t("main.colorAutoTitle")
    cell.addEventListener("click", () => applyColor(color))
    cell.addEventListener("mouseenter", () => {
      if (picker) picker.index = index
      markActive()
    })
    grid.append(cell)
  })
  const followRow = el("button", "followrow")
  followRow.tabIndex = -1
  followRow.id = "cor-acompanhar"
  followRow.setAttribute("role", "option")
  followRow.addEventListener("click", () => applyFollow())
  followRow.addEventListener("mouseenter", () => {
    if (picker) picker.index = colorChoices.length
    markActive()
  })
  if (picker && followable(picker.id)) grid.append(followRow)
  root.append(grid)
  root.addEventListener("mousedown", (event) => event.preventDefault())
  root.addEventListener("keydown", (event) => {
    if (!picker) return
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }
    if (event.key in step) {
      event.preventDefault()
      const size = colorChoices.length + (followable(picker.id) ? 1 : 0)
      picker.index = (picker.index + step[event.key] + size) % size
      markActive()
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault()
      picker.index = event.key === "Home" ? 0 : colorChoices.length - (followable(picker.id) ? 0 : 1)
      markActive()
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      if (event.repeat) return
      if (picker.index === colorChoices.length) applyFollow()
      else applyColor(colorChoices[picker.index])
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault()
      applyColor(null)
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault()
      closePicker()
    }
  })
  root.dataset.kind = "color"
  root.dataset.for = picker?.id ?? ""
  scaler.append(root)
  pickerEl = root
}

let pasted: string | null = null

const pasteNodes = (id: string, titles: string[]) => {
  commitEdit()
  closePicker()
  collapsed.delete(id)
  quiet.delete(id)
  if (id === view.map.rootId) closedSides.clear()
  const ids: string[] = []
  while (ids.length < titles.length) {
    const next = newId()
    if (!ids.includes(next)) ids.push(next)
  }
  pasted = ids[ids.length - 1]
  if (!core.dispatch(titles.map((title, index): Action => ({ type: "createNode", id: ids[index], parent: id, title })))) pasted = null
}

document.addEventListener("paste", (event) => {
  const target = event.target as HTMLElement
  if (modal.holds(target) || importer.isOpen() || editing || picker || !isRealId(selected) || target.closest?.("input, textarea, [contenteditable], .picker, #top")) return
  const titles = pastedTargets(event.clipboardData?.getData("text/plain") ?? "")
  if (titles.length === 0) return
  event.preventDefault()
  pasteNodes(selected, titles)
})

const hasFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes("Files") === true

viewport.addEventListener("dragover", (event) => {
  if (hasFiles(event)) event.preventDefault()
})

viewport.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return
  event.preventDefault()
  showToast(t("main.dropFile"))
})

const closePicker = () => {
  if (!picker) return
  picker = null
  render()
}

const openPicker = (id: string) => {
  if (!isRealId(id)) return
  commitEdit()
  selected = id
  const current = map!.nodes[id].icon
  picker = { id, index: Math.max(0, current ? emojis.indexOf(current) : 0), kind: "icon" }
  needReveal = true
  render()
  pickerEl?.querySelector("input")?.focus({ preventScroll: true })
}

const openLinkField = (id: string) => {
  if (!isRealId(id) || !map?.nodes[id]) return
  commitEdit()
  selected = id
  picker = { id, index: 0, kind: "link" }
  needReveal = true
  render()
  const input = pickerEl?.querySelector("input")
  input?.focus({ preventScroll: true })
  input?.select()
}

const applyLink = (value: string) => {
  if (!picker) return
  const id = picker.id
  const link = value.trim()
  if (link !== "" && !isLink(link)) {
    showToast(t("main.linkInvalid"))
    return
  }
  picker = null
  const node = map?.nodes[id]
  if (link === "") {
    if (node?.link !== undefined) core.dispatch({ type: "removeLink", id })
  } else core.dispatch({ type: "setLink", id, link })
  render()
}

const buildLink = () => {
  const root = el("div", "picker linkfield")
  const input = document.createElement("input")
  input.placeholder = t("main.linkPlaceholder")
  input.spellcheck = false
  input.autocapitalize = "off"
  input.setAttribute("aria-label", t("main.linkPlaceholder"))
  input.value = picker ? (map?.nodes[picker.id]?.link ?? "") : ""
  const foot = el("div", "foot")
  const remove = el("button", "remove", t("main.menuRemoveLink"))
  remove.hidden = input.value === ""
  remove.addEventListener("click", () => applyLink(""))
  foot.append(el("span", "", t("main.linkFoot")), remove)
  root.append(input, foot)
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      applyLink(input.value)
    } else if (event.key === "Escape") {
      event.preventDefault()
      closePicker()
    }
  })
  root.dataset.kind = "link"
  root.dataset.for = picker?.id ?? ""
  scaler.append(root)
  pickerEl = root
}

const applyIcon = (icon: string | null) => {
  if (!picker) return
  const id = picker.id
  picker = null
  if (icon === null) core.dispatch({ type: "removeIcon", id })
  else core.dispatch({ type: "setIcon", id, icon })
  render()
}

const firstGrapheme = (text: string): string => {
  const first = [...new Intl.Segmenter().segment(text.trim())][0]
  return first ? first.segment : ""
}

const buildPicker = () => {
  const root = el("div", "picker")
  const input = document.createElement("input")
  input.placeholder = t("main.emojiPlaceholder")
  input.spellcheck = false
  const grid = el("div", "grid")
  emojis.forEach((emoji, index) => {
    const cell = el("button", "", emoji)
    cell.tabIndex = -1
    cell.addEventListener("click", () => applyIcon(emoji))
    cell.addEventListener("mouseenter", () => {
      if (picker) picker.index = index
      markActive()
    })
    grid.append(cell)
  })
  const foot = el("div", "foot")
  const remove = el("button", "remove", t("main.noIcon"))
  remove.tabIndex = -1
  remove.addEventListener("click", () => applyIcon(null))
  foot.append(el("span", "", t("main.pickerFoot")), remove)
  root.append(input, grid, foot)
  root.addEventListener("mousedown", (event) => {
    if ((event.target as HTMLElement).tagName !== "INPUT") event.preventDefault()
  })
  input.addEventListener("keydown", (event) => {
    if (!picker || event.isComposing) return
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -picks, ArrowDown: picks }
    if (event.key in step) {
      event.preventDefault()
      picker.index = (picker.index + step[event.key] + emojis.length) % emojis.length
      markActive()
    } else if (event.key === "Enter") {
      event.preventDefault()
      const typed = firstGrapheme(input.value)
      applyIcon(typed && isEmoji(typed) ? typed : emojis[picker.index])
    } else if (event.key === "Tab") {
      event.preventDefault()
    } else if (event.key === "Escape") {
      event.preventDefault()
      closePicker()
    } else if ((event.key === "Delete" || event.key === "Backspace") && input.value === "") {
      event.preventDefault()
      applyIcon(null)
    }
  })
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      closePicker()
    }
  })
  root.dataset.kind = "icon"
  scaler.append(root)
  pickerEl = root
}

const renderPicker = () => {
  if (!picker) {
    pickerEl?.remove()
    pickerEl = null
    return
  }
  const box = boxes[picker.id]
  if (!box || !pickerEl) return
  pickerEl.style.setProperty("--c", colorOf(picker.id))
  pickerEl.style.left = `${Math.round(sides[picker.id] === "left" ? (box.x + box.w) * zoom - pickerEl.offsetWidth : box.x * zoom)}px`
  pickerEl.style.top = `${Math.round((box.y + box.h) * zoom + 8)}px`
  markActive()
}

const markActive = () => {
  if (!pickerEl || !picker) return
  pickerEl.querySelectorAll(".grid button").forEach((cell, index) => cell.classList.toggle("active", index === picker!.index))
  if (picker.kind !== "color") return
  const current = map?.nodes[picker.id]?.color ?? null
  const auto = projects[picker.id]
  pickerEl.querySelectorAll<HTMLElement>(".swatch").forEach((cell, index) => {
    const color = colorChoices[index]
    cell.setAttribute("aria-selected", String(color === current))
    cell.style.setProperty("--k", color ? ink.groups[color] : auto !== undefined ? ink.palette[auto] : ink.outside)
  })
  const followed = map?.nodes[picker.id]?.followed === true
  const row = pickerEl.querySelector<HTMLElement>(".followrow")
  if (row) {
    const folder = folderOf(map?.nodes[picker.id]) ?? ""
    row.classList.toggle("on", followed)
    row.setAttribute("aria-label", t("main.followRowLabel", { folder, state: followed ? t("main.on") : t("main.off") }))
    if (row.dataset.on !== String(followed)) {
      row.dataset.on = String(followed)
      row.innerHTML = `${followIcon}<span></span><span class="act"></span>`
      row.querySelector("span")!.textContent = followed ? t("main.followRowOn") : t("main.followRowOff")
      row.querySelector(".act")!.textContent = followed ? t("main.actStop") : t("main.actFollow")
    }
    row.title = t(followed ? "main.followRowTitleOn" : "main.followRowTitleOff", { folder })
  }
  pickerEl.setAttribute("aria-activedescendant", picker.index === colorChoices.length ? "cor-acompanhar" : `cor-${colorChoices[picker.index] ?? "auto"}`)
}

type Pointer = { clientX: number; clientY: number }
let lastPointer: Pointer = { clientX: 0, clientY: 0 }

const stagePoint = (event: Pointer): { x: number; y: number } => {
  const rect = stage.getBoundingClientRect()
  return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom }
}

const titleOf = (id: string): string => {
  const node = view.map.nodes[id]
  return node ? node.title || placeholder : ""
}

const updateDrop = (event: Pointer) => {
  if (!drag || !drag.active) return
  const point = stagePoint(event)
  const frame = viewport.getBoundingClientRect()
  const inside = event.clientX >= frame.left && event.clientX < frame.right && event.clientY >= frame.top && event.clientY < frame.bottom
  const over = document.elementFromPoint(event.clientX, event.clientY)
  const onMap = inside && over !== null && viewport.contains(over)
  drag.drop = onMap ? findDrop(view, painted, drag.id, point.x, point.y, filtered.moved) : null
  if (drag.ghost) {
    drag.ghost.style.left = `${event.clientX + 26}px`
    drag.ghost.style.top = `${event.clientY + 34}px`
  }
  hintEl.className = "dragging"
  const current = drag.drop
  setHint(!current
    ? t("main.dragHint")
    : current.kind === "into"
      ? t("main.dropInto", { title: titleOf(current.id) })
      : current.kind === "before"
        ? t("main.dropBefore", { title: titleOf(current.id) })
        : t("main.dropAfter", { title: titleOf(current.id) }))
  recs.forEach((rec, id) => rec.root.classList.toggle("drop-into", drag!.drop?.kind === "into" && drag!.drop.id === id))
  const slot = drag.drop ? slotOf(drag.drop) : null
  preview.style.display = slot ? "" : "none"
  if (slot) {
    if (svg.lastChild !== preview) svg.append(preview)
    preview.setAttribute("d", branchPath(slot.parent, slot.box, 0.5, slot.left))
    preview.setAttribute("stroke", slot.color)
    preview.setAttribute("stroke-width", String(Math.max(2, strokeOf(slot.depth) - 0.5)))
    preview.style.strokeDashoffset = String((((5 - preview.getTotalLength()) % 11) + 11) % 11)
  }
}

const slotOf = (drop: Drop): { parent: Box; box: Box; color: string; depth: number; left: boolean } | null => {
  const target = painted[drop.id]
  const parentId = drop.kind === "into" ? drop.id : view.map.nodes[drop.id].parent
  if (!target || parentId === null || !painted[parentId]) return null
  const parent = painted[parentId]
  const color = colorOf(parentId) === ink.outside ? ink.outsideLine : colorOf(parentId)
  const depth = depthOf(view.map, parentId) + 1
  const left = drop.kind === "into" && drop.id === view.map.rootId ? drop.side === "left" : sides[drop.id] === "left"
  const stub = (x: number, y: number): Box => ({ x: left ? x - 72 : x, y, w: 72, h: 0, line: 0, filled: false })
  const near = (box: Box): number => (left ? box.x + box.w : box.x)
  const half = parentId === view.map.rootId ? 16 : 7
  if (drop.kind === "before") return { parent, box: stub(near(target), target.y - half), color, depth, left }
  if (drop.kind === "after") return { parent, box: stub(near(target), target.y + target.h + half), color, depth, left }
  const visible = childrenOf(view.map, drop.id).filter(
    (kid) => kid.id !== drag?.id && painted[kid.id] && (drop.id !== view.map.rootId || (sides[kid.id] === "left") === left),
  )
  const kids = visible.filter((kid) => !view.virtual[kid.id])
  const group = visible.find((kid) => view.virtual[kid.id])
  const last = kids.length ? painted[kids[kids.length - 1].id] : null
  const box = last
    ? stub(near(last), last.y + last.h + (drop.id === view.map.rootId ? 16 : 7))
    : group
      ? stub(near(painted[group.id]), painted[group.id].y - (drop.id === view.map.rootId ? 16 : 7))
      : stub(left ? target.x - 40 : target.x + target.w + 40, target.y + target.line)
  return { parent, box, color, depth, left }
}

const changesView = (real: MindMap, actions: Action[], id: string): boolean => {
  const after = actions.reduce((current, action) => {
    const result = applyAction(current, action)
    return result.ok ? result.map : current
  }, real)
  const before = real.nodes[id]
  const moved = after.nodes[id]
  const visible = (state: MindMap, parent: string | null, side: string | undefined) =>
    parent === null
      ? ""
      : childrenOf(state, parent)
          .filter((node) => (filtered.map.nodes[node.id] || node.id === id) && (parent !== state.rootId || node.side === side))
          .map((node) => node.id)
          .join()
  return before.parent !== moved.parent || before.side !== moved.side || visible(real, before.parent, before.side) !== visible(after, moved.parent, moved.side)
}

const finishDrag = (perform: boolean) => {
  const current = drag
  drag = null
  dragEnded = current?.active === true
  window.setTimeout(() => (dragEnded = false), 0)
  current?.ghost?.remove()
  hintEl.className = ""
  setHint(hintText)
  preview.style.display = "none"
  if (current?.active && perform && current.drop && map && map.nodes[current.id] && map.nodes[current.drop.id]) {
    const actions = dropActions(map, current.id, current.drop)
    if (actions.length > 0 && changesView(map, actions, current.id)) {
      if (current.drop.kind === "into") {
        collapsed.delete(current.drop.id)
        if (current.drop.id === view.map.rootId) closedSides.clear()
        quiet.delete(current.drop.id)
      }
      selected = current.id
      needReveal = true
      core.dispatch(actions)
    }
  }
  render()
}

document.addEventListener("mousemove", (event) => {
  if (pan) {
    if ((event.buttons & pan.bit) === 0) {
      endPan()
      return
    }
    const dx = event.clientX - pan.sx
    const dy = event.clientY - pan.sy
    if (!pan.moved && Math.hypot(dx, dy) < 3) return
    pan.moved = true
    framed = false
    viewport.classList.add("panning")
    camera = { x: camera.x + event.clientX - pan.lx, y: camera.y + event.clientY - pan.ly }
    pan.lx = event.clientX
    pan.ly = event.clientY
    moving()
    applyCamera()
    return
  }
  if (!drag || touch) return
  if (event.buttons === 0 || !map?.nodes[drag.id]) {
    finishDrag(false)
    return
  }
  if (!drag.active && Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) < 5) return
  moveDrag(event)
})

const moveDrag = (point: Pointer) => {
  if (!drag) return
  if (!drag.active) {
    commitEdit()
    closePicker()
    drag.active = true
    const ghost = el("div", "ghost")
    const icon = map?.nodes[drag.id].icon
    ghost.textContent = `${icon ? `${icon} ` : ""}${titleOf(drag.id)}`
    ghost.style.setProperty("--c", colorOf(drag.id))
    document.body.append(ghost)
    drag.ghost = ghost
    render(false)
  }
  lastPointer = { clientX: point.clientX, clientY: point.clientY }
  updateDrop(lastPointer)
}

type TouchPan = { id: number; sx: number; sy: number; lx: number; ly: number; node: string | null; mode: "wait" | "pan" | "drag"; timer: number; held: string | null }
const fingers = new Map<number, Point>()
let touch: TouchPan | null = null
let pinch: PinchStart | null = null
const webkitPinch = "ongesturestart" in window
const isFinger = (event: PointerEvent) => event.pointerType === "touch" || event.pointerType === "pen"

let swallowUntil = 0
const swallow = (event: Event) => {
  if (performance.now() > swallowUntil) return
  event.preventDefault()
  event.stopImmediatePropagation()
}
document.addEventListener(
  "pointerdown",
  () => {
    swallowUntil = 0
  },
  true,
)
document.addEventListener("mousedown", swallow, true)
document.addEventListener("click", swallow, true)
document.addEventListener("dblclick", swallow, true)

const capture = (pointer: number) => {
  try {
    viewport.setPointerCapture(pointer)
  } catch {
    return
  }
}

const endTouch = (perform: boolean) => {
  const current = touch
  touch = null
  if (!current) return
  window.clearTimeout(current.timer)
  if (current.mode !== "wait" || current.held) swallowUntil = performance.now() + 500
  viewport.classList.remove("panning")
  if (current.mode === "drag" && drag && !drag.active && perform) {
    const id = drag.id
    finishDrag(false)
    openMenu(id, true)
    return
  }
  if (current.mode === "wait" && current.held && perform) {
    openMenu(current.held, true)
    return
  }
  if (current.mode === "drag" && drag) {
    if (perform) updateDrop({ clientX: current.lx, clientY: current.ly })
    finishDrag(perform)
  }
}

viewport.addEventListener("pointerdown", (event) => {
  if (!isFinger(event) || (drag && !touch)) return
  const target = event.target as HTMLElement
  if (target.closest(".picker") || target.tagName === "TEXTAREA") return
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (fingers.size === 1) {
    const id = target.closest<HTMLElement>(".node")?.dataset.id ?? null
    const control = target.closest(".handle, .hid, .addicon, .icon, .sig, .subs, .go, .refx, .follow, .tintdot, .clock, .openlink") !== null
    const real = id !== null && isRealId(id) && !control
    const movable = real && map?.nodes[id!]?.parent !== null && id !== view.map.rootId
    touch = { id: event.pointerId, sx: event.clientX, sy: event.clientY, lx: event.clientX, ly: event.clientY, node: movable ? id : null, mode: "wait", timer: 0, held: null }
    if (real && !movable) {
      touch.timer = window.setTimeout(() => {
        if (touch && touch.mode === "wait") touch.held = id
      }, holdDelay)
    }
    if (movable) {
      touch.timer = window.setTimeout(() => {
        if (!touch || touch.mode !== "wait" || !touch.node || !map?.nodes[touch.node]) return
        touch.mode = touchMode(Math.hypot(touch.lx - touch.sx, touch.ly - touch.sy), true, true)
        if (touch.mode !== "drag") return
        capture(touch.id)
        select(touch.node)
        drag = { id: touch.node, sx: touch.sx, sy: touch.sy, active: false, ghost: null, drop: null }
      }, holdDelay)
    }
    return
  }
  endTouch(false)
  const [a, b] = [...fingers.values()]
  pinch = fingers.size === 2 ? { zoom, camera, a, b } : null
})

document.addEventListener("pointermove", (event) => {
  if (!isFinger(event) || !fingers.has(event.pointerId)) return
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  if (pinch) {
    if (webkitPinch || fingers.size !== 2) return
    const [a, b] = [...fingers.values()]
    const next = pinchView(pinch, a, b)
    framed = false
    camera = next.camera
    moving()
    if (next.zoom === zoom) applyCamera()
    else {
      zoom = next.zoom
      render(false)
    }
    return
  }
  if (!touch || touch.id !== event.pointerId) return
  const dx = event.clientX - touch.lx
  const dy = event.clientY - touch.ly
  touch.lx = event.clientX
  touch.ly = event.clientY
  if (touch.mode === "wait") {
    if (touchMode(Math.hypot(event.clientX - touch.sx, event.clientY - touch.sy), false, touch.node !== null) !== "pan") return
    window.clearTimeout(touch.timer)
    touch.mode = "pan"
    framed = false
    viewport.classList.add("panning")
    capture(touch.id)
    camera = { x: camera.x + event.clientX - touch.sx, y: camera.y + event.clientY - touch.sy }
    moving()
    applyCamera()
  } else if (touch.mode === "pan") {
    camera = { x: camera.x + dx, y: camera.y + dy }
    moving()
    applyCamera()
  } else if (drag?.active || Math.hypot(event.clientX - touch.sx, event.clientY - touch.sy) >= touchSlop) moveDrag(event)
})

const liftFinger = (event: PointerEvent) => {
  if (!fingers.delete(event.pointerId)) return
  if (touch?.id === event.pointerId) endTouch(event.type === "pointerup")
  if (fingers.size === 2) {
    const [a, b] = [...fingers.values()]
    pinch = { zoom, camera, a, b }
  } else if (fingers.size < 2) pinch = null
}
document.addEventListener("pointerup", liftFinger)
document.addEventListener("pointercancel", liftFinger)
viewport.addEventListener(
  "touchmove",
  (event) => {
    if ((touch && touch.mode !== "wait") || pinch) event.preventDefault()
  },
  { passive: false },
)

document.addEventListener("mouseup", (event) => {
  const idle = pan && !pan.moved && (event.button === 2 || pan.bit === 1) ? pan : null
  if (pan && (event.button === 2 || pan.bit === 1)) endPan()
  if (idle) {
    const id = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(".node")?.dataset.id
    if (id && isRealId(id)) openMenu(id)
  }
  if (event.button === 0 && press) {
    const moved = Math.hypot(event.clientX - press.sx, event.clientY - press.sy) >= 4
    press = null
    if (!moved) {
      selected = null
      render()
    }
  }
  if (event.button !== 0) return
  if (touch) return
  if (drag?.active) updateDrop(event)
  if (drag) finishDrag(true)
})

document.addEventListener(
  "mousedown",
  (event) => {
    const ctrlClick = onMac && event.button === 0 && event.ctrlKey
    if (event.button !== 2 && !ctrlClick) return
    const target = event.target as HTMLElement
    if (!viewport.contains(target) || target.closest(".picker")) return
    event.preventDefault()
    if (ctrlClick) event.stopPropagation()
    pan = { sx: event.clientX, sy: event.clientY, lx: event.clientX, ly: event.clientY, moved: false, bit: ctrlClick ? 1 : 2 }
  },
  true,
)

document.addEventListener("mousedown", (event) => {
  if (event.button !== 0) return
  const target = event.target as HTMLElement
  if (target.closest(".picker") || target.closest(".node")) return
  if (picker) closePicker()
  if (target === viewport || target === scaler || target === stage || target.id === "edges") {
    commitEdit()
    press = { sx: event.clientX, sy: event.clientY }
  }
})

viewport.addEventListener("contextmenu", (event) => event.preventDefault())
viewport.addEventListener("scroll", () => {
  viewport.scrollLeft = 0
  viewport.scrollTop = 0
})

const endPan = () => {
  pan = null
  viewport.classList.remove("panning")
}

const setZoom = (next: number, cx: number, cy: number) => {
  stopGlide()
  const target = clampZoom(next)
  if (target === zoom) return
  framed = false
  moving()
  camera = zoomAt(camera, zoom, target, cx, cy)
  zoom = target
  render(false)
  if (drag?.active) updateDrop(lastPointer)
}

let pendingFactor = 1
let pendingAnchor = { x: 0, y: 0 }
let zoomFrame = 0
const queueZoom = (factor: number, clientX: number, clientY: number) => {
  const rect = viewport.getBoundingClientRect()
  pendingFactor *= factor
  pendingAnchor = { x: clientX - rect.left, y: clientY - rect.top }
  if (zoomFrame) return
  zoomFrame = requestAnimationFrame(() => {
    zoomFrame = 0
    const factorNow = pendingFactor
    pendingFactor = 1
    setZoom(zoom * factorNow, pendingAnchor.x, pendingAnchor.y)
  })
}

let wheelMemory: WheelMemory = null
viewport.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault()
    const sample: WheelSample = {
      mode: event.deltaMode,
      t: event.timeStamp,
      dx: event.deltaX,
      dy: event.deltaY,
      legacy: (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    }
    const intent = wheelKind(sample, wheelMemory)
    wheelMemory = intent.memory
    if (intent.kind === "pinch") {
      if (!gesturing) queueZoom(wheelFactor(sample.dy, sample.mode, sample.ctrl), event.clientX, event.clientY)
      return
    }
    if (intent.kind === "zoom") {
      queueZoom(notchFactor(sample), event.clientX, event.clientY)
      return
    }
    framed = false
    const step = wheelPan(sample.dx, sample.dy, sample.mode, sample.shift)
    camera = { x: camera.x + step.x, y: camera.y + step.y }
    moving()
    applyCamera()
    if (drag?.active) updateDrop(lastPointer)
  },
  { passive: false },
)

type GestureLike = Event & { scale: number; clientX: number; clientY: number }
let gestureStart = 1
let gesturing = false
viewport.addEventListener("gesturestart", (event) => {
  event.preventDefault()
  if (zoomFrame) cancelAnimationFrame(zoomFrame)
  zoomFrame = 0
  pendingFactor = 1
  gesturing = true
  gestureStart = zoom
})
viewport.addEventListener("gestureend", (event) => {
  event.preventDefault()
  gesturing = false
})
viewport.addEventListener("gesturechange", (event) => {
  event.preventDefault()
  const gesture = event as GestureLike
  const rect = viewport.getBoundingClientRect()
  setZoom(gestureStart * gesture.scale, gesture.clientX - rect.left, gesture.clientY - rect.top)
})

document.addEventListener("keydown", (event) => {
  if (importer.isOpen() && event.key === "Escape") {
    event.preventDefault()
    importer.close()
    return
  }
  if (modal.holds(event.target) || importer.isOpen() || (!event.metaKey && !event.ctrlKey)) return
  const key = event.key
  if (key !== "+" && key !== "=" && key !== "-" && key !== "_" && key !== "0") return
  event.preventDefault()
  const next = key === "0" ? 1 : stepZoom(zoom, key === "-" || key === "_" ? -1 : 1)
  setZoom(next, viewport.clientWidth / 2, viewport.clientHeight / 2)
})

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement
  if (event.key === "Escape" && modal.current() && !modal.holds(target) && !importer.isOpen() && !editing && !picker && !drag?.active && target.tagName !== "TEXTAREA" && !target.closest(".picker, #top, .ctxmenu, .clock-pop")) {
    event.preventDefault()
    modal.close()
    return
  }
  if (modal.holds(target) || importer.isOpen() || target.closest(".picker") || target.closest("#top") || target.closest(".hid, [role=button], [role=switch]") || target.tagName === "TEXTAREA" || target.tagName === "BUTTON" || target.tagName === "A") return
  if (event.key === "Escape" && picker) {
    closePicker()
    return
  }
  if (event.key === "Escape" && drag?.active) {
    finishDrag(false)
    return
  }
  if (event.key === "Escape" && focused && !editing) {
    event.preventDefault()
    focusUp()
    return
  }
  if (selected && isRealId(selected) && (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey) || (event.key === "Enter" && event.altKey))) {
    event.preventDefault()
    openMenu(selected)
    return
  }
  const mod = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()
  if (mod && key === "z") {
    event.preventDefault()
    doUndo(event.shiftKey)
    return
  }
  if (mod && key === "y") {
    event.preventDefault()
    doUndo(true)
    return
  }
  if (mod && key === "e") {
    event.preventDefault()
    if (selected) openLook(selected, event.shiftKey)
    return
  }
  if (mod && key === "k") {
    event.preventDefault()
    if (selected) openLinkField(selected)
    return
  }
  if (mod && event.key === "Enter") {
    event.preventDefault()
    if (selected) openSession(selected)
    return
  }
  if (mod || event.altKey || !selected) return
  if (event.repeat && event.key === "Enter") return
  const id = selected
  const virtual = view.virtual[id]
  const arrows: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" }
  if (event.key in arrows) {
    event.preventDefault()
    move(arrows[event.key])
  } else if (event.key === "Tab" && !event.shiftKey) {
    event.preventDefault()
    createChild(id)
  } else if (event.key === "Enter" && event.shiftKey && virtual) {
    return
  } else if (event.key === "Enter") {
    event.preventDefault()
    if (!virtual) createSibling(id)
    else if (virtual.type === "shelved") restoreShelved(id)
    else toggle(id)
  } else if (event.key === " " && event.shiftKey) {
    event.preventDefault()
    toggleChip(id)
  } else if (event.key === " ") {
    event.preventDefault()
    if (view.expandable.has(id) && !event.repeat) toggle(id)
  } else if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault()
    if (!event.repeat) deleteNode(id)
  } else if (event.key === "F2") {
    event.preventDefault()
    startEdit(id, "all")
  } else if (event.key.length === 1 && !virtual) {
    event.preventDefault()
    startEdit(id, "end", event.key)
  }
})

const views = el("div", "")
views.id = "views"
const viewsPill = el("button", "views-pill") as HTMLButtonElement
viewsPill.type = "button"
viewsPill.setAttribute("aria-expanded", "false")
viewsPill.setAttribute("aria-controls", "views-pop")
const viewsPop = el("div", "views-pop")
viewsPop.id = "views-pop"
viewsPop.hidden = true
type FullscreenDocument = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void }
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => void }
const fullscreenAvailable = (): boolean => {
  const doc = document as FullscreenDocument
  return Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled)
}
const fullscreenOn = (): boolean => {
  const doc = document as FullscreenDocument
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement)
}
const toggleFullscreen = (on: boolean) => {
  const doc = document as FullscreenDocument
  const root = document.documentElement as FullscreenElement
  if (on === fullscreenOn()) return
  if (on) {
    if (root.requestFullscreen) void root.requestFullscreen().catch(() => (fullOption.input.checked = fullscreenOn()))
    else root.webkitRequestFullscreen?.()
  } else if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => (fullOption.input.checked = fullscreenOn()))
  else doc.webkitExitFullscreen?.()
}
const viewOption = (label: string) => {
  const row = el("label", "views-row")
  const input = document.createElement("input")
  input.type = "checkbox"
  row.append(input, el("span", "", label))
  return { row, input }
}
const subOption = viewOption(t("main.viewsInactive"))
subOption.row.append(el("span", "views-sub", t("main.viewsInactiveSub")))
subOption.row.title = t("main.viewsInactiveTitle")
const subNote = el("div", "views-note")
const silentOption = viewOption(t("main.viewsSilent"))
silentOption.row.title = t("main.viewsSilentTitle")
const silentNote = el("div", "views-note")
const oldOption = viewOption(t("main.viewsOld"))
const weeksRow = el("label", "views-weeks")
const weeksInput = document.createElement("input")
weeksInput.type = "number"
weeksInput.min = "1"
weeksInput.max = "52"
weeksInput.setAttribute("aria-label", t("main.weeksLabel"))
weeksRow.append(el("span", "", t("main.idleFor")), weeksInput, el("span", "", t("main.weeks")))
const oldNote = el("div", "views-note")
const shelfNote = el("div", "views-note")
const shelfLink = el("button", "views-link", t("main.seeArchived")) as HTMLButtonElement
shelfLink.type = "button"
shelfLink.addEventListener("click", () => {
  setViewsOpen(false)
  setFocus(null)
  openGroups.add(shelfId)
  selected = shelfId
  needReveal = true
  render()
})
const shelfText = el("span", "")
shelfNote.append(shelfText, shelfLink)
const themeRow = el("div", "views-theme")
themeRow.setAttribute("role", "group")
themeRow.setAttribute("aria-label", t("main.theme"))
const themeButtons = (
  [
    ["system", t("main.themeSystem")],
    ["light", t("main.themeLight")],
    ["dark", t("main.themeDark")],
  ] as const
).map(([choice, label]) => {
  const button = el("button", "views-theme-option", label) as HTMLButtonElement
  button.type = "button"
  button.addEventListener("click", () => chooseTheme(choice))
  themeRow.append(button)
  return { choice, button }
})
const themeLabel = el("div", "views-title views-theme-title", t("main.theme"))
const fullOption = viewOption(t("main.fullscreen"))
fullOption.row.append(el("span", "views-sub", "⌃⇧F"))
fullOption.row.title = t("main.fullscreenTitle")
fullOption.row.hidden = !fullscreenAvailable()
fullOption.input.addEventListener("change", () => toggleFullscreen(fullOption.input.checked))
document.addEventListener("fullscreenchange", () => (fullOption.input.checked = fullscreenOn()))
window.addEventListener(
  "keydown",
  (event) => {
    if (!event.ctrlKey || !event.shiftKey || event.metaKey || event.altKey || event.code !== "KeyF" || !fullscreenAvailable()) return
    event.preventDefault()
    event.stopPropagation()
    toggleFullscreen(!fullscreenOn())
  },
  true,
)
document.addEventListener("webkitfullscreenchange", () => (fullOption.input.checked = fullscreenOn()))
viewsPop.append(el("div", "views-title", t("main.viewsLabel")), subOption.row, subNote, silentOption.row, silentNote, oldOption.row, weeksRow, oldNote, shelfNote, fullOption.row, themeLabel, themeRow, el("div", "views-foot", t("main.viewsFoot")))
const syncThemeButtons = () => {
  for (const { choice, button } of themeButtons) button.setAttribute("aria-pressed", String(choice === themeChoice))
}
const applyTheme = () => {
  const theme = resolveTheme(themeChoice, systemDark.matches)
  document.documentElement.dataset.theme = theme
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", themeColors[theme])
  ink = inks[theme]
  syncThemeButtons()
  render()
  if (drag?.ghost) drag.ghost.style.setProperty("--c", colorOf(drag.id))
  if (drag?.active) updateDrop(lastPointer)
  modal.refresh()
}
const chooseTheme = (choice: ThemeChoice) => {
  themeChoice = choice
  try {
    if (choice === "system") localStorage.removeItem(themeKey)
    else localStorage.setItem(themeKey, choice)
  } catch {}
  applyTheme()
}
systemDark.addEventListener("change", () => {
  if (themeChoice === "system") applyTheme()
})
syncThemeButtons()
views.append(viewsPill, viewsPop)
const top = el("div", "")
top.id = "top"
top.append(crumbsEl, importer.element, views)
document.body.prepend(top)

const saveFilters = (next: Filters) => {
  filters = next
  resetToggles()
  try {
    localStorage.setItem(filtersKey, JSON.stringify(filters))
  } catch {}
  render()
}

const noteBox = (box: HTMLElement, onShow: () => void, onHide: () => void) => {
  const text = el("span", "")
  const show = el("button", "views-link", t("main.showNow")) as HTMLButtonElement
  show.type = "button"
  show.addEventListener("click", onShow)
  const back = el("button", "views-link", t("main.hideAgain")) as HTMLButtonElement
  back.type = "button"
  back.addEventListener("click", onHide)
  box.append(text, show, back)
  return (message: string, mode: "none" | "show" | "back") => {
    box.hidden = mode === "none" && message === ""
    text.textContent = message
    show.hidden = mode !== "show"
    back.hidden = mode !== "back"
  }
}

const openWhere = (counts: Record<string, unknown>) => {
  if (!map) return
  for (const id of Object.keys(counts)) {
    openPath(id)
    const walk = (from: string) => {
      if (!filtered.map.nodes[from]) openPath(from)
      childrenOf(map!, from).forEach((child) => walk(child.id))
    }
    walk(id)
  }
}

const subNoteSet = noteBox(subNote, () => {
  Object.keys(filtered.alerts).forEach(openPath)
  peek.dynamic = true
  render()
}, () => {
  peek.dynamic = false
  render()
})
const silentNoteSet = noteBox(silentNote, () => {
  openWhere(filtered.silent)
  resetToggles()
  peek.silent = true
  render()
}, () => {
  resetToggles()
  peek.silent = false
  render()
})
const oldNoteSet = noteBox(oldNote, () => {
  openWhere(filtered.old)
  resetToggles()
  peek.old = true
  render()
}, () => {
  resetToggles()
  peek.old = false
  render()
})

const noteState = (count: number, active: boolean, peeking: boolean, hiddenText: string, emptyText: string): [string, "none" | "show" | "back"] =>
  peeking ? [t("main.showingNow"), "back"] : !active ? ["", "none"] : count === 0 ? [emptyText, "none"] : [`${hiddenText} · `, "show"]

const renderViews = () => {
  const shelved = map ? archivedNodes(map).length : 0
  shelfNote.hidden = shelved === 0
  shelfText.textContent = t(shelved === 1 ? "main.archivedCountOne" : "main.archivedCountMany", { n: shelved })
  const total = filtered.hidden.dynamic + filtered.hidden.old + filtered.hidden.silent
  viewsPill.replaceChildren(el("span", "views-label", t("main.viewsLabel")))
  if (total > 0) viewsPill.append(el("span", "views-count", t("main.viewsHiddenCount", { n: total })))
  viewsPill.title = total
    ? t("main.viewsPillTitle", { dynamic: filtered.hidden.dynamic, silent: filtered.hidden.silent, old: filtered.hidden.old })
    : t("main.viewsOptions")
  subOption.input.checked = filters.dynamic
  silentOption.input.checked = filters.silent
  oldOption.input.checked = filters.old
  if (document.activeElement !== weeksInput) weeksInput.value = String(filters.weeks)
  weeksInput.disabled = !filters.old
  weeksRow.classList.toggle("off", !filters.old)
  const subs = filtered.hidden.dynamic
  const olds = filtered.hidden.old
  const silents = filtered.hidden.silent
  subNoteSet(...noteState(subs, !filters.dynamic, peek.dynamic && !filters.dynamic, t(subs === 1 ? "main.hiddenSubOne" : "main.hiddenSubMany", { n: subs }), t("main.emptySub")))
  silentNoteSet(...noteState(silents, filters.silent, peek.silent && filters.silent, t(silents === 1 ? "main.hiddenSessionOne" : "main.hiddenSessionMany", { n: silents }), t("main.emptySilent")))
  oldNoteSet(...noteState(olds, filters.old, peek.old && filters.old, t(olds === 1 ? "main.hiddenSessionOne" : "main.hiddenSessionMany", { n: olds }), t("main.emptyOld")))
}

const setViewsOpen = (open: boolean) => {
  viewsPop.hidden = !open
  viewsPill.setAttribute("aria-expanded", String(open))
}
viewsPill.addEventListener("click", () => setViewsOpen(viewsPop.hidden === true))
subOption.input.addEventListener("change", () => {
  peek.dynamic = false
  saveFilters({ ...filters, dynamic: subOption.input.checked })
})
silentOption.input.addEventListener("change", () => {
  peek.silent = false
  saveFilters({ ...filters, silent: silentOption.input.checked })
})
oldOption.input.addEventListener("change", () => {
  peek.old = false
  saveFilters({ ...filters, old: oldOption.input.checked })
})
weeksInput.addEventListener("change", () => {
  const weeks = Math.round(Number(weeksInput.value))
  if (Number.isInteger(weeks) && weeks >= 1 && weeks <= 52) saveFilters({ ...filters, weeks })
  else weeksInput.value = String(filters.weeks)
})
views.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setViewsOpen(false)
    viewsPill.focus()
  }
})
document.addEventListener("mousedown", (event) => {
  if (!viewsPop.hidden && !views.contains(event.target as Node)) setViewsOpen(false)
})

let viewportSize = { w: viewport.clientWidth, h: viewport.clientHeight }
window.addEventListener("resize", () => {
  const before = viewportSize
  if (modal.current()) panelNow = modal.width()
  applyInset()
  coverMap(modal.current() !== null && fullPanel(window.innerWidth))
  viewportSize = before
  const next = { w: viewport.clientWidth, h: viewport.clientHeight }
  camera = { x: camera.x + (next.w - viewportSize.w) / 2, y: camera.y + (next.h - viewportSize.h) / 2 }
  viewportSize = next
  if (framed && map && boxes[map.rootId]) camera = keepRoot(camera, zoom, boxes[map.rootId], next.w, next.h)
  render(false)
})
window.addEventListener("scroll", () => (window.scrollX !== 0 || window.scrollY !== 0) && window.scrollTo(0, 0))
window.addEventListener("blur", () => {
  press = null
  if (pan) endPan()
  endTouch(false)
  fingers.clear()
  pinch = null
  if (drag) finishDrag(false)
})

const scheduleRender = () => {
  if (renderQueued) return
  renderQueued = requestAnimationFrame(() => {
    renderQueued = 0
    render()
  })
}

const statusText = (status: Status, attempt: number): string =>
  status === "connecting"
    ? t("main.statusConnecting")
    : status === "reconnecting"
      ? t("main.statusReconnecting", { attempt })
      : ""

core.onStatus((status, attempt) => {
  banner.textContent = statusText(status, attempt)
  banner.className = status === "reconnecting" ? "error" : ""
  if (status === "reconnecting") {
    if (draft?.title != null) {
      chain = null
      dropDraft()
      scheduleRender()
    }
  }
  if (status !== "open") endPicking(null)
})

const showToast = (text: string) => {
  toast.textContent = text
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.textContent = ""
  }, 7000)
}

const noteKeyOf = (action: Action | undefined): string | undefined =>
  action?.type === "followFolder" || action?.type === "unfollowFolder" ? action.id : action?.type === "archiveNode" ? archiveKey(action.id) : undefined

core.onApplied((action, ok) => {
  const key = noteKeyOf(action)
  if (key === undefined) return
  const note = followNotes.get(key)
  followNotes.delete(key)
  if (ok && note) showUndoToast(note)
})

core.onRefused((error, action, code) => {
  const noted = noteKeyOf(action)
  if (noted !== undefined) followNotes.delete(noted)
  if (action?.type === "createNode" && draft?.id === action.id) {
    chain = null
    dropDraft()
    scheduleRender()
  }
  if (action?.type === "createNode" && action.id === pasted) pasted = null
  if (action?.type === "removeNode" && map?.nodes[action.id]) {
    selected = action.id
    scheduleRender()
  }
  if (action?.type === "setGroupColor" || action?.type === "removeGroupColor") {
    showToast(colorRefused(error))
    return
  }
  if (importer.refused(error, action)) return
  if (modal.refused(error, action, code)) return
  toast.textContent = error
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.textContent = ""
  }, 7000)
})

core.subscribe((events: MapEvent[]) => {
  events.forEach((event) => {
    coreMap = event.type === "snapshot" ? event.map : coreMap ? applyMapEvent(coreMap, event) : coreMap
    if (event.type === "snapshot" && !initialized && coreMap) {
      selected = coreMap.rootId
      initialized = true
      opening = true
      if (ligado) quietOf(filterMap(coreMap)).forEach((id) => quiet.add(id))
    }
    if (event.type === "nodeAdded" && event.node.id === importedReveal) {
      oldToggles.set(event.node.id, true)
      if (event.node.parent) {
        oldToggles.set(event.node.parent, true)
        openPath(event.node.parent)
      }
    }
    if (event.type === "nodeChanged" && event.changes.archived === null) {
      selected = event.id
      needReveal = true
      if (ligado && map) quietOf(filterMap(map)).forEach((id) => pathTo(map!, id).includes(event.id) && quiet.add(id))
      const parent = map?.nodes[event.id]?.parent
      if (parent) openPath(parent)
    }
    if (event.type === "nodeAdded" && event.node.id === pasted) {
      pasted = null
      selected = event.node.id
      revealNew = event.node.id
      needReveal = true
    }
  })
  syncMap()
  if (chain && coreMap?.nodes[chain.id]) {
    const next = chain
    chain = null
    createChild(next.id)
  }
  if (ligado) scheduleRender()
  else render()
  modal.refresh()
  importer.refresh()
})

core.onConversation(() => modal.refresh())

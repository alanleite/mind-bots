import { createChoiceMenu, type MenuItem } from "./choice-menu"
import { firstRun, type Action, type Schedule } from "./core"
import { t } from "./i18n"
import {
  cadenceLabel,
  clockState,
  clockSvg,
  browserZone,
  dayNames,
  everyDay,
  findSkills,
  formOf,
  nextLabel,
  pausable,
  runLabel,
  shortLabel,
  taskLabel,
  weekdays,
  whenOf,
  type SkillOption,
  type SkillsResult,
  type Unit,
  type WhenForm,
} from "./schedule"

export type SchedulePanel = {
  render: (id: string, session: string, schedule: Schedule | undefined, online: boolean, now: number) => void
  edit: () => void
  editing: () => boolean
  applied: (action: Action, ok: boolean) => void
  lost: () => void
  refused: (action: Action, error: string, code?: string) => boolean
  close: () => void
}

type Box = { box: HTMLDetailsElement; sum: HTMLElement; content: HTMLElement }

type SkillsState = { mode: "loading" } | { mode: "ready"; list: SkillOption[] } | { mode: "unsupported" } | { mode: "failed"; error: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

const button = (cls: string, text: string): HTMLButtonElement => {
  const node = el("button", cls, text)
  node.type = "button"
  return node
}

const shownSkills = 60
const kinds = (): { kind: WhenForm["kind"]; label: string }[] => [
  { kind: "after", label: t("schedulePanel.kindAfter") },
  { kind: "at", label: t("schedulePanel.kindAt") },
  { kind: "every", label: t("schedulePanel.kindEvery") },
  { kind: "daily", label: t("schedulePanel.kindDaily") },
]
const units = (): { unit: Unit; label: string }[] => [
  { unit: "min", label: t("schedulePanel.unitMinutes") },
  { unit: "h", label: t("schedulePanel.unitHours") },
  { unit: "d", label: t("schedulePanel.unitDays") },
]

export const createSchedulePanel = (deps: {
  section: Box
  skills: (node: string) => Promise<SkillsResult>
  dispatch: (action: Action) => boolean
  zone: () => string | null
  onChange: () => void
}): SchedulePanel => {
  const { box, sum, content } = deps.section
  let node: string | null = null
  let key = ""
  let schedule: Schedule | undefined
  let online = false
  let editing = false
  let saving = false
  let error = ""
  let armed = false
  let armTimer = 0
  let viewSig = ""
  let builtFor = ""
  let whenTouched = false
  let previewAt: number | null = null
  let pendingSave: Action | null = null
  let hintEl: HTMLElement | null = null
  let whenEl: HTMLElement | null = null
  let runEls: HTMLElement[] = []
  let removeEl: HTMLButtonElement | null = null
  let draft: { skill?: string; text: string; form: WhenForm } = { text: "", form: formOf(undefined, Date.now()) }
  const skillStates = new Map<string, SkillsState>()

  const zoneOf = (): string => deps.zone() ?? browserZone()

  const skillsOf = (): SkillsState => skillStates.get(key) ?? { mode: "loading" }
  const loadSkills = (id: string) => {
    const known = skillStates.get(key)
    if (known && known.mode !== "failed") return
    const mine = key
    const entry: SkillsState = { mode: "loading" }
    skillStates.set(mine, entry)
    void deps.skills(id).then((result) => {
      if (skillStates.get(mine) !== entry) return
      skillStates.set(mine, result.ok ? { mode: "ready", list: result.skills } : result.code === "skills-unsupported" ? { mode: "unsupported" } : { mode: "failed", error: result.error })
      if (mine !== key) return
      if (!result.ok && result.code === "skills-unsupported" && draft.skill) draft = { text: draft.text, form: draft.form }
      builtFor = ""
      deps.onChange()
    })
  }
  const list = (): SkillOption[] | null => {
    const state = node ? skillsOf() : null
    return state?.mode === "ready" ? state.list : null
  }

  const skillMenu = createChoiceMenu({
    label: t("schedulePanel.skill"),
    search: t("schedulePanel.searchSkill"),
    items: (search): { items: MenuItem[]; note: string } => {
      const found = findSkills(list() ?? [], search)
      return {
        items: [
          ...(search ? [] : [{ value: "", label: t("schedulePanel.noneTextOnly"), current: draft.skill === undefined }]),
          ...found.slice(0, shownSkills).map((option) => ({
            value: option.ref,
            label: `/${option.title}`,
            meta: option.kind === "command" ? t("schedulePanel.command") : t("schedulePanel.skillKind"),
            current: option.ref === draft.skill,
          })),
        ],
        note: found.length === 0 ? (search ? t("schedulePanel.noSkillMatches", { search }) : "") : found.length > shownSkills ? t("schedulePanel.moreSkills", { n: found.length - shownSkills }) : "",
      }
    },
    onPick: (ref) => {
      draft = ref ? { ...draft, skill: ref } : { text: draft.text, form: draft.form }
      builtFor = ""
      deps.onChange()
      content.querySelector<HTMLElement>('[data-focus="skill"]')?.focus({ preventScroll: true })
    },
  })

  const disarm = () => {
    armed = false
    window.clearTimeout(armTimer)
    if (removeEl) {
      removeEl.textContent = t("schedulePanel.delete")
      removeEl.classList.remove("armed")
    }
  }

  const startEdit = () => {
    if (!node) return
    if (editing) {
      box.hidden = false
      box.open = true
      box.scrollIntoView({ block: "nearest" })
      content.querySelector<HTMLElement>('[data-focus="skill"]:not(:disabled), [data-focus="text"]')?.focus({ preventScroll: true })
      return
    }
    const now = Date.now()
    draft = { ...(schedule?.task.skill && skillsOf().mode !== "unsupported" ? { skill: schedule.task.skill } : {}), text: schedule?.task.text ?? "", form: formOf(schedule?.when, now) }
    editing = true
    whenTouched = false
    error = ""
    builtFor = ""
    box.hidden = false
    box.open = true
    loadSkills(node)
    deps.onChange()
    content.querySelector<HTMLElement>('[data-focus="skill"]:not(:disabled), [data-focus="text"]')?.focus({ preventScroll: true })
    box.scrollIntoView({ block: "nearest" })
  }

  const chosenWhen = (now: number): ReturnType<typeof whenOf> =>
    whenTouched || !schedule
      ? whenOf(draft.form, now, zoneOf())
      : schedule.when.kind === "at" && schedule.when.at <= now
        ? { ok: false, error: t("schedulePanel.timePassed") }
        : { ok: true, when: schedule.when }

  const preview = (now: number): { text: string; ok: boolean } => {
    const when = chosenWhen(now)
    previewAt = when.ok && when.when.kind === "at" ? when.when.at : null
    if (!when.ok) return { text: when.error, ok: false }
    if (!draft.skill && draft.text.trim() === "") return { text: t("schedulePanel.sayWhatToRun"), ok: false }
    const first = firstRun(when.when, now)
    const ahead: Schedule = { when: when.when, task: {}, next: first }
    return { text: t("schedulePanel.runsPreview", { next: nextLabel(ahead, now), cadence: cadenceLabel(ahead, now) }), ok: true }
  }

  const save = () => {
    if (!node || saving) return
    const now = Date.now()
    const shown = previewAt
    const check = preview(now)
    if (check.ok && shown !== null && previewAt !== shown) {
      error = t("schedulePanel.dayChanged", { text: check.text })
      builtFor = ""
      deps.onChange()
      return
    }
    if (!check.ok) {
      error = check.text
      builtFor = ""
      deps.onChange()
      return
    }
    const when = chosenWhen(now)
    if (!when.ok) return
    const text = draft.text.trim()
    const task = { ...(draft.skill ? { skill: draft.skill } : {}), ...(text ? { text } : {}) }
    error = ""
    saving = true
    const action: Action = { type: "setSchedule", id: node, when: when.when, task }
    pendingSave = action
    if (!deps.dispatch(action)) {
      saving = false
      pendingSave = null
    }
    builtFor = ""
    deps.onChange()
  }

  const buildForm = (now: number) => {
    const state = node ? skillsOf() : { mode: "loading" as const }
    const form = el("div", "s-sched-form")
    if (state.mode !== "unsupported") {
      const field = el("div", "s-field s-field-pick")
      const pick = button("s-control s-model-choice", "")
      pick.dataset.focus = "skill"
      pick.setAttribute("aria-haspopup", "listbox")
      pick.setAttribute("aria-expanded", "false")
      const chosen = draft.skill ? list()?.find((option) => option.ref === draft.skill) : undefined
      pick.append(el("span", "s-pick-text", state.mode === "loading" ? t("schedulePanel.loading") : draft.skill ? `/${chosen?.title ?? draft.skill.replace(/^command:/, "")}` : t("schedulePanel.noneTextOnly")))
      pick.disabled = state.mode !== "ready" || !online || saving
      pick.addEventListener("click", () => (skillMenu.isOpen() ? skillMenu.close() : skillMenu.open(pick)))
      field.append(el("span", "s-label", t("schedulePanel.skill")), pick, skillMenu.element)
      form.append(field)
      if (state.mode === "failed") form.append(el("div", "s-hint error", t("schedulePanel.skillsFailed", { error: state.error })))
    } else form.append(el("div", "s-hint", t("schedulePanel.noSkillsProvider")))
    const textLabel = el("label", "s-field")
    const text = el("textarea", "s-control s-sched-text")
    text.rows = 2
    text.value = draft.text
    text.placeholder = draft.skill ? t("schedulePanel.textWithSkill") : t("schedulePanel.textToSend")
    text.disabled = saving
    text.dataset.focus = "text"
    text.addEventListener("input", () => {
      draft = { ...draft, text: text.value }
      hint.textContent = preview(Date.now()).text
    })
    textLabel.append(el("span", "s-label", t("schedulePanel.text")), text)
    form.append(textLabel)
    const seg = el("div", "s-seg")
    seg.setAttribute("role", "radiogroup")
    seg.setAttribute("aria-label", t("schedulePanel.when"))
    for (const option of kinds()) {
      const choice = button("s-seg-option", option.label)
      choice.setAttribute("role", "radio")
      choice.setAttribute("aria-checked", String(draft.form.kind === option.kind))
      choice.disabled = saving
      if (option.kind === draft.form.kind) choice.dataset.focus = "when"
      choice.addEventListener("click", () => {
        draft = { ...draft, form: { ...draft.form, kind: option.kind } }
        whenTouched = true
        builtFor = ""
        deps.onChange()
        content.querySelector<HTMLElement>(".s-seg-option[aria-checked='true']")?.focus({ preventScroll: true })
      })
      seg.append(choice)
    }
    const whenLabel = el("div", "s-field")
    whenLabel.append(el("span", "s-label", t("schedulePanel.when")), seg)
    const amounts = el("div", "s-sched-amount")
    if (draft.form.kind === "at" || draft.form.kind === "daily") {
      const time = el("input", "s-control s-sched-time")
      time.type = "time"
      time.value = draft.form.time
      time.setAttribute("aria-label", t("schedulePanel.time"))
      time.dataset.focus = "time"
      time.disabled = saving
      time.addEventListener("input", () => {
        whenTouched = true
        draft = { ...draft, form: { ...draft.form, time: time.value } }
        hint.textContent = preview(Date.now()).text
      })
      amounts.append(time)
    } else {
      const amount = el("input", "s-control s-sched-number")
      amount.type = "number"
      amount.min = "1"
      amount.step = "1"
      amount.inputMode = "numeric"
      amount.value = String(draft.form.amount)
      amount.setAttribute("aria-label", t("schedulePanel.amount"))
      amount.dataset.focus = "amount"
      amount.disabled = saving
      amount.addEventListener("input", () => {
        whenTouched = true
        draft = { ...draft, form: { ...draft.form, amount: Number(amount.value) } }
        hint.textContent = preview(Date.now()).text
      })
      const unit = el("select", "s-control s-sched-unit")
      unit.setAttribute("aria-label", t("schedulePanel.unit"))
      unit.dataset.focus = "unit"
      unit.disabled = saving
      for (const option of units()) {
        const item = el("option", "", option.label)
        item.value = option.unit
        item.selected = option.unit === draft.form.unit
        unit.append(item)
      }
      unit.addEventListener("change", () => {
        whenTouched = true
        draft = { ...draft, form: { ...draft.form, unit: unit.value as Unit } }
        hint.textContent = preview(Date.now()).text
      })
      amounts.append(amount, unit)
    }
    whenLabel.append(amounts)
    if (draft.form.kind === "daily") {
      const chosen = draft.form.days ?? everyDay
      const setDays = (days: number[]) => {
        whenTouched = true
        draft = { ...draft, form: { ...draft.form, days } }
        builtFor = ""
        deps.onChange()
      }
      const picks = el("div", "s-seg s-sched-days")
      picks.setAttribute("role", "group")
      picks.setAttribute("aria-label", t("schedulePanel.weekDays"))
      dayNames().forEach((name, index) => {
        const pick = button("s-seg-option", name)
        pick.setAttribute("role", "checkbox")
        pick.setAttribute("aria-checked", String(chosen.includes(index)))
        pick.dataset.focus = `day${index}`
        pick.disabled = saving
        pick.addEventListener("click", () => setDays(chosen.includes(index) ? chosen.filter((day) => day !== index) : [...chosen, index].sort()))
        picks.append(pick)
      })
      const shortcuts = el("div", "s-sched-actions")
      const workdays = button("s-older", t("schedulePanel.workdays"))
      workdays.disabled = saving
      workdays.addEventListener("click", () => setDays(weekdays))
      const all = button("s-older", t("schedulePanel.allDays"))
      all.disabled = saving
      all.addEventListener("click", () => setDays(everyDay))
      shortcuts.append(workdays, all)
      whenLabel.append(picks, shortcuts)
      if (zoneOf() !== browserZone()) whenLabel.append(el("div", "s-hint", t("schedulePanel.serverZone", { zone: zoneOf(), browser: browserZone() })))
    }
    form.append(whenLabel)
    const check = preview(now)
    const hint = el("div", `s-hint${error ? " error" : ""}`, error || check.text)
    hint.setAttribute("role", "status")
    hintEl = error ? null : hint
    const row = el("div", "s-sched-actions")
    const ok = button("s-primary", saving ? t("schedulePanel.saving") : t("schedulePanel.save"))
    ok.disabled = saving || !online
    ok.addEventListener("click", save)
    const cancel = button("s-secondary", t("schedulePanel.cancel"))
    cancel.disabled = saving
    cancel.addEventListener("click", () => {
      editing = false
      error = ""
      builtFor = ""
      deps.onChange()
    })
    row.append(ok, cancel)
    form.append(hint, row)
    form.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        save()
      }
    })

    return form
  }

  const buildView = (now: number) => {
    const view = el("div", "s-sched-view")
    runEls = []
    if (!schedule) return view
    const state = clockState(schedule)
    const last = schedule.runs?.at(-1)
    const head = el("div", "s-sched-task")
    const icon = el("span", `clock-icon c-${state}`)
    icon.innerHTML = clockSvg(state, last)
    head.append(icon, el("span", "s-sched-what", taskLabel(schedule.task, list())))
    const when = el("div", "s-sched-when", `${cadenceLabel(schedule, now)} · ${nextLabel(schedule, now)}`)
    whenEl = when
    const row = el("div", "s-sched-actions")
    const editButton = button("s-older", t("schedulePanel.edit"))
    editButton.disabled = !online
    editButton.addEventListener("click", startEdit)
    row.append(editButton)
    if (state !== "finished" && (schedule.paused || pausable(schedule))) {
      const toggle = button("s-older", schedule.paused ? t("schedulePanel.resume") : t("schedulePanel.pause"))
      toggle.disabled = !online
      toggle.addEventListener("click", () => {
        if (!node || !schedule) return
        if (!schedule.paused && !pausable(schedule)) {
          viewSig = ""
          deps.onChange()
          return
        }
        deps.dispatch({ type: schedule.paused ? "resumeSchedule" : "pauseSchedule", id: node })
      })
      row.append(toggle)
    }
    const remove = button("s-older s-sched-remove", t("schedulePanel.delete"))
    removeEl = remove
    armed = false
    remove.disabled = !online
    remove.addEventListener("keydown", (event) => {
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault()
    })
    remove.addEventListener("blur", disarm)
    remove.addEventListener("click", () => {
      if (!node) return
      if (!armed) {
        armed = true
        remove.textContent = t("schedulePanel.clickAgainToDelete")
        remove.classList.add("armed")
        armTimer = window.setTimeout(disarm, 4000)
        return
      }
      disarm()
      deps.dispatch({ type: "removeSchedule", id: node })
    })
    row.append(remove)
    view.append(head, when, row)
    const runs = [...(schedule.runs ?? [])].reverse()
    if (runs.length) {
      const history = el("ul", "s-sched-runs")
      history.setAttribute("aria-label", t("schedulePanel.lastRuns"))
      runEls = runs.map((run) => el("li", `s-sched-run ${run.outcome}`, runLabel(run, now)))
      history.append(...runEls)
      view.append(el("div", "s-sched-label", t("schedulePanel.lastRuns")), history)
    }
    return view
  }

  const render = (id: string, session: string, next: Schedule | undefined, isOnline: boolean, now: number) => {
    if (id !== node || `${id}\n${session}` !== key) {
      node = id
      key = `${id}\n${session}`
      editing = false
      saving = false
      pendingSave = null
      error = ""
      disarm()
      skillMenu.close()
      builtFor = ""
      viewSig = ""
    }
    schedule = next
    online = isOnline
    if (schedule?.task.skill && !skillStates.has(key)) loadSkills(id)
    box.hidden = !schedule && !editing
    sum.textContent = editing ? (schedule ? t("schedulePanel.editing") : t("schedulePanel.new")) : schedule ? shortLabel(schedule, now) : ""
    if (editing) {
      const sig = JSON.stringify(["form", key, online, saving, error, draft.skill, draft.form.kind, draft.form.days, skillsOf().mode])
      if (sig === builtFor) {
        if (hintEl) hintEl.textContent = preview(now).text
        return
      }
      const active = content.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
      const hadFocus = active?.dataset.focus
      const range = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type === "text") ? [active.selectionStart, active.selectionEnd] : null
      builtFor = sig
      viewSig = ""
      skillMenu.close()
      content.replaceChildren(buildForm(now))
      const again = hadFocus ? content.querySelector<HTMLElement>(`[data-focus="${hadFocus}"]`) : null
      again?.focus({ preventScroll: true })
      if (range && again instanceof HTMLTextAreaElement) again.setSelectionRange(range[0], range[1])
      return
    }
    builtFor = ""
    const sig = JSON.stringify([id, schedule, online, list()?.length ?? 0])
    if (sig === viewSig) {
      if (schedule && whenEl) whenEl.textContent = `${cadenceLabel(schedule, now)} · ${nextLabel(schedule, now)}`
      const runs = [...(schedule?.runs ?? [])].reverse()
      runEls.forEach((item, index) => {
        if (runs[index]) item.textContent = runLabel(runs[index]!, now)
      })
      return
    }
    const hadFocus = content.contains(document.activeElement) ? (document.activeElement as HTMLElement).textContent : null
    viewSig = sig
    disarm()
    content.replaceChildren(buildView(now))
    if (hadFocus) [...content.querySelectorAll<HTMLElement>("button")].find((each) => each.textContent === hadFocus || (hadFocus === t("schedulePanel.pause") && each.textContent === t("schedulePanel.resume")) || (hadFocus === t("schedulePanel.resume") && each.textContent === t("schedulePanel.pause")))?.focus({ preventScroll: true })
  }

  return {
    render,
    edit: startEdit,
    editing: () => editing,
    applied: (action, ok) => {
      if (action === pendingSave) {
        pendingSave = null
        saving = false
        if (ok) editing = false
        builtFor = ""
        viewSig = ""
      }
    },
    refused: (action, failure, code) => {
      if (!("id" in action) || action.id !== node) return false
      if (action.type === "setSchedule") {
        if (action !== pendingSave) return true
        pendingSave = null
        saving = false
        const plain = failure.replace(/^(Recusado pelo servidor|Refused by the server): /, "")
        error = plain.charAt(0).toUpperCase() + plain.slice(1)
        if ((code === "skills-unsupported" || code === "skill-unknown") && node) {
          draft = { text: draft.text, form: draft.form }
          if (code === "skills-unsupported") skillStates.set(key, { mode: "unsupported" })
          else {
            skillStates.delete(key)
            loadSkills(node)
          }
        }
        builtFor = ""
        return true
      }
      return false
    },
    lost: () => {
      if (!saving) return
      saving = false
      pendingSave = null
      error = t("schedulePanel.notConfirmed")
      builtFor = ""
    },
    close: () => {
      skillMenu.close()
      disarm()
    },
  }
}

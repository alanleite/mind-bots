export type MenuItem = { value: string; label: string; meta?: string; detail?: string; current?: boolean; section?: string }

export type ChoiceMenu = {
  element: HTMLElement
  open: (anchor: HTMLElement) => void
  close: () => void
  isOpen: () => boolean
}

let menus = 0

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

export const createChoiceMenu = (deps: {
  label: string
  search?: string
  items: (search: string) => { items: MenuItem[]; note: string }
  onPick: (value: string) => void
}): ChoiceMenu => {
  menus += 1
  const prefix = `s-pop-${menus}`
  const element = el("div", "s-pop")
  element.hidden = true
  element.tabIndex = -1
  element.setAttribute("role", "dialog")
  element.setAttribute("aria-label", deps.label)
  const input = deps.search === undefined ? null : el("input", "s-pop-search")
  if (input) {
    input.type = "search"
    input.spellcheck = false
    input.placeholder = deps.search!
    input.setAttribute("aria-label", deps.search!)
    element.append(input)
  }
  const list = el("ul", "s-pop-list")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", deps.label)
  list.tabIndex = -1
  if (input) input.setAttribute("aria-controls", `${prefix}-list`)
  list.id = `${prefix}-list`
  const note = el("div", "s-pop-note")
  element.append(list, note)
  let anchor: HTMLElement | null = null
  let shown: MenuItem[] = []
  let active = 0

  const paint = () => {
    list.querySelectorAll(".s-pop-item").forEach((item, index) => item.classList.toggle("active", index === active))
    const target = input ?? list
    if (shown[active]) target.setAttribute("aria-activedescendant", `${prefix}-${active}`)
    else target.removeAttribute("aria-activedescendant")
    reveal()
  }

  const reveal = () => {
    const item = list.querySelector<HTMLElement>(".s-pop-item.active")
    if (!item) return
    const top = item.offsetTop - list.offsetTop
    if (top < list.scrollTop) list.scrollTop = top
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + item.offsetHeight - list.clientHeight
  }

  const hidden = (box: DOMRect): boolean => {
    for (let each = anchor?.parentElement ?? null; each && each !== document.body; each = each.parentElement) {
      if (!/(auto|hidden|scroll)/.test(getComputedStyle(each).overflowY)) continue
      const clip = each.getBoundingClientRect()
      if (box.bottom <= clip.top || box.top >= clip.bottom) return true
    }
    return false
  }

  const place = (show = false) => {
    if (!anchor || element.hidden) return
    if (!anchor.isConnected) return close()
    const margin = 8
    const gap = 4
    const r = anchor.getBoundingClientRect()
    if (hidden(r)) return close()
    const view = window.visualViewport
    const viewTop = view?.offsetTop ?? 0
    const viewLeft = view?.offsetLeft ?? 0
    const viewHeight = view?.height ?? window.innerHeight
    const viewWidth = view?.width ?? window.innerWidth
    const width = Math.min(viewWidth - margin * 2, Math.max(320, r.width))
    element.style.width = `${width}px`
    element.style.left = `${Math.round(Math.max(viewLeft + margin, Math.min(viewLeft + viewWidth - width - margin, r.left)))}px`
    const keep = list.scrollTop
    list.style.maxHeight = ""
    const natural = element.offsetHeight
    const top = Math.min(Math.max(r.top, viewTop), viewTop + viewHeight)
    const bottom = Math.min(Math.max(r.bottom, viewTop), viewTop + viewHeight)
    const below = viewTop + viewHeight - bottom - gap - margin
    const above = top - viewTop - gap - margin
    const up = natural > below && above > below
    const room = Math.max(0, up ? above : below)
    element.style.maxHeight = ""
    if (natural > room) list.style.maxHeight = `${Math.max(Math.min(48, room / 3), list.offsetHeight - (natural - room))}px`
    if (element.offsetHeight > room) element.style.maxHeight = `${Math.max(0, room)}px`
    const height = element.offsetHeight
    element.style.top = `${Math.round(Math.max(viewTop + margin, Math.min(viewTop + viewHeight - margin - height, up ? top - gap - height : bottom + gap)))}px`
    list.scrollTop = keep
    if (show) reveal()
  }

  const follow = (event: Event) => {
    if (!element.contains(event.target as Node)) place()
  }
  const moved = () => place()
  const resized = () => place(true)

  const close = () => {
    if (element.hidden) return
    element.hidden = true
    window.removeEventListener("resize", resized)
    window.removeEventListener("scroll", follow, true)
    window.visualViewport?.removeEventListener("resize", resized)
    window.visualViewport?.removeEventListener("scroll", moved)
    anchor?.setAttribute("aria-expanded", "false")
  }

  const pick = (item: MenuItem | undefined) => {
    if (!item) return
    const back = anchor
    close()
    back?.focus({ preventScroll: true })
    deps.onPick(item.value)
  }

  const render = () => {
    const result = deps.items(input?.value.trim() ?? "")
    shown = result.items
    active = Math.max(0, shown.findIndex((item) => item.current))
    list.replaceChildren(
      ...shown.flatMap((item, index) => {
        const head = item.section && item.section !== shown[index - 1]?.section ? [el("li", "s-pop-head", item.section)] : []
        head.forEach((each) => each.setAttribute("role", "presentation"))
        const row = el("li", `s-pop-item${item.current ? " current" : ""}`)
        row.id = `${prefix}-${index}`
        row.setAttribute("role", "option")
        row.setAttribute("aria-selected", String(item.current === true))
        const label = el("span", "s-pop-label", item.label)
        if (item.detail) label.append(el("span", "s-pop-detail", item.detail))
        row.append(label)
        if (item.meta) row.append(el("span", "s-pop-meta", item.meta))
        row.addEventListener("mousedown", (event) => event.preventDefault())
        row.addEventListener("click", () => pick(shown[index]))
        return [...head, row]
      }),
    )
    note.textContent = result.note
    paint()
  }

  const open = (from: HTMLElement) => {
    anchor = from
    element.hidden = false
    from.setAttribute("aria-expanded", "true")
    if (input) input.value = ""
    render()
    place(true)
    window.addEventListener("resize", resized)
    window.addEventListener("scroll", follow, true)
    window.visualViewport?.addEventListener("resize", resized)
    window.visualViewport?.addEventListener("scroll", moved)
    ;(input ?? list).focus({ preventScroll: true })
  }

  input?.addEventListener("input", () => {
    render()
    place(true)
  })
  element.addEventListener("keydown", (event) => {
    if (event.isComposing) return
    if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault()
      active = (active + 1) % shown.length
      paint()
    } else if (event.key === "ArrowUp" && shown.length) {
      event.preventDefault()
      active = (active - 1 + shown.length) % shown.length
      paint()
    } else if (event.key === "Enter") {
      event.preventDefault()
      pick(shown[active])
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      const back = anchor
      close()
      back?.focus({ preventScroll: true })
    } else if (event.key === "Tab") {
      const back = anchor
      close()
      back?.focus({ preventScroll: true })
    }
  })
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target as Node
      if (!element.hidden && !element.contains(target) && !anchor?.contains(target)) close()
    },
    true,
  )

  return { element, open, close, isOpen: () => !element.hidden }
}

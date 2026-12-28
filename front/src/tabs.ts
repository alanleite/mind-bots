export const tabStep = (key: string, at: number, count: number): number | null => {
  if (count === 0) return null
  if (key === "ArrowRight") return (at + 1) % count
  if (key === "ArrowLeft") return (at - 1 + count) % count
  if (key === "Home") return 0
  if (key === "End") return count - 1
  return null
}

export type Tabs = {
  element: HTMLElement
  panel: (id: string) => HTMLElement
  current: () => string
  select: (id: string, focus?: boolean) => void
  show: (id: string, label: string, count: number | null, shown: boolean) => void
}

export const createTabs = (label: string, list: { id: string; label: string }[], onChange: (id: string) => void): Tabs => {
  const element = document.createElement("div")
  element.className = "s-tabs"
  element.setAttribute("role", "tablist")
  element.setAttribute("aria-label", label)
  const tabs = new Map<string, { tab: HTMLButtonElement; name: HTMLElement; count: HTMLElement; panel: HTMLElement }>()
  let active = list[0]?.id ?? ""
  for (const item of list) {
    const tab = document.createElement("button")
    tab.type = "button"
    tab.className = "s-tab"
    tab.id = `s-tab-${item.id}`
    tab.setAttribute("role", "tab")
    tab.setAttribute("aria-controls", `s-pane-${item.id}`)
    const name = document.createElement("span")
    name.textContent = item.label
    const count = document.createElement("span")
    count.className = "s-tab-count"
    tab.append(name, count)
    const panel = document.createElement("div")
    panel.className = "s-pane"
    panel.id = `s-pane-${item.id}`
    panel.setAttribute("role", "tabpanel")
    panel.setAttribute("aria-labelledby", tab.id)
    tab.addEventListener("click", () => select(item.id))
    tab.addEventListener("keydown", (event) => {
      const shown = list.filter((each) => !tabs.get(each.id)!.tab.hidden).map((each) => each.id)
      const next = tabStep(event.key, shown.indexOf(item.id), shown.length)
      if (next === null) return
      event.preventDefault()
      select(shown[next]!, true)
    })
    element.append(tab)
    tabs.set(item.id, { tab, name, count, panel })
  }
  const paint = () => {
    for (const [id, { tab, panel }] of tabs) {
      const on = id === active
      tab.setAttribute("aria-selected", String(on))
      tab.tabIndex = on ? 0 : -1
      panel.hidden = !on
    }
    element.hidden = [...tabs.values()].filter(({ tab }) => !tab.hidden).length < 2
  }
  const select = (id: string, focus = false) => {
    const target = tabs.get(id)
    if (!target || target.tab.hidden) return
    const changed = id !== active
    active = id
    paint()
    if (focus) target.tab.focus({ preventScroll: true })
    if (changed) onChange(id)
  }
  const show = (id: string, text: string, count: number | null, shown: boolean) => {
    const target = tabs.get(id)
    if (!target) return
    if (target.name.textContent !== text) target.name.textContent = text
    const number = count === null ? "" : String(count)
    if (target.count.textContent !== number) target.count.textContent = number
    target.count.hidden = count === null
    target.tab.hidden = !shown
    if (!shown && active === id) select(list[0]!.id)
    else paint()
  }
  paint()
  return { element, panel: (id) => tabs.get(id)!.panel, current: () => active, select, show }
}

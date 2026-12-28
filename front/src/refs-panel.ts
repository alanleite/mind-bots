import { referenceLimit, type Action, type MapNode, type Reference } from "./core"
import { t } from "./i18n"
import { opens, refLine, referencesOf } from "./ref-line"

type Deps = {
  dispatch: (action: Action) => boolean
  say: (text: string, tone: "info" | "error") => void
}

export type RefsPanel = {
  render: (node: MapNode) => void
  reset: () => void
  refused: (action: Action, error: string) => boolean
  focusFirst: () => boolean
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

export const createRefsPanel = (root: HTMLElement, deps: Deps): RefsPanel => {
  root.classList.add("s-refs")
  let shownGone = false
  let signature = ""
  let last: MapNode | null = null
  const removing = new Set<string>()
  const restoring = new Set<string>()

  const line = (reference: Reference, kind: "ref" | "gone", index: number, note: string, title: string, action: HTMLButtonElement): HTMLElement => {
    const item = el("li", `s-ref${kind === "gone" ? " gone" : ""}`)
    item.title = title
    const parts = refLine(reference)
    const name = kind === "ref" && opens(reference) ? el("a", "s-ref-name", parts.name) : el("span", "s-ref-name", parts.name)
    if (name instanceof HTMLAnchorElement) {
      name.href = reference.target
      name.target = "_blank"
      name.rel = "noopener noreferrer"
      name.dataset.key = `open:${index}`
    }
    item.append(name)
    if (parts.folder) item.append(el("span", "s-ref-folder", parts.folder))
    if (note) item.append(el("span", "s-ref-tag", note))
    action.dataset.key = `${kind}:${index}`
    item.append(action)
    return item
  }

  const button = (text: string, label: string, busy: boolean, run: () => void): HTMLButtonElement => {
    const control = el("button", "s-ref-act", text)
    control.type = "button"
    control.title = label
    control.setAttribute("aria-label", label)
    control.setAttribute("aria-disabled", String(busy))
    control.addEventListener("click", run)
    return control
  }

  const remove = (node: MapNode, reference: Reference, index: number) => {
    if (removing.has(reference.target)) return
    removing.add(reference.target)
    if (!deps.dispatch({ type: "removeReference", id: node.id, index, target: reference.target })) removing.delete(reference.target)
    render(node, true)
  }

  const restore = (node: MapNode, reference: Reference) => {
    if (restoring.has(reference.target)) return
    restoring.add(reference.target)
    if (!deps.dispatch({ type: "addReference", id: node.id, reference })) restoring.delete(reference.target)
    render(node, true)
  }

  const render = (node: MapNode, force = false) => {
    const refs = referencesOf(node)
    for (const target of removing) if (!refs.items.some((item) => item.reference.target === target)) removing.delete(target)
    for (const target of restoring) if (!refs.gone.some((reference) => reference.target === target)) restoring.delete(target)
    if (refs.gone.length === 0) shownGone = false
    const sig = JSON.stringify([node.id, node.agent !== undefined, refs, shownGone, [...removing], [...restoring]])
    if (!force && sig === signature) return
    signature = sig
    last = node
    const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined
    const list = el("ul", "s-refs-list")
    refs.items.forEach(({ reference, index, hand }) => {
      const busy = removing.has(reference.target)
      const title = `${reference.target}${hand ? `\n${t("refsPanel.handTitle")}` : ""}`
      const item = line(reference, "ref", index, hand ? t("refsPanel.byHand") : "", title, button("×", t("refsPanel.deleteReference", { title: reference.title }), busy, () => remove(node, reference, index)))
      item.classList.toggle("pending", busy)
      list.append(item)
    })
    const parts: HTMLElement[] = []
    if (refs.items.length > 0) parts.push(list)
    else parts.push(el("p", "s-refs-empty", node.agent ? t("refsPanel.emptySession") : t("refsPanel.emptyNode")))
    const foot = el("div", "s-refs-foot")
    if (refs.more > 0) {
      const more = el("span", "s-refs-more", t("refsPanel.moreOut", { n: refs.more }))
      more.title = t(refs.more === 1 ? "refsPanel.moreTitleOne" : "refsPanel.moreTitleMany", { n: refs.more, limit: referenceLimit })
      more.setAttribute("aria-label", more.title)
      more.tabIndex = 0
      foot.append(more)
    }
    if (refs.gone.length > 0) {
      const toggle = el("button", "s-older s-refs-toggle", shownGone ? t("refsPanel.hideDeleted") : t(refs.gone.length === 1 ? "refsPanel.deletedOne" : "refsPanel.deletedMany", { n: refs.gone.length }))
      toggle.type = "button"
      toggle.dataset.key = "toggle"
      toggle.setAttribute("aria-expanded", String(shownGone))
      toggle.title = t(refs.gone.length === 1 ? "refsPanel.toggleTitleOne" : "refsPanel.toggleTitleMany", { action: shownGone ? t("refsPanel.clickHide") : t("refsPanel.clickShow") })
      toggle.addEventListener("click", () => {
        shownGone = !shownGone
        render(node, true)
      })
      foot.append(toggle)
    }
    if (foot.childElementCount > 0) parts.push(foot)
    if (shownGone) {
      const gone = el("ul", "s-refs-list")
      gone.setAttribute("aria-label", t("refsPanel.deletedList"))
      refs.gone.forEach((reference, index) => {
        const busy = restoring.has(reference.target)
        const title = `${reference.target}\n${t("refsPanel.goneTitle", { title: reference.title })}`
        const item = line(reference, "gone", index, "", title, button("↺", t("refsPanel.restore", { title: reference.title }), busy, () => restore(node, reference)))
        item.classList.toggle("pending", busy)
        gone.append(item)
      })
      parts.push(gone)
    }
    root.replaceChildren(...parts)
    if (focused === undefined) return
    const [kind, at] = focused.split(":")
    const same = root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)
    const near = [...root.querySelectorAll<HTMLElement>(`[data-key^="${kind}:"]`)]
    const rows = [...root.querySelectorAll<HTMLElement>(`[data-key^="ref:"]`)]
    const fallback = near[Math.min(Number(at ?? 0), near.length - 1)] ?? root.querySelector<HTMLElement>('[data-key="toggle"]') ?? rows[rows.length - 1]
    ;(same ?? fallback)?.focus({ preventScroll: true })
  }

  const refused = (action: Action, error: string): boolean => {
    if (action.type === "removeReference" && action.target !== undefined && removing.delete(action.target)) {
      deps.say(error, "error")
      if (last) render(last, true)
      return true
    }
    if (action.type === "addReference" && restoring.delete(action.reference.target)) {
      deps.say(error, "error")
      if (last) render(last, true)
      return true
    }
    return false
  }

  const reset = () => {
    shownGone = false
    signature = ""
    last = null
    removing.clear()
    restoring.clear()
    root.replaceChildren()
  }

  const focusFirst = (): boolean => {
    const target = root.querySelector<HTMLElement>("a, button, [tabindex]")
    target?.focus({ preventScroll: true })
    return target !== null
  }

  return { render: (node) => render(node), reset, refused, focusFirst }
}

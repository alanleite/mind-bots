import type { Attachment } from "./core"
import { locale, t } from "./i18n"
import { injectStyle } from "./style"

export const maxFileBytes = 10 * 1024 * 1024
export const maxFiles = 10

const inline = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export const isImage = (attachment: Attachment): boolean => inline.has(attachment.mime)

export const fileUrl = (attachment: Attachment): string =>
  `/files/${attachment.ref}?${new URLSearchParams({ mime: attachment.mime, name: attachment.name }).toString()}`

export const sizeLabel = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`

export const checkFiles = (already: number, files: { name: string; size: number }[]): { accepted: number[]; refused: string[] } => {
  const accepted: number[] = []
  const refused: string[] = []
  files.forEach((file, index) => {
    if (file.size === 0) refused.push(t("attachments.fileEmpty", { name: file.name }))
    else if (file.size > maxFileBytes) refused.push(t("attachments.fileTooBig", { name: file.name, size: sizeLabel(file.size), limit: maxFileBytes / 1024 / 1024 }))
    else if (already + accepted.length >= maxFiles) refused.push(t("attachments.tooManyFiles", { name: file.name, max: maxFiles }))
    else accepted.push(index)
  })
  return { accepted, refused }
}

type Pasted = { name: string; size: number; type: string; lastModified?: number }
export type Clipboard = { files?: ArrayLike<File>; items?: ArrayLike<{ kind: string; getAsFile: () => File | null }>; text: string }

const stamp = (date: Date): string => {
  const two = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
}

const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }

export const pastedName = (file: { name: string; type: string }, when: Date, index: number): string => {
  const generic = file.name === "" || /^image\.[a-z0-9]+$/i.test(file.name)
  if (!generic) return file.name
  const extension = extensions[file.type] ?? (file.type.startsWith("image/") ? file.type.slice(6).replace(/[^a-z0-9].*$/i, "") : "")
  const base = `${file.type.startsWith("image/") ? t("attachments.pastedImage") : t("attachments.pastedFile")}-${stamp(when)}${index > 0 ? `-${index + 1}` : ""}`
  return extension ? `${base}.${extension}` : base
}

export const readClipboard = (clip: Clipboard, when: Date = new Date()): { files: File[]; text: string } => {
  const found: File[] = [...Array.from(clip.files ?? [])]
  for (const item of Array.from(clip.items ?? [])) {
    if (item.kind !== "file") continue
    const file = item.getAsFile()
    if (file) found.push(file)
  }
  const seen = new Set<string>()
  const unique = found.filter((file: Pasted & File) => {
    const key = `${file.name}|${file.size}|${file.type}|${file.lastModified ?? ""}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const files = unique.map((file, index) => {
    const name = pastedName(file, when, index)
    return name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified })
  })
  return { files, text: files.length === 0 ? clip.text : textToKeep(clip.text, unique.map((file) => file.name)) }
}

export const textToKeep = (text: string, names: string[]): string => {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "")
  if (lines.length === 0) return ""
  const known = new Set(names)
  const justNames = lines.every((line) => {
    const base = line.trim().split("/").pop() ?? ""
    return known.has(base) || known.has(line.trim())
  })
  return justNames ? "" : text
}

type Item = { key: number; name: string; size: number; state: "uploading" | "ready"; attachment?: Attachment }

export type Picker = {
  button: HTMLButtonElement
  list: HTMLElement
  show: (id: string | null) => void
  ready: (id: string) => Attachment[]
  busy: (id: string) => boolean
  clear: (id: string, sent: Attachment[]) => void
  setEnabled: (enabled: boolean) => void
  enabled: () => boolean
  add: (files: File[]) => void
}

const css = `
.session { position: relative; }
.s-chip button:focus-visible, .s-thumb:focus-visible, .s-viewer button:focus-visible { outline: 2px solid color-mix(in srgb, var(--c) 45%, transparent); outline-offset: 1px; }
.s-files { order: -1; flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 8px; }
.s-files:not(:has(.s-chip)) { display: none; }
.s-chip { display: inline-flex; align-items: center; gap: 8px; max-width: 264px; padding: 4px 4px 4px 12px; border-radius: 16px; background: var(--mv-soft); font-size: var(--fs-2, 14px); line-height: var(--lh-2, 20px); }
.s-chip.uploading { color: var(--mv-muted); }
.s-chip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-chip-size { color: var(--mv-muted); flex: none; }
.s-chip button { flex: none; width: 24px; height: 24px; border: 0; border-radius: 50%; background: transparent; color: var(--mv-muted); cursor: pointer; font-size: 15px; line-height: 1; }
.s-chip button:hover { background: var(--mv-hover); }
.s-attachments { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin-top: 8px; }
.s-thumb { padding: 0; border: 1px solid var(--mv-line); border-radius: 8px; background: var(--mv-surface); cursor: zoom-in; overflow: hidden; line-height: 0; }
.s-thumb img { display: block; max-width: 160px; max-height: 120px; object-fit: contain; }
.s-file { display: inline-flex; gap: 8px; align-items: center; padding: 4px 8px; border-radius: 8px; background: var(--mv-surface); border: 1px solid var(--mv-line); color: var(--mv-ink); font-size: var(--fs-2, 14px); line-height: var(--lh-2, 20px); text-decoration: none; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s-viewer { position: absolute; inset: 0; z-index: 7; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; padding: 24px; background: var(--mv-overlay); }
.s-viewer[hidden] { display: none; }
.s-viewer img { width: 100%; height: calc(100% - 56px); object-fit: contain; cursor: zoom-out; }
.s-viewer-bar { display: flex; gap: 16px; align-items: center; color: var(--mv-on-overlay); font-size: 14px; line-height: 20px; }
.s-viewer-bar a { color: var(--mv-on-overlay); }
.s-viewer button { height: 32px; padding: 0 16px; border: 0; border-radius: 8px; background: var(--mv-on-overlay); color: var(--mv-overlay-ink); font: inherit; font-weight: 500; cursor: pointer; }
`

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

export const createPicker = (deps: { onNotice: (text: string, tone: "info" | "error") => void; onChange: () => void }): Picker => {
  injectStyle("attachments", css)
  const button = el("button", "s-attach", t("attachments.attach"))
  button.type = "button"
  button.title = t("attachments.attachFiles", { max: maxFiles, size: maxFileBytes / 1024 / 1024 })
  button.setAttribute("aria-label", button.title)
  const input = el("input")
  input.type = "file"
  input.multiple = true
  input.hidden = true
  const list = el("div", "s-files")
  list.setAttribute("aria-label", t("attachments.attachedFiles"))
  list.append(input)
  const items = new Map<string, Item[]>()
  let current: string | null = null
  let counter = 0

  const render = () => {
    const shown = current ? (items.get(current) ?? []) : []
    list.replaceChildren(
      input,
      ...shown.map((item) => {
        const chip = el("span", `s-chip ${item.state}`)
        chip.append(el("span", "s-chip-name", item.name), el("span", "s-chip-size", item.state === "uploading" ? t("attachments.uploading") : sizeLabel(item.size)))
        const remove = el("button", "", "×")
        remove.type = "button"
        remove.title = t("attachments.remove", { name: item.name })
        remove.setAttribute("aria-label", remove.title)
        remove.addEventListener("click", () => {
          const node = current
          if (!node) return
          items.set(node, (items.get(node) ?? []).filter((other) => other.key !== item.key))
          render()
          deps.onChange()
        })
        chip.append(remove)
        return chip
      }),
    )
  }

  const upload = async (node: string, file: File) => {
    const item: Item = { key: ++counter, name: file.name, size: file.size, state: "uploading" }
    items.set(node, [...(items.get(node) ?? []), item])
    render()
    deps.onChange()
    try {
      const response = await fetch(`/files?${new URLSearchParams({ name: file.name }).toString()}`, {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      })
      const body = (await response.json().catch(() => ({}))) as Partial<Attachment> & { error?: string }
      if (!response.ok || !body.ref || !body.name || !body.mime) throw new Error(body.error ?? t("attachments.errorStatus", { status: response.status }))
      item.state = "ready"
      item.attachment = { ref: body.ref, name: body.name, mime: body.mime }
    } catch (error) {
      items.set(node, (items.get(node) ?? []).filter((other) => other.key !== item.key))
      deps.onNotice(t("attachments.notAttached", { name: file.name, reason: (error as Error).message }), "error")
    }
    render()
    deps.onChange()
  }

  button.addEventListener("click", () => input.click())
  const add = (files: File[]) => {
    const node = current
    if (!node || files.length === 0) return
    const { accepted, refused } = checkFiles((items.get(node) ?? []).length, files)
    if (refused.length > 0) deps.onNotice(refused.join(" "), "error")
    accepted.forEach((index) => void upload(node, files[index]!))
  }
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])]
    input.value = ""
    add(files)
  })

  return {
    button,
    list,
    show: (id) => {
      current = id
      render()
    },
    ready: (id) => (items.get(id) ?? []).flatMap((item) => (item.attachment ? [item.attachment] : [])),
    busy: (id) => (items.get(id) ?? []).some((item) => item.state === "uploading"),
    clear: (id, sent) => {
      const refs = new Set(sent.map((attachment) => attachment.ref))
      items.set(id, (items.get(id) ?? []).filter((item) => !item.attachment || !refs.has(item.attachment.ref)))
      if (id === current) render()
    },
    setEnabled: (enabled) => {
      button.disabled = !enabled
    },
    enabled: () => !button.disabled,
    add,
  }
}

export type Viewer = { element: HTMLElement; open: (attachment: Attachment) => void; close: () => void }

export const createViewer = (): Viewer => {
  injectStyle("attachments", css)
  const element = el("div", "s-viewer")
  element.hidden = true
  element.setAttribute("role", "dialog")
  element.setAttribute("aria-label", t("attachments.enlargedImage"))
  const image = el("img")
  const bar = el("div", "s-viewer-bar")
  const name = el("span")
  const link = el("a", "", t("attachments.openInTab"))
  link.target = "_blank"
  link.rel = "noopener"
  const shut = el("button", "", t("attachments.closeEsc"))
  shut.type = "button"
  bar.append(name, link, shut)
  element.append(image, bar)
  let back: HTMLElement | null = null
  const close = () => {
    if (element.hidden) return
    element.hidden = true
    image.removeAttribute("src")
    back?.focus({ preventScroll: true })
  }
  shut.addEventListener("click", close)
  image.addEventListener("click", close)
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    close()
  })
  return {
    element,
    open: (attachment) => {
      back = document.activeElement instanceof HTMLElement ? document.activeElement : null
      image.src = fileUrl(attachment)
      image.alt = attachment.name
      name.textContent = attachment.name
      link.href = fileUrl(attachment)
      element.hidden = false
      shut.focus({ preventScroll: true })
    },
    close,
  }
}

export const attachmentsView = (attachments: Attachment[], open: (attachment: Attachment) => void): HTMLElement => {
  const box = el("div", "s-attachments")
  for (const attachment of attachments) {
    if (isImage(attachment)) {
      const thumb = el("button", "s-thumb")
      thumb.type = "button"
      thumb.title = t("attachments.enlarge", { name: attachment.name })
      thumb.setAttribute("aria-label", thumb.title)
      const image = el("img")
      image.src = fileUrl(attachment)
      image.alt = attachment.name
      image.loading = "lazy"
      thumb.append(image)
      thumb.addEventListener("click", () => open(attachment))
      box.append(thumb)
    } else {
      const link = el("a", "s-file", attachment.name)
      link.title = t("attachments.download", { name: attachment.name })
      link.href = fileUrl(attachment)
      link.download = attachment.name
      box.append(link)
    }
  }
  return box
}

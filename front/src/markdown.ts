import { highlight, maxHighlight, splitLines } from "./highlight"
import { t } from "./i18n"

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "path"; path: string; children: Inline[] }
  | { type: "break" }

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "code"; text: string; lang?: string }
  | { type: "quote"; children: Block[] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][]; source: string }
  | { type: "rule" }

export const maxDepth = 12
const maxColumns = 50
const maxRows = 500

const fence = /^ {0,3}(`{3,}|~{3,})/
const heading = /^ {0,3}#{1,6}(?:[ \t]+(.*))?$/
const rule = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const quote = /^ {0,3}> ?/
const item = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/

export const safeHref = (href: string): string | null => {
  const trimmed = href.trim()
  return /^(https?:\/\/|mailto:)[^\s]+$/i.test(trimmed) ? trimmed : null
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

export const linkTarget = (href: string): { type: "link"; href: string } | { type: "path"; path: string } | null => {
  const trimmed = href.trim()
  const web = safeHref(trimmed)
  if (web) return { type: "link", href: web }
  if (/^file:\/\//i.test(trimmed)) {
    const rest = decoded(trimmed.replace(/^file:\/\//i, ""))
    const local = rest.startsWith("/") || /^localhost\//i.test(rest) ? rest.replace(/^localhost/i, "") : `//${rest}`
    return { type: "path", path: /^\/[a-z]:[\\/]/i.test(local) ? local.slice(1) : local || "/" }
  }
  if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("#") || (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed))) return null
  return { type: "path", path: decoded(trimmed) }
}

const splitRow = (line: string): string[] => {
  const body = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "")
  return body.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"))
}

const separatorWidth = (line: string): number => {
  if (!line.includes("-")) return 0
  const parts = splitRow(line)
  return parts.every((part) => /^:?-+:?$/.test(part)) ? parts.length : 0
}

const tableStart = (line: string, next: string | undefined): boolean => {
  if (!line.includes("|") || next === undefined) return false
  const width = separatorWidth(next)
  return width > 0 && width <= maxColumns && splitRow(line).length === width
}

const pushText = (out: Inline[], text: string) => {
  if (text === "") return
  const last = out.at(-1)
  if (last?.type === "text") out[out.length - 1] = { type: "text", text: last.text + text }
  else out.push({ type: "text", text })
}

const trimUrl = (url: string): string => {
  let open = 0
  let shut = 0
  for (const char of url) {
    if (char === "(") open += 1
    else if (char === ")") shut += 1
  }
  let end = url.length
  for (;;) {
    const last = url[end - 1]!
    if (/[.,;:!?'"\]]/.test(last)) end -= 1
    else if (last === ")" && open < shut) {
      end -= 1
      shut -= 1
    } else return url.slice(0, end)
  }
}

const wordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char)
const space = (char: string | undefined) => char === undefined || /\s/.test(char)

export const parseInline = (source: string, depth = 0, links = true): Inline[] => {
  const out: Inline[] = []
  const failed = new Map<string, number>()
  let i = 0
  let plain = ""
  const flush = () => {
    pushText(out, plain)
    plain = ""
  }
  const escaped = (position: number) => {
    let count = 0
    for (let k = position - 1; k >= 0 && source[k] === "\\"; k -= 1) count += 1
    return count % 2 === 1
  }
  const remembered = (key: string, from: number) => (failed.get(key) ?? Infinity) <= from
  const forget = (key: string, from: number) => failed.set(key, Math.min(failed.get(key) ?? Infinity, from))
  const closeTicks = (length: number, from: number): number => {
    const key = `\`${length}`
    if (remembered(key, from)) return -1
    const runs = /`+/g
    runs.lastIndex = from
    for (let run = runs.exec(source); run; run = runs.exec(source)) if (run[0].length === length) return run.index
    forget(key, from)
    return -1
  }
  const closeMarker = (marker: string, from: number): number => {
    if (remembered(marker, from)) return -1
    const char = marker[0]!
    for (let close = source.indexOf(marker, from); close >= 0; close = source.indexOf(marker, close + 1)) {
      const next = source[close + marker.length]
      if (escaped(close) || source[close - 1] === char || next === char || space(source[close - 1])) continue
      if (char === "_" && wordChar(next)) continue
      return close
    }
    forget(marker, from)
    return -1
  }
  const link = (start: number): { label: string; href: string; end: number } | null => {
    let k = start + 1
    while (k < source.length && source[k] !== "]") {
      if (source[k] === "[" || source[k] === "\n") return null
      k += source[k] === "\\" ? 2 : 1
    }
    if (source[k] !== "]" || source[k + 1] !== "(") return null
    let j = k + 2
    while (source[j] === " ") j += 1
    const from = j
    if (source[j] === "<") {
      let close = j + 1
      while (close < source.length && close - j < 2048 && !"<>\n".includes(source[close]!)) close += source[close] === "\\" ? 2 : 1
      if (source[close] !== ">") return null
      j = close + 1
    } else
      for (let level = 0; j < source.length && !space(source[j]); j += 1) {
        if (source[j] === "(") level += 1
        else if (source[j] === ")") {
          if (level === 0) break
          level -= 1
        }
      }
    const href = source.slice(from, j).replace(/^<(.*)>$/, "$1")
    while (source[j] === " ") j += 1
    if (source[j] === '"') {
      const quoteEnd = source.indexOf('"', j + 1)
      if (quoteEnd < 0) return null
      j = quoteEnd + 1
      while (source[j] === " ") j += 1
    }
    return source[j] === ")" ? { label: source.slice(start + 1, k), href, end: j + 1 } : null
  }
  const bareUrl = /https?:\/\/[^\s<>]+/y
  while (i < source.length) {
    const char = source[i]!
    if (char === "\\" && i + 1 < source.length && /[\\`*_[\]()#+\-.!|>~]/.test(source[i + 1]!)) {
      plain += source[i + 1]
      i += 2
      continue
    }
    if (char === "\n") {
      flush()
      out.push({ type: "break" })
      i += 1
      continue
    }
    if (char === "`") {
      let length = 1
      while (source[i + length] === "`") length += 1
      const close = closeTicks(length, i + length)
      if (close >= 0) {
        flush()
        out.push({ type: "code", text: source.slice(i + length, close).replace(/\n/g, " ").replace(/^ (.+) $/, "$1") })
        i = close + length
      } else {
        plain += "`".repeat(length)
        i += length
      }
      continue
    }
    if (char === "[" && links && depth < maxDepth) {
      const found = link(i)
      const target = found ? linkTarget(found.href) : null
      if (found && target) {
        flush()
        const children = parseInline(found.label, depth + 1, false)
        const shown = children.length > 0 ? children : [{ type: "text" as const, text: target.type === "link" ? target.href : target.path }]
        out.push(target.type === "link" ? { type: "link", href: target.href, children: shown } : { type: "path", path: target.path, children: shown })
        i = found.end
        continue
      }
    }
    if ((char === "h" || char === "H") && links && (i === 0 || /[\s(]/.test(source[i - 1]!))) {
      bareUrl.lastIndex = i
      const url = bareUrl.exec(source)
      const href = url ? trimUrl(url[0]) : ""
      if (href.length > "https://".length) {
        flush()
        out.push({ type: "link", href, children: [{ type: "text", text: href }] })
        i += href.length
        continue
      }
    }
    if (char === "*" || char === "_") {
      let length = 1
      while (source[i + length] === char) length += 1
      const marker = char.repeat(length)
      const opens = length <= 3 && depth < maxDepth && !space(source[i + length]) && (char === "*" || !wordChar(source[i - 1]))
      const close = opens ? closeMarker(marker, i + length) : -1
      if (close >= 0) {
        flush()
        const inner = parseInline(source.slice(i + length, close), depth + 1, links)
        out.push(
          length === 1
            ? { type: "em", children: inner }
            : length === 2
              ? { type: "strong", children: inner }
              : { type: "strong", children: [{ type: "em", children: inner }] },
        )
        i = close + length
      } else {
        plain += marker
        i += length
      }
      continue
    }
    plain += char
    i += 1
  }
  flush()
  return out
}

const structural = (line: string) => line.replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, "    "))

const indentOf = (line: string) => line.length - line.trimStart().length

const startsBlock = (line: string, next: string | undefined): boolean =>
  fence.test(line) || heading.test(line) || rule.test(line) || quote.test(line) || item.test(line) || tableStart(line, next)

const withoutClosingHashes = (text: string): string => {
  let start = text.length
  while (start > 0 && text[start - 1] === "#") start -= 1
  if (start === text.length) return text
  const before = text.slice(0, start)
  return before === "" || /\s$/.test(before) ? before.trimEnd() : text
}

const isOrdered = (marker: string) => /\d/.test(marker)

export const parseMarkdown = (source: string, depth = 0): Block[] => {
  if (depth >= maxDepth) return source.trim() === "" ? [] : [{ type: "paragraph", children: parseInline(source.trim(), maxDepth) }]
  const raw = source.replace(/\r\n?/g, "\n").split("\n")
  const lines = raw.map(structural)
  const nextFilled = (from: number) => {
    for (let k = from; k < lines.length; k += 1) if (lines[k]!.trim() !== "") return k
    return -1
  }
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === "") {
      i += 1
      continue
    }
    const opened = fence.exec(line)
    if (opened) {
      const marker = opened[1]!
      const indent = indentOf(line)
      const closing = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`)
      const strip = new RegExp(`^ {0,${indent}}`)
      const body: string[] = []
      i += 1
      while (i < lines.length && !closing.test(lines[i]!)) {
        body.push(raw[i]!.replace(strip, ""))
        i += 1
      }
      i += 1
      const lang = line.slice(line.indexOf(marker) + marker.length).trim().split(/\s+/)[0]?.toLowerCase() ?? ""
      blocks.push({ type: "code", text: body.join("\n"), ...(lang ? { lang } : {}) })
      continue
    }
    const title = heading.exec(line)
    if (title) {
      blocks.push({ type: "heading", children: parseInline(withoutClosingHashes((title[1] ?? "").trimEnd())) })
      i += 1
      continue
    }
    if (rule.test(line)) {
      blocks.push({ type: "rule" })
      i += 1
      continue
    }
    if (quote.test(line)) {
      const body: string[] = []
      while (i < lines.length && lines[i]!.trim() !== "" && (quote.test(lines[i]!) || !startsBlock(lines[i]!, lines[i + 1]))) {
        body.push(lines[i]!.replace(quote, ""))
        i += 1
      }
      blocks.push({ type: "quote", children: parseMarkdown(body.join("\n"), depth + 1) })
      continue
    }
    const first = item.exec(line)
    if (first) {
      const base = first[1]!.length
      const ordered = isOrdered(first[2]!)
      const items: Block[][] = []
      while (i < lines.length) {
        const current = lines[i]!
        const head = item.exec(current)
        if (!head || rule.test(current) || head[1]!.length !== base || isOrdered(head[2]!) !== ordered) break
        const gap = head[3]!.length
        const width = base + head[2]!.length + (gap >= 1 && gap <= 4 ? gap : 1)
        const body = [head[4]!]
        i += 1
        while (i < lines.length) {
          const next = lines[i]!
          if (next.trim() === "") {
            const k = nextFilled(i)
            if (k < 0 || indentOf(lines[k]!) < width) break
            for (; i < k; i += 1) body.push("")
            continue
          }
          if (indentOf(next) >= width) {
            body.push(next.slice(width))
            i += 1
            continue
          }
          if (startsBlock(next, lines[i + 1])) break
          body.push(next.trim())
          i += 1
        }
        items.push(parseMarkdown(body.join("\n"), depth + 1))
        if (i < lines.length && lines[i]!.trim() === "") {
          const k = nextFilled(i)
          const again = k < 0 ? null : item.exec(lines[k]!)
          if (!again || again[1]!.length !== base || rule.test(lines[k]!)) break
          i = k
        }
      }
      blocks.push({ type: "list", ordered, start: ordered ? Number(/\d+/.exec(first[2]!)![0]) : 1, items })
      continue
    }
    if (tableStart(line, lines[i + 1])) {
      const head = splitRow(line)
      const from = i
      i += 2
      const rows: Inline[][][] = []
      while (i < lines.length && rows.length < maxRows && lines[i]!.trim() !== "" && lines[i]!.includes("|") && !startsBlock(lines[i]!, lines[i + 1])) {
        const row = splitRow(lines[i]!)
        rows.push(head.map((_, index) => parseInline(row[index] ?? "")))
        i += 1
      }
      blocks.push({ type: "table", head: head.map((cell) => parseInline(cell)), rows, source: raw.slice(from, i).join("\n") })
      continue
    }
    const body = [line.trim()]
    i += 1
    while (i < lines.length && lines[i]!.trim() !== "" && !startsBlock(lines[i]!, lines[i + 1])) {
      body.push(lines[i]!.trim())
      i += 1
    }
    blocks.push({ type: "paragraph", children: parseInline(body.join("\n")) })
  }
  return blocks
}

const appendAll = (parent: Node, nodes: Node[]) => {
  for (const node of nodes) parent.appendChild(node)
}

const inlineNodes = (doc: Document, inlines: Inline[]): Node[] =>
  inlines.map((inline): Node => {
    switch (inline.type) {
      case "text":
        return doc.createTextNode(inline.text)
      case "break":
        return doc.createElement("br")
      case "code": {
        const code = doc.createElement("code")
        code.textContent = inline.text
        return code
      }
      case "link": {
        const anchor = doc.createElement("a")
        anchor.href = inline.href
        anchor.target = "_blank"
        anchor.rel = "noopener noreferrer"
        appendAll(anchor, inlineNodes(doc, inline.children))
        return anchor
      }
      case "path": {
        const button = doc.createElement("button")
        button.className = "md-path"
        button.type = "button"
        button.setAttribute("data-path", inline.path)
        button.setAttribute("aria-expanded", "false")
        button.title = inline.path
        appendAll(button, inlineNodes(doc, inline.children))
        return button
      }
      default: {
        const element = doc.createElement(inline.type)
        appendAll(element, inlineNodes(doc, inline.children))
        return element
      }
    }
  })

export const maxLines = 1000

const action = (doc: Document, kind: "wrap" | "copy", label: string, pressed?: boolean): HTMLElement => {
  const button = doc.createElement("button")
  button.className = "md-act"
  button.setAttribute("type", "button")
  button.setAttribute("data-md", kind)
  button.setAttribute("aria-label", label)
  button.setAttribute("title", label)
  if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed))
  return button
}

const blockNodes = (doc: Document, blocks: Block[]): Node[] =>
  blocks.map((block): Node => {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const element = doc.createElement(block.type === "paragraph" ? "p" : "h4")
        appendAll(element, inlineNodes(doc, block.children))
        return element
      }
      case "code": {
        const box = doc.createElement("div")
        box.className = "md-code"
        const head = doc.createElement("div")
        head.className = "md-head"
        if (block.lang) {
          const label = doc.createElement("span")
          label.className = "md-lang"
          label.textContent = block.lang
          head.appendChild(label)
        }
        const wraps = wrapsCode(block)
        head.appendChild(action(doc, "wrap", t("markdown.wrapLines"), wraps))
        head.appendChild(action(doc, "copy", t("markdown.copyCode")))
        const pre = doc.createElement("pre")
        if (wraps) pre.className = "wrap"
        const code = doc.createElement("code")
        const lines = splitLines(block.text.length > maxHighlight ? [] : highlight(block.text, block.lang))
        if (block.text.length > maxHighlight || lines.length > maxLines) code.textContent = block.text
        else for (const line of lines) {
          const row = doc.createElement("span")
          row.className = "ln"
          for (const token of line) {
            if (token.kind === "plain") row.appendChild(doc.createTextNode(token.text))
            else {
              const part = doc.createElement("span")
              part.className = `tk-${token.kind}`
              part.textContent = token.text
              row.appendChild(part)
            }
          }
          code.appendChild(row)
        }
        pre.appendChild(code)
        box.appendChild(head)
        box.appendChild(pre)
        return box
      }
      case "quote": {
        const element = doc.createElement("blockquote")
        appendAll(element, blockNodes(doc, block.children))
        return element
      }
      case "rule":
        return doc.createElement("hr")
      case "list": {
        const list = doc.createElement(block.ordered ? "ol" : "ul")
        if (block.ordered && block.start !== 1) list.setAttribute("start", String(block.start))
        for (const entry of block.items) {
          const li = doc.createElement("li")
          appendAll(li, blockNodes(doc, entry))
          list.appendChild(li)
        }
        return list
      }
      case "table": {
        const box = doc.createElement("div")
        box.className = "md-tbl"
        box.setAttribute("data-source", block.source)
        const head = doc.createElement("div")
        head.className = "md-head"
        head.appendChild(action(doc, "wrap", t("markdown.wrapLines"), true))
        head.appendChild(action(doc, "copy", t("markdown.copyTableMarkdown")))
        box.appendChild(head)
        const wrap = doc.createElement("div")
        wrap.className = "md-table"
        wrap.setAttribute("tabindex", "0")
        wrap.setAttribute("role", "region")
        wrap.setAttribute("aria-label", t("markdown.table"))
        const table = doc.createElement("table")
        const headRow = doc.createElement("tr")
        for (const cell of block.head) {
          const th = doc.createElement("th")
          appendAll(th, inlineNodes(doc, cell))
          headRow.appendChild(th)
        }
        const thead = doc.createElement("thead")
        thead.appendChild(headRow)
        const tbody = doc.createElement("tbody")
        for (const row of block.rows) {
          const tr = doc.createElement("tr")
          for (const cell of row) {
            const td = doc.createElement("td")
            appendAll(td, inlineNodes(doc, cell))
            tr.appendChild(td)
          }
          tbody.appendChild(tr)
        }
        table.appendChild(thead)
        table.appendChild(tbody)
        wrap.appendChild(table)
        box.appendChild(wrap)
        return box
      }
    }
  })

const codeLanguages = new Set(["js", "javascript", "jsx", "ts", "typescript", "tsx", "json", "sh", "bash", "zsh", "shell", "console", "python", "py", "go", "rust", "rs", "java", "kotlin", "swift", "c", "cpp", "h", "cs", "ruby", "rb", "php", "css", "scss", "html", "xml", "sql", "yaml", "yml", "toml", "ini", "diff", "dockerfile", "make", "makefile", "lua", "elixir", "ex", "clojure", "clj", "haskell", "hs", "scala", "dart", "r"])

export const wrapsCode = (block: { text: string; lang?: string }): boolean =>
  !block.lang || !codeLanguages.has(block.lang) || block.text.split("\n").some((line) => line.length > 160)

export const copyText = async (text: string, near: Element): Promise<boolean> => {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.setAttribute("aria-hidden", "true")
  area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0"
  ;(near.parentElement ?? document.body).append(area)
  area.select()
  let copied = false
  try {
    copied = document.execCommand("copy")
  } catch {}
  area.remove()
  focused?.focus({ preventScroll: true })
  return copied
}

export const markdownClick = (target: EventTarget | null): boolean => {
  const path = target instanceof Element ? target.closest<HTMLButtonElement>(".s-md .md-path") : null
  if (path) {
    const open = path.getAttribute("aria-expanded") !== "true"
    path.setAttribute("aria-expanded", String(open))
    if (open) {
      const full = path.ownerDocument.createElement("span")
      full.className = "md-path-full"
      full.textContent = path.title
      path.after(full)
    } else if (path.nextElementSibling?.classList.contains("md-path-full")) path.nextElementSibling.remove()
    return true
  }
  const button = target instanceof Element ? target.closest<HTMLButtonElement>(".s-md .md-act") : null
  const box = button?.closest(".md-code, .md-tbl")
  if (!button || !box) return false
  if (button.dataset.md === "wrap") {
    const on = button.getAttribute("aria-pressed") !== "true"
    button.setAttribute("aria-pressed", String(on))
    if (box.classList.contains("md-code")) box.querySelector("pre")?.classList.toggle("wrap", on)
    else box.classList.toggle("nowrap", !on)
    return true
  }
  const lines = [...box.querySelectorAll(".ln")]
  const text = !box.classList.contains("md-code") ? box.getAttribute("data-source") ?? "" : lines.length > 0 ? lines.map((line) => line.textContent ?? "").join("\n") : box.querySelector("code")?.textContent ?? ""
  const label = button.getAttribute("aria-label") ?? ""
  void copyText(text, button).then((copied) => {
    button.dataset.done = copied ? "ok" : "fail"
    button.title = copied ? t("markdown.copied") : t("markdown.copyFailed")
    button.setAttribute("aria-label", button.title)
    window.setTimeout(() => {
      delete button.dataset.done
      button.title = label
      button.setAttribute("aria-label", label)
    }, 1600)
  })
  return true
}

export const renderMarkdown = (doc: Document, text: string): DocumentFragment => {
  const fragment = doc.createDocumentFragment()
  try {
    appendAll(fragment, blockNodes(doc, parseMarkdown(text)))
  } catch {
    const fallback = doc.createDocumentFragment()
    const plain = doc.createElement("p")
    plain.className = "md-plain"
    plain.appendChild(doc.createTextNode(text))
    fallback.appendChild(plain)
    return fallback
  }
  return fragment
}

export const markdownCss = `
.s-md { white-space: normal; }
.s-md > :first-child { margin-top: 0; }
.s-md > :last-child { margin-bottom: 0; }
.s-md p, .s-md ul, .s-md ol, .s-md blockquote, .s-md .md-code, .s-md .md-tbl, .s-md hr { margin: 0 0 var(--md-gap, 16px); }
.s-md h4 { margin: 24px 0 8px; font-size: inherit; line-height: inherit; font-weight: 500; letter-spacing: normal; text-transform: none; color: inherit; }
.s-md > h4:first-child { margin-top: 0; }
.s-md strong { font-weight: 500; color: var(--mv-ink); }
.s-md ul, .s-md ol { padding-left: 24px; }
.s-md li > p, .s-md li > ul, .s-md li > ol { margin: 0; }
.s-md li + li { margin-top: var(--md-item, 4px); }
.s-md li::marker { color: var(--mv-muted); }
.s-md a { color: var(--mv-link); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
.s-md .md-path { display: inline; margin: 0; padding: 0; border: 0; background: none; font: inherit; color: var(--mv-link); text-align: inherit; text-decoration: underline dotted; text-underline-offset: 2px; overflow-wrap: anywhere; cursor: pointer; }
.s-md .md-path:focus-visible { outline: 2px solid var(--mv-link); outline-offset: 1px; border-radius: 2px; }
.s-md .md-path-full { margin-left: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85em; color: var(--mv-muted, inherit); overflow-wrap: anywhere; }
.s-md code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .875em; }
.s-md :not(pre) > code { padding: 1px 6px; border-radius: 6px; background: var(--mv-code-bg); color: var(--mv-code-ink); overflow-wrap: anywhere; }
.s-md a > code { color: inherit; }
.s-md .md-code, .s-md .md-tbl { min-width: 0; }
.s-md .md-code { border: 1px solid var(--mv-line); border-radius: 8px; background: var(--mv-code-bg); overflow: hidden; }
.s-md .md-head { display: flex; align-items: center; justify-content: flex-end; gap: 4px; min-height: 32px; }
.s-md .md-code .md-head { padding: 0 4px 0 16px; }
.s-md .md-tbl .md-head { min-height: 24px; margin-bottom: 4px; }
.s-md .md-lang { margin-right: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--fs-1, 12px); line-height: var(--lh-1, 16px); color: var(--mv-muted); }
.s-stream .md-act { display: none; }
.s-md .md-act { flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--mv-muted); cursor: pointer; display: grid; place-items: center; }
.s-md .md-act::before { content: ""; width: 16px; height: 16px; background: currentColor; -webkit-mask: var(--icon) center / 16px no-repeat; mask: var(--icon) center / 16px no-repeat; }
.s-md .md-act[data-md="copy"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='5.5' y='5.5' width='8' height='8' rx='1.5'/%3E%3Cpath d='M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2'/%3E%3C/svg%3E"); }
.s-md .md-act[data-md="wrap"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8.5M2.5 12h3'/%3E%3Cpath d='M10 10.5 8.5 12l1.5 1.5'/%3E%3C/svg%3E"); }
.s-md .md-act[data-done="ok"] { --icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3.5 8.5 3 3 6-7'/%3E%3C/svg%3E"); color: var(--mv-ink); }
.s-md .md-act[aria-pressed="true"] { color: var(--mv-ink); background: var(--mv-hover); }
.s-md .md-act:hover { color: var(--mv-ink); background: var(--mv-hover); }
.s-md .md-act:focus-visible { outline: 2px solid var(--mv-link); outline-offset: 1px; }
.s-md pre { margin: 0; padding: 4px 16px 12px 0; font-size: var(--fs-1, 13px); line-height: 20px; overflow-x: auto; white-space: pre; counter-reset: ln; }
.s-md pre code { display: block; width: max-content; min-width: 100%; font-size: inherit; }
.s-md pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; overflow-x: visible; }
.s-md pre.wrap code { width: auto; }
.s-md pre code:not(:has(.ln)) { padding-left: 16px; }
.s-md .ln { display: block; position: relative; min-height: 20px; padding-left: 48px; }
.s-md .ln::before { counter-increment: ln; content: counter(ln); position: absolute; left: 0; width: 32px; text-align: right; color: var(--mv-faint); -webkit-user-select: none; user-select: none; }
.s-md .tk-keyword { color: var(--mv-tk-keyword); }
.s-md .tk-string { color: var(--mv-tk-string); }
.s-md .tk-number { color: var(--mv-tk-number); }
.s-md .tk-comment { color: var(--mv-muted); font-style: italic; }
.s-md .tk-command { color: var(--mv-tk-command); font-weight: 500; }
.s-md blockquote { padding-left: 16px; border-left: 3px solid var(--mv-line); color: var(--mv-muted); }
.s-md hr { border: 0; border-top: 1px solid var(--mv-line); }
.s-md .md-table { overflow-x: auto; max-width: 100%; border: 1px solid var(--mv-line); border-radius: 8px; }
.s-md .md-table:focus-visible { outline: 2px solid var(--mv-link); outline-offset: 1px; }
.s-md .md-plain { white-space: pre-wrap; }
.s-md .md-table, .s-md pre:not(.wrap) { --fade: var(--mv-surface); --edge: color-mix(in srgb, var(--mv-ink) 30%, transparent);
  background: linear-gradient(to right, var(--fade) 40%, transparent) left center / 32px 100% no-repeat local, linear-gradient(to left, var(--fade) 40%, transparent) right center / 32px 100% no-repeat local,
    radial-gradient(farthest-side at 0 50%, var(--edge), transparent) left center / 12px 100% no-repeat scroll, radial-gradient(farthest-side at 100% 50%, var(--edge), transparent) right center / 12px 100% no-repeat scroll; }
.s-md pre:not(.wrap) { --fade: color-mix(in srgb, var(--mv-ink) 8%, var(--mv-surface)); }
.from-user .s-md .md-table { --fade: var(--raised, var(--mv-surface)); }
.from-user .s-md pre:not(.wrap) { --fade: color-mix(in srgb, var(--mv-ink) 8%, var(--raised, var(--mv-surface))); }
.s-md pre, .s-md .md-table { scrollbar-width: thin; scrollbar-color: var(--mv-muted) transparent; }
.s-md pre::-webkit-scrollbar, .s-md .md-table::-webkit-scrollbar { height: 8px; }
.s-md pre::-webkit-scrollbar-track, .s-md .md-table::-webkit-scrollbar-track { background: transparent; }
.s-md pre::-webkit-scrollbar-thumb, .s-md .md-table::-webkit-scrollbar-thumb { border: 2px solid transparent; border-radius: 4px; background: var(--mv-muted) padding-box; }
.s-md table { width: 100%; border-collapse: collapse; overflow-wrap: normal; word-break: normal; font-size: var(--fs-2, 14px); line-height: var(--lh-2, 20px); }
.s-md .nowrap table { width: max-content; min-width: 100%; }
.s-md .nowrap th, .s-md .nowrap td { white-space: nowrap; }
.s-md th, .s-md td { min-width: 64px; overflow-wrap: break-word; padding: 12px 16px; border: 0; border-bottom: 1px solid var(--mv-line); text-align: left; vertical-align: middle; }
.s-md th + th, .s-md td + td { border-left: 1px solid var(--mv-line); }
.s-md th { font-weight: 500; color: inherit; background: var(--mv-soft); }
.s-md tr:last-child td { border-bottom: 0; }
`

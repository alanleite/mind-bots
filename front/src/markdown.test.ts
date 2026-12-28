import { expect, test } from "bun:test"
import { linkTarget, maxLines, parseInline, parseMarkdown, renderMarkdown, safeHref, wrapsCode, type Block } from "./markdown"

const text = (value: string) => ({ type: "text" as const, text: value })

test("headings of any level become the same heading block, without scale", () => {
  expect(parseMarkdown("# Um\n### Três\n###### Seis ##")).toEqual([
    { type: "heading", children: [text("Um")] },
    { type: "heading", children: [text("Três")] },
    { type: "heading", children: [text("Seis")] },
  ])
  expect(parseMarkdown("#sem espaço")).toEqual([{ type: "paragraph", children: [text("#sem espaço")] }])
})

test("bold, italic, inline code and links", () => {
  expect(parseInline("um **forte** e *leve* e _também_ com `x = 1`")).toEqual([
    text("um "),
    { type: "strong", children: [text("forte")] },
    text(" e "),
    { type: "em", children: [text("leve")] },
    text(" e "),
    { type: "em", children: [text("também")] },
    text(" com "),
    { type: "code", text: "x = 1" },
  ])
  expect(parseInline("veja [a doc](https://exemplo.com/a) e https://exemplo.com/b.")).toEqual([
    text("veja "),
    { type: "link", href: "https://exemplo.com/a", children: [text("a doc")] },
    text(" e "),
    { type: "link", href: "https://exemplo.com/b", children: [text("https://exemplo.com/b")] },
    text("."),
  ])
  expect(parseInline("nome_de_arquivo_longo.ts e 2 * 3 * 4")).toEqual([text("nome_de_arquivo_longo.ts e 2 * 3 * 4")])
  expect(parseInline("**negrito com *itálico* dentro**")).toEqual([
    { type: "strong", children: [text("negrito com "), { type: "em", children: [text("itálico")] }, text(" dentro")] },
  ])
  expect(parseInline("linha 1\nlinha 2")).toEqual([text("linha 1"), { type: "break" }, text("linha 2")])
  expect(parseInline("\\*não é itálico\\*")).toEqual([text("*não é itálico*")])
})

test("lists, nested lists, numbered lists, quote, rule and table", () => {
  const blocks = parseMarkdown("- um\n- dois\n  - dois.a\n- três\n\n3. c\n4. d\n\n> citado\n> **forte**\n\n---\n\n| a | b |\n|---|:-:|\n| 1 | `x` |")
  expect(blocks).toEqual([
    {
      type: "list",
      ordered: false,
      start: 1,
      items: [
        [{ type: "paragraph", children: [text("um")] }],
        [
          { type: "paragraph", children: [text("dois")] },
          { type: "list", ordered: false, start: 1, items: [[{ type: "paragraph", children: [text("dois.a")] }]] },
        ],
        [{ type: "paragraph", children: [text("três")] }],
      ],
    },
    { type: "list", ordered: true, start: 3, items: [[{ type: "paragraph", children: [text("c")] }], [{ type: "paragraph", children: [text("d")] }]] },
    { type: "quote", children: [{ type: "paragraph", children: [text("citado"), { type: "break" }, { type: "strong", children: [text("forte")] }] }] },
    { type: "rule" },
    { type: "table", head: [[text("a")], [text("b")]], rows: [[[text("1")], [{ type: "code", text: "x" }]]], source: "| a | b |\n|---|:-:|\n| 1 | `x` |" },
  ] satisfies Block[])
})

test("a code block keeps the text as is, interpreting nothing", () => {
  expect(parseMarkdown("antes\n```ts\nconst a = **b**\n<b>x</b>\n```\ndepois")).toEqual([
    { type: "paragraph", children: [text("antes")] },
    { type: "code", text: "const a = **b**\n<b>x</b>", lang: "ts" },
    { type: "paragraph", children: [text("depois")] },
  ])
})

test("incomplete markdown, as it arrives gradually, does not break: unclosed block, unclosed bold, half a link", () => {
  expect(parseMarkdown("```js\nconst x = 1")).toEqual([{ type: "code", text: "const x = 1", lang: "js" }])
  expect(parseMarkdown("```")).toEqual([{ type: "code", text: "" }])
  expect(parseInline("**metade")).toEqual([text("**metade")])
  expect(parseInline("[texto](https://exem")).toEqual([text("[texto]("), { type: "link", href: "https://exem", children: [text("https://exem")] }])
  expect(parseInline("`aberto")).toEqual([text("`aberto")])
  const long = "# Título\n\n- **item** com `código` e [link](https://a.b)\n  - sub\n\n```py\nprint(1)\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> fim *x*"
  for (let cut = 0; cut <= long.length; cut += 1) expect(() => parseMarkdown(long.slice(0, cut))).not.toThrow()
})

test("malicious content: HTML stays text and only http, https and mailto links become links", () => {
  expect(parseMarkdown("<script>alert(1)</script> <img src=x onerror=alert(1)>")).toEqual([
    { type: "paragraph", children: [text("<script>alert(1)</script> <img src=x onerror=alert(1)>")] },
  ])
  expect(parseInline("[clique](javascript:alert(1))")).toEqual([text("[clique](javascript:alert(1))")])
  expect(parseInline("[x](data:text/html;base64,PHNjcmlwdD4=)")).toEqual([text("[x](data:text/html;base64,PHNjcmlwdD4=)")])
  expect(parseInline("[x](JaVaScRiPt:alert(1))")[0]).toEqual(text("[x](JaVaScRiPt:alert(1))"))
  expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c")
  expect(safeHref("vbscript:x")).toBeNull()
  expect(safeHref("//evil.com")).toBeNull()
})

test("review: links with parentheses, label that is a URL, exact-length backticks, triple emphasis and escaped mark", () => {
  expect(parseInline("[doc](https://example.org/wiki/Array_(data_type))")).toEqual([
    { type: "link", href: "https://example.org/wiki/Array_(data_type)", children: [text("doc")] },
  ])
  expect(parseInline("(veja https://example.org/a_(b))")).toEqual([text("(veja "), { type: "link", href: "https://example.org/a_(b)", children: [text("https://example.org/a_(b)")] }, text(")")])
  expect(parseInline("[https://a.b](https://c.d)")).toEqual([{ type: "link", href: "https://c.d", children: [text("https://a.b")] }])
  expect(parseInline("`a``b`")).toEqual([{ type: "code", text: "a``b" }])
  expect(parseInline("***ambos***")).toEqual([{ type: "strong", children: [{ type: "em", children: [text("ambos")] }] }])
  expect(parseInline("**antes \\** depois**")).toEqual([{ type: "strong", children: [text("antes ** depois")] }])
})

test("review: a tab inside a code block stays a tab; a list respects the content column; a divider does not become an item", () => {
  expect(parseMarkdown("```make\nall:\n\tgo build\n```")).toEqual([{ type: "code", text: "all:\n\tgo build", lang: "make" }])
  expect(parseMarkdown("10. Item\n\n   # Fora")).toEqual([
    { type: "list", ordered: true, start: 10, items: [[{ type: "paragraph", children: [text("Item")] }]] },
    { type: "heading", children: [text("Fora")] },
  ])
  expect(parseMarkdown("- a\n- - -\n- b").map((block) => block.type)).toEqual(["list", "rule", "list"])
})

test("review: a table requires a separator with the same number of columns and ends at another block", () => {
  expect(parseMarkdown("| a | b |\n|---|\n| 1 | 2 |").map((block) => block.type)).toEqual(["paragraph"])
  expect(parseMarkdown("a | b\n--- | ---\n# título | nota").map((block) => block.type)).toEqual(["table", "heading"])
})

const fast = (run: () => unknown) => {
  const started = performance.now()
  run()
  return performance.now() - started
}

test("review: hostile text does not overflow the stack or hang (nesting, unpaired emphasis, lists, tables, headings)", () => {
  expect(() => parseMarkdown(">".repeat(30_000) + "x")).not.toThrow()
  expect(() => parseMarkdown("- ".repeat(30_000) + "x")).not.toThrow()
  expect(() => parseInline("[".repeat(30_000) + "**".repeat(30_000))).not.toThrow()
  expect(fast(() => parseInline("_x ".repeat(20_000)))).toBeLessThan(500)
  expect(fast(() => parseInline("`a ".repeat(20_000)))).toBeLessThan(500)
  expect(fast(() => parseMarkdown("- x\n\n".repeat(20_000)))).toBeLessThan(1500)
  expect(fast(() => parseMarkdown("- x\n" + "\n".repeat(50_000) + "  y"))).toBeLessThan(500)
  expect(fast(() => parseMarkdown("a | b\n---|---" + " ".repeat(50_000) + "X"))).toBeLessThan(500)
  expect(fast(() => parseMarkdown("# a" + " ".repeat(50_000) + "b"))).toBeLessThan(500)
  expect(fast(() => parseMarkdown("# " + "#".repeat(50_000) + "x"))).toBeLessThan(500)
  expect(fast(() => parseInline("https://a" + ")".repeat(50_000)))).toBeLessThan(500)
  const wide = parseMarkdown(`|${" c |".repeat(300)}\n|${"---|".repeat(300)}\n${"| 1 |\n".repeat(300)}`)
  expect(wide.some((block) => block.type === "table")).toBe(false)
  const tall = parseMarkdown(`| a |\n|---|\n${"| 1 |\n".repeat(2_000)}`)
  expect(tall[0]!.type === "table" && tall[0]!.rows.length).toBe(500)
})

type Fake = { tag: string; attrs: Record<string, string>; children: Fake[]; text?: string }

const fakeDocument = () => {
  const node = (tag: string): Fake => {
    const self: Fake & Record<string, unknown> = {
      tag,
      attrs: {},
      children: [],
      appendChild: (child: Fake) => (self.children.push(child), child),
      setAttribute: (name: string, value: string) => (self.attrs[name] = value),
    }
    return new Proxy(self, {
      set: (target, key, value) => {
        if (key === "textContent") target.children = [{ tag: "#text", attrs: {}, children: [], text: String(value) }]
        else if (key === "innerHTML" || key === "outerHTML" || key === "insertAdjacentHTML") throw new Error("HTML must not be used")
        else target.attrs[String(key)] = String(value)
        return true
      },
    })
  }
  return {
    createElement: node,
    createDocumentFragment: () => node("#fragment"),
    createTextNode: (value: string): Fake => ({ tag: "#text", attrs: {}, children: [], text: value }),
  } as unknown as Document
}

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const flat = (fake: Fake): string =>
  fake.tag === "#text" ? escape(fake.text ?? "") : `<${fake.tag}${Object.entries(fake.attrs).map(([k, v]) => ` ${k}="${v}"`).join("")}>${fake.children.map(flat).join("")}</${fake.tag}>`

test("rendering builds elements from the tree: content HTML becomes text, only safe links, opened in a new tab", () => {
  const out = flat(renderMarkdown(fakeDocument(), "## Título\n**a** <b onclick=x>b</b> [ok](https://a.b) [mau](javascript:x)\n\n```\n<script>\n```") as unknown as Fake)
  expect(out).toBe(
    '<#fragment><h4>Título</h4><p><strong>a</strong> &lt;b onclick=x&gt;b&lt;/b&gt; <a href="https://a.b" target="_blank" rel="noopener noreferrer">ok</a> [mau](javascript:x)</p><div className="md-code"><div className="md-head"><button className="md-act" type="button" data-md="wrap" aria-label="Wrap lines" title="Wrap lines" aria-pressed="true"></button><button className="md-act" type="button" data-md="copy" aria-label="Copy code" title="Copy code"></button></div><pre className="wrap"><code><span className="ln">&lt;script&gt;</span></code></pre></div></#fragment>',
  )
})

test("rendering handles a paragraph with many lines without overflowing arguments", () => {
  expect(() => renderMarkdown(fakeDocument(), "x\n".repeat(200_000))).not.toThrow()
})

const realMessage = [
  "Notes on the weekend hiking plan:",
  "",
  "```trail-lang",
  "route = Stack([start, summit])",
  'start = Text("Trailhead")',
  'summit = Table(["Stop", "Hours"], [["Ridge", "2"], ["Lake", "1"]])',
  "```",
  "",
  "| Stop | Hours |",
  "| :--- | ---: |",
  "| Ridge | 2 |",
  "| Lake | 1 |",
  "",
  "Then we head back before dark.",
].join("\n")

test("a message with an unknown-language block and a table appears whole: text, code block, table and the text after", () => {
  const blocks = parseMarkdown(realMessage)
  expect(blocks.map((block) => block.type)).toEqual(["paragraph", "code", "table", "paragraph"])
  const out = flat(renderMarkdown(fakeDocument(), realMessage) as unknown as Fake)
  expect(out).toContain("Notes on the weekend hiking plan")
  expect(out).toContain("route = Stack([start, summit])")
  expect(out).toContain('Table(["Stop"')
  expect(out).toContain("<table>")
  expect(out).toContain("Ridge")
  expect(out).toContain("Then we head back before dark.")
})

test("if rendering fails on a message, it appears as plain text", () => {
  const broken = { ...fakeDocument(), createElement: (tag: string) => {
    if (tag === "table") throw new Error("quebrou")
    return (fakeDocument() as unknown as { createElement: (t: string) => unknown }).createElement(tag)
  } } as unknown as Document
  const out = flat(renderMarkdown(broken, realMessage) as unknown as Fake)
  expect(out).toContain('className="md-plain"')
  expect(out).toContain("Then we head back before dark.")
  expect(out).toContain("| Ridge | 2 |")
})

test("a block of unknown language or with a long line wraps; known code with normal lines keeps alignment", () => {
  const unknown = parseMarkdown(realMessage)[1]
  expect(unknown).toMatchObject({ type: "code", lang: "trail-lang" })
  expect(wrapsCode(unknown as { text: string; lang?: string })).toBe(true)
  expect(wrapsCode({ text: "const a = 1", lang: "ts" })).toBe(false)
  expect(wrapsCode({ text: "x".repeat(400), lang: "ts" })).toBe(true)
  expect(wrapsCode({ text: "terminal output" })).toBe(true)
  const out = flat(renderMarkdown(fakeDocument(), realMessage) as unknown as Fake)
  expect(out).toContain('<pre className="wrap">')
})

test("code block: language label, one line per element with highlighting, and a huge block becomes whole plain text", () => {
  const out = flat(renderMarkdown(fakeDocument(), "```bash\nls -a\n\necho 'oi'\n```") as unknown as Fake)
  expect(out).toContain('<span className="md-lang">bash</span>')
  expect(out).toContain('<span className="ln"><span className="tk-command">ls</span> -a</span><span className="ln"></span><span className="ln"><span className="tk-command">echo</span> <span className="tk-string">\'oi\'</span></span>')
  const big = Array.from({ length: maxLines + 1 }, (_, index) => `linha ${index}`).join("\n")
  const huge = flat(renderMarkdown(fakeDocument(), "```\n" + big + "\n```") as unknown as Fake)
  expect(huge).not.toContain('className="ln"')
  expect(huge).toContain(`linha ${maxLines}`)
})

test("a table carries its source markdown for copying, with wrap and copy actions", () => {
  const source = "| a | b |\n|---|---|\n| 1 | 2 |"
  const out = flat(renderMarkdown(fakeDocument(), source + "\n\ndepois") as unknown as Fake)
  expect(out).toContain(`<div className="md-tbl" data-source="${source}">`)
  expect(out).toContain('data-md="wrap" aria-label="Wrap lines" title="Wrap lines" aria-pressed="true"')
  expect(out).toContain('data-md="copy" aria-label="Copy table as markdown"')
})

test("a link to a path renders as a path, decoded, whatever its form; web links stay links and other schemes stay text", () => {
  const message = "O roteiro com prioridades e tickets do [charter](../team-vault/projects/Vendor%20Review/Vendor%20Review%20-%20Scope%20Charter.md) já serve quase como está."
  expect(parseInline(message)).toEqual([
    text("O roteiro com prioridades e tickets do "),
    { type: "path", path: "../team-vault/projects/Vendor Review/Vendor Review - Scope Charter.md", children: [text("charter")] },
    text(" já serve quase como está."),
  ])
  const path = (source: string) => (parseInline(source)[0] as { path?: string }).path
  expect(path("[a](./notes/a.md)")).toBe("./notes/a.md")
  expect(path("[a](notes/a.md)")).toBe("notes/a.md")
  expect(path("[a](/home/user/project/a.md:12)")).toBe("/home/user/project/a.md:12")
  expect(path("[a](~/notes/a.md)")).toBe("~/notes/a.md")
  expect(path("[a](file:///home/user/My%20Notes/a.md)")).toBe("/home/user/My Notes/a.md")
  expect(path("[a](<docs/My Notes/a (draft).md>)")).toBe("docs/My Notes/a (draft).md")
  expect(path("[a](docs/a_(draft).md)")).toBe("docs/a_(draft).md")
  expect(path("[a](C:\\work\\a.md)")).toBe("C:\\work\\a.md")
  expect(path("[a](docs/100%.md)")).toBe("docs/100%.md")
  expect(parseInline("[](docs/a.md)")).toEqual([{ type: "path", path: "docs/a.md", children: [text("docs/a.md")] }])
  expect(linkTarget("https://example.org/a%20b")).toEqual({ type: "link", href: "https://example.org/a%20b" })
  for (const unsafe of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.com", "#top", "ftp://x", ""]) expect(linkTarget(unsafe)).toBeNull()
})

test("a path link renders as a button that shows its path, never as an anchor", () => {
  const out = flat(renderMarkdown(fakeDocument(), "see [charter](../a%20b/c.md) and [site](https://example.org)") as unknown as Fake)
  expect(out).toBe('<#fragment><p>see <button className="md-path" type="button" data-path="../a b/c.md" aria-expanded="false" title="../a b/c.md">charter</button> and <a href="https://example.org" target="_blank" rel="noopener noreferrer">site</a></p></#fragment>')
})

test("an unclosed angle target stays text and never swallows a later link; file: keeps the server and drives", () => {
  expect(parseInline("[broken](<missing) then [site](<https://example.org>)")).toEqual([
    text("[broken](<missing) then "),
    { type: "link", href: "https://example.org", children: [text("site")] },
  ])
  const path = (source: string) => (parseInline(source)[0] as { path?: string }).path
  expect(path("[a](file://fileserver/share/a.md)")).toBe("//fileserver/share/a.md")
  expect(path("[a](file:///C:/work/a.md)")).toBe("C:/work/a.md")
  expect(path("[a](file://localhost/etc/hosts)")).toBe("/etc/hosts")
  const started = performance.now()
  parseInline(`[a](<${"x".repeat(200_000)}`)
  expect(performance.now() - started).toBeLessThan(200)
})

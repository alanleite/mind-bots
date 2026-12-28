export type TokenKind = "plain" | "keyword" | "string" | "number" | "comment" | "command"
export type Token = { kind: TokenKind; text: string }

type Grammar = { keywords: Set<string>; comments: string[]; block?: [string, string]; quotes: string; shell?: boolean; caseless?: boolean }

const words = (list: string) => new Set(list.split(" "))

const cLike = words(
  "as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of package private protected public return static super switch this throw true try type typeof undefined var void while with yield fn func go defer chan map struct impl trait mut pub use mod match loop where self Self crate unsafe dyn move ref none None nil val var fun object when is internal override open sealed data companion lateinit init def end module begin rescue ensure elsif unless until then require include goto sizeof typedef union extern register volatile inline namespace template typename using virtual friend operator explicit auto bool int char float double long short unsigned signed string boolean byte number any unknown never readonly keyof declare abstract satisfies",
)

const grammars: Record<string, Grammar> = {
  c: { keywords: cLike, comments: ["//"], block: ["/*", "*/"], quotes: "'\"`" },
  python: { keywords: words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self"), comments: ["#"], quotes: "'\"" },
  shell: { keywords: words("if then else elif fi for while until do done case esac in function return export local select time"), comments: ["#"], quotes: "'\"", shell: true },
  json: { keywords: words("true false null"), comments: [], quotes: "\"" },
  sql: { keywords: words("select from where and or not insert into values update set delete create table alter drop index join left right inner outer on group by order having limit offset as distinct union all null is in like between case when then else end primary key references default returning with"), comments: ["--"], block: ["/*", "*/"], quotes: "'\"", caseless: true },
  conf: { keywords: words("true false null yes no on off"), comments: ["#"], quotes: "'\"" },
}

const families: Record<string, string> = {
  js: "c", javascript: "c", jsx: "c", ts: "c", typescript: "c", tsx: "c", go: "c", rust: "c", rs: "c", java: "c", kotlin: "c", swift: "c", c: "c", cpp: "c", h: "c", cs: "c", php: "c", css: "c", scss: "c", dart: "c", scala: "c",
  python: "python", py: "python", ruby: "python", rb: "python", elixir: "python", ex: "python", r: "python",
  sh: "shell", bash: "shell", zsh: "shell", shell: "shell", console: "shell", dockerfile: "shell", make: "shell", makefile: "shell",
  json: "json",
  sql: "sql",
  yaml: "conf", yml: "conf", toml: "conf", ini: "conf",
}

export const maxHighlight = 60_000

export const grammarOf = (lang: string | undefined): string | undefined => (lang ? families[lang] : undefined)

const push = (out: Token[], kind: TokenKind, text: string) => {
  if (text === "") return
  const last = out.at(-1)
  if (last && last.kind === kind) last.text += text
  else out.push({ kind, text })
}

export const highlight = (source: string, lang: string | undefined): Token[] => {
  const family = grammarOf(lang)
  const grammar = family ? grammars[family] : undefined
  if (!grammar || source.length > maxHighlight) return source === "" ? [] : [{ kind: "plain", text: source }]
  const out: Token[] = []
  let i = 0
  let commandAt = true
  while (i < source.length) {
    const char = source[i]!
    const rest = (marker: string) => source.startsWith(marker, i)
    const comment = grammar.comments.find((marker) => rest(marker) && (marker !== "#" || i === 0 || /\s/.test(source[i - 1]!)))
    if (comment) {
      const end = source.indexOf("\n", i)
      const stop = end < 0 ? source.length : end
      push(out, "comment", source.slice(i, stop))
      i = stop
      continue
    }
    if (grammar.block && rest(grammar.block[0])) {
      const end = source.indexOf(grammar.block[1], i + grammar.block[0].length)
      const stop = end < 0 ? source.length : end + grammar.block[1].length
      push(out, "comment", source.slice(i, stop))
      i = stop
      continue
    }
    if (grammar.quotes.includes(char)) {
      let k = i + 1
      while (k < source.length && source[k] !== char && (char === "`" || grammar.shell || source[k] !== "\n")) k += source[k] === "\\" && char !== "'" ? 2 : 1
      const stop = Math.min(source.length, k + 1)
      push(out, "string", source.slice(i, stop))
      i = stop
      commandAt = false
      continue
    }
    if (/[0-9]/.test(char) && (i === 0 || !/[\w$.-]/.test(source[i - 1]!))) {
      const match = /^(0x[\da-f]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)/i.exec(source.slice(i, i + 40))!
      const after = source[i + match[0].length]
      if (after === undefined || !/[\w$]/.test(after)) {
        push(out, "number", match[0])
        i += match[0].length
        commandAt = false
        continue
      }
    }
    if (/[A-Za-z_$]/.test(char) || (grammar.shell && commandAt && /[.\/~]/.test(char) && /[\w.\/]/.test(source[i + 1] ?? ""))) {
      let k = i + 1
      while (k < source.length && /[\w$]/.test(source[k]!)) k += 1
      if (grammar.shell) while (k < source.length && /[\w$.\/-]/.test(source[k]!)) k += 1
      const word = source.slice(i, k)
      const key = grammar.caseless ? word.toLowerCase() : word
      const assignment = source[k] === "="
      const kind: TokenKind = grammar.keywords.has(key) ? "keyword" : grammar.shell && commandAt && !assignment ? "command" : "plain"
      push(out, kind, word)
      i = k
      if (grammar.shell && assignment && commandAt) {
        while (i < source.length && !/\s/.test(source[i]!)) i += 1
        push(out, "plain", source.slice(k, i))
        continue
      }
      if (grammar.shell) commandAt = kind === "keyword" && key !== "in"
      continue
    }
    if (grammar.shell && (char === "\n" || char === ";" || char === "|" || char === "&" || char === "(" || char === "`")) commandAt = true
    push(out, "plain", char)
    i += 1
  }
  return out
}

export const splitLines = (tokens: Token[]): Token[][] => {
  const lines: Token[][] = [[]]
  for (const token of tokens) {
    const parts = token.text.split("\n")
    parts.forEach((part, index) => {
      if (index > 0) lines.push([])
      if (part !== "") lines.at(-1)!.push({ kind: token.kind, text: part })
    })
  }
  return lines
}

import { en } from "./lang/en"
import { pt } from "./lang/pt"

export type Lang = "en" | "pt"
export type Key = keyof typeof en
export type Vars = Record<string, string | number>

const dictionaries: Record<Lang, Record<Key, string>> = { en, pt }

export const parseLang = (raw: string | null | undefined): Lang => (raw?.trim().toLowerCase().startsWith("pt") ? "pt" : "en")

export const pageLang = (lang: Lang): string => (lang === "pt" ? "pt-BR" : "en")

export const currentLang = (): Lang => parseLang(globalThis.document?.documentElement?.lang)

export const locale = (lang: Lang = currentLang()): string => (lang === "pt" ? "pt-BR" : "en-US")

export const fill = (text: string, vars: Vars): string => text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))

export const translate = (lang: Lang, key: Key, vars: Vars = {}): string => fill(dictionaries[lang][key] ?? en[key] ?? key, vars)

export const t = (key: Key, vars: Vars = {}): string => translate(currentLang(), key, vars)

export const langChoice = (value: string | undefined): Lang | null => (value === undefined ? null : value === "en" || value === "pt" ? value : null)

export const readLang = (args: string[], env: Record<string, string | undefined>): Lang | { error: string } => {
  const at = args.indexOf("--lang")
  if (at >= 0 && (args[at + 1] === undefined || args[at + 1]!.startsWith("--"))) return { error: "--lang needs a value: en or pt" }
  const raw = at >= 0 ? args[at + 1] : env.MV_LANG
  if (raw === undefined || raw === "") return "en"
  return langChoice(raw) ?? { error: `--lang (or MV_LANG) must be en or pt, not ${raw}` }
}

export const withLang = (html: string, lang: Lang): string => html.replace(/<html lang="[^"]*">/, `<html lang="${pageLang(lang)}">`)

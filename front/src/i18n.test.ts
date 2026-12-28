import { expect, test } from "bun:test"
import { fill, locale, pageLang, parseLang, readLang, withLang } from "./i18n"

test("the language is English unless Portuguese is asked for", () => {
  expect(parseLang(undefined)).toBe("en")
  expect(parseLang("")).toBe("en")
  expect(parseLang("fr")).toBe("en")
  expect(parseLang("pt")).toBe("pt")
  expect(parseLang(" PT-BR ")).toBe("pt")
})

test("placeholders are filled by name and unknown ones are kept", () => {
  expect(fill("{n} of {total} done", { n: 2, total: 5 })).toBe("2 of 5 done")
  expect(fill("keep {missing}", {})).toBe("keep {missing}")
})

test("page language and locale follow the chosen language", () => {
  expect(pageLang("pt")).toBe("pt-BR")
  expect(locale("en")).toBe("en-US")
  expect(withLang('<html lang="en">\n<head>', "pt")).toBe('<html lang="pt-BR">\n<head>')
})

test("the dev server reads --lang first, then MV_LANG, and refuses other languages", () => {
  expect(readLang([], {})).toBe("en")
  expect(readLang([], { MV_LANG: "pt" })).toBe("pt")
  expect(readLang(["--lang", "en"], { MV_LANG: "pt" })).toBe("en")
  expect(readLang(["--lang", "de"], {})).toEqual({ error: "--lang (or MV_LANG) must be en or pt, not de" })
  expect(readLang(["--lang"], {})).toEqual({ error: "--lang needs a value: en or pt" })
  expect(readLang(["--lang", "--help"], {})).toEqual({ error: "--lang needs a value: en or pt" })
})

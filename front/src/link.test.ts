import { expect, test } from "bun:test"
import { pastedTargets, shortUrl, shownTitle, targetOf, urlLimit, urlOf } from "./link"

test("absolute path and ~/ are valid, without the trailing slash", () => {
  expect(targetOf("/home/user/docs/final plan.md")).toBe("/home/user/docs/final plan.md")
  expect(targetOf("~/dev/app/")).toBe("~/dev/app")
})

test("a URL is valid as it is", () => {
  expect(targetOf("https://bun.sh/docs")).toBe("https://bun.sh/docs")
  expect(targetOf("  http://example.com:4540  ")).toBe("http://example.com:4540")
})

test("file manager quotes, terminal escaped spaces and file:// become the clean path", () => {
  expect(targetOf(`'/home/user/My Docs/a.md'`)).toBe("/home/user/My Docs/a.md")
  expect(targetOf(`"/home/user/My Docs/a.md"`)).toBe("/home/user/My Docs/a.md")
  expect(targetOf("/home/user/My\\ Docs/a.md")).toBe("/home/user/My Docs/a.md")
  expect(targetOf("file:///home/user/My%20Docs/a.md")).toBe("/home/user/My Docs/a.md")
})

test("plain text, root, relative path and URL with a space are not valid", () => {
  expect(targetOf("hello world")).toBeNull()
  expect(targetOf("/")).toBeNull()
  expect(targetOf("docs/a.md")).toBeNull()
  expect(targetOf("https://a.com/x y")).toBeNull()
})

test("paste: each line becomes a node, without repeats, and only when every line is valid", () => {
  expect(pastedTargets("/a/b.md\n\nhttps://x.com\r\n/a/b.md\n~/c/")).toEqual(["/a/b.md", "https://x.com", "~/c"])
  expect(pastedTargets("/a/b.md\ntext")).toEqual([])
  expect(pastedTargets("just text")).toEqual([])
  expect(pastedTargets("")).toEqual([])
})

test("URL inside the title: the first one, without the punctuation that ends the sentence", () => {
  expect(urlOf("https://bun.sh/docs")).toBe("https://bun.sh/docs")
  expect(urlOf("see (https://bun.sh/docs/api), then https://x.com.")).toBe("https://bun.sh/docs/api")
  expect(urlOf("read https://x.com/a.")).toBe("https://x.com/a")
  expect(urlOf("no address at all")).toBeNull()
  expect(urlOf("/home/user/a.md")).toBeNull()
})

test("a short URL stays whole; a long one loses the scheme and the middle, keeping the host and the end", () => {
  expect(shortUrl("https://bun.sh/docs")).toBe("https://bun.sh/docs")
  expect(shortUrl("https://open-meteo.com/en/docs")).toBe("https://open-meteo.com/en/docs")
  const long = "https://github.com/example/app/blob/main/front/src/modal.ts"
  expect(shortUrl(long)).toBe("github.com/…/modal.ts")
  expect(shortUrl("https://www.example.com.br/path/a-bit/long/enough")).toBe("example.com.br/path/a-bit/long/enough")
  expect(shortUrl(`https://${"a".repeat(80)}.com`).length).toBe(urlLimit)
})

test("a title with a long URL appears shortened; the rest of the text stays", () => {
  const long = "https://github.com/example/app/blob/main/front/src/modal.ts"
  expect(shownTitle(long)).toBe("github.com/…/modal.ts")
  expect(shownTitle(`see ${long} today`)).toBe("see github.com/…/modal.ts today")
  expect(shownTitle("Hourly forecast view")).toBe("Hourly forecast view")
})

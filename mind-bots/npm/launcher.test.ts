import { expect, test } from "bun:test"
import { createRequire } from "node:module"

const { systems, choose, unsupported, missing, find } = createRequire(import.meta.url)("./launcher.js")

test("each supported system has the right package and file", () => {
  expect(choose("darwin", "arm64")).toEqual({ pkg: "@alanleite/mind-bots-darwin-arm64", file: "mind-bots" })
  expect(choose("linux", "x64")).toEqual({ pkg: "@alanleite/mind-bots-linux-x64", file: "mind-bots" })
  expect(choose("win32", "x64")).toBeNull()
})

test("an unsupported system lists the ones that exist", () => {
  expect(choose("linux", "arm64")).toBeNull()
  expect(choose("darwin", "x64")).toBeNull()
  const message = unsupported("linux", "arm64")
  expect(message).toContain("linux-arm64")
  for (const key of Object.keys(systems)) expect(message).toContain(key)
  expect(unsupported("win32", "x64")).toContain("win32-x64")
})

test("a missing package says to reinstall with the optional dependencies", () => {
  expect(missing(choose("linux", "x64"))).toContain("@alanleite/mind-bots-linux-x64")
  expect(missing(choose("linux", "x64"))).toContain("--omit=optional")
})

test("find returns the resolved path or null", () => {
  const system = choose("linux", "x64")
  expect(find(system, (name: string) => `/n/${name}`)).toBe("/n/@alanleite/mind-bots-linux-x64/bin/mind-bots")
  expect(
    find(system, () => {
      throw new Error("x")
    }),
  ).toBeNull()
})

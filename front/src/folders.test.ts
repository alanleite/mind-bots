import { expect, test } from "bun:test"
import { homeFrom, typedPath } from "./folders"

test("an absolute path is kept, with repeated and trailing slashes cleaned", () => {
  expect(typedPath("  /dev/ai/  ", undefined)).toEqual({ ok: true, path: "/dev/ai" })
  expect(typedPath("/dev//ai", undefined)).toEqual({ ok: true, path: "/dev/ai" })
  expect(typedPath("/", undefined)).toEqual({ ok: true, path: "/" })
})

test("paths pasted from Finder or Terminal: quotes, escaped spaces and file URLs", () => {
  expect(typedPath("'/Users/a/My Folder'", undefined)).toEqual({ ok: true, path: "/Users/a/My Folder" })
  expect(typedPath('"/Users/a/My Folder"', undefined)).toEqual({ ok: true, path: "/Users/a/My Folder" })
  expect(typedPath("/Users/a/My\\ Folder\\ \\(2\\)", undefined)).toEqual({ ok: true, path: "/Users/a/My Folder (2)" })
  expect(typedPath("file:///Users/a/My%20Folder/", undefined)).toEqual({ ok: true, path: "/Users/a/My Folder" })
})

test("~ expands to the home folder known on the map, and is refused when none is known", () => {
  expect(typedPath("~/dev/x", "/Users/a")).toEqual({ ok: true, path: "/Users/a/dev/x" })
  expect(typedPath("~", "/home/b")).toEqual({ ok: true, path: "/home/b" })
  expect(typedPath("~/dev", undefined).ok).toBe(false)
})

test("relative or empty paths are refused with a reason", () => {
  expect(typedPath("dev/x", "/Users/a")).toEqual({ ok: false, error: "Enter the absolute path: it starts with / or ~/" })
  expect(typedPath("   ", undefined)).toEqual({ ok: false, error: "Enter the absolute path of the folder" })
})

test("the home folder comes from the first known path under /Users or /home", () => {
  expect(homeFrom([undefined, "/tmp/x", "/Users/a/dev/y", "/home/b"])).toBe("/Users/a")
  expect(homeFrom(["/home/b"])).toBe("/home/b")
  expect(homeFrom(["/srv/x"])).toBeUndefined()
})

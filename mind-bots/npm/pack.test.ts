import { expect, test } from "bun:test"
import { bundleFiles, manifest, versionOf } from "./pack"

test("the version comes from the constant in main.ts", () => {
  expect(versionOf(`const version = "1.2.3"\n`)).toBe("1.2.3")
  expect(() => versionOf("nothing")).toThrow()
})

test("the package is one JavaScript package for Node 20 with no dependencies and no platform restriction", () => {
  const main = manifest("0.1.0")
  expect(main).toMatchObject({ name: "mind-bots", version: "0.1.0", type: "module", bin: { "mind-bots": "bin/mind-bots.js" }, engines: { node: ">=20" }, license: "MIT", author: "Alan Leite <alanleite@me.com>" })
  expect(main.repository.url).toContain("github.com/alanleite/mind-bots")
  expect(main).not.toHaveProperty("dependencies")
  expect(main).not.toHaveProperty("optionalDependencies")
  expect(main).not.toHaveProperty("os")
  expect(main).not.toHaveProperty("cpu")
})

test("only the bundle and the SQLite WebAssembly file are shipped", () => {
  expect(manifest("0.1.0").files).toEqual(["bin/mind-bots.js", "bin/node-sqlite3-wasm.wasm"])
  expect(bundleFiles).toHaveLength(2)
})

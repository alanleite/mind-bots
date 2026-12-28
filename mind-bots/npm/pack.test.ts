import { expect, test } from "bun:test"
import { mainManifest, platformManifest, systems, versionOf } from "./pack"

test("the version comes from the constant in main.ts", () => {
  expect(versionOf(`const version = "1.2.3"\n`)).toBe("1.2.3")
  expect(() => versionOf("nothing")).toThrow()
})

test("a system package restricts os and cpu and carries only the binary", () => {
  const linux = platformManifest(systems[1]!, "0.1.0")
  expect(linux).toMatchObject({ name: "@alanleite/mind-bots-linux-x64", version: "0.1.0", os: ["linux"], cpu: ["x64"], files: ["bin/mind-bots"], license: "MIT", author: "Alan Leite <alanleite@me.com>" })
  expect(linux.repository.url).toContain("github.com/alanleite/mind-bots")
})

test("the main package lists every system at the same version", () => {
  const main = mainManifest("0.1.0")
  expect(main.bin).toEqual({ "mind-bots": "bin/mind-bots.js" })
  expect(main.license).toBe("MIT")
  expect(main.optionalDependencies).toEqual({
    "@alanleite/mind-bots-darwin-arm64": "0.1.0",
    "@alanleite/mind-bots-linux-x64": "0.1.0",
  })
})

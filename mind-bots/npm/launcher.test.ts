import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

const { systems, choose, unsupported, failed, find, cacheRoot, registryOf, integrityOk, untar, fetchBinary } = createRequire(import.meta.url)("./launcher.js")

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

test("a failed fetch names the package, the reason and the command that clears the npx cache", () => {
  const message = failed(choose("linux", "x64"), "offline")
  expect(message).toContain("@alanleite/mind-bots-linux-x64")
  expect(message).toContain("offline")
  expect(message).toContain('rm -rf "$(npm config get cache)/_npx"')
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

const work = mkdtempSync(join(tmpdir(), "mv-launcher-"))
const payload = new Uint8Array(3000).map((_, index) => index % 251)
mkdirSync(join(work, "src/package/bin"), { recursive: true })
writeFileSync(join(work, "src/package/bin/mind-bots"), payload)
writeFileSync(join(work, "src/package/package.json"), "{}")
Bun.spawnSync(["tar", "czf", join(work, "pkg.tgz"), "-C", join(work, "src"), "package/package.json", "package/bin/mind-bots"])
const tgz = new Uint8Array(readFileSync(join(work, "pkg.tgz")))
const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`

test("the cache folder and the registry follow the system and the environment", () => {
  expect(cacheRoot({}, "darwin", "/h")).toBe("/h/Library/Caches/mind-bots")
  expect(cacheRoot({}, "linux", "/h")).toBe("/h/.cache/mind-bots")
  expect(cacheRoot({ XDG_CACHE_HOME: "/x" }, "linux", "/h")).toBe("/x/mind-bots")
  expect(registryOf({})).toBe("https://registry.npmjs.org")
  expect(registryOf({ npm_config_registry: "http://r/" })).toBe("http://r")
})

test("integrity needs the exact sha512 and untar reads one file out of a tgz", () => {
  expect(integrityOk(tgz, integrity)).toBe(true)
  expect(integrityOk(tgz, `sha512-${"A".repeat(86)}==`)).toBe(false)
  expect(integrityOk(tgz, "sha1-abc")).toBe(false)
  expect(new Uint8Array(untar(Buffer.from(tgz), "package/bin/mind-bots"))).toEqual(payload)
  expect(untar(Buffer.from(tgz), "package/none")).toBeNull()
})

const registry = (answer: (path: string) => Response) => Bun.serve({ port: 0, fetch: (request) => answer(new URL(request.url).pathname) })

test("a missing platform package is fetched by version, checked, cached and reused", async () => {
  let metadataCalls = 0
  const server = registry((path) => {
    if (path === "/pkg.tgz") return new Response(tgz)
    metadataCalls += 1
    return Response.json({ dist: { tarball: `http://127.0.0.1:${server.port}/pkg.tgz`, integrity } })
  })
  const lines: string[] = []
  const root = join(work, "cache-ok")
  const system = choose("linux", "x64")
  const path = await fetchBinary(system, "linux-x64", "0.1.1", root, `http://127.0.0.1:${server.port}`, (line: string) => lines.push(line))
  expect(path).toBe(join(root, "binaries/0.1.1/linux-x64/mind-bots"))
  expect(new Uint8Array(readFileSync(path))).toEqual(payload)
  expect(statSync(path).mode & 0o111).not.toBe(0)
  expect(lines).toHaveLength(1)
  await fetchBinary(system, "linux-x64", "0.1.1", root, `http://127.0.0.1:${server.port}`, (line: string) => lines.push(line))
  expect([lines.length, metadataCalls]).toEqual([1, 1])
  await server.stop(true)
})

test("a download that does not match the registry's integrity is refused and leaves nothing behind", async () => {
  const server = registry((path) => (path === "/pkg.tgz" ? new Response(tgz) : Response.json({ dist: { tarball: `http://127.0.0.1:${server.port}/pkg.tgz`, integrity: `sha512-${"A".repeat(86)}==` } })))
  const root = join(work, "cache-bad")
  await expect(fetchBinary(choose("linux", "x64"), "linux-x64", "0.1.1", root, `http://127.0.0.1:${server.port}`, () => undefined)).rejects.toThrow("integrity")
  expect(() => statSync(join(root, "binaries/0.1.1/linux-x64/mind-bots"))).toThrow()
  await server.stop(true)
})

test("an unreachable registry or an unknown version rejects", async () => {
  const dead = registry(() => new Response("no"))
  const port = dead.port
  await dead.stop(true)
  await expect(fetchBinary(choose("linux", "x64"), "linux-x64", "0.1.1", join(work, "cache-off"), `http://127.0.0.1:${port}`, () => undefined)).rejects.toThrow()
  const missing = registry(() => new Response("{}", { status: 404 }))
  await expect(fetchBinary(choose("linux", "x64"), "linux-x64", "9.9.9", join(work, "cache-404"), `http://127.0.0.1:${missing.port}`, () => undefined)).rejects.toThrow("404")
  await missing.stop(true)
  rmSync(work, { recursive: true, force: true })
})

import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { engines, extract, fetchVerified, markSkipped, model, plan, sizeLabel, skipped, type Download } from "./voice"

const work = mkdtempSync(join(tmpdir(), "mv-voice-test-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

test("pinned sources: two systems, https, sha256 and size filled in", () => {
  expect(Object.keys(engines).sort()).toEqual(["darwin-arm64", "linux-x64"])
  for (const item of [model, ...Object.values(engines)]) {
    expect(item.url.startsWith("https://")).toBe(true)
    expect(item.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(item.bytes).toBeGreaterThan(1e6)
  }
  expect(sizeLabel(model.bytes)).toBe("574 MB")
  expect(sizeLabel(engines["linux-x64"]!.bytes)).toBe("10.4 MB")
})

test("extract unpacks a tgz with the system tar and refuses a broken archive", () => {
  const source = join(work, "src")
  mkdirSync(join(source, "package"), { recursive: true })
  const payload = new Uint8Array(1500).map((_, index) => index % 251)
  writeFileSync(join(source, "package/index.node"), payload)
  Bun.spawnSync(["tar", "czf", join(work, "a.tgz"), "-C", source, "package/index.node"])
  extract(join(work, "a.tgz"), join(work, "out"))
  expect(new Uint8Array(readFileSync(join(work, "out/package/index.node")))).toEqual(payload)
  writeFileSync(join(work, "broken.tgz"), "not an archive")
  expect(() => extract(join(work, "broken.tgz"), join(work, "out2"))).toThrow("could not unpack")
})

test("plan lists only what is missing and refuses systems without an engine", () => {
  const dir = join(work, "voice")
  mkdirSync(dir, { recursive: true })
  expect(plan(dir, "linux-x64")?.missing.map((item) => item.name)).toEqual(["speech engine", "speech model"])
  mkdirSync(join(dir, "engine/whisper-bin-ubuntu-x64"), { recursive: true })
  writeFileSync(join(dir, "engine/whisper-bin-ubuntu-x64/whisper-cli"), "x")
  expect(plan(dir, "linux-x64")?.missing.map((item) => item.name)).toEqual(["speech model"])
  expect(plan(dir, "linux-arm64")).toBeNull()
})

test("the skip marker is written and cleared", () => {
  const dir = join(work, "marker")
  expect(skipped(dir)).toBe(false)
  markSkipped(dir, true)
  expect(skipped(dir)).toBe(true)
  markSkipped(dir, false)
  expect(skipped(dir)).toBe(false)
})

test("download: verifies sha256, resumes a partial file and removes a corrupt one", async () => {
  const body = new Uint8Array(300_000).map((_, index) => (index * 7) % 256)
  const ranges: (string | null)[] = []
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const range = request.headers.get("range")
      ranges.push(range)
      const from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0
      return new Response(body.slice(from), { status: range ? 206 : 200 })
    },
  })
  const item: Download = { name: "test file", url: `http://127.0.0.1:${server.port}/f`, sha256: sha256(body), bytes: body.length }
  const part = join(work, "f.part")
  writeFileSync(part, body.slice(0, 100_000))
  await fetchVerified(item, part)
  expect(ranges).toEqual(["bytes=100000-"])
  expect(new Uint8Array(readFileSync(part))).toEqual(body)
  const bad = join(work, "bad.part")
  await expect(fetchVerified({ ...item, sha256: "0".repeat(64) }, bad)).rejects.toThrow("sha256 mismatch")
  expect(() => statSync(bad)).toThrow()
  await server.stop(true)
})

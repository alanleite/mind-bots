import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBorder } from "../../provider/src/border"
import { createSimulatedProvider } from "../../provider/src/simulated"
import { createAttachmentStore, maxFileBytes } from "./files"
import { startServer, type RunningServer } from "./server"
import { createFileStore } from "./store"

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const step of cleanup.reverse()) await step()
  cleanup = []
})

const boot = async (withFiles = true) => {
  const dir = await mkdtemp(join(tmpdir(), "mv-files-"))
  const files = withFiles ? createAttachmentStore(join(dir, "attachments")) : undefined
  const map = { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } }
  const border = createBorder(map, { simulated: createSimulatedProvider() }, {}, files)
  const server: RunningServer = await startServer({ border, store: createFileStore(join(dir, "map.json")), port: 0, ...(files ? { files } : {}) })
  cleanup.push(async () => {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  })
  return { url: `http://127.0.0.1:${server.port}`, dir }
}

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])

test("upload returns the reference; the file stays only once in the folder, by content, and comes back by the reference", async () => {
  const { url, dir } = await boot()
  const upload = () => fetch(`${url}/files?name=${encodeURIComponent("blue screen.png")}`, { method: "POST", headers: { "content-type": "image/png" }, body: png })
  const first = await upload()
  expect(first.status).toBe(200)
  const attachment = await first.json()
  expect(attachment).toEqual({ ref: new Bun.CryptoHasher("sha256").update(png).digest("hex"), name: "blue screen.png", mime: "image/png" })
  await upload()
  expect(await readdir(join(dir, "attachments"))).toEqual([attachment.ref])
  const shown = await fetch(`${url}/files/${attachment.ref}?mime=image/png&name=screen.png`)
  expect(shown.headers.get("content-type")).toBe("image/png")
  expect(shown.headers.get("content-disposition")).toStartWith("inline")
  expect(new Uint8Array(await shown.arrayBuffer())).toEqual(png)
})

test("only common images open on the page; the rest (including SVG and HTML) downloads as a file", async () => {
  const { url } = await boot()
  const { ref } = await (await fetch(`${url}/files?name=x.svg`, { method: "POST", headers: { "content-type": "image/svg+xml" }, body: "<svg/>" })).json()
  for (const mime of ["image/svg+xml", "text/html"]) {
    const response = await fetch(`${url}/files/${ref}?mime=${encodeURIComponent(mime)}`)
    expect(response.headers.get("content-type")).toBe("application/octet-stream")
    expect(response.headers.get("content-disposition")).toStartWith("attachment")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  }
})

test("clear refusals: large file, empty, nameless, unknown reference; without an attachments folder there is no route", async () => {
  const { url } = await boot()
  const big = await fetch(`${url}/files?name=large.bin`, { method: "POST", body: new Uint8Array(maxFileBytes + 1) })
  expect(big.status).toBe(413)
  expect(await big.json()).toEqual({ error: "the file exceeds 10 MB" })
  expect((await fetch(`${url}/files?name=empty.txt`, { method: "POST", body: "" })).status).toBe(400)
  expect((await fetch(`${url}/files`, { method: "POST", body: "x" })).status).toBe(400)
  expect((await fetch(`${url}/files/${"0".repeat(64)}`)).status).toBe(404)
  const bare = await boot(false)
  expect((await fetch(`${bare.url}/files?name=a.txt`, { method: "POST", body: "x" })).status).toBe(426)
})

test("a long name with a letter outside the Unicode basic plane at the cut still downloads", async () => {
  const { url } = await boot()
  const { ref } = await (await fetch(`${url}/files?name=x.txt`, { method: "POST", body: "content" })).json()
  const name = `${"a".repeat(119)}𝐀𝐀.txt`
  const response = await fetch(`${url}/files/${ref}?${new URLSearchParams({ mime: "text/plain", name })}`)
  expect(response.status).toBe(200)
  expect(decodeURIComponent(response.headers.get("content-disposition")!.split("''")[1]!)).toBe(`${"a".repeat(119)}𝐀`)
})

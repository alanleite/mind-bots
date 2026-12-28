import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { initialState } from "../../core/index"
import { createFileStore } from "./store"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-store-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const state = () => ({
  ...initialState({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } }),
  conversations: { root: [{ from: "user" as const, text: "hi" }] },
})

test("a file that does not exist returns undefined", async () => {
  expect(await createFileStore(join(dir, "nothing.json")).load()).toBeUndefined()
})

test("what was saved comes back equal, in a new folder, with no leftover temporary file", async () => {
  const store = createFileStore(join(dir, "sub", "map.json"))
  await store.save(state())
  await store.save({ ...state(), conversations: {} })
  expect(await store.load()).toEqual({ ...state(), conversations: {} })
  expect(await readdir(join(dir, "sub"))).toEqual(["map.json"])
})

test("corrupt JSON gives a readable error with the path", async () => {
  const path = join(dir, "bad.json")
  await writeFile(path, '{"map": ')
  await expect(createFileStore(path).load()).rejects.toThrow(`${path} is not valid JSON`)
})

test("an unreadable path gives a readable error", async () => {
  await expect(createFileStore(dir).load()).rejects.toThrow("could not read")
})

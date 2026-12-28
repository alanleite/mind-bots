import { Database } from "bun:sqlite"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { validateState } from "../../core/index"
import type { CoreState } from "../../core/index"
import { createSqliteStore } from "./sqlite-store"

let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mv-sqlite-"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const state = (): CoreState => ({
  map: {
    rootId: "root",
    nodes: {
      root: { id: "root", parent: null, order: 0, title: "Map" },
      "agent:ses_1": {
        id: "agent:ses_1",
        parent: "root",
        order: 1,
        title: "session",
        agent: { ref: "ses_1", role: "orchestrator", provider: "opencode", model: "m", state: "idle", contextUsed: 0.5 },
      },
      standalone: { id: "standalone", parent: "root", order: 2, title: "standalone" },
    },
  },
  conversations: { "agent:ses_1": [{ from: "user", text: "session" }] },
})

test("without a saved database, load returns undefined", async () => {
  expect(await createSqliteStore(join(dir, "new.db")).load()).toBeUndefined()
})

test("the saved state comes back equal after reopening the file and is a valid state", async () => {
  const path = join(dir, "map.db")
  await createSqliteStore(path).save(state())
  const loaded = await createSqliteStore(path).load()
  expect(loaded).toEqual(state())
  expect(validateState(loaded).ok).toBe(true)
})

test("the session-node link and the position stay in their own columns", async () => {
  const path = join(dir, "map.db")
  await createSqliteStore(path).save(state())
  const rows = new Database(path, { readonly: true }).query("SELECT id, parent, position, session_id FROM nodes ORDER BY id").all()
  expect(rows).toEqual([
    { id: "agent:ses_1", parent: "root", position: 1, session_id: "ses_1" },
    { id: "root", parent: null, position: 0, session_id: null },
    { id: "standalone", parent: "root", position: 2, session_id: null },
  ])
})

test("changes, removals and deleted conversations are saved by difference", async () => {
  const path = join(dir, "map.db")
  const store = createSqliteStore(path)
  await store.save(state())
  const next = state()
  next.map.nodes["agent:ses_1"] = { ...next.map.nodes["agent:ses_1"]!, parent: "standalone", order: 3 }
  delete next.map.nodes.standalone
  next.map.nodes["agent:ses_1"]!.parent = "root"
  next.conversations = {}
  await store.save(next)
  expect(await createSqliteStore(path).load()).toEqual(next)
})

test("moving the session to a node saved before the origin does not violate the unique session and comes back equal", async () => {
  const { stepAction } = await import("../../core/index")
  const path = join(dir, "map.db")
  const base = state()
  const first: CoreState = {
    ...base,
    map: { ...base.map, nodes: { alvo: { id: "alvo", parent: "root", order: 3, title: "target" }, ...base.map.nodes } },
  }
  const store = createSqliteStore(path)
  await store.save(first)
  const moved = stepAction(first, { type: "moveAgent", id: "agent:ses_1", to: "alvo" })
  if (!moved.ok) throw new Error(moved.error)
  await store.save(moved.state)
  const loaded = await createSqliteStore(path).load()
  expect(validateState(loaded)).toEqual({ ok: true, state: moved.state })
  const db = new Database(path)
  expect(db.query("SELECT id FROM nodes WHERE session_id = 'ses_1'").all()).toEqual([{ id: "alvo" }])
  db.close()
})

test("the color and the following of the group node come back equal from SQLite and from the JSON file", async () => {
  const { createFileStore } = await import("./store")
  const colored: CoreState = {
    map: {
      rootId: "root",
      nodes: {
        root: { id: "root", parent: null, order: 0, title: "Map" },
        "project:/a": { id: "project:/a", parent: "root", order: 0, title: "a", folder: "/a", color: "purple" },
      },
    },
    conversations: {},
  }
  const sqlite = join(dir, "color.db")
  await createSqliteStore(sqlite).save(colored)
  expect(await createSqliteStore(sqlite).load()).toEqual(colored)
  const file = join(dir, "color.json")
  await createFileStore(file).save(colored)
  expect(await createFileStore(file).load()).toEqual(colored)
  expect(validateState(await createSqliteStore(sqlite).load()).ok).toBe(true)
})

const readJournalMode = (path: string) => new Database(path, { readonly: true }).query("PRAGMA journal_mode").get()

test("a file left in write-ahead-log mode with unmerged changes opens with its content and becomes a rollback-journal file", async () => {
  const origin = join(dir, "origin.db")
  const live = new Database(origin, { create: true })
  live.run("PRAGMA journal_mode = WAL")
  live.run("PRAGMA wal_autocheckpoint = 0")
  live.run("CREATE TABLE nodes (id TEXT PRIMARY KEY, parent TEXT, position REAL NOT NULL, session_id TEXT UNIQUE, json TEXT NOT NULL)")
  live.run("CREATE TABLE conversations (node_id TEXT PRIMARY KEY, json TEXT NOT NULL)")
  live.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  live.run("INSERT INTO meta VALUES ('rootId', 'root')")
  live.run("INSERT INTO nodes VALUES ('root', NULL, 0, NULL, ?)", [JSON.stringify(state().map.nodes.root)])
  live.run("INSERT INTO conversations VALUES ('root', ?)", [JSON.stringify([{ from: "user", text: "only in the log" }])])
  const copy = join(dir, "copy.db")
  await Bun.write(copy, Bun.file(origin))
  await Bun.write(`${copy}-wal`, Bun.file(`${origin}-wal`))
  live.close()
  const store = createSqliteStore(copy)
  expect(await store.load()).toEqual({ map: { rootId: "root", nodes: { root: state().map.nodes.root } }, conversations: { root: [{ from: "user", text: "only in the log" }] } })
  store.close?.()
  expect(readJournalMode(copy)).toEqual({ journal_mode: "delete" })
  expect(await createSqliteStore(copy).load()).toBeDefined()
})

test("another live process using the file is refused and a leftover lock of a dead process is cleared", async () => {
  const path = join(dir, "map.db")
  const store = createSqliteStore(path)
  await store.save(state())
  store.close?.()
  const other = Bun.spawn(["sleep", "30"])
  await Bun.write(`${path}.owner`, String(other.pid))
  expect(() => createSqliteStore(path)).toThrow(`in use by the process ${other.pid}`)
  other.kill()
  await other.exited
  await mkdir(`${path}.lock`)
  const reopened = createSqliteStore(path)
  expect(await reopened.load()).toEqual(state())
  reopened.close?.()
})

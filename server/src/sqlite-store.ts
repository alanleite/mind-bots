import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import sqlite from "node-sqlite3-wasm"
import type { Conversations, CoreState, MapNode } from "../../core/index"
import type { Store } from "./store"

type NodeRow = { id: string; json: string }

const row = (node: MapNode) => ({
  id: node.id,
  parent: node.parent,
  position: node.order,
  sessionId: node.agent?.ref ?? null,
  json: JSON.stringify(node),
})

const { Database } = sqlite

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === "EPERM"
  }
}

const claims = new Map<string, number>()

const claim = (path: string) => {
  const held = claims.get(path)
  if (held !== undefined) return void claims.set(path, held + 1)
  const owner = `${path}.owner`
  for (let attempt = 0; ; attempt += 1) {
    try {
      writeFileSync(owner, String(process.pid), { flag: "wx" })
      break
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST" || attempt > 0) throw error
      const pid = Number(readFileSync(owner, "utf8"))
      if (pid > 0 && pid !== process.pid && isAlive(pid)) throw new Error(`${path} is in use by the process ${pid}`)
      rmSync(owner, { force: true })
    }
  }
  claims.set(path, 1)
  rmSync(`${path}.lock`, { recursive: true, force: true })
}

const release = (path: string) => {
  const held = claims.get(path) ?? 0
  if (held > 1) return void claims.set(path, held - 1)
  claims.delete(path)
  rmSync(`${path}.owner`, { force: true })
}

const transaction = (db: InstanceType<typeof Database>, work: () => void) => {
  db.exec("BEGIN")
  try {
    work()
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

const open = (path: string) => {
  claim(path)
  try {
    const db = new Database(path)
    db.exec("PRAGMA locking_mode = EXCLUSIVE")
    db.exec("PRAGMA journal_mode = DELETE")
    db.exec("PRAGMA locking_mode = NORMAL")
    db.exec("SELECT count(*) FROM sqlite_master")
    if (!existsSync(`${path}-wal`)) rmSync(`${path}-shm`, { force: true })
    return db
  } catch (error) {
    release(path)
    throw error
  }
}

export const createSqliteStore = (path: string): Store => {
  mkdirSync(dirname(path), { recursive: true })
  const db = open(path)
  db.exec(`CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY, parent TEXT, position REAL NOT NULL, session_id TEXT UNIQUE, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conversations (node_id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)

  let savedNodes = new Map<string, string>()
  let savedConversations = new Map<string, string>()

  return {
    load: async () => {
      const root = db.get("SELECT value FROM meta WHERE key = 'rootId'") as { value: string } | null
      if (!root) return undefined
      const nodes = db.all("SELECT id, json FROM nodes") as NodeRow[]
      const conversations = db.all("SELECT node_id AS id, json FROM conversations") as NodeRow[]
      savedNodes = new Map(nodes.map((node) => [node.id, node.json]))
      savedConversations = new Map(conversations.map((conversation) => [conversation.id, conversation.json]))
      return {
        map: { rootId: root.value, nodes: Object.fromEntries(nodes.map((node) => [node.id, JSON.parse(node.json)])) },
        conversations: Object.fromEntries(conversations.map((conversation) => [conversation.id, JSON.parse(conversation.json)])),
      }
    },
    save: async (state: CoreState) => {
      const nodes = Object.values(state.map.nodes).map(row)
      const conversations = Object.entries(state.conversations as Conversations)
      transaction(db, () => {
        db.run("INSERT INTO meta (key, value) VALUES ('rootId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [state.map.rootId])
        const alive = new Set(nodes.map((node) => node.id))
        for (const id of savedNodes.keys()) if (!alive.has(id)) db.run("DELETE FROM nodes WHERE id = ?", [id])
        const changed = nodes.filter((node) => savedNodes.get(node.id) !== node.json)
        for (const node of changed) db.run("UPDATE nodes SET session_id = NULL WHERE id = ?", [node.id])
        for (const node of changed) {
          db.run(`INSERT INTO nodes (id, parent, position, session_id, json) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET parent = excluded.parent, position = excluded.position,
               session_id = excluded.session_id, json = excluded.json`, [node.id, node.parent, node.position, node.sessionId, node.json])
        }
        const kept = new Set(conversations.map(([id]) => id))
        for (const id of savedConversations.keys()) if (!kept.has(id)) db.run("DELETE FROM conversations WHERE node_id = ?", [id])
        for (const [id, messages] of conversations) {
          const json = JSON.stringify(messages)
          if (savedConversations.get(id) === json) continue
          db.run("INSERT INTO conversations (node_id, json) VALUES (?, ?) ON CONFLICT(node_id) DO UPDATE SET json = excluded.json", [id, json])
        }
      })
      savedNodes = new Map(nodes.map((node) => [node.id, node.json]))
      savedConversations = new Map(conversations.map(([id, messages]) => [id, JSON.stringify(messages)]))
    },
    close: () => {
      if (!db.isOpen) return
      db.close()
      release(path)
    },
  }
}

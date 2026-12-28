import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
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

export const createSqliteStore = (path: string): Store => {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true })
  db.run("PRAGMA journal_mode = WAL")
  db.run(`CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY, parent TEXT, position REAL NOT NULL, session_id TEXT UNIQUE, json TEXT NOT NULL)`)
  db.run("CREATE TABLE IF NOT EXISTS conversations (node_id TEXT PRIMARY KEY, json TEXT NOT NULL)")
  db.run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")

  let savedNodes = new Map<string, string>()
  let savedConversations = new Map<string, string>()

  return {
    load: async () => {
      const root = db.query("SELECT value FROM meta WHERE key = 'rootId'").get() as { value: string } | null
      if (!root) return undefined
      const nodes = db.query("SELECT id, json FROM nodes").all() as NodeRow[]
      const conversations = db.query("SELECT node_id AS id, json FROM conversations").all() as NodeRow[]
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
      db.transaction(() => {
        db.query("INSERT INTO meta (key, value) VALUES ('rootId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(state.map.rootId)
        const alive = new Set(nodes.map((node) => node.id))
        for (const id of savedNodes.keys()) if (!alive.has(id)) db.query("DELETE FROM nodes WHERE id = ?").run(id)
        const changed = nodes.filter((node) => savedNodes.get(node.id) !== node.json)
        for (const node of changed) db.query("UPDATE nodes SET session_id = NULL WHERE id = ?").run(node.id)
        for (const node of changed) {
          db.query(
            `INSERT INTO nodes (id, parent, position, session_id, json) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET parent = excluded.parent, position = excluded.position,
               session_id = excluded.session_id, json = excluded.json`,
          ).run(node.id, node.parent, node.position, node.sessionId, node.json)
        }
        const kept = new Set(conversations.map(([id]) => id))
        for (const id of savedConversations.keys()) if (!kept.has(id)) db.query("DELETE FROM conversations WHERE node_id = ?").run(id)
        for (const [id, messages] of conversations) {
          const json = JSON.stringify(messages)
          if (savedConversations.get(id) === json) continue
          db.query("INSERT INTO conversations (node_id, json) VALUES (?, ?) ON CONFLICT(node_id) DO UPDATE SET json = excluded.json").run(id, json)
        }
      })()
      savedNodes = new Map(nodes.map((node) => [node.id, node.json]))
      savedConversations = new Map(conversations.map(([id, messages]) => [id, JSON.stringify(messages)]))
    },
  }
}

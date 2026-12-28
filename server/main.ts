import { providerKinds } from "../provider/src/run"
import { boot } from "./src/boot"
import { createSqliteStore } from "./src/sqlite-store"
import { createFileStore } from "./src/store"
import { createAttachmentStore } from "./src/files"
import { dirname, join } from "node:path"

const usage = "usage: bun run main.ts --provider sim|opencode|claude-code|codex[,other...] [--port 4571] [--file map.json | --db map.db] [--files folder] [--read-only | --control] [--import-days N (for testing only)]"

const option = (name: string) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const fail: (message: string) => never = (message) => {
  console.error(`error: ${message}`)
  process.exit(1)
}

const kinds = (option("provider") ?? "").split(",").filter((kind) => kind !== "")
if (kinds.length === 0 || kinds.some((kind) => !providerKinds.includes(kind)) || new Set(kinds).size !== kinds.length) fail(usage)
const port = Number(option("port") ?? 4571)
if (!Number.isInteger(port) || port < 0 || port > 65535) fail("invalid port")
const readOnly = process.argv.includes("--read-only")
const control = process.argv.includes("--control")
if (readOnly && control) fail("choose --read-only or --control, not both")
const importDays = option("import-days") === undefined ? undefined : Number(option("import-days"))
if (importDays !== undefined && !(importDays > 0)) fail("invalid --import-days")
const db = option("db")
const file = db ?? option("file") ?? "map.json"
const store = db ? createSqliteStore(db) : createFileStore(file)
const filesDir = option("files") ?? join(dirname(file), "attachments")
const files = createAttachmentStore(filesDir)

const booted = await boot({
  kinds,
  control,
  readOnly,
  importDays,
  store,
  source: file,
  files,
  filesDir,
  port,
  fail,
  listening: (server, info) => console.log(`server at ws://127.0.0.1:${server.port} (providers ${info.names.join(", ")}, file ${file}, attachments in ${filesDir}, ${info.loaded ? "state recovered" : "new state"})`),
})

const shutdown = async () => process.exit((await booted.shutdown()) ? 0 : 1)
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

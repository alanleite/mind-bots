import type { ServerWebSocket } from "bun"
import { homedir } from "node:os"
import { join } from "node:path"
import { mkdirSync } from "node:fs"
import { boot } from "../server/src/boot"
import { createSqliteStore } from "../server/src/sqlite-store"
import { createAttachmentStore } from "../server/src/files"
import { maxAudioBytes, queueFull, release, transcribe, transcribeConfig, voiceProblem, voiceReason, voiceScript, warm } from "../front/transcribe"
import { indexHtml, script } from "./dist/assets"
import { help, readOptions } from "./options"
import { withLang } from "../front/src/i18n"
import { checkEngine, engineProblem, plan, setup, skipped, voiceDir } from "./voice"

const version = "0.1.1"

const fail: (message: string) => never = (message) => {
  console.error(`error: ${message}`)
  process.exit(1)
}

if (process.argv[2] === "__check-engine") {
  console.log(JSON.stringify({ problem: await engineProblem(process.argv[3]!) }))
  process.exit(0)
}

const reading = readOptions(process.argv.slice(2), homedir(), process.env)
if (reading.ok === "help") {
  console.log(help)
  process.exit(0)
}
if (reading.ok === "version") {
  console.log(`mind-bots ${version}`)
  process.exit(0)
}
if (reading.ok === false) fail(`${reading.error}\n\n${help}`)
if (reading.ok === "setup") {
  await setup(reading.data, reading.yes, false)
  process.exit(process.exitCode ?? 0)
}
const { providers, control, readOnly, port, host, data, lang } = reading.options

const voice = transcribeConfig(process.env, voiceDir(data))
const ownVoice = Boolean(process.env.MV_WHISPER_MODEL || process.env.MV_WHISPER_ADDON || process.env.MV_WHISPER_BIN)
const needsVoice = (plan(voiceDir(data), `${process.platform}-${process.arch}`)?.missing.length ?? 0) > 0
if (needsVoice && !ownVoice && !skipped(voiceDir(data)) && process.stdin.isTTY && process.stdout.isTTY) await setup(data, false, true)

mkdirSync(data, { recursive: true })
const dbFile = join(data, "map.db")
const store = createSqliteStore(dbFile)
const filesDir = join(data, "attachments")
const files = createAttachmentStore(filesDir)

let corePort = 0
const booted = await boot({
  kinds: providers,
  control,
  readOnly,
  store,
  source: dbFile,
  files,
  filesDir,
  port: 0,
  fail,
  listening: (running, info) => {
    corePort = running.port
    console.log(`mind-bots ${version}: editor at http://${host}:${port} (providers ${info.names.join(", ")}${readOnly ? ", read-only" : control ? ", control" : ""}, voice dictation ${voiceProblem(voice) ? "off" : "on"}, data in ${data}, ${info.loaded ? "map restored" : "new map"})`)
  },
})
if (!voiceProblem(voice)) {
  const asked = Date.now()
  void checkEngine(voiceDir(data), () => undefined)
    .then((problem) => problem ?? warm(voice))
    .then((failure) => {
      if (failure) console.error(failure)
      else if (Date.now() - asked > 3000) console.log(`voice engine ready after ${Math.round((Date.now() - asked) / 1000)}s`)
    })
}
const coreHttp = new URL(`http://127.0.0.1:${corePort}`)

type Link = { upstream: WebSocket | null; queue: string[] }

const page = () => new Response(withLang(indexHtml, lang).replace("</head>", `<script>window.MV_LIVE = true;${voiceScript(voiceReason(voice))}</script></head>`), { headers: { "content-type": "text/html; charset=utf-8" } })

const readLimited = async (request: Request, limit: number): Promise<Uint8Array | null> => {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.length
    if (size > limit) return null
    parts.push(part)
  }
  const bytes = new Uint8Array(size)
  parts.reduce((offset, part) => (bytes.set(part, offset), offset + part.length), 0)
  return bytes
}

const dictation = async (request: Request): Promise<Response> => {
  const tooBig = Response.json({ error: `the audio is over ${maxAudioBytes / 1024 / 1024} MB` }, { status: 413 })
  if (queueFull()) return Response.json({ error: "transcriptions are already queued; try again shortly" }, { status: 429 })
  if (Number(request.headers.get("content-length") ?? 0) > maxAudioBytes) return tooBig
  const audio = await readLimited(request, maxAudioBytes)
  if (!audio) return tooBig
  const result = await transcribe(audio, voice, request.signal)
  return result.ok ? Response.json({ text: result.text }) : Response.json({ error: result.error }, { status: result.status })
}

const proxyFiles = async (request: Request, url: URL): Promise<Response> => {
  const type = request.headers.get("content-type")
  const body = request.method === "POST" ? await request.arrayBuffer() : undefined
  const target = new URL(coreHttp)
  target.pathname = url.pathname
  target.search = url.search
  return globalThis
    .fetch(target, { method: request.method, headers: type ? { "content-type": type } : undefined, body })
    .catch(() => Response.json({ error: "the core server did not respond" }, { status: 502 }))
}

const server = Bun.serve<Link>({
  hostname: host,
  port,
  fetch: (request, self) => {
    const url = new URL(request.url)
    const { pathname } = url
    if (pathname === "/transcribe" && request.method === "POST") {
      self.timeout(request, 0)
      return dictation(request)
    }
    if (pathname === "/files" || pathname.startsWith("/files/")) return proxyFiles(request, url)
    if (pathname === "/main.js") return new Response(script, { headers: { "content-type": "text/javascript" } })
    if (pathname === "/") return page()
    if (pathname === "/ws") {
      if (self.upgrade(request, { data: { upstream: null, queue: [] } })) return undefined
      return new Response("use WebSocket", { status: 426 })
    }
    return new Response("not found", { status: 404 })
  },
  websocket: {
    open: (client: ServerWebSocket<Link>) => {
      const upstream = new WebSocket(`ws://127.0.0.1:${corePort}`)
      client.data.upstream = upstream
      upstream.onopen = () => {
        client.data.queue.forEach((message) => upstream.send(message))
        client.data.queue = []
      }
      upstream.onmessage = (event) => {
        if (typeof event.data === "string") client.send(event.data)
      }
      upstream.onclose = () => client.close()
      upstream.onerror = () => client.close()
    },
    message: (client: ServerWebSocket<Link>, message: string | Buffer) => {
      if (typeof message !== "string") return
      const { upstream } = client.data
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(message)
      else if (client.data.queue.length < 200) client.data.queue.push(message)
      else client.close()
    },
    close: (client: ServerWebSocket<Link>) => {
      client.data.upstream?.close()
    },
  },
})

const shutdown = async () => {
  await server.stop(true)
  await release()
  process.exit((await booted.shutdown()) ? 0 : 1)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

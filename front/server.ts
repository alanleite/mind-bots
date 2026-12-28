import type { ServerWebSocket } from "bun"
import { homedir } from "node:os"
import { join } from "node:path"
import { maxAudioBytes, queueFull, transcribe, transcribeConfig, voiceReason, voiceScript } from "./transcribe"
import { readLang, withLang } from "./src/i18n"

const usage = `usage: bun server.ts [--lang en|pt]

  --lang   editor language, en or pt (default en; MV_LANG=pt does the same)

MV_HOST  listen addresses, comma separated (default 127.0.0.1)
PORT     port (default 4540)
MV_CORE_URL  core WebSocket address; without it the editor shows the sample map`
if (process.argv.includes("--help")) {
  console.log(usage)
  process.exit(0)
}
const lang = readLang(process.argv.slice(2), process.env)
if (typeof lang !== "string") {
  console.error(`${lang.error}\n\n${usage}`)
  process.exit(1)
}
const hosts = (process.env.MV_HOST ?? "127.0.0.1").split(",").map((host) => host.trim()).filter((host) => host !== "")
if (hosts.length === 0) {
  console.error("MV_HOST has no address; use one or more, comma separated, for example 127.0.0.1")
  process.exit(1)
}

const build = await Bun.build({ entrypoints: [`${import.meta.dir}/src/main.ts`], target: "browser" })
if (!build.success) {
  console.error(build.logs)
  process.exit(1)
}
const script = await build.outputs[0].text()
const coreUrl = process.env.MV_CORE_URL
const coreHttp = coreUrl === undefined ? undefined : new URL(coreUrl.replace(/^ws/, "http"))
const voice = transcribeConfig(process.env, join(homedir(), ".local/share/mind-bots/voice"))
const tls = process.env.MV_TLS_CERT && process.env.MV_TLS_KEY ? { cert: Bun.file(process.env.MV_TLS_CERT), key: Bun.file(process.env.MV_TLS_KEY) } : undefined

type Link = { upstream: WebSocket | null; queue: string[] }

const page = async (): Promise<Response> => {
  const html = await Bun.file(`${import.meta.dir}/index.html`).text()
  const body = withLang(html, lang).replace("</head>", `<script>${coreUrl ? "window.MV_LIVE = true;" : ""}${voiceScript(voiceReason(voice))}</script></head>`)
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } })
}

const readLimited = async (request: Request, limit: number): Promise<Uint8Array | null> => {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of request.body ?? []) {
    size += part.length
    if (size > limit) return null
    parts.push(part)
  }
  const data = new Uint8Array(size)
  parts.reduce((offset, part) => (data.set(part, offset), offset + part.length), 0)
  return data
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

const files = async (request: Request, url: URL): Promise<Response> => {
  if (!coreHttp) return Response.json({ error: "attachments need the core server" }, { status: 503 })
  const type = request.headers.get("content-type")
  const body = request.method === "POST" ? await request.arrayBuffer() : undefined
  const target = new URL(coreHttp)
  target.pathname = url.pathname
  target.search = url.search
  return globalThis
    .fetch(target, { method: request.method, headers: type ? { "content-type": type } : undefined, body })
    .catch(() => Response.json({ error: "the core server did not respond" }, { status: 502 }))
}

const fetch = (request: Request, server: { upgrade: (request: Request, options: { data: Link }) => boolean; timeout: (request: Request, seconds: number) => void }) => {
  const url = new URL(request.url)
  const { pathname } = url
  if (pathname === "/transcribe" && request.method === "POST") {
    server.timeout(request, 0)
    return dictation(request)
  }
  if (pathname === "/files" || pathname.startsWith("/files/")) return files(request, url)
  if (pathname === "/main.js") return new Response(script, { headers: { "content-type": "text/javascript" } })
  if (pathname === "/") return page()
  if (pathname === "/ws" && coreUrl) {
    if (server.upgrade(request, { data: { upstream: null, queue: [] } })) return undefined
    return new Response("use WebSocket", { status: 426 })
  }
  return new Response("not found", { status: 404 })
}

const websocket = {
  open: (client: ServerWebSocket<Link>) => {
    const upstream = new WebSocket(coreUrl!)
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
}

const port = Number(process.env.PORT ?? 4540)
const scheme = tls ? "https" : "http"
for (const hostname of hosts) Bun.serve<Link>({ hostname, port, fetch, websocket, ...(tls ? { tls } : {}) })
console.log(
  `mind-bots editor (${lang}) at ${hosts.map((host) => `${scheme}://${host}:${port}`).join(" and ")}${coreUrl ? `, connected to the core at ${coreUrl}` : " (local core, sample map)"}`,
)

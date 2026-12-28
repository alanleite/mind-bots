import { afterEach, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocketServer } from "ws"
import { connectDaemon } from "./codex"
import { runCommand } from "./exec"

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const undo of cleanup.splice(0)) await undo()
})

const daemon = async (): Promise<{ bin: string; seen: string[] }> => {
  const dir = await mkdtemp(join(tmpdir(), "mv-codex-"))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const socket = join(dir, "s.sock")
  const seen: string[] = []
  const http: Server = createServer()
  const sockets = new WebSocketServer({ server: http })
  sockets.on("connection", (client, request) => {
    seen.push(`path ${request.url}`)
    client.on("message", (data) => {
      const message = JSON.parse(data.toString())
      seen.push(message.method)
      if (message.id !== undefined) client.send(JSON.stringify({ id: message.id, result: { ok: true } }))
    })
  })
  await new Promise<void>((resolve) => http.listen(socket, resolve))
  cleanup.push(() => new Promise<void>((resolve) => (sockets.clients.forEach((client) => client.terminate()), http.close(() => resolve()))))
  const bin = join(dir, "codex")
  writeFileSync(bin, `#!/bin/sh\necho '{"socketPath":"${socket}"}'\n`)
  chmodSync(bin, 0o755)
  return { bin, seen }
}

test("the Codex client starts the daemon program, connects over its unix socket and does the handshake", async () => {
  const { bin, seen } = await daemon()
  const rpc = await connectDaemon(bin, "/nowhere")({ message: () => undefined, closed: () => undefined })
  expect(await rpc.call("ping", {})).toEqual({ ok: true })
  rpc.close()
  expect(seen).toEqual(["path /", "initialize", "initialized", "ping"])
})

test("a missing Codex program is explained and a missing command is reported by the runner", async () => {
  await expect(connectDaemon("/nonexistent/codex", "/nowhere")({ message: () => undefined, closed: () => undefined })).rejects.toThrow("the Codex program was not found")
  expect(await runCommand(["/nonexistent/program"])).toEqual({ missing: "/nonexistent/program" })
  expect(await runCommand(["sh", "-c", "echo out; echo err >&2; exit 3"])).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" })
})

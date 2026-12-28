import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as WebStream } from "node:stream/web"
import { WebSocketServer, type WebSocket } from "ws"

const backpressureLimit = 16 * 1024 * 1024

export type Client = { send: (text: string) => number; close: () => void }

export type Connection = { message: (text: string) => void; close: () => void }

export type WebOptions = {
  hostname: string
  port: number
  fetch: (request: Request) => Response | Promise<Response>
  accepts: (pathname: string) => boolean
  connect: (client: Client) => Connection
}

export type WebServer = { port: number; stop: () => Promise<void> }

const originOf = (request: IncomingMessage) => `http://${request.headers.host ?? "localhost"}`

const headersOf = (request: IncomingMessage): Headers => {
  const headers = new Headers()
  for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
    try {
      headers.append(request.rawHeaders[index]!, request.rawHeaders[index + 1]!)
    } catch {
      continue
    }
  }
  return headers
}

export const toRequest = (request: IncomingMessage, signal: AbortSignal): Request => {
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request)
  return new Request(new URL(request.url ?? "/", originOf(request)), { method: request.method, headers: headersOf(request), signal, ...(body ? { body, duplex: "half" } : {}) } as RequestInit)
}

const respond = async (response: ServerResponse, answer: Response) => {
  const headers: Record<string, string | string[]> = {}
  answer.headers.forEach((value, name) => {
    if (name !== "set-cookie") headers[name] = value
  })
  const cookies = answer.headers.getSetCookie()
  if (cookies.length > 0) headers["set-cookie"] = cookies
  response.writeHead(answer.status, headers)
  if (!answer.body) return void response.end()
  await pipeline(Readable.fromWeb(answer.body as unknown as WebStream), response)
}

const serveRequest = (options: WebOptions) => async (request: IncomingMessage, response: ServerResponse) => {
  const controller = new AbortController()
  response.on("close", () => {
    if (!response.writableFinished) controller.abort()
  })
  try {
    await respond(response, await options.fetch(toRequest(request, controller.signal)))
  } catch {
    if (response.headersSent) response.destroy()
    else {
      response.writeHead(500, { "content-type": "text/plain" })
      response.end("internal error")
    }
  }
}

const clientOf = (socket: WebSocket): Client => ({
  send: (text) => {
    if (socket.readyState !== socket.OPEN || socket.bufferedAmount > backpressureLimit) return 0
    socket.send(text)
    return text.length
  },
  close: () => socket.close(),
})

export const serveWeb = (options: WebOptions): Promise<WebServer> =>
  new Promise((resolve, reject) => {
    const sockets = new WebSocketServer({ noServer: true })
    const server = createServer(serveRequest(options))
    server.on("upgrade", (request, socket, head) => {
      const pathname = (() => {
        try {
          return new URL(request.url ?? "/", originOf(request)).pathname
        } catch {
          return undefined
        }
      })()
      if (pathname === undefined || !options.accepts(pathname)) {
        socket.write(`HTTP/1.1 ${pathname === undefined ? "400 Bad Request" : "404 Not Found"}\r\nConnection: close\r\n\r\n`)
        socket.destroy()
        return
      }
      sockets.handleUpgrade(request, socket, head, (socket) => {
        const connection = options.connect(clientOf(socket))
        socket.on("message", (data, binary) => {
          if (!binary) connection.message(data.toString())
        })
        socket.on("close", () => connection.close())
        socket.on("error", () => socket.terminate())
      })
    })
    server.once("error", reject)
    server.listen(options.port, options.hostname, () => {
      server.off("error", reject)
      resolve({
        port: (server.address() as AddressInfo).port,
        stop: () =>
          new Promise<void>((done) => {
            sockets.clients.forEach((client) => client.terminate())
            server.close(() => done())
            server.closeAllConnections()
          }),
      })
    })
  })

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Attachment } from "../../core/index"
import type { FileStore } from "../../provider/src/border"

export const maxFileBytes = 10 * 1024 * 1024

const isRef = (ref: string) => /^[0-9a-f]{64}$/.test(ref)

export const createAttachmentStore = (dir: string): FileStore => {
  mkdirSync(dir, { recursive: true })
  return {
    put: (file): Attachment => {
      const ref = createHash("sha256").update(file.data).digest("hex")
      const path = join(dir, ref)
      if (!existsSync(path)) {
        writeFileSync(`${path}.tmp`, file.data)
        renameSync(`${path}.tmp`, path)
      }
      return { ref, name: file.name, mime: file.mime }
    },
    get: (ref) => {
      if (!isRef(ref)) return undefined
      try {
        return new Uint8Array(readFileSync(join(dir, ref)))
      } catch {
        return undefined
      }
    },
  }
}

const inline = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

const fileName = (name: string) => Array.from(name.replace(/[^\p{L}\p{N}._ -]/gu, "_")).slice(0, 120).join("") || "file"

export const handleFiles = async (request: Request, store: FileStore): Promise<Response> => {
  const url = new URL(request.url)
  const json = (status: number, body: unknown) => Response.json(body, { status })
  if (request.method === "POST" && url.pathname === "/files") {
    const name = (url.searchParams.get("name") ?? "").trim()
    const mime = (request.headers.get("content-type") ?? "").split(";")[0]!.trim() || "application/octet-stream"
    if (name === "") return json(400, { error: "provide the file name" })
    if (Number(request.headers.get("content-length") ?? 0) > maxFileBytes) return json(413, { error: `the file exceeds ${maxFileBytes / 1024 / 1024} MB` })
    const data = new Uint8Array(await request.arrayBuffer())
    if (data.length > maxFileBytes) return json(413, { error: `the file exceeds ${maxFileBytes / 1024 / 1024} MB` })
    if (data.length === 0) return json(400, { error: "the file is empty" })
    return json(200, store.put({ name, mime, data }))
  }
  const match = /^\/files\/([0-9a-f]{64})$/.exec(url.pathname)
  if (request.method === "GET" && match) {
    const data = store.get(match[1]!)
    if (!data) return json(404, { error: "file not found" })
    const mime = url.searchParams.get("mime") ?? ""
    const shown = inline.has(mime)
    const name = fileName(url.searchParams.get("name") ?? "file")
    return new Response(new Blob([data as Uint8Array<ArrayBuffer>]), {
      headers: {
        "content-type": shown ? mime : "application/octet-stream",
        "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "private, max-age=31536000, immutable",
      },
    })
  }
  return json(404, { error: "not found" })
}

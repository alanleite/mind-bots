import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, extname, join } from "node:path"
import type { FileData } from "./contract"

export type LocalFiles = { folders: string[]; read: (path: string) => FileData | undefined }

export const noFiles: LocalFiles = { folders: [], read: () => undefined }

export const attachedHeader = "Attached files (open them from these paths):"

const fileLimit = 10 * 1024 * 1024

const mimes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".html": "text/html",
  ".xml": "application/xml",
  ".zip": "application/zip",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
}

export const mimeOf = (path: string): string => mimes[extname(path).toLowerCase()] ?? "application/octet-stream"

export const readLocal = (path: string): FileData | undefined => {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size > fileLimit) return undefined
    return { name: basename(path), mime: mimeOf(path), data: new Uint8Array(readFileSync(path)) }
  } catch {
    return undefined
  }
}

const safeName = (name: string) => {
  const clean = name.replace(/[\u0000-\u001f\/\\]/g, "_").trim()
  return clean === "" || clean === "." || clean === ".." ? "file" : clean
}

export const saveFile = (folder: string, file: FileData) => {
  const dir = join(folder, createHash("sha256").update(file.data).digest("hex"))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, safeName(file.name))
  writeFileSync(path, file.data)
  return path
}

export const baseName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

export const withPaths = (text: string, paths: string[]) =>
  [text, paths.length > 0 ? [attachedHeader, ...paths.map((path) => `- ${path}`)].join("\n") : ""].filter((part) => part.trim() !== "").join("\n\n")

export const listedFiles = (raw: string, local: LocalFiles): { text: string; files: (FileData | string)[] } => {
  const at = raw.lastIndexOf(attachedHeader)
  const tail = at < 0 ? [] : raw.slice(at + attachedHeader.length).split("\n").filter((line) => line.trim() !== "")
  const listed = tail.length > 0 && tail.every((line) => line.startsWith("- ")) ? tail.map((line) => line.slice(2)) : []
  return {
    text: listed.length > 0 ? raw.slice(0, at).trimEnd() : raw,
    files: listed.map((path) => (local.folders.some((folder) => folder !== "" && path.startsWith(`${folder}/`)) && !path.includes("/../") ? local.read(path) : undefined) ?? baseName(path)),
  }
}

export const withMissing = (text: string, all: (FileData | string)[]): { text: string; files: FileData[] } => ({
  text: [text, ...all.flatMap((entry) => (typeof entry === "string" ? [`[attachment unavailable: ${entry}]`] : []))].filter((part) => part.trim() !== "").join("\n"),
  files: all.flatMap((entry) => (typeof entry === "string" ? [] : [entry])),
})

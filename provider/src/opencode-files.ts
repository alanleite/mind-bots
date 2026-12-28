import type { FileData } from "./contract"

export const promptFiles = (files: FileData[]) =>
  files.map((file) => ({ uri: `data:${file.mime};base64,${Buffer.from(file.data).toString("base64")}`, name: file.name }))

const baseName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path

const decoded = (base64: unknown): Uint8Array | undefined => {
  if (typeof base64 !== "string") return undefined
  try {
    return new Uint8Array(Buffer.from(base64, "base64"))
  } catch {
    return undefined
  }
}

export const userFiles = (files: unknown): FileData[] =>
  (Array.isArray(files) ? files : []).flatMap((file) => {
    const data = decoded(file?.data)
    return data && typeof file.mime === "string" ? [{ name: typeof file.name === "string" && file.name !== "" ? baseName(file.name) : "file", mime: file.mime, data }] : []
  })

export const unavailableFiles = (files: unknown): string[] =>
  (Array.isArray(files) ? files : []).flatMap((file) => (userFiles([file]).length > 0 ? [] : [typeof file?.name === "string" && file.name !== "" ? baseName(file.name) : "file"]))

export const userMessage = (text: string, files: unknown): { text: string; files: FileData[] } => {
  const missing = unavailableFiles(files)
  const note = missing.map((name) => `[attachment unavailable: ${name}]`).join("\n")
  return { text: [text, note].filter((part) => part.trim() !== "").join("\n"), files: userFiles(files) }
}

export const toolImages = (content: unknown): FileData[] =>
  (Array.isArray(content) ? content : []).flatMap((item) => {
    if (item?.type !== "file" || typeof item.mime !== "string" || !item.mime.startsWith("image/") || typeof item.uri !== "string") return []
    const match = /^data:[^;,]*;base64,(.*)$/s.exec(item.uri)
    const data = match ? decoded(match[1]) : undefined
    return data ? [{ name: typeof item.name === "string" && item.name !== "" ? baseName(item.name) : "image", mime: item.mime, data }] : []
  })

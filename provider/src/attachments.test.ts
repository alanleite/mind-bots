import { expect, test } from "bun:test"
import type { Attachment, MindMap } from "../../core/index"
import { createBorder, type FileStore } from "./border"
import type { FileData } from "./contract"
import { promptFiles, toolImages, userFiles } from "./opencode-files"
import type { Provider } from "./provider"
import { createSimulatedProvider } from "./simulated"
import { initialState, translate } from "./translate"

const fast = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / 100))
const settle = (ms = 80) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const memoryStore = (): FileStore & { blobs: Map<string, Uint8Array> } => {
  const blobs = new Map<string, Uint8Array>()
  return {
    blobs,
    put: (file) => {
      const ref = new Bun.CryptoHasher("sha256").update(file.data).digest("hex")
      blobs.set(ref, file.data)
      return { ref, name: file.name, mime: file.mime }
    },
    get: (ref) => blobs.get(ref),
  }
}

const png: FileData = { name: "screen.png", mime: "image/png", data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) }
const text: FileData = { name: "note.txt", mime: "text/plain", data: new TextEncoder().encode("hi") }

const map = (): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "Map" },
    n1: { id: "n1", parent: "root", order: 0, title: "Revisar" },
  },
})

const started = async (provider: Provider, files?: FileStore) => {
  const border = createBorder(map(), { simulated: provider }, {}, files)
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: "simulated", model: "simulated/large", group: "/simulated/new" })
  await settle()
  return border
}

test("a message with an attachment reaches the simulated provider with the bytes, and the image it returns enters the conversation by reference", async () => {
  const files = memoryStore()
  const sim = createSimulatedProvider(fast, "attach")
  const received: FileData[][] = []
  const provider: Provider = { ...sim, attach: (agent, request, data) => (received.push(data), sim.attach(agent, request, data)) }
  const border = await started(provider, files)
  const attachments = [files.put(png), files.put(text)]
  const result = await border.act({ type: "sendMessage", id: "n1", text: "see", attachments })
  expect(result).toMatchObject({ ok: true, errors: [] })
  expect(received).toEqual([[png, text]])
  await settle()
  const conversation = border.conversation("n1")
  expect(conversation).toContainEqual({ from: "user", text: "see", attachments })
  expect(conversation).toContainEqual({ from: "agent", text: "Received 2 files: screen.png (image/png, 7 bytes), note.txt (text/plain, 2 bytes)." })
  expect(conversation).toContainEqual({ from: "agent", text: "This is the image I received.", attachments: [attachments[0]!] })
  expect(JSON.stringify(border.state())).not.toContain("137,80")
  expect(border.rejected()).toEqual([])
})

test("the conversation read from the harness brings the attachments as server references", async () => {
  const files = memoryStore()
  const border = await started(createSimulatedProvider(fast, "lido"), files)
  await border.act({ type: "sendMessage", id: "n1", text: "", attachments: [files.put(png)] })
  await settle()
  files.blobs.clear()
  await border.act({ type: "loadConversation", id: "n1" })
  const ref = new Bun.CryptoHasher("sha256").update(png.data).digest("hex")
  const withImage = border.conversation("n1").filter((message) => message.attachments)
  expect(withImage.map((message) => [message.from, message.attachments])).toEqual([
    ["user", [{ ref, name: "screen.png", mime: "image/png" }]],
    ["agent", [{ ref, name: "screen.png", mime: "image/png" }]],
  ])
  expect(files.blobs.has(ref)).toBe(true)
})

test("an attachment is refused without the capability, without storage or with an unknown reference", async () => {
  const files = memoryStore()
  const { attach: _, ...withoutAttach } = createSimulatedProvider(fast, "without")
  const attachment = files.put(png)
  const lacking = await started(withoutAttach, files)
  expect(await lacking.act({ type: "sendMessage", id: "n1", text: "x", attachments: [attachment] })).toEqual({ ok: false, error: "provider simulated does not support sending files" })
  const unstored = await started(createSimulatedProvider(fast, "sem2"))
  expect(await unstored.act({ type: "sendMessage", id: "n1", text: "x", attachments: [attachment] })).toEqual({ ok: false, error: "this server does not store files" })
  const unknown = await started(createSimulatedProvider(fast, "sem3"), files)
  const ghost: Attachment = { ref: "f".repeat(64), name: "vanished.png", mime: "image/png" }
  expect(await unknown.act({ type: "sendMessage", id: "n1", text: "x", attachments: [ghost] })).toEqual({ ok: false, error: "file not found on the server: vanished.png" })
  expect(unknown.conversation("n1").some((message) => message.text === "x")).toBe(false)
})

test("OpenCode: an attachment becomes a data URL in the prompt; tool images and user files come back as bytes", () => {
  expect(promptFiles([text])).toEqual([{ uri: "data:text/plain;base64,aGk=", name: "note.txt" }])
  const content = [
    { type: "text", text: "Image read successfully" },
    { type: "file", uri: "data:image/png;base64,iVBORw==", mime: "image/png", name: "/tmp/x/blue.png" },
    { type: "file", uri: "data:text/plain;base64,aGk=", mime: "text/plain", name: "/tmp/x/a.txt" },
  ]
  expect(toolImages(content)).toEqual([{ name: "blue.png", mime: "image/png", data: new Uint8Array([137, 80, 78, 71]) }])
  expect(userFiles([{ data: "aGk=", mime: "text/plain", source: { type: "inline" }, name: "note.txt" }])).toEqual([text])
})

test("OpenCode live: a tool that returns an image becomes an agent message with the file", () => {
  const state = { ...initialState(1000), agents: { ses_1: null } }
  const raw = { type: "session.tool.success", data: { sessionID: "ses_1", id: "t1", content: [{ type: "file", uri: "data:image/png;base64,iVBORw==", mime: "image/png", name: "/a/b.png" }] } }
  expect(translate(state, raw).events).toEqual([{ type: "agentSaid", agentRef: "ses_1", text: "", files: [{ name: "b.png", mime: "image/png", data: new Uint8Array([137, 80, 78, 71]) }] }])
  expect(translate(state, { type: "session.tool.success", data: { sessionID: "ses_1", id: "t2", content: [{ type: "text", text: "ok" }] } }).events).toEqual([])
})

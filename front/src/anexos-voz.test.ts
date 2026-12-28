import { expect, test } from "bun:test"
import { cleanTranscript, queueFull, transcribe, transcribeConfig, voiceProblem, voiceReason, voiceScript, wavFile } from "../transcribe"
import { translate } from "./i18n"
import { checkFiles, fileUrl, isImage, maxFileBytes, pastedName, readClipboard, sizeLabel } from "./attachments"
import { clock, dictationProblem, insertText, microphoneError, serverText, toPcm16 } from "./voice"

test("dictation: over HTTP outside localhost the reason is the insecure context, with the address", () => {
  expect(dictationProblem({ secure: false, media: false, recorder: true, origin: "http://example.com:4540" })).toContain("HTTPS or on localhost")
  expect(dictationProblem({ secure: false, media: false, recorder: true, origin: "http://example.com:4540" })).toContain("http://example.com:4540")
  expect(dictationProblem({ secure: true, media: false, recorder: true, origin: "x" })).toBe("This browser does not offer audio recording.")
  expect(dictationProblem({ secure: true, media: true, recorder: true, origin: "x" })).toBeNull()
})

test("dictation: microphone errors become clear messages", () => {
  expect(microphoneError("NotAllowedError", "")).toContain("denied the microphone")
  expect(microphoneError("NotFoundError", "")).toBe("No microphone found on this device.")
  expect(microphoneError("NotReadableError", "")).toContain("in use")
  expect(microphoneError("TypeError", "failed")).toBe("Could not open the microphone: failed")
})

test("dictation: the text goes in at the cursor, with a space only when needed", () => {
  expect(insertText("", 0, 0, "hey")).toEqual({ value: "hey", caret: 3 })
  expect(insertText("do this", 7, 7, "now")).toEqual({ value: "do this now", caret: 11 })
  expect(insertText("do  this", 3, 3, "it")).toEqual({ value: "do it this", caret: 5 })
  expect(insertText("swap THIS text", 5, 9, "that")).toEqual({ value: "swap that text", caret: 9 })
  expect(clock(65)).toBe("1:05")
})

test("transcription: removes silence marks and joins the lines", () => {
  expect(cleanTranscript("\n Hello, agent.\n [BLANK_AUDIO]\n Write the test.\n")).toBe("Hello, agent. Write the test.")
  expect(cleanTranscript("[BLANK_AUDIO]\n")).toBe("")
})

test("transcription: clear refusal without the model or the engine, with empty or odd audio", async () => {
  const none = transcribeConfig({}, "/does/not/exist")
  expect(voiceProblem(none)).toContain("Voice dictation is not set up")
  expect(await transcribe(new Uint8Array([1, 2]), none)).toEqual({ ok: false, status: 503, error: voiceProblem(none)! })
  expect(await transcribe(new Uint8Array([]), none)).toEqual({ ok: false, status: 400, error: "the audio arrived empty" })
  expect(await transcribe(new Uint8Array([1]), none)).toEqual({ ok: false, status: 400, error: "the audio must be 16 kHz mono 16-bit PCM" })
  const own = transcribeConfig({ MV_WHISPER_MODEL: import.meta.path, MV_WHISPER_ADDON: import.meta.path, MV_WHISPER_LANGUAGE: "pt" }, "/x", "linux-x64")
  expect(own).toEqual({ system: "linux-x64", engine: { kind: "addon", path: import.meta.path }, model: import.meta.path, language: "pt" })
  expect(voiceProblem(own)).toBeNull()
  expect(transcribeConfig({ MV_WHISPER_BIN: "/usr/bin/whisper-cli" }, "/x").engine).toEqual({ kind: "cli", path: "/usr/bin/whisper-cli" })
  expect(transcribeConfig({}, "/x").language).toBe("auto")
  expect(transcribeConfig({}, "/v", "darwin-arm64").engine).toEqual({ kind: "addon", path: "/v/engine/package/index.node" })
  expect(transcribeConfig({}, "/v", "linux-x64").engine).toEqual({ kind: "cli", path: "/v/engine/whisper-bin-ubuntu-x64/whisper-cli" })
  expect(voiceProblem(transcribeConfig({}, "/v", "linux-arm64"))).toBe("Voice dictation is not available on linux-arm64: there is no speech engine for it.")
})

test("transcription: the WAV given to whisper-cli is a mono 16 kHz 16-bit file around the PCM", () => {
  const wav = wavFile(new Uint8Array([1, 2, 3, 4]))
  const view = new DataView(wav.buffer)
  expect(String.fromCharCode(...wav.slice(0, 4), ...wav.slice(8, 16))).toBe("RIFFWAVEfmt ")
  expect([wav.length, view.getUint32(4, true), view.getUint32(24, true), view.getUint16(22, true), view.getUint16(34, true), view.getUint32(40, true)]).toEqual([48, 40, 16000, 1, 16, 4])
  expect(Array.from(wav.slice(44))).toEqual([1, 2, 3, 4])
})

test("transcription: the page script carries the reason and escapes tags", () => {
  expect(voiceScript(null)).toBe("")
  expect(voiceScript({ code: "failed", failure: "</script>" })).toBe('window.MV_VOICE_PROBLEM = {"code":"failed","failure":"\\u003c/script>"};')
})

test("dictation: the server reason comes first, and the recording becomes mono 16-bit PCM", () => {
  expect(dictationProblem({ secure: true, media: true, recorder: true, origin: "x", server: "Voice dictation is not set up" })).toBe("Voice dictation is not set up")
  expect(dictationProblem({ secure: false, media: false, recorder: true, origin: "http://a", server: null })).toContain("HTTPS")
  const pcm = new Int16Array(toPcm16([new Float32Array([1, -1, 0.5]), new Float32Array([1, -1, -0.5])]))
  expect(Array.from(pcm)).toEqual([32767, -32767, 0])
})

test("attachments: size and count limits with a clear refusal", () => {
  const result = checkFiles(9, [
    { name: "a.png", size: 10 },
    { name: "big.zip", size: maxFileBytes + 1 },
    { name: "empty.txt", size: 0 },
    { name: "b.png", size: 10 },
  ])
  expect(result.accepted).toEqual([0])
  expect(result.refused).toEqual(["big.zip is 10.0 MB; the limit is 10 MB per file.", "empty.txt is empty.", "b.png was left out: at most 10 files per message."])
  expect(sizeLabel(2048)).toBe("2 KB")
})

test("attachments: file address from the reference; only common images open as images", () => {
  const attachment = { ref: "a".repeat(64), name: "blue screen.png", mime: "image/png" }
  expect(fileUrl(attachment)).toBe(`/files/${"a".repeat(64)}?mime=image%2Fpng&name=blue+screen.png`)
  expect(isImage(attachment)).toBe(true)
  expect(isImage({ ...attachment, mime: "image/svg+xml" })).toBe(false)
})

test("transcription: a request cancelled while queued does not run; the queue has a limit", async () => {
  expect(queueFull()).toBe(false)
  const config = transcribeConfig({}, "/does/not/exist")
  expect(await transcribe(new Uint8Array([1, 2]), config, AbortSignal.abort())).toEqual({ ok: false, status: 499, error: "request cancelled" })
})

const when = new Date(2026, 11, 27, 9, 5, 7)

test("paste: an unnamed image gets a readable name; a named file stays as it is", () => {
  expect(pastedName({ name: "image.png", type: "image/png" }, when, 0)).toBe("image-2026-12-27-090507.png")
  expect(pastedName({ name: "", type: "image/jpeg" }, when, 1)).toBe("image-2026-12-27-090507-2.jpg")
  expect(pastedName({ name: "note.pdf", type: "application/pdf" }, when, 0)).toBe("note.pdf")
})

test("paste: files and items of the same file do not duplicate (Chrome sends both; Safari sometimes just one)", () => {
  const shot = new File(["x"], "image.png", { type: "image/png", lastModified: 5 })
  const both = readClipboard({ files: [shot], items: [{ kind: "file", getAsFile: () => shot }, { kind: "string", getAsFile: () => null }], text: "" }, when)
  expect(both.files.map((file) => file.name)).toEqual(["image-2026-12-27-090507.png"])
  expect(both.files[0]!.type).toBe("image/png")
  const onlyItems = readClipboard({ items: [{ kind: "file", getAsFile: () => shot }], text: "" }, when)
  expect(onlyItems.files).toHaveLength(1)
})

test("paste: several files from the file manager; their names that come as text are not pasted, real text is", () => {
  const a = new File(["a"], "a.txt", { type: "text/plain" })
  const b = new File(["b"], "b.md", { type: "text/markdown" })
  const finder = readClipboard({ files: [a, b], text: "a.txt\nb.md" }, when)
  expect(finder.files.map((file) => file.name)).toEqual(["a.txt", "b.md"])
  expect(finder.text).toBe("")
  expect(readClipboard({ files: [a], text: "look at this" }, when).text).toBe("look at this")
})

test("paste: text only has no files and the text stays intact", () => {
  expect(readClipboard({ files: [], items: [{ kind: "string", getAsFile: () => null }], text: "oi" }, when)).toEqual({ files: [], text: "oi" })
})

test("the dictation notice from the server is translated in the editor from its reason code", () => {
  expect(serverText({ code: "noEngine", system: "linux-arm64" })).toBe("Voice dictation is not available on linux-arm64: there is no speech engine for it.")
  expect(serverText({ code: "missing", model: "/v/m.bin", engine: "/v/e" })).toBe("Voice dictation is not set up. Not found: speech model (/v/m.bin) and speech engine (/v/e). Run “mind-bots setup” to download them.")
  expect(translate("pt", "voice.serverFailed", { failure: "x" })).toBe("O ditado por voz está indisponível: x.")
  expect(voiceReason(transcribeConfig({}, "/v", "linux-arm64"))).toEqual({ code: "noEngine", system: "linux-arm64" })
})

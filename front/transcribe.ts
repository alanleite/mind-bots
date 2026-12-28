import { dlopen, FFIType, ptr } from "bun:ffi"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"

export type Transcription = { ok: true; text: string } | { ok: false; status: number; error: string }

export type EngineKind = "addon" | "cli"

export type EngineFile = { kind: EngineKind; path: string }

export type TranscribeConfig = { system: string; engine: EngineFile | null; model: string; language: string }

type Addon = { transcribeData: (audio: ArrayBuffer, options: object) => { promise: Promise<{ result: string }> }; release: () => Promise<void> }

export const modelFile = "ggml-large-v3-turbo-q5_0.bin"
export const engineDir = "engine"
export const engineEntries: Record<string, { kind: EngineKind; entry: string }> = {
  "darwin-arm64": { kind: "addon", entry: "package/index.node" },
  "linux-x64": { kind: "cli", entry: "whisper-bin-ubuntu-x64/whisper-cli" },
}
export const sampleRate = 16000
export const maxAudioBytes = 25 * 1024 * 1024
export const maxQueued = 2
const timeoutMs = 300_000

export const transcribeConfig = (env: Record<string, string | undefined>, dir: string, system = `${process.platform}-${process.arch}`): TranscribeConfig => {
  const own = env.MV_WHISPER_BIN ? { kind: "cli" as const, path: env.MV_WHISPER_BIN } : env.MV_WHISPER_ADDON ? { kind: "addon" as const, path: env.MV_WHISPER_ADDON } : null
  const entry = engineEntries[system]
  return {
    system,
    engine: own ?? (entry ? { kind: entry.kind, path: join(dir, engineDir, entry.entry) } : null),
    model: env.MV_WHISPER_MODEL ?? join(dir, modelFile),
    language: env.MV_WHISPER_LANGUAGE ?? "auto",
  }
}

let engineFailure: string | null = null

export type VoiceReason = { code: "noEngine"; system: string } | { code: "failed"; failure: string } | { code: "missing"; model?: string; engine?: string }

export const voiceReason = (config: TranscribeConfig): VoiceReason | null => {
  if (!config.engine) return { code: "noEngine", system: config.system }
  if (engineFailure) return { code: "failed", failure: engineFailure }
  const model = existsSync(config.model) ? undefined : config.model
  const engine = existsSync(config.engine.path) ? undefined : config.engine.path
  return model === undefined && engine === undefined ? null : { code: "missing", ...(model ? { model } : {}), ...(engine ? { engine } : {}) }
}

export const reasonText = (reason: VoiceReason): string => {
  if (reason.code === "noEngine") return `Voice dictation is not available on ${reason.system}: there is no speech engine for it.`
  if (reason.code === "failed") return `Voice dictation is unavailable: ${reason.failure}.`
  const missing = [reason.model ? `speech model (${reason.model})` : null, reason.engine ? `speech engine (${reason.engine})` : null].filter((part) => part !== null)
  return `Voice dictation is not set up: ${missing.join(" and ")} not found. Run "mind-bots setup" to download them.`
}

export const voiceProblem = (config: TranscribeConfig): string | null => {
  const reason = voiceReason(config)
  return reason === null ? null : reasonText(reason)
}

export const voiceScript = (reason: VoiceReason | null): string => (reason ? `window.MV_VOICE_PROBLEM = ${JSON.stringify(reason).replace(/</g, "\\u003c")};` : "")

export const cleanTranscript = (output: string): string =>
  output
    .split("\n")
    .map((line) => line.replace(/\[BLANK_AUDIO\]/g, "").trim())
    .filter((line) => line !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()

export const wavFile = (pcm: Uint8Array): Uint8Array => {
  const header = new DataView(new ArrayBuffer(44))
  const text = (offset: number, value: string) => [...value].forEach((char, index) => header.setUint8(offset + index, char.charCodeAt(0)))
  text(0, "RIFF")
  header.setUint32(4, 36 + pcm.length, true)
  text(8, "WAVEfmt ")
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, sampleRate, true)
  header.setUint32(28, sampleRate * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  text(36, "data")
  header.setUint32(40, pcm.length, true)
  const wav = new Uint8Array(44 + pcm.length)
  wav.set(new Uint8Array(header.buffer), 0)
  wav.set(pcm, 44)
  return wav
}

const threads = () => Math.min(8, availableParallelism())

const failureOf = (message: string): string => `the speech engine failed to load: ${message}${message.includes("libgomp") ? " (install the libgomp1 package, the OpenMP runtime, and start mind-bots again)" : ""}`

const run = async (command: string[]): Promise<{ code: number; stdout: string; stderr: string } | { missing: string }> => {
  let child
  try {
    child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  } catch {
    return { missing: command[0]! }
  }
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  clearTimeout(timer)
  return { code, stdout, stderr }
}

const mute = (): (() => void) => {
  if (process.platform === "win32") return () => undefined
  let libc
  try {
    libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
      dup: { args: [FFIType.i32], returns: FFIType.i32 },
      dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      open: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      close: { args: [FFIType.i32], returns: FFIType.i32 },
    })
  } catch {
    return () => undefined
  }
  const saved = libc.symbols.dup(2)
  const sink = libc.symbols.open(ptr(Buffer.from("/dev/null\0")), 1)
  libc.symbols.dup2(sink, 2)
  return () => {
    libc.symbols.dup2(saved, 2)
    libc.symbols.close(sink)
    libc.symbols.close(saved)
  }
}

const quietly = <T>(run: () => T): T => {
  const restore = mute()
  try {
    return run()
  } finally {
    restore()
  }
}

let queue: Promise<unknown> = Promise.resolve()
let queued = 0
let loaded: { key: string; addon: Promise<Addon> } | null = null

export const queueFull = (): boolean => queued >= maxQueued

const load = (config: TranscribeConfig): Promise<Addon> => {
  const key = `${config.engine!.path}\n${config.model}`
  if (loaded?.key === key) return loaded.addon
  const addon = Promise.resolve().then((): Addon => {
    const module = { exports: {} as { WhisperContext: (new (options: object) => Addon) & { toggleNativeLog?: (enable: boolean) => void } } }
    process.dlopen(module, config.engine!.path)
    module.exports.WhisperContext.toggleNativeLog?.(false)
    return quietly(() => new module.exports.WhisperContext({ filePath: config.model, useGpu: true }))
  })
  loaded = { key, addon }
  addon.then(
    () => {
      engineFailure = null
    },
    (error) => {
      engineFailure = failureOf(error instanceof Error ? error.message : String(error))
      if (loaded?.addon === addon) loaded = null
    },
  )
  return addon
}

export const warm = async (config: TranscribeConfig): Promise<string | null> => {
  if (!config.engine) return voiceProblem(config)
  if (config.engine.kind === "addon") return load(config).then(() => null, () => engineFailure)
  const checked = await run([config.engine.path, "--help"])
  if ("missing" in checked) engineFailure = failureOf(`${checked.missing} not found`)
  else if (checked.code !== 0) engineFailure = failureOf(checked.stderr.trim().split("\n").pop() ?? `exit ${checked.code}`)
  else engineFailure = null
  return engineFailure
}

export const release = async (): Promise<void> => {
  const current = loaded
  loaded = null
  await current?.addon.then(
    async (addon) => {
      const restore = mute()
      try {
        await addon.release()
      } finally {
        restore()
      }
    },
    () => undefined,
  )
}

export const transcribe = (audio: Uint8Array, config: TranscribeConfig, signal?: AbortSignal): Promise<Transcription> => {
  queued += 1
  const job = queue
    .then((): Promise<Transcription> | Transcription => (signal?.aborted ? { ok: false, status: 499, error: "request cancelled" } : transcribeNow(audio, config)))
    .finally(() => {
      queued -= 1
    })
  queue = job.catch(() => undefined)
  return job
}

const recognizeWithCli = async (audio: Uint8Array, config: TranscribeConfig): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "mv-voice-"))
  try {
    const wav = join(dir, "speech.wav")
    await Bun.write(wav, wavFile(audio))
    const recognized = await run([config.engine!.path, "-m", config.model, "-l", config.language, "-f", wav, "-nt", "-np", "-t", String(threads())])
    if ("missing" in recognized) throw new Error(`${recognized.missing} not found`)
    if (recognized.code !== 0) throw new Error(recognized.stderr.trim().split("\n").pop() || `exit ${recognized.code}`)
    return recognized.stdout
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const recognizeWithAddon = async (audio: Uint8Array, config: TranscribeConfig): Promise<string> => {
  const addon = await load(config)
  const buffer = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer
  return (await addon.transcribeData(buffer, { language: config.language, maxThreads: threads() }).promise).result
}

const transcribeNow = async (audio: Uint8Array, config: TranscribeConfig): Promise<Transcription> => {
  if (audio.length === 0) return { ok: false, status: 400, error: "the audio arrived empty" }
  if (audio.length > maxAudioBytes) return { ok: false, status: 413, error: `the audio is over ${maxAudioBytes / 1024 / 1024} MB` }
  if (audio.length % 2 !== 0) return { ok: false, status: 400, error: "the audio must be 16 kHz mono 16-bit PCM" }
  const problem = voiceProblem(config)
  if (problem) return { ok: false, status: 503, error: problem }
  try {
    const text = cleanTranscript(config.engine!.kind === "addon" ? await recognizeWithAddon(audio, config) : await recognizeWithCli(audio, config))
    return text === "" ? { ok: false, status: 422, error: "no speech recognized" } : { ok: true, text }
  } catch (error) {
    return { ok: false, status: 500, error: `transcription failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

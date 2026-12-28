import type { VoiceReason } from "../transcribe"
import { t } from "./i18n"
import { injectStyle } from "./style"

export type DictationEnv = { secure: boolean; media: boolean; recorder: boolean; origin: string; server?: VoiceReason | string | null }

export const serverText = (reason: VoiceReason | string): string => {
  if (typeof reason === "string") return reason
  if (reason.code === "noEngine") return t("voice.serverNoEngine", { system: reason.system })
  if (reason.code === "failed") return t("voice.serverFailed", { failure: reason.failure })
  const parts = [reason.model ? t("voice.partModel", { path: reason.model }) : null, reason.engine ? t("voice.partEngine", { path: reason.engine }) : null].filter((part) => part !== null)
  return t("voice.serverMissing", { parts: parts.join(t("voice.partJoin")) })
}

export const sampleRate = 16000

export const toPcm16 = (channels: Float32Array[]): ArrayBuffer => {
  const length = channels[0]?.length ?? 0
  const pcm = new Int16Array(length)
  for (let index = 0; index < length; index += 1) {
    const mixed = channels.reduce((sum, channel) => sum + channel[index]!, 0) / channels.length
    pcm[index] = Math.round(Math.max(-1, Math.min(1, mixed)) * 32767)
  }
  return pcm.buffer
}

export const decodeRecording = async (audio: Blob): Promise<ArrayBuffer> => {
  const decoded = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(await audio.arrayBuffer())
  return toPcm16(Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel)))
}

export const dictationProblem = (env: DictationEnv): string | null => {
  if (env.server) return serverText(env.server)
  if (!env.secure) return t("voice.insecure", { origin: env.origin })
  if (!env.media || !env.recorder) return t("voice.noRecording")
  return null
}

export const microphoneError = (name: string, message: string): string => {
  if (name === "NotAllowedError" || name === "SecurityError") return t("voice.denied")
  if (name === "NotFoundError" || name === "OverconstrainedError") return t("voice.notFound")
  if (name === "NotReadableError" || name === "AbortError") return t("voice.busy")
  return t("voice.openFailed", { reason: message || name })
}

export const insertText = (value: string, start: number, end: number, text: string): { value: string; caret: number } => {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lead = before !== "" && !/\s$/.test(before) ? " " : ""
  const trail = after !== "" && !/^\s/.test(after) ? " " : ""
  const inserted = `${lead}${text}${trail}`
  return { value: `${before}${inserted}${after}`, caret: before.length + lead.length + text.length }
}

export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

export type Dictation = { button: HTMLButtonElement; setEnabled: (enabled: boolean) => void; cancel: () => void }

type Deps = { onText: (text: string) => void; onNotice: (text: string, tone: "info" | "error") => void; onStart: () => void }

const css = `
.s-mic { flex: none; min-width: 32px; height: 32px; padding: 0 8px; border: 0; border-radius: 16px; background: transparent; color: var(--mv-muted);
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; font: inherit; font-size: var(--fs-1, 12px); line-height: var(--lh-1, 16px); font-variant-numeric: tabular-nums; cursor: pointer; }
.s-mic svg { flex: none; width: 18px; height: 18px; }
.s-mic:hover:not(:disabled) { background: var(--mv-hover); color: var(--mv-ink); }
.s-mic:disabled { opacity: .4; cursor: default; }
.s-mic.recording { background: var(--mv-danger-soft); color: var(--mv-alarm); }
.s-mic.recording svg { animation: s-mic-pulse 1.2s ease-in-out infinite; }
.s-mic.transcribing svg, .s-mic.starting svg { animation: s-mic-spin 1s linear infinite; }
.s-mic.transcribing { cursor: progress; }
@keyframes s-mic-pulse { 50% { opacity: .45; } }
@keyframes s-mic-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .s-mic svg { animation: none !important; } }
.s-mic:focus-visible { outline: 2px solid color-mix(in srgb, var(--c) 45%, transparent); outline-offset: 1px; }
`

const micIcons = {
  idle: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="5.5" y="1.75" width="5" height="8" rx="2.5"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2"/></svg>',
  recording: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>',
  busy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5"/></svg>',
}


export const createDictation = (deps: Deps): Dictation => {
  injectStyle("voice", css)
  const button = document.createElement("button")
  button.type = "button"
  button.className = "s-mic"
  let state: "idle" | "starting" | "recording" | "transcribing" = "idle"
  let enabled = true
  let recorder: MediaRecorder | null = null
  let started = 0
  let timer = 0
  let generation = 0

  const problem = () =>
    dictationProblem({
      secure: window.isSecureContext,
      media: typeof navigator.mediaDevices?.getUserMedia === "function",
      recorder: typeof MediaRecorder === "function",
      origin: location.origin,
      server: (window as unknown as { MV_VOICE_PROBLEM?: VoiceReason | string }).MV_VOICE_PROBLEM ?? null,
    })

  const render = () => {
    const blocked = problem()
    button.classList.toggle("unavailable", blocked !== null)
    button.classList.toggle("recording", state === "recording")
    button.classList.toggle("transcribing", state === "transcribing")
    button.classList.toggle("starting", state === "starting")
    button.setAttribute("aria-pressed", String(state === "recording"))
    button.disabled = state === "transcribing" || state === "starting" || (!enabled && state === "idle")
    const elapsed = clock(Math.floor((Date.now() - started) / 1000))
    button.innerHTML = state === "recording" ? micIcons.recording : state === "idle" ? micIcons.idle : micIcons.busy
    if (state === "recording") button.append(elapsed)
    const label =
      state === "recording"
        ? t("voice.recording", { elapsed })
        : state === "transcribing"
          ? t("voice.transcribing")
          : state === "starting"
            ? t("voice.opening")
            : blocked ?? t("voice.dictate")
    button.title = label
    button.setAttribute("aria-label", label)
  }

  const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop())

  const send = async (audio: Blob, mine: number) => {
    state = "transcribing"
    render()
    try {
      const pcm = await decodeRecording(audio).catch(() => null)
      if (!pcm) {
        if (mine === generation) deps.onNotice(t("voice.unreadable"), "error")
        return
      }
      const response = await fetch("/transcribe", { method: "POST", headers: { "content-type": `audio/L16;rate=${sampleRate}` }, body: pcm })
      const body = (await response.json().catch(() => ({}))) as { text?: string; error?: string }
      if (mine !== generation) return
      if (response.ok && typeof body.text === "string") deps.onText(body.text)
      else deps.onNotice(t("voice.failed", { reason: body.error ?? t("voice.errorStatus", { status: response.status }) }), "error")
    } catch {
      if (mine === generation) deps.onNotice(t("voice.noServer"), "error")
    } finally {
      if (mine === generation) {
        state = "idle"
        render()
      }
    }
  }

  const start = async () => {
    const blocked = problem()
    if (blocked) return deps.onNotice(blocked, "info")
    button.focus({ preventScroll: true })
    const mine = ++generation
    state = "starting"
    render()
    let stream: MediaStream | null = null
    let active: MediaRecorder
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (mine !== generation) return stopTracks(stream)
      active = new MediaRecorder(stream)
    } catch (error) {
      if (stream) stopTracks(stream)
      if (mine !== generation) return
      state = "idle"
      render()
      const failure = error as { name?: string; message?: string }
      return deps.onNotice(microphoneError(failure?.name ?? "", failure?.message ?? ""), "error")
    }
    const opened = stream
    const chunks: Blob[] = []
    recorder = active
    active.addEventListener("dataavailable", (event) => event.data.size > 0 && chunks.push(event.data))
    active.addEventListener("stop", () => {
      const audio = new Blob(chunks, { type: active.mimeType })
      stopTracks(opened)
      if (mine !== generation) return
      window.clearInterval(timer)
      recorder = null
      if (audio.size === 0) {
        state = "idle"
        render()
        return deps.onNotice(t("voice.nothing"), "info")
      }
      void send(audio, mine)
    })
    active.start()
    deps.onStart()
    started = Date.now()
    state = "recording"
    timer = window.setInterval(render, 500)
    render()
  }

  button.addEventListener("click", () => {
    if (state === "recording") recorder?.stop()
    else if (state === "idle") void start()
  })

  render()
  return {
    button,
    setEnabled: (value) => {
      enabled = value
      render()
    },
    cancel: () => {
      if (state === "idle") return
      generation += 1
      window.clearInterval(timer)
      if (recorder?.state === "recording") recorder.stop()
      recorder = null
      state = "idle"
      render()
    },
  }
}

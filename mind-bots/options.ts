import { join } from "node:path"
import { langChoice, type Lang } from "../front/src/i18n"

export type Options = {
  providers: string[]
  control: boolean
  readOnly: boolean
  port: number
  host: string
  data: string
  lang: Lang
}

export type Reading = { ok: true; options: Options } | { ok: false; error: string } | { ok: "help" } | { ok: "version" } | { ok: "setup"; data: string; yes: boolean }

export const kinds = ["sim", "opencode", "claude-code", "codex"]

export const help = `usage: mind-bots [--provider sim|opencode|claude-code|codex[,other]] [--control] [--port 4580] [--host 127.0.0.1] [--data folder] [--lang en|pt]
       mind-bots setup [--yes] [--data folder]

  --provider   one or more, comma separated (default sim, simulated agents)
  --control    drives the sessions and turns scheduling on; without it, opencode, claude-code and codex are read-only
  --port       editor port (default 4580)
  --host       listen address (default 127.0.0.1)
  --data       folder for the map and the attachments (default ~/.local/share/mind-bots)
  --lang       editor language, en or pt (default en; MV_LANG=pt does the same)

opencode: MV_OPENCODE_URL (address) and MV_OPENCODE_PASSWORD (password)
claude-code: MV_CLAUDE_DIR (Claude Code projects folder) and MV_CLAUDE_BIN (claude program)
codex: MV_CODEX_HOME (Codex folder, default ~/.codex) and MV_CODEX_BIN (codex program)

setup: downloads what voice dictation needs (speech model, 574 MB, and the speech engine, 1.5 to 10 MB by system) into <data>/voice, checking sha256; --yes skips the question.
  The first run offers it too; without it everything else works and the editor says dictation is unavailable.
dictation: MV_WHISPER_MODEL (ggml model file), MV_WHISPER_BIN (whisper-cli program), MV_WHISPER_ADDON (whisper.cpp Node addon) and MV_WHISPER_LANGUAGE (default auto) replace the downloaded ones`

const valued = new Set(["--provider", "--port", "--host", "--data", "--lang"])
const flags = new Set(["--control", "--help", "--version"])

const readSetup = (args: string[], home: string): Reading => {
  let data = join(home, ".local/share/mind-bots")
  let yes = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "--yes") yes = true
    else if (arg === "--data") {
      const value = args[index + 1]
      if (value === undefined || value.startsWith("--")) return { ok: false, error: "--data needs a value" }
      data = value
      index += 1
    } else return { ok: false, error: `unknown option for setup: ${arg}` }
  }
  return { ok: "setup", data, yes }
}

export const readOptions = (args: string[], home: string, env: Record<string, string | undefined>): Reading => {
  if (args[0] === "setup") return readSetup(args.slice(1), home)
  const values = new Map<string, string>()
  const seen = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (valued.has(arg)) {
      const value = args[index + 1]
      if (value === undefined || value.startsWith("--")) return { ok: false, error: `${arg} needs a value` }
      values.set(arg, value)
      index += 1
    } else if (flags.has(arg)) seen.add(arg)
    else return { ok: false, error: `unknown option: ${arg}` }
  }
  if (seen.has("--help")) return { ok: "help" }
  if (seen.has("--version")) return { ok: "version" }
  const providers = (values.get("--provider") ?? "sim").split(",").filter((kind) => kind !== "")
  if (providers.length === 0 || providers.some((kind) => !kinds.includes(kind)) || new Set(providers).size !== providers.length)
    return { ok: false, error: "--provider must be sim, opencode, claude-code or codex, comma separated and without repeats" }
  const port = Number(values.get("--port") ?? 4580)
  if (!Number.isInteger(port) || port < 0 || port > 65535) return { ok: false, error: "invalid port" }
  if (providers.includes("opencode") && !env.MV_OPENCODE_URL) return { ok: false, error: "with --provider opencode, set MV_OPENCODE_URL (and MV_OPENCODE_PASSWORD)" }
  const rawLang = values.get("--lang") ?? (env.MV_LANG || undefined)
  const lang = rawLang === undefined ? "en" : langChoice(rawLang)
  if (lang === null) return { ok: false, error: "--lang (or MV_LANG) must be en or pt" }
  const control = seen.has("--control")
  const readOnly = !control && providers.some((kind) => kind !== "sim")
  return {
    ok: true,
    options: { providers, control, readOnly, port, host: values.get("--host") ?? "127.0.0.1", data: values.get("--data") ?? join(home, ".local/share/mind-bots"), lang },
  }
}

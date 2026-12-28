import { expect, test } from "bun:test"
import { readOptions } from "./options"

const home = "/home"

test("defaults: simulated, 127.0.0.1, own folder", () => {
  expect(readOptions([], home, {})).toEqual({ ok: true, options: { providers: ["sim"], control: false, readOnly: false, port: 4580, host: "127.0.0.1", data: "/home/.local/share/mind-bots", lang: "en" } })
})

test("opencode requires the URL by environment variable; with it, read-only until --control", () => {
  expect(readOptions(["--provider", "opencode"], home, {})).toEqual({ ok: false, error: "with --provider opencode, set MV_OPENCODE_URL (and MV_OPENCODE_PASSWORD)" })
  const reading = readOptions(["--provider", "opencode"], home, { MV_OPENCODE_URL: "http://x" })
  expect(reading.ok === true && [reading.options.control, reading.options.readOnly]).toEqual([false, true])
  const controlled = readOptions(["--provider", "opencode", "--control", "--port", "5000", "--host", "0.0.0.0", "--data", "/d"], home, { MV_OPENCODE_URL: "http://x" })
  expect(controlled).toEqual({ ok: true, options: { providers: ["opencode"], control: true, readOnly: false, port: 5000, host: "0.0.0.0", data: "/d", lang: "en" } })
})

test("several providers, with claude-code read-only without --control", () => {
  const reading = readOptions(["--provider", "opencode,claude-code"], home, { MV_OPENCODE_URL: "http://x" })
  expect(reading.ok === true && [reading.options.providers, reading.options.readOnly]).toEqual([["opencode", "claude-code"], true])
  const only = readOptions(["--provider", "claude-code"], home, {})
  expect(only.ok === true && only.options.readOnly).toBe(true)
  const three = readOptions(["--provider", "claude-code,codex", "--control"], home, {})
  expect(three.ok === true && [three.options.providers, three.options.control, three.options.readOnly]).toEqual([["claude-code", "codex"], true, false])
  const codex = readOptions(["--provider", "codex"], home, {})
  expect(codex.ok === true && codex.options.readOnly).toBe(true)
})

test("simulated accepts --control (turns scheduling on)", () => {
  const reading = readOptions(["--control"], home, {})
  expect(reading.ok === true && [reading.options.control, reading.options.readOnly]).toEqual([true, false])
})

test("clear refusals", () => {
  expect(readOptions(["--port", "x"], home, {})).toEqual({ ok: false, error: "invalid port" })
  expect(readOptions(["--port"], home, {})).toEqual({ ok: false, error: "--port needs a value" })
  expect(readOptions(["--provider", "x"], home, {}).ok).toBe(false)
  expect(readOptions(["--provider", "sim,sim"], home, {}).ok).toBe(false)
  expect(readOptions(["--foo"], home, {})).toEqual({ ok: false, error: "unknown option: --foo" })
  expect(readOptions(["--help"], home, {}).ok).toBe("help")
  expect(readOptions(["--version"], home, {}).ok).toBe("version")
})

test("setup subcommand: own folder, --yes and refusals", () => {
  expect(readOptions(["setup"], home, {})).toEqual({ ok: "setup", data: "/home/.local/share/mind-bots", yes: false })
  expect(readOptions(["setup", "--yes", "--data", "/d"], home, {})).toEqual({ ok: "setup", data: "/d", yes: true })
  expect(readOptions(["setup", "--port", "1"], home, {})).toEqual({ ok: false, error: "unknown option for setup: --port" })
  expect(readOptions(["setup", "--data"], home, {})).toEqual({ ok: false, error: "--data needs a value" })
})

test("the editor language comes from --lang or MV_LANG, English by default", () => {
  const langOf = (args: string[], env: Record<string, string | undefined>) => {
    const reading = readOptions(args, "/home", env)
    return reading.ok === true ? reading.options.lang : reading
  }
  expect(langOf([], {})).toBe("en")
  expect(langOf([], { MV_LANG: "pt" })).toBe("pt")
  expect(langOf(["--lang", "pt"], {})).toBe("pt")
  expect(langOf(["--lang", "en"], { MV_LANG: "pt" })).toBe("en")
  expect(langOf(["--lang", "fr"], {})).toEqual({ ok: false, error: "--lang (or MV_LANG) must be en or pt" })
})

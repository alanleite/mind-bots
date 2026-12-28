import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const bundleFiles = ["mind-bots.js", "node-sqlite3-wasm.wasm"]

export const versionOf = (mainSource: string): string => {
  const found = /const version = "([^"]+)"/.exec(mainSource)
  if (!found) throw new Error("version not found in main.ts")
  return found[1]!
}

export const manifest = (version: string) => ({
  name: "mind-bots",
  description: "A mind map to see and direct AI agents (OpenCode, Claude Code and Codex)",
  version,
  license: "MIT",
  author: "Alan Leite <alanleite@me.com>",
  repository: { type: "git", url: "git+https://github.com/alanleite/mind-bots.git" },
  homepage: "https://github.com/alanleite/mind-bots#readme",
  publishConfig: { access: "public" },
  keywords: ["ai-agents", "mind-map", "opencode", "claude-code", "codex"],
  type: "module",
  bin: { "mind-bots": "bin/mind-bots.js" },
  files: bundleFiles.map((file) => `bin/${file}`),
  engines: { node: ">=20" },
})

const run = (cwd: string, cmd: string[]) => {
  const done = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

const main = () => {
  const here = import.meta.dir
  const mainSource = readFileSync(join(here, "../main.ts"), "utf8")
  if (process.argv[2] === "--version") {
    console.log(versionOf(mainSource))
    return
  }
  const bundle = resolve(process.argv[2] ?? join(here, "../dist/node"))
  const out = resolve(process.argv[3] ?? join(here, "dist"))
  const version = versionOf(mainSource)
  const license = join(here, "../../LICENSE")
  if (!existsSync(license)) throw new Error(`missing ${license}`)
  for (const file of bundleFiles) if (!existsSync(join(bundle, file))) throw new Error(`missing ${join(bundle, file)}; run bun build.ts in mind-bots first`)
  rmSync(out, { recursive: true, force: true })
  const dir = join(out, "mind-bots")
  mkdirSync(join(dir, "bin"), { recursive: true })
  for (const file of bundleFiles) cpSync(join(bundle, file), join(dir, "bin", file))
  chmodSync(join(dir, "bin/mind-bots.js"), 0o755)
  cpSync(join(here, "README.md"), join(dir, "README.md"))
  cpSync(license, join(dir, "LICENSE"))
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest(version), null, 2)}\n`)
  const tgz = run(dir, ["npm", "pack", "--pack-destination", out, "--silent"]).split("\n").pop()!
  console.log(`mind-bots@${version}  ${tgz}  ${(statSync(join(out, tgz)).size / 1048576).toFixed(2)} MiB`)
}

if (import.meta.main) main()

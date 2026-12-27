import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export type System = { key: string; os: string; cpu: string; source: string; file: string }

export const scope = "@alanleite"

export const systems: System[] = [
  { key: "darwin-arm64", os: "darwin", cpu: "arm64", source: "mind-bots-macos-arm64", file: "mind-bots" },
  { key: "linux-x64", os: "linux", cpu: "x64", source: "mind-bots-linux-x64", file: "mind-bots" },
]

export const versionOf = (mainSource: string): string => {
  const found = /const version = "([^"]+)"/.exec(mainSource)
  if (!found) throw new Error("version not found in main.ts")
  return found[1]!
}

const common = (version: string) => ({
  version,
  license: "MIT",
  author: "Alan Leite <alanleite@me.com>",
  repository: { type: "git", url: "git+https://github.com/alanleite/mind-bots.git" },
  homepage: "https://github.com/alanleite/mind-bots#readme",
  publishConfig: { access: "public" },
})

export const platformManifest = (system: System, version: string) => ({
  name: `${scope}/mind-bots-${system.key}`,
  description: `mind-bots binary for ${system.key}`,
  ...common(version),
  os: [system.os],
  cpu: [system.cpu],
  files: [`bin/${system.file}`],
  preferUnplugged: true,
})

export const mainManifest = (version: string) => ({
  name: "mind-bots",
  description: "A mind map to see and direct AI agents (OpenCode, Claude Code and Codex)",
  ...common(version),
  keywords: ["ai-agents", "mind-map", "opencode", "claude-code", "codex"],
  bin: { "mind-bots": "bin/mind-bots.js" },
  files: ["bin/mind-bots.js"],
  engines: { node: ">=16" },
  optionalDependencies: Object.fromEntries(systems.map((system) => [`${scope}/mind-bots-${system.key}`, version])),
})

const write = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)

const run = (cwd: string, cmd: string[]) => {
  const done = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

const main = () => {
  const here = import.meta.dir
  if (process.argv[2] === "--version") {
    console.log(versionOf(readFileSync(join(here, "../main.ts"), "utf8")))
    return
  }
  const [given, outGiven = join(here, "dist")] = process.argv.slice(2)
  const binaries = given && resolve(given)
  const out = resolve(outGiven)
  if (!binaries) {
    console.error("usage: bun npm/pack.ts <folder with mind-bots-macos-arm64 and mind-bots-linux-x64> [output folder]")
    process.exit(1)
  }
  const version = versionOf(readFileSync(join(here, "../main.ts"), "utf8"))
  const license = join(here, "../../LICENSE")
  if (!existsSync(license)) throw new Error(`missing ${license}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const packages: { dir: string; name: string }[] = []

  for (const system of systems) {
    const source = join(binaries, system.source)
    if (!existsSync(source)) throw new Error(`missing ${source}`)
    const dir = join(out, `mind-bots-${system.key}`)
    mkdirSync(join(dir, "bin"), { recursive: true })
    cpSync(source, join(dir, "bin", system.file))
    chmodSync(join(dir, "bin", system.file), 0o755)
    write(join(dir, "package.json"), platformManifest(system, version))
    packages.push({ dir, name: `${scope}/mind-bots-${system.key}` })
  }

  const main = join(out, "mind-bots")
  mkdirSync(join(main, "bin"), { recursive: true })
  cpSync(join(here, "launcher.js"), join(main, "bin/mind-bots.js"))
  chmodSync(join(main, "bin/mind-bots.js"), 0o755)
  cpSync(join(here, "README.md"), join(main, "README.md"))
  write(join(main, "package.json"), mainManifest(version))
  packages.push({ dir: main, name: "mind-bots" })

  for (const pkg of packages) {
    cpSync(license, join(pkg.dir, "LICENSE"))
    const tgz = run(pkg.dir, ["npm", "pack", "--pack-destination", out, "--silent"]).split("\n").pop()!
    console.log(`${pkg.name}@${version}  ${tgz}  ${(statSync(join(out, tgz)).size / 1048576).toFixed(1)} MiB`)
  }
}

if (import.meta.main) main()

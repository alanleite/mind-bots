#!/usr/bin/env node
const { spawn } = require("node:child_process")
const { chmodSync } = require("node:fs")

const systems = {
  "darwin-arm64": { pkg: "@alanleite/mind-bots-darwin-arm64", file: "mind-bots" },
  "linux-x64": { pkg: "@alanleite/mind-bots-linux-x64", file: "mind-bots" },
}

const choose = (platform, arch) => systems[`${platform}-${arch}`] ?? null

const unsupported = (platform, arch) => `mind-bots does not support ${platform}-${arch} yet. Supported systems: macOS Apple Silicon (darwin-arm64) and Linux x64 (linux-x64).`

const missing = (system) => `the package ${system.pkg} is not installed. Reinstall without --omit=optional (or --no-optional) so npm brings the binary for your system.`

const find = (system, resolve) => {
  try {
    return resolve(`${system.pkg}/bin/${system.file}`)
  } catch {
    return null
  }
}

const run = (binary, args) => {
  try {
    chmodSync(binary, 0o755)
  } catch {}
  const child = spawn(binary, args, { stdio: "inherit" })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal))
  child.on("error", (error) => {
    console.error(`mind-bots: ${error.message}`)
    process.exit(1)
  })
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exit(code ?? 1)
  })
}

const main = () => {
  const system = choose(process.platform, process.arch)
  if (!system) {
    console.error(unsupported(process.platform, process.arch))
    process.exit(1)
  }
  const binary = find(system, require.resolve)
  if (!binary) {
    console.error(missing(system))
    process.exit(1)
  }
  run(binary, process.argv.slice(2))
}

if (require.main === module) main()

module.exports = { systems, choose, unsupported, missing, find }

#!/usr/bin/env node
const { spawn } = require("node:child_process")
const { createHash } = require("node:crypto")
const { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } = require("node:fs")
const { homedir } = require("node:os")
const { join } = require("node:path")
const { gunzipSync } = require("node:zlib")

const systems = {
  "darwin-arm64": { pkg: "@alanleite/mind-bots-darwin-arm64", file: "mind-bots" },
  "linux-x64": { pkg: "@alanleite/mind-bots-linux-x64", file: "mind-bots" },
}

const choose = (platform, arch) => systems[`${platform}-${arch}`] ?? null

const unsupported = (platform, arch) => `mind-bots does not support ${platform}-${arch} yet. Supported systems: macOS Apple Silicon (darwin-arm64) and Linux x64 (linux-x64).`

const failed = (system, reason) =>
  `mind-bots: the binary package ${system.pkg} is not installed and could not be fetched (${reason}). Connect to the internet and run the command again; if it keeps failing, clear the npx cache with: rm -rf "$(npm config get cache)/_npx"`

const find = (system, resolve) => {
  try {
    return resolve(`${system.pkg}/bin/${system.file}`)
  } catch {
    return null
  }
}

const cacheRoot = (env, platform, home) => (platform === "darwin" ? join(home, "Library", "Caches", "mind-bots") : join(env.XDG_CACHE_HOME || join(home, ".cache"), "mind-bots"))

const registryOf = (env) => (env.MIND_BOTS_REGISTRY || env.npm_config_registry || "https://registry.npmjs.org").replace(/\/+$/, "")

const integrityOk = (data, integrity) => typeof integrity === "string" && integrity.startsWith("sha512-") && `sha512-${createHash("sha512").update(data).digest("base64")}` === integrity

const untar = (archive, name) => {
  const tar = gunzipSync(archive)
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512)
    const file = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "")
    if (file === "") return null
    const size = parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0", 8)
    if (file === name) return tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return null
}

const get = (url, redirects = 5) =>
  new Promise((resolve, reject) => {
    const client = url.startsWith("http:") ? require("node:http") : require("node:https")
    client
      .get(url, { headers: { accept: "application/json, application/octet-stream" } }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && redirects > 0) {
          response.resume()
          resolve(get(new URL(response.headers.location, url).href, redirects - 1))
          return
        }
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`${url} answered ${response.statusCode}`))
          return
        }
        const parts = []
        response.on("data", (part) => parts.push(part))
        response.on("end", () => resolve(Buffer.concat(parts)))
        response.on("error", reject)
      })
      .on("error", reject)
  })

const fetchBinary = async (system, key, version, root, registry, announce) => {
  const target = join(root, "binaries", version, key, system.file)
  if (existsSync(target)) return target
  announce(`mind-bots: the binary package ${system.pkg} was not installed; fetching ${version} from the npm registry (once)...`)
  const metadata = JSON.parse((await get(`${registry}/${system.pkg.replace("/", "%2f")}/${version}`)).toString("utf8"))
  const tarball = metadata.dist && metadata.dist.tarball
  if (!tarball) throw new Error("the registry gave no tarball address")
  const data = await get(tarball)
  if (!integrityOk(data, metadata.dist.integrity)) throw new Error("the downloaded package does not match the registry's sha512 integrity")
  const binary = untar(data, `package/bin/${system.file}`)
  if (!binary) throw new Error("the package has no binary")
  mkdirSync(join(root, "binaries", version, key), { recursive: true })
  const partial = `${target}.${process.pid}.tmp`
  writeFileSync(partial, binary)
  chmodSync(partial, 0o755)
  renameSync(partial, target)
  return target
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

const main = async () => {
  const system = choose(process.platform, process.arch)
  if (!system) {
    console.error(unsupported(process.platform, process.arch))
    process.exit(1)
  }
  let binary = find(system, require.resolve)
  if (!binary) {
    try {
      binary = await fetchBinary(system, `${process.platform}-${process.arch}`, require("../package.json").version, cacheRoot(process.env, process.platform, homedir()), registryOf(process.env), (line) => console.error(line))
    } catch (error) {
      console.error(failed(system, error.message))
      process.exit(1)
    }
  }
  run(binary, process.argv.slice(2))
}

if (require.main === module) main()

module.exports = { systems, choose, unsupported, failed, find, cacheRoot, registryOf, integrityOk, untar, fetchBinary }

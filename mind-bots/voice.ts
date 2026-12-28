import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { runCommand } from "../provider/src/exec"
import { engineDir, engineEntries, modelFile, release, sampleRate, transcribe, transcribeConfig, warm } from "../front/transcribe"

export type Download = { name: string; url: string; sha256: string; bytes: number }

const modelCommit = "5359861c739e955e79d9a303bcbc70fb988958b1"
const whisperRelease = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907"

export const model: Download = {
  name: "speech model",
  url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${modelCommit}/${modelFile}`,
  sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  bytes: 574041195,
}

export const engines: Record<string, Download> = {
  "darwin-arm64": {
    name: "speech engine",
    url: "https://registry.npmjs.org/@fugood/node-whisper-darwin-arm64/-/node-whisper-darwin-arm64-1.1.3.tgz",
    sha256: "cb54d7e9050a896d794193367769b0c93e77c51e34861d521140c2dd8cc501dc",
    bytes: 1516419,
  },
  "linux-x64": {
    name: "speech engine",
    url: `${whisperRelease}/whisper-bin-ubuntu-x64.tar.gz`,
    sha256: "a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd",
    bytes: 10413708,
  },
}

export const sizeLabel = (bytes: number): string => (bytes >= 1e8 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e6).toFixed(1)} MB`)

export const extract = (archive: string, into: string): void => {
  mkdirSync(into, { recursive: true })
  const done = spawnSync("tar", ["-xf", archive, "-C", into], { encoding: "utf8" })
  if (done.status !== 0) throw new Error(`could not unpack ${archive}: ${(done.error?.message ?? done.stderr).trim() || `tar exited with ${done.status}`}`)
}

export const voiceDir = (data: string): string => join(data, "voice")

const skipFile = "skipped"

export const skipped = (dir: string): boolean => existsSync(join(dir, skipFile))

export const markSkipped = (dir: string, value: boolean): void => {
  mkdirSync(dir, { recursive: true })
  if (value) writeFileSync(join(dir, skipFile), "")
  else rmSync(join(dir, skipFile), { force: true })
}

const progress = (name: string, done: number, total: number, tty: boolean, last: { at: number; step: number }): void => {
  const percent = Math.floor((done / total) * 100)
  if (tty) {
    if (done < total && Date.now() - last.at < 250) return
    last.at = Date.now()
    process.stdout.write(`\r  ${name}: ${sizeLabel(done)} of ${sizeLabel(total)} (${percent}%)\u001b[K`)
    if (done >= total) process.stdout.write("\n")
  } else if (percent >= last.step + 10 || done >= total) {
    last.step = percent
    console.log(`  ${name}: ${percent}%`)
  }
}

const fetchRange = async (download: Download, from: number): Promise<Response> => {
  const response = await fetch(download.url, { headers: from > 0 ? { range: `bytes=${from}-` } : {}, redirect: "follow" })
  if (!response.ok || !response.body) throw new Error(`${download.url} answered ${response.status}`)
  return response
}

const attempt = async (download: Download, part: string): Promise<void> => {
  const hasher = createHash("sha256")
  let have = existsSync(part) ? statSync(part).size : 0
  if (have > download.bytes) {
    rmSync(part)
    have = 0
  }
  const response = have > 0 && have < download.bytes ? await fetchRange(download, have) : await fetchRange(download, 0)
  if (have > 0 && response.status === 206) hasher.update(readFileSync(part).subarray(0, have))
  else {
    have = 0
    writeFileSync(part, "")
  }
  if (have > 0) console.log(`  resuming ${download.name} at ${sizeLabel(have)}`)
  const last = { at: 0, step: -10 }
  const tty = process.stdout.isTTY === true
  for await (const chunk of response.body!) {
    appendFileSync(part, chunk)
    hasher.update(chunk)
    have += chunk.length
    progress(download.name, have, download.bytes, tty, last)
  }
  if (have !== download.bytes) throw new Error(`${download.name}: received ${have} of ${download.bytes} bytes`)
  const digest = hasher.digest("hex")
  if (digest !== download.sha256) {
    rmSync(part, { force: true })
    throw new Error(`${download.name}: sha256 mismatch (got ${digest}, expected ${download.sha256}); the partial file was removed`)
  }
}

export const fetchVerified = async (download: Download, part: string, attempts = 3): Promise<void> => {
  for (let number = 1; ; number += 1) {
    try {
      return await attempt(download, part)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes("sha256 mismatch") || number >= attempts) throw error
      console.log(`  ${message}; retrying (${number}/${attempts - 1})`)
    }
  }
}

export type Plan = { key: string; missing: Download[] }

export const plan = (dir: string, key: string): Plan | null => {
  const engine = engines[key]
  const entry = engineEntries[key]
  if (!engine || !entry) return null
  return { key, missing: [existsSync(join(dir, engineDir, entry.entry)) ? null : engine, existsSync(join(dir, modelFile)) ? null : model].filter((item) => item !== null) }
}

export const install = async (dir: string, work: Plan): Promise<void> => {
  mkdirSync(dir, { recursive: true })
  for (const item of work.missing) {
    const isModel = item === model
    const part = join(dir, isModel ? `${modelFile}.part` : "engine.archive.part")
    console.log(`Downloading the ${item.name} (${sizeLabel(item.bytes)})`)
    await fetchVerified(item, part)
    if (isModel) renameSync(part, join(dir, modelFile))
    else {
      const unpacked = join(dir, `${engineDir}.tmp`)
      rmSync(unpacked, { recursive: true, force: true })
      extract(part, unpacked)
      rmSync(part)
      rmSync(join(dir, engineDir), { recursive: true, force: true })
      renameSync(unpacked, join(dir, engineDir))
    }
  }
}

let pending = ""
let ended = false

export const readLine = (): Promise<string | null> =>
  new Promise((resolve) => {
    const take = (): boolean => {
      const end = pending.indexOf("\n")
      if (end >= 0) {
        resolve(pending.slice(0, end))
        pending = pending.slice(end + 1)
        return true
      }
      if (!ended) return false
      resolve(pending === "" ? null : pending)
      pending = ""
      return true
    }
    if (take()) return
    const done = () => {
      process.stdin.off("data", onData)
      process.stdin.off("end", onEnd)
      process.stdin.pause()
    }
    const onData = (chunk: Buffer | string) => {
      pending += chunk.toString()
      if (take()) done()
    }
    const onEnd = () => {
      ended = true
      if (take()) done()
    }
    process.stdin.on("data", onData)
    process.stdin.on("end", onEnd)
    process.stdin.resume()
  })

export const ask = async (question: string): Promise<boolean> => {
  for (;;) {
    process.stdout.write(`${question} [Y/n] `)
    const line = await readLine()
    if (line === null) {
      process.stdout.write("\n")
      return false
    }
    const answer = line.trim().toLowerCase()
    if (answer === "" || answer === "y" || answer === "yes") return true
    if (answer === "n" || answer === "no") return false
  }
}

export const offer = (work: Plan): string =>
  `Voice dictation needs a one-time download: ${work.missing.map((item) => `${item.name} ${sizeLabel(item.bytes)}`).join(" and ")}.`

export const engineProblem = async (dir: string): Promise<string | null> => {
  const config = transcribeConfig(process.env, dir)
  const failure = await warm(config)
  const test = failure ? null : await transcribe(new Uint8Array(sampleRate * 2), config)
  await release()
  return failure ?? (test && !test.ok && test.status !== 422 ? test.error : null)
}

export const checkEngine = async (dir: string, progress: (seconds: number) => void): Promise<string | null> => {
  const started = Date.now()
  const timer = setInterval(() => progress(Math.round((Date.now() - started) / 1000)), 1000)
  const ran = await runCommand([process.execPath, process.argv[1]!, "__check-engine", dir])
  clearInterval(timer)
  const output = "missing" in ran ? "" : ran.stdout
  try {
    return (JSON.parse(output.trim().split("\n").pop() ?? "") as { problem: string | null }).problem
  } catch {
    return `the engine check stopped without an answer (exit ${"missing" in ran ? ran.missing : ran.code})`
  }
}

const verify = async (dir: string): Promise<boolean> => {
  const tty = process.stdout.isTTY === true
  console.log("Checking the engine with the model. The first check on this program compiles GPU kernels once and can take a minute or more; later runs take a second.")
  const problem = await checkEngine(dir, (seconds) => {
    if (tty) process.stdout.write(`\r  still working: ${seconds}s\u001b[K`)
    else if (seconds % 10 === 0) console.log(`  still working: ${seconds}s`)
  })
  if (tty) process.stdout.write("\r\u001b[K")
  if (problem) console.error(`Voice dictation will not work: ${problem}`)
  return problem === null
}

export const setup = async (data: string, yes: boolean, firstRun: boolean): Promise<void> => {
  const dir = voiceDir(data)
  const work = plan(dir, `${process.platform}-${process.arch}`)
  if (!work) {
    console.log(`Voice dictation has no speech engine for ${process.platform}-${process.arch}; everything else works.`)
    return
  }
  if (work.missing.length === 0) {
    markSkipped(dir, false)
    if (await verify(dir)) console.log(`Voice dictation is ready (files in ${dir}).`)
    else process.exitCode = 1
    return
  }
  console.log(`${offer(work)} They go into ${dir}, are checked by sha256 and need no other program.`)
  if (!yes && !(await ask("Download now?"))) {
    if (firstRun) markSkipped(dir, true)
    console.log("Skipped. Run `mind-bots setup` whenever you want dictation; everything else works without it.")
    return
  }
  try {
    await install(dir, work)
    markSkipped(dir, false)
    if (await verify(dir)) console.log("Voice dictation is ready.")
    else if (!firstRun) process.exitCode = 1
  } catch (error) {
    console.error(`Voice dictation setup failed: ${error instanceof Error ? error.message : String(error)}\nRun \`mind-bots setup\` again to resume; everything else works without it.`)
    if (!firstRun) process.exitCode = 1
  }
}

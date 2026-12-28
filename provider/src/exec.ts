import { spawn } from "node:child_process"

export type Ran = { code: number; stdout: string; stderr: string } | { missing: string }

export const runCommand = (command: string[], options: { env?: Record<string, string | undefined>; timeoutMs?: number } = {}): Promise<Ran> =>
  new Promise((resolve) => {
    const [program = "", ...args] = command
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], ...(options.env ? { env: options.env } : {}) })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => child.kill(), options.timeoutMs)
    child.stdout.on("data", (part: Buffer) => out.push(part))
    child.stderr.on("data", (part: Buffer) => err.push(part))
    child.once("error", () => {
      clearTimeout(timer)
      resolve({ missing: program })
    })
    child.once("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ code: code ?? (signal ? 128 : 1), stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") })
    })
  })

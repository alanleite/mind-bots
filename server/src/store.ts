import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { CoreState } from "../../core/index"

export type Store = {
  load: () => Promise<unknown | undefined>
  save: (state: CoreState) => Promise<void>
  close?: () => void
}

export const createFileStore = (path: string): Store => ({
  load: async () => {
    let text: string
    try {
      text = await readFile(path, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined
      throw new Error(`could not read ${path}: ${String(error)}`)
    }
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new Error(`${path} is not valid JSON: ${String(error)}`)
    }
  },
  save: async (state) => {
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.tmp`
    await writeFile(temporary, JSON.stringify(state, null, 1))
    await rename(temporary, path)
  },
})

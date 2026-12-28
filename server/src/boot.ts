import { validateState, withSides } from "../../core/index"
import type { CoreState } from "../../core/index"
import { createBorder } from "../../provider/src/border"
import type { FileStore } from "../../provider/src/border"
import { readOnly as readOnlyProvider } from "../../provider/src/provider"
import { makeProvider, providerName } from "../../provider/src/run"
import { claudeCodeName } from "../../provider/src/claude-code"
import { codexName } from "../../provider/src/codex"
import { startClock } from "./clock"
import { startServer } from "./server"
import type { RunningServer } from "./server"
import { readOnlyRefusal } from "./readonly"
import type { Store } from "./store"

export type Booted = { server: RunningServer; names: string[]; loaded: boolean; shutdown: () => Promise<boolean> }

export const boot = async (options: {
  kinds: string[]
  control: boolean
  readOnly: boolean
  importDays?: number
  store: Store
  source: string
  files: FileStore
  filesDir: string
  port: number
  fail: (message: string) => never
  listening: (server: RunningServer, info: { names: string[]; loaded: boolean }) => void
}): Promise<Booted> => {
  const { kinds, control, readOnly, importDays, store, files, fail } = options
  const loaded = await store.load().catch((error) => fail(String(error.message ?? error)))
  const empty: CoreState = {
    map: { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } },
    conversations: {},
  }
  const validated = loaded === undefined ? { ok: true as const, state: empty } : validateState(loaded)
  if (!validated.ok) return fail(`${options.source} is invalid:\n  ${validated.errors.join("\n  ")}`)
  const initial = { ...validated.state, map: withSides(validated.state.map) }

  const observing = readOnly || control
  for (const local of [claudeCodeName, codexName]) if (!observing && kinds.includes(local)) fail(`the provider ${local} only runs with --read-only or --control`)
  const providers = Object.fromEntries(
    kinds.map((kind) => {
      const base = (() => {
        try {
          return makeProvider(kind, { observe: observing, prefix: `sim${Date.now().toString(36)}`, attachments: options.filesDir })
        } catch (error) {
          return fail(String((error as Error).message ?? error))
        }
      })()
      const provider = readOnly ? readOnlyProvider(base) : base
      if (observing && !provider.observe) fail(`the provider ${providerName(kind)} does not import existing sessions`)
      return [providerName(kind), provider]
    }),
  )
  const names = Object.keys(providers)
  const border = createBorder(initial.map, providers, initial.conversations, files, control ? () => Date.now() : undefined)
  const server = await startServer({ border, store, port: options.port, provider: names[0], providers: names, files, refuse: readOnly ? readOnlyRefusal : undefined })
  options.listening(server, { names, loaded: loaded !== undefined })

  if (observing) {
    const resynced = () => void server.check("reconnection").catch((error) => console.error(`check failed: ${String(error)}`))
    for (const [name, provider] of Object.entries(providers)) {
      const imported = await provider.observe!({ act: border.act, map: () => border.state().map }, { control, importDays, resynced }).catch((error) => fail(`following failed in provider ${name}: ${String(error)}`))
      console.log(
        importDays === undefined
          ? `following in provider ${name} (${control ? "control" : "read-only"}) what is already on the map: ${imported.groups} groups, ${imported.sessions} sessions, ${imported.running} running`
          : `bulk test import (${importDays} days) from provider ${name}: ${imported.groups} groups, ${imported.sessions} sessions, ${imported.running} running`,
      )
      if (imported.calls.length > 0) console.log(`calls made to harness ${name}: ${imported.calls.join(", ")}`)
    }
  }
  await server.check("startup").catch((error) => console.error(`check failed: ${String(error)}`))
  const stopClock = control ? startClock(border.tick) : undefined
  if (control) console.log("schedule enabled: the clock checks the schedules every second")

  const shutdown = async () => {
    stopClock?.()
    Object.values(providers).forEach((provider) => provider.close?.())
    return server.stop().then(
      () => true,
      (error) => {
        console.error(`error: ${String(error.message ?? error)}`)
        return false
      },
    ).finally(() => store.close?.())
  }
  return { server, names, loaded: loaded !== undefined, shutdown }
}

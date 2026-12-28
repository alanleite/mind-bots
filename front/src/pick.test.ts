import { expect, test } from "bun:test"
import type { Agent, MindMap } from "./core"
import { pickTargets } from "./pick"

const agent = (ref: string): Agent => ({ ref, provider: "sim", model: "m", state: "idle", contextUsed: 0 })

test("targets for handing over the session are the ones the core accepts", () => {
  const map: MindMap = {
    rootId: "r",
    nodes: {
      r: { id: "r", parent: null, order: 0, title: "Mapa" },
      ideia: { id: "ideia", parent: "r", order: 0, title: "Ideia" },
      projeto: { id: "projeto", parent: "r", order: 1, title: "Projeto" },
      dentro: { id: "dentro", parent: "projeto", order: 0, title: "Dentro" },
      session: { id: "session", parent: "r", order: 2, title: "Session", agent: agent("s1") },
      outra: { id: "outra", parent: "r", order: 3, title: "Outra", agent: agent("s2") },
    },
  }
  expect([...pickTargets(map, "session")].sort()).toEqual(["dentro", "ideia", "projeto", "r"])
  expect(pickTargets(map, "session").has("outra")).toBe(false)
  expect(pickTargets(map, "session").has("session")).toBe(false)
})

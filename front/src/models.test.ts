import { expect, test } from "bun:test"
import { diverges, filterModels, levelLabel, loadAllModels, modelLabel, nextChoice, orderModels, withModel, type ModelInfo, type ModelsRequest } from "./models"

const list: ModelInfo[] = [
  { ref: "opencode/deepseek-v4.1-flash-free", title: "DeepSeek V4.1 Flash Free", reasoning: ["low", "high", "max"] },
  { ref: "opencode/hy4-flash-free", title: "Hy4.1 flash Free", reasoning: ["none", "high"] },
  { ref: "opencode/big-pickle", title: "Big Pickle", reasoning: [] },
]

test("short names and readable levels", () => {
  expect(modelLabel(list, "opencode/big-pickle")).toBe("Big Pickle")
  expect(modelLabel(list, "outro/modelo-x")).toBe("modelo-x")
  expect(modelLabel(null, "modelo-solto")).toBe("modelo-solto")
  expect(levelLabel(undefined)).toBe("Default")
  expect(levelLabel("high")).toBe("High")
  expect(levelLabel("turbo")).toBe("turbo")
})

test("search by title and identifier, word by word", () => {
  expect(filterModels(list, "flash").map((model) => model.ref)).toEqual(["opencode/deepseek-v4.1-flash-free", "opencode/hy4-flash-free"])
  expect(filterModels(list, "HY4 free").map((model) => model.ref)).toEqual(["opencode/hy4-flash-free"])
  expect(filterModels(list, "pickle").length).toBe(1)
  expect(filterModels(list, "").length).toBe(3)
})

test("next send choice and divergence from the model in use", () => {
  expect(nextChoice({ model: "a/x", reasoning: "high" })).toEqual({ model: "a/x", reasoning: "high" })
  expect(nextChoice({ model: "a/x" })).toEqual({ model: "a/x" })
  expect(nextChoice({ model: "a/x", selection: { model: "a/y" } })).toEqual({ model: "a/y" })
  expect(nextChoice({ model: "a/x", reasoning: "medium", selection: { model: "a/x" } })).toEqual({ model: "a/x", reasoning: "medium" })
  const same = { model: false, reasoning: false }
  expect(diverges({ model: "a/x" })).toEqual(same)
  expect(diverges({ model: "a/x", selection: { model: "a/x" } })).toEqual(same)
  expect(diverges({ model: "a/x", reasoning: "medium", selection: { model: "a/x" } })).toEqual(same)
  expect(diverges({ model: "a/x", reasoning: "medium", selection: { model: "a/x", reasoning: "high" } })).toEqual({ model: false, reasoning: true })
  expect(diverges({ model: "a/y", selection: { model: "a/x" } })).toEqual({ model: true, reasoning: false })
  expect(diverges({ model: "a/y", reasoning: "high", selection: { model: "a/x" } })).toEqual({ model: true, reasoning: true })
})

test("switching model keeps the level only if the new one accepts it", () => {
  expect(withModel(list, { model: "opencode/deepseek-v4.1-flash-free", reasoning: "high" }, "opencode/hy4-flash-free")).toEqual({ model: "opencode/hy4-flash-free", reasoning: "high" })
  expect(withModel(list, { model: "opencode/deepseek-v4.1-flash-free", reasoning: "max" }, "opencode/hy4-flash-free")).toEqual({ model: "opencode/hy4-flash-free" })
  expect(withModel(list, { model: "opencode/hy4-flash-free" }, "opencode/big-pickle")).toEqual({ model: "opencode/big-pickle" })
})

test("the full list follows the pages and returns the refusal", async () => {
  const asked: ModelsRequest[] = []
  const paged = await loadAllModels(async (request) => {
    asked.push(request)
    return request.cursor ? { ok: true, provider: "p", page: { models: list.slice(2) } } : { ok: true, provider: "p", page: { models: list.slice(0, 2), next: "2" } }
  })
  expect(asked).toEqual([{ limit: 200 }, { limit: 200, cursor: "2" }])
  expect(paged.ok && paged.page.models.length).toBe(3)
  const refused = await loadAllModels(async () => ({ ok: false, error: "no", code: "models-unsupported" }))
  expect(refused).toEqual({ ok: false, error: "no", code: "models-unsupported" })
})

test("modelos em uso no mapa primeiro, sem repetir, e o resto na ordem do harness", () => {
  const ordered = orderModels(list, ["opencode/big-pickle", "opencode/hy4-flash-free", "opencode/big-pickle", "outro/x"])
  expect(ordered.map((entry) => [entry.model.ref, entry.used])).toEqual([
    ["opencode/big-pickle", true],
    ["opencode/hy4-flash-free", true],
    ["opencode/deepseek-v4.1-flash-free", false],
  ])
  const twice = [...list, { ref: "opencode/big-pickle", title: "Big Pickle Fast", reasoning: [] }]
  expect(orderModels(twice, ["opencode/big-pickle"]).map((entry) => entry.model.title)).toEqual(["Big Pickle", "DeepSeek V4.1 Flash Free", "Hy4.1 flash Free"])
})

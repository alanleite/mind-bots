import { expect, test } from "bun:test"
import { createObserver } from "./observer"
import { mcpError } from "./provider"

const directory = "/dev/app"

const harness = () => {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const fetch = (async (url: string, init?: RequestInit) => {
    const path = url.replace("http://oc", "")
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (path === "/api/session/ses_1") return Response.json({ data: { id: "ses_1", location: { directory }, time: {} } })
    if (path.startsWith("/api/skill?"))
      return Response.json({ location: { directory }, data: [{ id: "eco", name: "eco", description: "Replies with the code word.", path: "skill://eco/SKILL.md", content: "# eco" }] })
    if (path.startsWith("/api/mcp?"))
      return Response.json({
        location: { directory },
        data: [
          { name: "chrome-devtools", title: "Chrome DevTools MCP server", status: { status: "connected" } },
          { name: "example-mcp", title: "example-mcp", status: { status: "needs_auth", error: "log in at https://mcp.example.test/oauth?client_id=abc&token=SECRET123" } },
          { name: "search", status: { status: "failed", error: "Authorization: Bearer sk-ant-0123456789abcdefghijklmnopqrstuv refused" } },
          { name: "mobile", status: { status: "disabled" } },
          { name: "fresh", status: { status: "pending" } },
          { name: "strange", status: { status: "sleeping" } },
        ],
      })
    if (path.startsWith("/api/command?")) return Response.json({ location: { directory }, data: [{ name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted" }, { name: "init" }] })
    if (path.endsWith("/prompt") && (init?.body as string).includes('"missing"')) return Response.json({ _tag: "InvalidRequestError", message: "Skill not found: missing", field: "skills" }, { status: 400 })
    if (method === "POST") return new Response(null, { status: 204 })
    return new Response("{}", { status: 404 })
  }) as typeof globalThis.fetch
  return { calls, provider: createObserver({ baseUrl: "http://oc", fetch, contextWindow: 1000 }) }
}

test("the session's skills are OpenCode's skills and commands in its folder, by GET only", async () => {
  const { calls, provider } = harness()
  expect(await provider.skills!("ses_1")).toEqual([
    { ref: "eco", title: "eco", description: "Replies with the code word.", kind: "skill" },
    { ref: "command:review", title: "review", description: "review changes [commit|branch|pr], defaults to uncommitted", kind: "command" },
    { ref: "command:init", title: "init", kind: "command" },
  ])
  expect(calls.map((call) => `${call.method} ${call.path}`).sort()).toEqual([
    "GET /api/command?location%5Bdirectory%5D=%2Fdev%2Fapp",
    "GET /api/session/ses_1",
    "GET /api/skill?location%5Bdirectory%5D=%2Fdev%2Fapp",
  ])
})

test("triggering a skill sends the prompt with the skill mention and the map mark; a command goes through the commands route; a harness refusal comes back as an error", async () => {
  const { calls, provider } = harness()
  await provider.runSkill!("ses_1", "eco", "banana", { model: "opencode/big-pickle" })
  await provider.runSkill!("ses_1", "eco", undefined)
  await provider.runSkill!("ses_1", "command:review", undefined)
  expect(calls).toEqual([
    { method: "POST", path: "/api/session/ses_1/model", body: { model: { providerID: "opencode", id: "big-pickle" } } },
    { method: "POST", path: "/api/session/ses_1/prompt", body: { text: "/eco banana", skills: [{ id: "eco", mention: { start: 0, end: 4, text: "/eco" } }], metadata: { mindBots: "map" } } },
    { method: "POST", path: "/api/session/ses_1/prompt", body: { text: "/eco", skills: [{ id: "eco", mention: { start: 0, end: 4, text: "/eco" } }], metadata: { mindBots: "map" } } },
    { method: "POST", path: "/api/session/ses_1/command", body: { name: "review", text: "" } },
  ])
  await expect(provider.runSkill!("ses_1", "missing", undefined)).rejects.toThrow("Skill not found: missing")
})

test("the session's MCP servers come from OpenCode in its folder, by GET only, with name, title, state and a short error without secrets", async () => {
  const { calls, provider } = harness()
  expect(await provider.mcps!("ses_1")).toEqual([
    { name: "chrome-devtools", title: "Chrome DevTools MCP server", state: "connected" },
    { name: "example-mcp", state: "needs_auth", error: "log in at mcp.example.test" },
    { name: "search", state: "failed", error: "Authorization: Bearer … refused" },
    { name: "mobile", state: "disabled" },
    { name: "fresh", state: "pending" },
    { name: "strange", state: "failed", error: 'state "sleeping" that the map does not know' },
  ])
  expect(calls.map((call) => `${call.method} ${call.path}`).sort()).toEqual(["GET /api/mcp?location%5Bdirectory%5D=%2Fdev%2Fapp", "GET /api/session/ses_1"])
})

test("an MCP error comes out short and without an address with credentials, header, key or token", () => {
  expect(mcpError("failed at https://user:secret@mcp.example.com:8443/v1?key=abc")).toBe("failed at mcp.example.com:8443")
  expect(mcpError("api_key=0123 token: xyz password=hunter2")).toBe("api_key=… token: … password=…")
  expect(mcpError("cookie=a; x")).toBe("cookie=… x")
  expect(mcpError("key AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 leaked")).toBe("key … leaked")
  expect(mcpError("line\n  broken")).toBe("line broken")
  const long = mcpError("x ".repeat(200))
  expect(long.length).toBe(160)
  expect(long.endsWith("…")).toBe(true)
})

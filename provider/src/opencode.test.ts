import { expect, test } from "bun:test"
import { createOpenCodeProvider } from "./opencode"

test("without --control, the OpenCode provider only commands sessions it started itself", async () => {
  const calls: string[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => (calls.push(request.url), new Response("{}")) })
  const provider = createOpenCodeProvider({ baseUrl: `http://127.0.0.1:${server.port}`, model: { providerID: "p", id: "m" }, contextWindow: 1000 })
  await expect(provider.send!("ses_foreign", "hi")).rejects.toThrow("was not started by this server")
  await expect(provider.reply!("ses_foreign", "per_1", "permission", "allow")).rejects.toThrow("was not started by this server")
  expect(calls).toEqual([])
  server.stop(true)
})

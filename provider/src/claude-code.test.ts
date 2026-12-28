import { afterEach, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { MindMap } from "../../core/index"
import { createBorder, type FileStore } from "./border"
import { claudeCodeName, createClaudeCodeProvider, type Proc, type Spawn } from "./claude-code"
import { projectDir } from "./claude-code-transcript"
import { claudeRoot } from "./run"
import { createSimulatedProvider } from "./simulated"

const fixtures = join(import.meta.dir, "..", "fixtures", "claude-code")
const A = "00000000-0000-4000-9000-000000000033"
const B = "00000000-0000-4000-9000-000000000034"
const C = "00000000-0000-4000-9000-000000000035"
const SUB = "a0000000000000001"
const cleanup: (() => void)[] = []

afterEach(() => cleanup.splice(0).forEach((step) => step()))

const empty = (): MindMap => ({ rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } })

const until = async (check: () => boolean, ms = 3000) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > ms) throw new Error(`timed out: ${check.toString().slice(0, 120)}`)
    await Bun.sleep(20)
  }
}

type Fake = { args: string[]; cwd: string; written: Record<string, any>[]; push: (message: unknown) => void; finish: () => void; ended: boolean; killed: boolean }

const fakeSpawn = (fakes: Fake[]): Spawn => (args, cwd) => {
  const items: string[] = []
  let wake: (() => void) | undefined
  let done = false
  let exit: (code: number) => void = () => undefined
  const exited = new Promise<number>((resolve) => (exit = resolve))
  const fake: Fake = {
    args,
    cwd,
    written: [],
    push: (message) => {
      items.push(JSON.stringify(message))
      wake?.()
    },
    finish: () => {
      done = true
      wake?.()
      exit(0)
    },
    ended: false,
    killed: false,
  }
  fakes.push(fake)
  const proc: Proc = {
    write: (line) => {
      const message = JSON.parse(line)
      fake.written.push(message)
      if (message.request?.subtype === "initialize")
        void Bun.file(join(fixtures, "models.json"))
          .json()
          .then((response) => fake.push({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } }))
    },
    end: () => {
      fake.ended = true
    },
    kill: () => {
      fake.killed = true
      fake.finish()
    },
    lines: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (items.length > 0) {
            yield items.shift()!
            continue
          }
          if (done) return
          await new Promise<void>((resolve) => (wake = resolve))
          wake = undefined
        }
      },
    },
    exited,
  }
  return proc
}

const setup = async (options: { alive?: (pid: number) => boolean } = {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mv-cc-")))
  const work = join(root, "project")
  const project = join(root, "projects", projectDir(work))
  mkdirSync(work)
  mkdirSync(join(project, A, "subagents"), { recursive: true })
  mkdirSync(join(root, "sessions"))
  const copy = async (name: string, target: string) =>
    writeFileSync(target, (await Bun.file(join(fixtures, name)).text()).replaceAll("/example/workspace/app", work).replaceAll("/example/workspace/app", work))
  await copy("subagent.jsonl", join(project, `${A}.jsonl`))
  await copy("subagent-agent.jsonl", join(project, A, "subagents", `agent-${SUB}.jsonl`))
  await copy("subagent-agent.meta.json", join(project, A, "subagents", `agent-${SUB}.meta.json`))
  await copy("permission.jsonl", join(project, `${B}.jsonl`))
  await copy("real-title.jsonl", join(project, `${C}.jsonl`))
  const fakes: Fake[] = []
  const provider = createClaudeCodeProvider({ root, contextWindow: 200_000, attachments: join(root, "attachments"), spawn: fakeSpawn(fakes), alive: options.alive ?? (() => false), log: () => undefined })
  cleanup.push(() => {
    provider.close!()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, work, project, provider, fakes }
}

test("catalog: top-level sessions from newest to oldest, with subagents counted; OpenCode runs are hidden and counted, and show up with all", async () => {
  const { provider, work } = await setup()
  const page = await provider.catalog!({})
  expect(page.sessions.map((session) => session.ref)).toEqual([B, A])
  expect(page.hidden).toBe(1)
  expect(page.sessions[1]).toMatchObject({ ref: A, subagents: 1, state: "idle", via: "sdk-cli", group: { key: work, title: "project" } })
  expect(page.groups).toEqual([expect.objectContaining({ key: work, sessions: 2, hidden: 1 })])
  const all = await provider.catalog!({ all: true })
  expect(all.sessions.find((session) => session.ref === C)).toMatchObject({ via: "opencode", title: "User's title" })
  expect((await provider.catalog!({ search: "fixture" })).sessions.map((session) => session.ref)).toEqual([B])
})

test("importing a session brings the folder group only as a place and the subagent fixed to the owning session; speech, title, state and a new subagent arrive live", async () => {
  let live = new Set<number>()
  const { provider, work, project, root } = await setup({ alive: (pid) => live.has(pid) })
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  expect(await border.act({ type: "importSession", provider: claudeCodeName, ref: A })).toMatchObject({ ok: true, errors: [] })
  const nodes = () => border.state().map.nodes
  expect(nodes()[`project:${work}`]).toMatchObject({ title: "project", folder: work })
  expect(nodes()[`project:${work}`]!.followed).toBeUndefined()
  expect(nodes()[`agent:${A}`]).toMatchObject({ parent: `project:${work}`, agent: { provider: claudeCodeName, model: "example-small-1", state: "idle", harness: { interaction: { human: true } } } })
  expect(nodes()[`agent:${A}:${SUB}`]).toMatchObject({ parent: `agent:${A}`, title: "Name the largest planet", agent: { owner: A, role: "subagent", state: "done" } })

  appendFileSync(join(project, `${A}.jsonl`), [
    JSON.stringify({ type: "user", uuid: "u-1", promptSource: "sdk", message: { role: "user", content: "sent from the terminal" } }),
    JSON.stringify({ type: "assistant", message: { id: "m-9", model: "example-medium-1", content: [{ type: "text", text: "done, see https://example.com/guide" }], usage: { input_tokens: 100, output_tokens: 100 } } }),
    JSON.stringify({ type: "ai-title", aiTitle: "Subagent planet" }),
    "",
  ].join("\n"))
  await until(() => nodes()[`agent:${A}`]!.title === "Subagent planet")
  expect(border.conversation(`agent:${A}`).slice(-2)).toEqual([
    { from: "user", text: "sent from the terminal", harnessId: "u-1" },
    { from: "agent", text: "done, see https://example.com/guide" },
  ])
  expect(nodes()[`agent:${A}`]!.agent).toMatchObject({ model: "example-medium-1", contextUsed: 0.001 })

  live = new Set([77])
  writeFileSync(join(root, "sessions", "77.json"), JSON.stringify({ pid: 77, sessionId: A, status: "busy", entrypoint: "cli" }))
  await until(() => nodes()[`agent:${A}`]!.agent!.state === "working")
  writeFileSync(join(project, A, "subagents", "agent-fresh.meta.json"), JSON.stringify({ description: "New helper", finished: false }))
  writeFileSync(join(project, A, "subagents", "agent-fresh.jsonl"), `${JSON.stringify({ type: "user", isSidechain: true, cwd: work, message: { role: "user", content: "help" } })}\n`)
  await until(() => nodes()[`agent:${A}:fresh`]?.agent?.state === "working")
  expect(nodes()[`agent:${A}:fresh`]).toMatchObject({ parent: `agent:${A}`, title: "New helper", agent: { owner: A } })
  writeFileSync(join(project, A, "subagents", "agent-fresh.meta.json"), JSON.stringify({ description: "New helper", finished: true }))
  await until(() => nodes()[`agent:${A}:fresh`]!.agent!.state === "done")
  writeFileSync(join(root, "sessions", "77.json"), JSON.stringify({ pid: 77, sessionId: A, status: "idle", entrypoint: "cli" }))
  await until(() => nodes()[`agent:${A}`]!.agent!.state === "idle")
  await until(() => (nodes()[`agent:${A}`]!.references ?? []).length > 0)
  expect(nodes()[`agent:${A}`]!.references).toEqual([{ kind: "link", title: "example.com/guide", target: "https://example.com/guide", origin: "harness" }])
})

test("followed group: a new session in the folder enters on its own, even when the first write does not yet say the folder; the OpenCode run does not enter on its own, only when deliberately imported", async () => {
  const { provider, work, project } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  expect(await border.act({ type: "importGroup", provider: claudeCodeName, key: work })).toMatchObject({ ok: true, errors: [] })
  const nodes = () => border.state().map.nodes
  expect(nodes()[`project:${work}`]!.followed).toBe(true)
  expect(nodes()[`agent:${B}`]).toBeDefined()
  expect(nodes()[`agent:${C}`]).toBeUndefined()
  const line = (via: string) => `${JSON.stringify({ type: "user", cwd: work, entrypoint: via, promptSource: "sdk", message: { role: "user", content: `hi via ${via}` } })}\n`
  writeFileSync(join(project, "00000000-0000-4000-9000-000000000036.jsonl"), line("opencode"))
  writeFileSync(join(project, "00000000-0000-4000-9000-000000000037.jsonl"), `${JSON.stringify({ type: "queue-operation", operation: "enqueue" })}\n`)
  await Bun.sleep(300)
  appendFileSync(join(project, "00000000-0000-4000-9000-000000000037.jsonl"), line("cli"))
  await until(() => nodes()["agent:00000000-0000-4000-9000-000000000037"] !== undefined)
  expect(nodes()["agent:00000000-0000-4000-9000-000000000037"]).toMatchObject({ parent: `project:${work}`, title: "hi via cli" })
  expect(nodes()["agent:00000000-0000-4000-9000-000000000036"]).toBeUndefined()
  expect(await border.act({ type: "importSession", provider: claudeCodeName, ref: C })).toMatchObject({ ok: true, errors: [] })
  expect(nodes()[`agent:${C}`]).toMatchObject({ title: "User's title", parent: `project:${work}` })
})

test("check: a vanished session becomes an issue; a node that follows a folder no harness knows is not an issue", async () => {
  const { provider, project, work } = await setup()
  const map = empty()
  map.nodes["project:/nothing"] = { id: "project:/nothing", parent: "root", order: 1, title: "nothing", folder: "/nothing", followed: true }
  map.nodes["project:/simulated/demo-project"] = { id: "project:/simulated/demo-project", parent: "root", order: 2, title: "demo-project", folder: "/simulated/demo-project" }
  const border = createBorder(map, { [claudeCodeName]: provider, simulated: createSimulatedProvider() })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "importSession", provider: claudeCodeName, ref: B })
  rmSync(join(project, `${B}.jsonl`))
  const report = await border.check()
  expect(report.issues).toContain(`the node "Run the bash command: touch fixture.txt" points to session ${B}, which does not exist in Claude Code; stop following it or move the link to another session`)
  expect(report.issues).toHaveLength(1)
  expect(border.state().map.nodes[`project:${work}`]).toBeDefined()
})

test("control through the map's own process: starts with model and level, asks permission, answers, ends the turn, sends again with --resume and interrupts; a session open in another process is refused", async () => {
  const { provider, work, project, root, fakes } = await setup({ alive: (pid) => pid === 99 })
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "create fixture.txt" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", reasoning: "low", group: work })).toMatchObject({ ok: true, errors: [] })
  const node = () => border.state().map.nodes.n1!
  const ref = node().agent!.ref
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  expect(run.args).toEqual(expect.arrayContaining(["--session-id", ref, "--model", "example-small-1", "--effort", "low", "--permission-prompt-tool", "stdio"]))
  expect(run.cwd).toBe(work)
  expect(run.written[0]).toEqual({ type: "user", message: { role: "user", content: "create fixture.txt" } })
  expect(node().agent).toMatchObject({ state: "working", selection: { model: "example-small-1", reasoning: "low" }, harness: { group: { key: work }, interaction: { human: true } } })
  const file = join(project, `${ref}.jsonl`)
  appendFileSync(file, [
    JSON.stringify({ type: "user", uuid: "u-1", cwd: work, entrypoint: "sdk-cli", promptSource: "sdk", message: { role: "user", content: "create fixture.txt" } }),
    JSON.stringify({ type: "assistant", cwd: work, effort: "low", message: { id: "m-1", model: "example-small-1", content: [{ type: "tool_use", name: "Bash", input: { command: "touch fixture.txt" } }] } }),
    "",
  ].join("\n"))
  run.push({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", display_name: "Bash", input: { command: "touch fixture.txt" }, description: "Create fixture.txt" } })
  await until(() => node().agent!.state === "waiting_user")
  expect(border.conversation("n1").filter((message) => message.from === "user")).toEqual([{ from: "user", text: "create fixture.txt" }])
  expect(border.conversation("n1").at(-1)).toEqual({ from: "agent", text: "Bash: Create fixture.txt", request: { id: "p1", kind: "permission" } })
  expect(await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "allow" })).toMatchObject({ ok: true, errors: [] })
  expect(run.written.at(-1)).toEqual({ type: "control_response", response: { subtype: "success", request_id: "p1", response: { behavior: "allow", updatedInput: { command: "touch fixture.txt" } } } })
  appendFileSync(file, `${JSON.stringify({ type: "assistant", message: { id: "m-2", model: "example-small-1", content: [{ type: "text", text: "ready" }], stop_reason: "end_turn" } })}\n`)
  run.push({ type: "result", subtype: "success", is_error: false })
  await until(() => node().agent!.state === "idle")
  await until(() => border.conversation("n1").at(-1)?.text === "ready")
  expect(run.ended).toBe(true)
  run.finish()

  expect(await border.act({ type: "sendMessage", id: "n1", text: "again" })).toMatchObject({ ok: true, errors: [] })
  const second = fakes.at(-1)!
  expect(second.args).toEqual(expect.arrayContaining(["--resume", ref, "--model", "example-small-1", "--effort", "low"]))
  expect(second.written[0]).toEqual({ type: "user", message: { role: "user", content: "again" } })
  expect(node().agent!.state).toBe("working")
  expect(await border.act({ type: "interruptAgent", id: "n1" })).toMatchObject({ ok: true, errors: [] })
  expect(second.written.at(-1)).toMatchObject({ type: "control_request", request: { subtype: "interrupt" } })
  second.push({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_streaming" })
  await until(() => node().agent!.state === "idle")
  expect(node().agent!.activity).toBeUndefined()

  writeFileSync(join(root, "sessions", "99.json"), JSON.stringify({ pid: 99, sessionId: B, status: "busy", entrypoint: "opencode" }))
  await border.act({ type: "importSession", provider: claudeCodeName, ref: B })
  expect(border.state().map.nodes[`agent:${B}`]!.agent!.state).toBe("working")
  expect(await border.act({ type: "sendMessage", id: `agent:${B}`, text: "hi" })).toMatchObject({
    ok: true,
    errors: [expect.stringContaining(`session ${B} is open in another Claude Code process (pid 99, opencode)`)],
  })
  expect(await border.act({ type: "interruptAgent", id: `agent:${B}` })).toMatchObject({ errors: [expect.stringContaining("another Claude Code process")] })
  expect(await border.act({ type: "loadConversation", id: `agent:${B}`, limit: 2 })).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation(`agent:${B}`).map((message) => message.from)).toEqual(["user", "agent", "system", "system"])
  expect(border.conversation(`agent:${B}`)[0]!.text).toBe("Write a short story about a ferry.")

  const models = await border.models(claudeCodeName, { search: "small" })
  expect(models.models.map((model) => model.ref)).toContain("example-small-1")
  expect(fakes.filter((fake) => fake.written[0]?.request?.subtype === "initialize")).toHaveLength(1)
  expect(await border.act({ type: "selectModel", id: "n1", model: "example-small-1", reasoning: "none" })).toMatchObject({ ok: false, code: "reasoning-unknown" })
})

test("loading a session the map started before Claude Code writes its transcript keeps what the map has, without an error; once the transcript exists, loading reads it; an unknown session is still refused", async () => {
  const { provider, work, project, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hi" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: claudeCodeName, model: "example-small-1", group: work })).toMatchObject({ ok: true, errors: [] })
  const ref = border.state().map.nodes.n1!.agent!.ref
  const conversation: unknown[] = []
  border.subscribeConversation((events) => conversation.push(...events))
  expect(await border.act({ type: "loadConversation", id: "n1" })).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation("n1")).toEqual([{ from: "user", text: "say hi" }])
  expect(conversation).toEqual([{ type: "conversationLoaded", id: "n1", messages: [{ from: "user", text: "say hi" }], more: false }])

  appendFileSync(join(project, `${ref}.jsonl`), [
    JSON.stringify({ type: "user", uuid: "u-1", cwd: work, entrypoint: "sdk-cli", promptSource: "sdk", message: { role: "user", content: "say hi" } }),
    JSON.stringify({ type: "assistant", cwd: work, message: { id: "m-1", model: "example-small-1", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" } }),
    "",
  ].join("\n"))
  await until(() => border.conversation("n1").at(-1)?.text === "hi")
  fakes.find((fake) => fake.args.includes("--session-id"))!.push({ type: "result", subtype: "success", is_error: false })
  await until(() => border.state().map.nodes.n1!.agent!.state === "idle")
  expect(await border.act({ type: "loadConversation", id: "n1" })).toMatchObject({ ok: true, errors: [] })
  expect(border.conversation("n1")).toEqual([
    { from: "user", text: "say hi", harnessId: "u-1" },
    { from: "agent", text: "hi" },
  ])
  await expect(provider.load!("00000000-0000-4000-9000-000000000099", 50)).rejects.toThrow("session not found in Claude Code")
})

test("attachments: images go as image blocks and PDFs as document blocks of the stream-json message, other files are saved in the attachments folder and named in the text; reloading and other clients' messages bring them back", async () => {
  const { provider, work, project, root, fakes } = await setup()
  const blobs = new Map<string, Uint8Array>()
  const store: FileStore = { put: (file) => (blobs.set(file.name, file.data), { ref: file.name, name: file.name, mime: file.mime, size: file.data.length }), get: (ref) => blobs.get(ref) }
  const border = createBorder(empty(), { [claudeCodeName]: provider }, {}, store)
  await provider.observe!(border.host, { control: true })
  expect(border.capabilities()[claudeCodeName]).toContain("attachFiles")
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "say hello" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", group: work })
  const ref = border.state().map.nodes.n1!.agent!.ref
  const shot = store.put({ name: "shot.png", mime: "image/png", data: new Uint8Array(Buffer.from("png-bytes")) })
  const report = store.put({ name: "report.pdf", mime: "application/pdf", data: new Uint8Array(Buffer.from("%PDF-bytes")) })
  const notes = store.put({ name: "notes.txt", mime: "text/plain", data: new Uint8Array(Buffer.from("the secret word is heliotrope\n")) })
  expect(await border.act({ type: "sendMessage", id: "n1", text: "read these", attachments: [shot, report, notes] })).toMatchObject({ ok: true, errors: [] })
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  expect(run.args).toEqual(expect.arrayContaining(["--add-dir", join(root, "attachments")]))
  const content = run.written.at(-1)!.message.content
  const saved = /- (\S+)$/.exec(content[0].text)![1]!
  expect(saved.startsWith(join(root, "attachments") + "/")).toBe(true)
  expect(readFileSync(saved, "utf8")).toBe("the secret word is heliotrope\n")
  expect(content).toEqual([
    { type: "text", text: `read these\n\nAttached files (open them from these paths):\n- ${saved}` },
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("png-bytes").toString("base64") } },
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from("%PDF-bytes").toString("base64") }, title: "report.pdf" },
  ])
  const names = (id: string) => border.conversation(id).map((message) => [message.from, message.text, (message.attachments ?? []).map((attachment) => attachment.name)])
  appendFileSync(join(project, `${ref}.jsonl`), [
    JSON.stringify({ type: "user", uuid: "u-1", cwd: work, entrypoint: "sdk-cli", promptSource: "sdk", message: { role: "user", content } }),
    JSON.stringify({ type: "user", uuid: "u-2", isMeta: true, message: { role: "user", content: [{ type: "text", text: "[Image: source: /tmp/1.png]" }] } }),
    JSON.stringify({ type: "assistant", cwd: work, message: { id: "m-1", model: "example-small-1", content: [{ type: "text", text: "heliotrope" }], stop_reason: "end_turn" } }),
    JSON.stringify({ type: "user", uuid: "u-3", cwd: work, entrypoint: "cli", message: { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from("jpg-bytes").toString("base64") } }] } }),
    JSON.stringify({ type: "user", uuid: "u-4", cwd: work, entrypoint: "cli", message: { role: "user", content: "and this\n\nAttached files (open them from these paths):\n- /etc/hosts" } }),
    "",
  ].join("\n"))
  await until(() => border.conversation("n1").at(-1)?.text === "and this\n[attachment unavailable: hosts]")
  expect(names("n1")).toEqual([
    ["user", "say hello", []],
    ["user", "read these", ["shot.png", "report.pdf", "notes.txt"]],
    ["agent", "heliotrope", []],
    ["user", "", ["image.jpeg"]],
    ["user", "and this\n[attachment unavailable: hosts]", []],
  ])
  expect(await border.act({ type: "loadConversation", id: "n1", limit: 10 })).toMatchObject({ ok: true, errors: [] })
  expect(names("n1")).toEqual([
    ["user", "read these", ["image.png", "report.pdf", "notes.txt"]],
    ["agent", "heliotrope", []],
    ["user", "", ["image.jpeg"]],
    ["user", "and this\n[attachment unavailable: hosts]", []],
  ])
})

test("renaming a session asks the Claude Code CLI itself (rename_session through a process the map opens); the title follows the transcript; a subagent and a session open elsewhere are refused", async () => {
  const { provider, work, project, root, fakes } = await setup({ alive: (pid) => pid === 99 })
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "importSession", provider: claudeCodeName, ref: A })
  const title = () => border.state().map.nodes[`agent:${A}`]!.title
  const before = title()
  const asking = border.act({ type: "editTitle", id: `agent:${A}`, title: "Renamed from the map" })
  await until(() => fakes.some((fake) => fake.args.includes("--resume") && fake.written.length > 0))
  const proc = fakes.find((fake) => fake.args.includes("--resume"))!
  expect(proc.args).toEqual(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--resume", A])
  expect(proc.cwd).toBe(work)
  expect(proc.written).toEqual([{ type: "control_request", request_id: expect.any(String), request: { subtype: "rename_session", title: "Renamed from the map", source: "host", parent_agent_id: null } }])
  expect(title()).toBe(before)
  proc.push({ type: "control_response", response: { subtype: "success", request_id: proc.written[0]!.request_id } })
  await until(() => proc.ended)
  appendFileSync(join(project, `${A}.jsonl`), `${JSON.stringify({ type: "custom-title", customTitle: "Renamed from the map", sessionId: A })}\n`)
  proc.finish()
  expect(await asking).toMatchObject({ ok: true, errors: [] })
  await until(() => title() === "Renamed from the map")
  expect(await border.act({ type: "editTitle", id: `agent:${A}:${SUB}`, title: "x" })).toMatchObject({ errors: [expect.stringContaining("does not accept renames")] })
  writeFileSync(join(root, "sessions", "99.json"), JSON.stringify({ pid: 99, sessionId: B, status: "busy", entrypoint: "cli" }))
  await border.act({ type: "importSession", provider: claudeCodeName, ref: B })
  expect(await border.act({ type: "editTitle", id: `agent:${B}`, title: "x" })).toMatchObject({ errors: [expect.stringContaining(`session ${B} is open in another Claude Code process (pid 99`)] })
})

test("folder in Claude Code: the group is the folder itself, checked on disk; starting runs the CLI in it; a missing folder or a file is refused; does not change a session's folder", async () => {
  const { provider, root, fakes } = await setup()
  const fresh = join(root, "fresh")
  mkdirSync(fresh)
  writeFileSync(join(root, "file.txt"), "x")
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  expect(await border.locate(claudeCodeName, `${fresh}/`)).toEqual({ folder: fresh, group: { key: fresh, title: "fresh" } })
  await expect(border.locate(claudeCodeName, join(root, "missing"))).rejects.toMatchObject({ code: "folder-unknown" })
  await expect(border.locate(claudeCodeName, join(root, "file.txt"))).rejects.toMatchObject({ code: "folder-unknown" })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "do it" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", folder: fresh })).toMatchObject({ ok: true })
  expect(fakes.find((fake) => fake.args.includes("--session-id"))!.cwd).toBe(fresh)
  expect(border.state().map.nodes.n1!.agent!.harness).toMatchObject({ group: { key: fresh, title: "fresh" }, folder: fresh })
  expect(provider.regroup).toBeUndefined()
  expect(await border.act({ type: "changeFolder", id: "n1", folder: root })).toEqual({ ok: false, error: `provider ${claudeCodeName} does not support changing a session's folder; start a new session in that folder` })
})

test("the provider reads the transcripts where the CLI it runs writes them: MV_CLAUDE_DIR, else CLAUDE_CONFIG_DIR, else ~/.claude", () => {
  expect(claudeRoot({}, "/home/someone")).toBe("/home/someone/.claude")
  expect(claudeRoot({ CLAUDE_CONFIG_DIR: "/config/work" }, "/home/someone")).toBe("/config/work")
  expect(claudeRoot({ CLAUDE_CONFIG_DIR: "" }, "/home/someone")).toBe("/home/someone/.claude")
  expect(claudeRoot({ MV_CLAUDE_DIR: "/chosen", CLAUDE_CONFIG_DIR: "/config/work" }, "/home/someone")).toBe("/chosen")
})

test("a subagent's permission request lands on the subagent node, survives the end of the owner's turn, is answered through the owner's process, and is closed with a note when the process ends", async () => {
  const { provider, work, project, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "delegate" })
  await border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: claudeCodeName, model: "example-small-1", group: work })
  const nodes = () => border.state().map.nodes
  const ref = nodes().n1!.agent!.ref
  const sub = `${ref}:x1`
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  appendFileSync(join(project, `${ref}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u-1", cwd: work, promptSource: "sdk", message: { role: "user", content: "delegate" } })}\n`)
  mkdirSync(join(project, ref, "subagents"), { recursive: true })
  writeFileSync(join(project, ref, "subagents", "agent-x1.meta.json"), JSON.stringify({ description: "Run the check", requestShape: "background" }))
  writeFileSync(join(project, ref, "subagents", "agent-x1.jsonl"), `${JSON.stringify({ type: "user", isSidechain: true, agentId: "x1", cwd: work, message: { role: "user", content: "run the check" } })}\n`)
  run.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "x1" }] })
  run.push({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", display_name: "Bash", input: { command: "python3 -c 1" }, description: "Run the check", agent_id: "x1" } })
  await until(() => (nodes()[`agent:${sub}`]?.agent?.pending?.length ?? 0) > 0)
  expect(nodes()[`agent:${sub}`]).toMatchObject({ parent: "n1", title: "Run the check", agent: { owner: ref, state: "waiting_user", pending: [{ id: "p1", kind: "permission" }] } })
  expect(nodes().n1!.agent!.pending).toBeUndefined()
  expect(border.conversation(`agent:${sub}`).at(-1)).toEqual({ from: "agent", text: "Bash: Run the check", request: { id: "p1", kind: "permission" } })

  run.push({ type: "result", subtype: "success", is_error: false })
  await until(() => nodes().n1!.agent!.state === "idle")
  expect(nodes()[`agent:${sub}`]!.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "p1" }] })
  expect(run.ended).toBe(false)
  const loaded = await provider.load!(sub, 50)
  expect(loaded!.messages.at(-1)).toEqual({ from: "agent", text: "Bash: Run the check", request: { id: "p1", kind: "permission" } })

  expect(await border.act({ type: "answerRequest", id: `agent:${sub}`, requestId: "p1", answer: "allow" })).toMatchObject({ ok: true, errors: [] })
  expect(run.written.at(-1)).toEqual({ type: "control_response", response: { subtype: "success", request_id: "p1", response: { behavior: "allow", updatedInput: { command: "python3 -c 1" } } } })
  expect(nodes()[`agent:${sub}`]!.agent).toMatchObject({ state: "working" })
  expect(nodes()[`agent:${sub}`]!.agent!.pending).toBeUndefined()

  run.push({ type: "control_request", request_id: "p2", request: { subtype: "can_use_tool", tool_name: "mcp__jira__ListJiraIssues", display_name: "ListJiraIssues", input: {}, agent_id: "x1" } })
  await until(() => (nodes()[`agent:${sub}`]!.agent!.pending?.length ?? 0) > 0)
  run.finish()
  await until(() => nodes()[`agent:${sub}`]!.agent!.pending === undefined)
  expect(nodes()[`agent:${sub}`]!.agent!.activity).toBe("the Claude Code process ended before the answer; the request was closed")

  await provider.reply!(sub, "gone", "permission", "allow")
  expect(nodes()[`agent:${sub}`]!.agent!.activity).toBe("this request is no longer open in Claude Code (the process that asked has ended); nothing was sent")
})

test("subagent state follows the CLI's meta file: working while it has not finished and the owner runs, done once it says finished", async () => {
  const { provider, work, project, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "delegate" })
  await border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: claudeCodeName, model: "example-small-1", group: work })
  const nodes = () => border.state().map.nodes
  const ref = nodes().n1!.agent!.ref
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  run.push({ type: "assistant", message: { id: "m-1", model: "example-small-1", content: [] } })
  appendFileSync(join(project, `${ref}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u-1", cwd: work, promptSource: "sdk", message: { role: "user", content: "delegate" } })}\n`)
  mkdirSync(join(project, ref, "subagents"), { recursive: true })
  writeFileSync(join(project, ref, "subagents", "agent-y1.meta.json"), JSON.stringify({ description: "Look around", requestShape: "foreground" }))
  writeFileSync(join(project, ref, "subagents", "agent-y1.jsonl"), `${JSON.stringify({ type: "user", isSidechain: true, agentId: "y1", cwd: work, message: { role: "user", content: "look" } })}\n`)
  await until(() => nodes()[`agent:${ref}:y1`]?.agent?.state === "working")
  writeFileSync(join(project, ref, "subagents", "agent-y1.meta.json"), JSON.stringify({ description: "Look around", requestShape: "foreground", finished: true }))
  await until(() => nodes()[`agent:${ref}:y1`]?.agent?.state === "done")
  run.push({ type: "control_request", request_id: "p5", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, agent_id: "y1" } })
  await until(() => (nodes()[`agent:${ref}:y1`]!.agent!.pending?.length ?? 0) > 0)
  expect(nodes()[`agent:${ref}:y1`]!.agent).toMatchObject({ state: "waiting_user", pending: [{ id: "p5", kind: "permission" }] })
})

test("a request of the owner still open when its turn ends keeps it waiting; when the CLI cancels it the owner goes idle and the input closes", async () => {
  const { provider, work, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "work" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", group: work })
  const agent = () => border.state().map.nodes.n1!.agent!
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  run.push({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } })
  await until(() => agent().state === "waiting_user")
  run.push({ type: "result", subtype: "success", is_error: false })
  await Bun.sleep(150)
  expect(agent()).toMatchObject({ state: "waiting_user", pending: [{ id: "p1" }] })
  expect(run.ended).toBe(false)
  run.push({ type: "control_cancel_request", request_id: "p1" })
  await until(() => agent().state === "idle")
  expect(agent().pending).toBeUndefined()
  expect(run.ended).toBe(true)
})

test("permission modes: chosen at start, switched live with set_permission_mode, reported by the CLI; always allow keeps the grants for the next process; bypass only on an explicit pick", async () => {
  const { provider, work, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "make a folder" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", mode: "nope", group: work })).toMatchObject({ ok: false, code: "mode-unknown" })
  expect(await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", mode: "plan", group: work })).toMatchObject({ ok: true, errors: [] })
  const node = () => border.state().map.nodes.n1!
  const ref = node().agent!.ref
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  expect(run.args).toEqual(expect.arrayContaining(["--permission-mode", "plan"]))
  expect(run.args).not.toContain("--allow-dangerously-skip-permissions")
  expect(node().agent!.modeChoice).toBe("plan")
  run.push({ type: "system", subtype: "init", permissionMode: "plan" })
  await until(() => node().agent!.mode === "plan")

  expect(await border.act({ type: "selectMode", id: "n1", mode: "default" })).toMatchObject({ ok: true, errors: [] })
  expect(run.written.at(-1)).toMatchObject({ type: "control_request", request: { subtype: "set_permission_mode", mode: "default" } })
  run.push({ type: "system", subtype: "status", permissionMode: "default" })
  await until(() => node().agent!.mode === "default")
  expect(await border.act({ type: "selectMode", id: "n1", mode: "bypassPermissions" })).toMatchObject({ ok: true, errors: [] })
  expect(run.written.at(-1)).toMatchObject({ request: { subtype: "set_permission_mode", mode: "default" } })
  expect(await border.act({ type: "selectMode", id: "n1", mode: "default" })).toMatchObject({ ok: true, errors: [] })

  const suggestions = [
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "mkdir -p d1" }], behavior: "allow", destination: "localSettings" },
    { type: "addDirectories", directories: ["/example/extra"], destination: "session" },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
  ]
  run.push({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", display_name: "Bash", input: { command: "mkdir -p d1" }, description: "Create d1", permission_suggestions: suggestions } })
  await until(() => node().agent!.state === "waiting_user")
  expect(node().agent!.pending).toEqual([{ id: "p1", kind: "permission", always: true }])
  expect(await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "always" })).toMatchObject({ ok: true, errors: [] })
  expect(run.written.find((message) => message.type === "control_response")).toEqual({
    type: "control_response",
    response: { subtype: "success", request_id: "p1", response: { behavior: "allow", updatedInput: { command: "mkdir -p d1" }, updatedPermissions: suggestions.map((item) => ({ ...item, destination: "session" })) } },
  })
  await until(() => node().agent!.modeChoice === "acceptEdits")
  run.push({ type: "result", subtype: "success", is_error: false })
  await until(() => node().agent!.state === "idle")
  run.finish()

  expect(await border.act({ type: "sendMessage", id: "n1", text: "again" })).toMatchObject({ ok: true, errors: [] })
  const second = fakes.at(-1)!
  expect(second.args).toEqual(expect.arrayContaining(["--resume", ref, "--permission-mode", "acceptEdits", "--allowedTools", "Bash(mkdir -p d1)", "--add-dir", "/example/extra"]))
  second.push({ type: "result", subtype: "success", is_error: false })
  await until(() => node().agent!.state === "idle")
  second.finish()

  expect(await border.act({ type: "selectMode", id: "n1", mode: "bypassPermissions" })).toMatchObject({ ok: true, errors: [] })
  expect(await border.act({ type: "sendMessage", id: "n1", text: "go" })).toMatchObject({ ok: true, errors: [] })
  expect(fakes.at(-1)!.args).toEqual(expect.arrayContaining(["--permission-mode", "bypassPermissions", "--allow-dangerously-skip-permissions"]))
})

test("a permission without suggestions offers no always; answering always is refused by the core", async () => {
  const { provider, work, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "look" })
  await border.act({ type: "startAgent", id: "n1", role: "lead", provider: claudeCodeName, model: "example-small-1", group: work })
  const run = fakes.find((fake) => fake.args.includes("--session-id"))!
  expect(run.args).not.toContain("--permission-mode")
  run.push({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "WebFetch", input: { url: "https://example.com" } } })
  await until(() => border.state().map.nodes.n1!.agent!.state === "waiting_user")
  expect(border.state().map.nodes.n1!.agent!.pending).toEqual([{ id: "p1", kind: "permission" }])
  expect(await border.act({ type: "answerRequest", id: "n1", requestId: "p1", answer: "always" })).toMatchObject({ ok: false })
})

test("a subagent the owner ran again with the same description is told apart by its order", async () => {
  const { provider, work, project, fakes } = await setup()
  const border = createBorder(empty(), { [claudeCodeName]: provider })
  await provider.observe!(border.host, { control: true })
  await border.act({ type: "createNode", id: "n1", parent: "root", title: "delegate" })
  await border.act({ type: "startAgent", id: "n1", role: "orchestrator", provider: claudeCodeName, model: "example-small-1", group: work })
  const nodes = () => border.state().map.nodes
  const ref = nodes().n1!.agent!.ref
  fakes.find((fake) => fake.args.includes("--session-id"))!.push({ type: "assistant", message: { id: "m-1", model: "example-small-1", content: [] } })
  appendFileSync(join(project, `${ref}.jsonl`), `${JSON.stringify({ type: "user", uuid: "u-1", cwd: work, promptSource: "sdk", message: { role: "user", content: "delegate" } })}\n`)
  mkdirSync(join(project, ref, "subagents"), { recursive: true })
  const spawn = (id: string, at: string) => {
    writeFileSync(join(project, ref, "subagents", `agent-${id}.meta.json`), JSON.stringify({ description: "Audit the edge" }))
    writeFileSync(join(project, ref, "subagents", `agent-${id}.jsonl`), `${JSON.stringify({ type: "user", isSidechain: true, agentId: id, cwd: work, timestamp: at, message: { role: "user", content: "audit" } })}\n`)
  }
  spawn("first", "2026-12-28T10:00:00.000Z")
  await until(() => nodes()[`agent:${ref}:first`] !== undefined)
  spawn("again", "2026-12-28T10:05:00.000Z")
  await until(() => nodes()[`agent:${ref}:again`] !== undefined)
  expect(nodes()[`agent:${ref}:first`]!.title).toBe("Audit the edge")
  expect(nodes()[`agent:${ref}:again`]!.title).toBe("Audit the edge (2)")
})

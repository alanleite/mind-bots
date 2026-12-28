import type { AgentEvent, ProviderEvent, RequestKind } from "./contract"
import { homedir } from "node:os"
import { join } from "node:path"
import { claudeCodeName, createClaudeCodeProvider } from "./claude-code"
import { codexName, createCodexProvider } from "./codex"
import { createObserver } from "./observer"
import { createOpenCodeProvider } from "./opencode"
import type { Provider } from "./provider"
import { createSimulatedProvider } from "./simulated"

export const defaultRequest = (kind: string) =>
  kind === "sim"
    ? "summarize the report"
    : "Use the todowrite tool to make a todo list with 2 items: plan, build. Use the subagent tool to launch one subagent that names the largest planet. Mark the todos completed with todowrite, then answer me with the subagent's reply in one word."

export const providerKinds = ["sim", "opencode", claudeCodeName, codexName]

export const providerName = (kind: string) => (kind === "sim" ? "simulated" : kind)

export const modelFor = (kind: string) => (kind === "sim" ? "simulated/large" : (process.env.MV_OPENCODE_MODEL ?? "claude-agent/sonnet"))

export const autoAnswer = (kind: RequestKind) => (kind === "permission" ? "deny" : "short")

export const claudeRoot = (env: Record<string, string | undefined>, home: string) => env.MV_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || join(home, ".claude")

export const makeProvider = (kind: string, options: { observe?: boolean; prefix?: string; attachments?: string } = {}): Provider => {
  if (kind === "sim") return createSimulatedProvider(undefined, options.prefix)
  if (kind === claudeCodeName)
    return createClaudeCodeProvider({
      root: claudeRoot(process.env, homedir()),
      bin: process.env.MV_CLAUDE_BIN ?? "claude",
      contextWindow: Number(process.env.MV_CONTEXT_WINDOW ?? 1_000_000),
      ...(options.attachments !== undefined ? { attachments: join(options.attachments, claudeCodeName) } : {}),
    })
  if (kind === codexName)
    return createCodexProvider({
      home: process.env.MV_CODEX_HOME ?? join(homedir(), ".codex"),
      bin: process.env.MV_CODEX_BIN ?? "codex",
      contextWindow: Number(process.env.MV_CONTEXT_WINDOW ?? 1_000_000),
      ...(options.attachments !== undefined ? { attachments: join(options.attachments, codexName) } : {}),
    })
  if (kind !== "opencode") throw new Error(`unknown provider ${kind}: use sim, opencode, claude-code or codex`)
  const baseUrl = process.env.MV_OPENCODE_URL
  if (!baseUrl) throw new Error("set MV_OPENCODE_URL (and MV_OPENCODE_PASSWORD)")
  if (options.observe)
    return createObserver({
      baseUrl,
      password: process.env.MV_OPENCODE_PASSWORD,
      contextWindow: Number(process.env.MV_CONTEXT_WINDOW ?? 1_000_000),
    })
  const [providerID, id] = (process.env.MV_OPENCODE_MODEL ?? "claude-agent/sonnet").split("/")
  return createOpenCodeProvider({
    baseUrl,
    password: process.env.MV_OPENCODE_PASSWORD,
    model: { providerID, id },
    contextWindow: Number(process.env.MV_CONTEXT_WINDOW ?? 1_000_000),
  })
}

export const runUntilIdle = async (provider: Provider, request: string, onEvent: (event: ProviderEvent) => void) => {
  const open = new Set<string>()
  let root = ""
  const settled = new Promise<void>((resolve) => {
    provider.subscribe((event) => {
      onEvent(event)
      if (event.type === "agentAsked") void provider.reply!(event.agentRef, event.requestId, event.kind, autoAnswer(event.kind))
      if (event.type === "agentStarted") open.add(event.agentRef)
      if (event.type === "agentStarted" && event.parentAgentRef === undefined) root = event.agentRef
      if (event.type === "agentFinished" || event.type === "agentFailed") open.delete(event.agentRef)
      if (event.type === "agentFailed" && event.agentRef === root) resolve()
      if (event.type === "agentStateChanged" && event.agentRef === root && event.state === "idle" && open.size === 1) resolve()
    })
  })
  const timeout = setTimeout(() => {
    console.log("timed out")
    process.exit(1)
  }, 120_000)
  const started = await provider.start!(request)
  await settled
  clearTimeout(timeout)
  await provider.stop?.(started)
}

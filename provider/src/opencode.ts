import type { AgentRef, ProviderEvent, RequestKind } from "./contract"
import { promptFiles } from "./opencode-files"
import type { Provider } from "./provider"
import { parseSse } from "./sse"
import { formAnswer, initialState, permissionDecision, startRoot, translate, type RawEvent, type Translation } from "./translate"

export type OpenCodeConfig = {
  baseUrl: string
  password?: string
  model: { providerID: string; id: string }
  contextWindow: number
}

export const createOpenCodeProvider = (config: OpenCodeConfig): Provider => {
  const listeners = new Set<(event: ProviderEvent) => void>()
  let state = initialState(config.contextWindow)
  let stream: { controller: AbortController; ready: Promise<void> } | undefined

  const headers: Record<string, string> = { "content-type": "application/json" }
  if (config.password) headers.authorization = `Basic ${btoa(`opencode:${config.password}`)}`

  const emit = (events: ProviderEvent[]) => events.forEach((event) => listeners.forEach((listener) => listener(event)))

  const apply = (translation: Translation) => {
    state = translation.state
    emit(translation.events)
  }

  const call = async (method: string, path: string, body?: unknown): Promise<any> => {
    const response = await fetch(config.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
    const text = await response.text()
    return text === "" ? undefined : JSON.parse(text)
  }

  const pump = async (controller: AbortController, reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) throw new Error("stream closed")
        const parsed = parseSse(buffer + decoder.decode(value, { stream: true }))
        buffer = parsed.rest
        parsed.events.forEach((raw) => apply(translate(state, raw as RawEvent)))
      }
    } catch (error) {
      if (controller.signal.aborted) return
      closeStream()
      emit(
        Object.keys(state.agents).map((agentRef) => ({
          type: "agentFailed",
          agentRef,
          reason: `stream lost: ${String(error)}`,
        })),
      )
    }
  }

  const openStream = () => {
    if (stream) return stream.ready
    const controller = new AbortController()
    const ready = (async () => {
      const response = await fetch(`${config.baseUrl}/api/event`, { headers, signal: controller.signal })
      if (!response.ok || !response.body) throw new Error(`GET /api/event: ${response.status}`)
      void pump(controller, response.body.getReader())
    })()
    stream = { controller, ready }
    ready.catch(() => {
      stream = undefined
    })
    return ready
  }

  const ensureOwn = (agent: AgentRef) => {
    if (!(agent in state.agents)) throw new Error(`session ${agent} was not started by this server; existing sessions only with --control`)
  }

  const closeStream = () => {
    stream?.controller.abort()
    stream = undefined
  }

  return {
    start: async (request, modelName) => {
      const [providerID, ...rest] = (modelName ?? "").split("/")
      const model = modelName ? { providerID: providerID!, id: rest.join("/") } : config.model
      try {
        await openStream()
        const created = await call("POST", "/api/session", { title: "mind-bots", model })
        const agentRef: AgentRef = created.data.id
        apply(startRoot(state, agentRef, `${model.providerID}/${model.id}`, request))
        await call("POST", `/api/session/${agentRef}/prompt`, { text: request })
        return agentRef
      } catch (error) {
        if (Object.keys(state.agents).length === 0) closeStream()
        throw error
      }
    },
    messageSubagents: true,
    send: async (agent, request) => {
      ensureOwn(agent)
      await call("POST", `/api/session/${agent}/prompt`, { text: request })
    },
    attach: async (agent, request, files) => {
      ensureOwn(agent)
      await call("POST", `/api/session/${agent}/prompt`, { text: request, files: promptFiles(files) })
    },
    reply: async (agent, requestId, kind: RequestKind, answer) => {
      ensureOwn(agent)
      if (kind === "permission") {
        await call("POST", `/api/session/${agent}/permission/${requestId}/reply`, { decision: permissionDecision(answer) })
        return
      }
      const keys = state.forms[requestId]
      if (!keys) throw new Error(`unknown question: ${requestId}`)
      await call("POST", `/api/session/${agent}/form/${requestId}/reply`, { answer: formAnswer(keys, answer) })
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    stop: async (agent) => {
      const family = new Set([agent])
      for (let grew = true; grew; ) {
        const before = family.size
        Object.keys(state.agents).forEach((ref) => {
          const parent = state.agents[ref]
          if (parent !== null && family.has(parent)) family.add(ref)
        })
        grew = family.size > before
      }
      for (const ref of family) {
        if (!(ref in state.agents)) continue
        await call("POST", `/api/session/${ref}/interrupt`)
        if (!(ref in state.agents)) continue
        emit([{ type: "agentFinished", agentRef: ref }])
        const { [ref]: _, ...agents } = state.agents
        state = { ...state, agents }
      }
      if (Object.keys(state.agents).length === 0) closeStream()
    },
  }
}

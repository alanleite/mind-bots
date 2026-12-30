import { expect, test } from "bun:test"
import type { Agent, MapNode, MindMap } from "./core"
import { applyFilters, creatorRef, defaultFilters, failedAlone, isSilent, lastActivityOf, needsUser, parseFilters, sectionId } from "./filters"

const day = 24 * 60 * 60 * 1000
const now = Date.parse("2026-12-26T12:00:00Z")
const none = { old: new Map<string, boolean>() }

const agent = (over: Partial<Agent> & { last?: number; group?: string }): Agent => {
  const { last, group, ...rest } = over
  return {
    ref: "r",
    role: "orchestrator",
    provider: "simulated",
    model: "m",
    state: "idle",
    contextUsed: 0,
    ...rest,
    ...(last === undefined ? {} : { harness: { lastActivity: now - last * day, group: { key: group ?? "proj", title: group ?? "proj" } } }),
  }
}

const sub = (ref: string, owner: string, state: Agent["state"] = "idle"): Agent => agent({ ref, role: "subagent", owner, state })

const node = (id: string, parent: string | null, extra: Partial<MapNode> = {}): MapNode => ({ id, parent, order: 0, title: id, ...extra })

const map: MindMap = {
  rootId: "root",
  nodes: {
    root: node("root", null, {}),
    proj: node("proj", "root", { title: "proj", side: "right", folder: "proj" }),
    lead: node("lead", "proj", { agent: agent({ ref: "lead", state: "working", last: 0 }) }),
    s1: node("s1", "lead", { order: 1, agent: sub("s1", "lead", "done") }),
    s2: node("s2", "lead", { order: 2, agent: sub("s2", "lead", "waiting_user") }),
    s3: node("s3", "lead", { order: 3, agent: sub("s3", "lead", "working") }),
    s31: node("s31", "s3", { agent: sub("s31", "s3", "done") }),
    velha: node("velha", "proj", { agent: agent({ ref: "velha", last: 30 }) }),
    velhaSub: node("velhaSub", "velha", { agent: sub("vs", "velha", "done") }),
    comNota: node("comNota", "proj", { agent: agent({ ref: "cn", last: 40 }) }),
    nota: node("nota", "comNota"),
    comRef: node("comRef", "proj", { agent: agent({ ref: "cr", last: 40 }), references: [{ kind: "link", title: "x", target: "https://x" }] }),
    recente: node("recente", "proj", { agent: agent({ ref: "rc", last: 10 }) }),
    semData: node("semData", "proj", { agent: agent({ ref: "sd" }) }),
    falhou: node("falhou", "proj", { agent: agent({ ref: "f", state: "failed", last: 60 }) }),
    pasta: node("pasta", "proj", {}),
    arrumada: node("arrumada", "pasta", { agent: agent({ ref: "ar", last: 60 }) }),
    soVelhas: node("soVelhas", "root", { side: "left", folder: "soVelhas" }),
    v1: node("v1", "soVelhas", { agent: agent({ ref: "v1", last: 50, group: "soVelhas" }) }),
    v2: node("v2", "soVelhas", { agent: agent({ ref: "v2", last: 70, group: "soVelhas" }) }),
    "provider:simulated": node("provider:simulated", "root", { title: "simulated", side: "left" }),
    semGrupo: node("semGrupo", "provider:simulated", { agent: { ...agent({ ref: "sg" }), harness: { lastActivity: now - 60 * day } } }),
    semGrupoMovida: node("semGrupoMovida", "soVelhas", { agent: { ...agent({ ref: "sgm" }), harness: { lastActivity: now - 60 * day } } }),
  },
}

test("dynamically created ones go in a Subagents section of the owning session, with those from lower levels in the section of their own owner", () => {
  const result = applyFilters(map, defaultFilters, now, none)
  for (const id of ["s1", "s3"]) expect(result.map.nodes[id].parent).toBe(sectionId("lead"))
  expect(result.map.nodes.s2.parent).toBe("lead")
  expect(result.map.nodes.s31.parent).toBe(sectionId("s3"))
  expect(result.map.nodes[sectionId("lead")]).toMatchObject({ parent: "lead", title: "Subagents" })
  expect(result.map.nodes[sectionId("s3")].parent).toBe("s3")
  expect(result.sections[sectionId("lead")]).toEqual({ total: 4, working: 1, needs: 1 })
  expect(result.sections[sectionId("s3")]).toEqual({ total: 1, working: 0, needs: 0 })
  expect([...result.moved].sort()).toEqual(["s1", "s2", "s3", "s31"])
  expect(map.nodes.s1.parent).toBe("lead")
})

test("the harness fact decides, not the position: subagent, parent or creator session; whoever the user chose is theirs", () => {
  expect(creatorRef(sub("x", "lead"))).toBe("lead")
  expect(creatorRef({ ...agent({ ref: "x" }), harness: { parent: "p" } })).toBe("p")
  expect(creatorRef({ ...agent({ ref: "x" }), harness: { createdBy: { kind: "session", ref: "c" } } })).toBe("c")
  expect(creatorRef({ ...agent({ ref: "x" }), harness: { createdBy: { kind: "automation" } } })).toBeUndefined()
  expect(creatorRef({ ...agent({ ref: "x" }), harness: { createdBy: { kind: "session", ref: "c" }, interaction: { human: true } } })).toBeUndefined()
  expect(creatorRef({ ...sub("x", "lead"), harness: { interaction: { human: true } } })).toBe("lead")
  expect(creatorRef({ ...agent({ ref: "x" }), harness: { parent: "p", interaction: { human: true } } })).toBe("p")
  expect(creatorRef({ ...sub("x", "lead"), harness: { parent: "lead", interaction: { human: true } } })).toBe("lead")
  const dragged: MindMap = {
    ...map,
    nodes: {
      ...map.nodes,
      minha: node("minha", "s1", { agent: { ...agent({ ref: "minha" }), harness: { createdBy: { kind: "session", ref: "lead" }, interaction: { human: true } } } }),
      longe: node("longe", "proj", { agent: { ...agent({ ref: "longe" }), harness: { createdBy: { kind: "session", ref: "lead" }, interaction: { human: false } } } }),
    },
  }
  const result = applyFilters(dragged, defaultFilters, now, none)
  expect(result.map.nodes.minha.parent).toBe("s1")
  expect(result.map.nodes.s1.parent).toBe("lead")
  expect(result.map.nodes.longe.parent).toBe(sectionId("lead"))
  expect(result.sections[sectionId("lead")].total).toBe(4)
})

test("dynamically created with something of the user's attached stays out of the section; without the owner on the map, it is a plain node", () => {
  const noted: MindMap = { ...map, nodes: { ...map.nodes, notaSub: node("notaSub", "s31") } }
  const result = applyFilters(noted, defaultFilters, now, none)
  expect(result.map.nodes.s31.parent).toBe("s3")
  expect(result.map.nodes.s3.parent).toBe("lead")
  expect(result.map.nodes.notaSub.parent).toBe("s31")
  expect(result.sections[sectionId("s3")]).toBeUndefined()
  const handRef: MindMap = { ...map, nodes: { ...map.nodes, s1: { ...map.nodes.s1, references: [{ kind: "link", title: "x", target: "https://x", origin: "user" }] } } }
  expect(applyFilters(handRef, defaultFilters, now, none).map.nodes.s1.parent).toBe("lead")
  const orphan: MindMap = { ...map, nodes: { ...map.nodes, solta: node("solta", "proj", { agent: sub("solta", "fora-do-mapa") }) } }
  expect(applyFilters(orphan, defaultFilters, now, none).map.nodes.solta.parent).toBe("proj")
})

test("Subagents option off: only the inactive ones disappear, the active ones stay directly under the owner, without a section; the owner keeps the count", () => {
  const off = applyFilters(map, { ...defaultFilters, dynamic: false }, now, none)
  for (const id of ["s1", "s31", "velhaSub", sectionId("lead"), sectionId("s3")]) expect(off.map.nodes[id]).toBeUndefined()
  expect(off.map.nodes.s2.parent).toBe("lead")
  expect(off.map.nodes.s3.parent).toBe("lead")
  expect(off.map.nodes.s2.order).toBeLessThan(off.map.nodes.s3.order)
  expect(off.sections).toEqual({})
  expect(off.alerts.lead).toEqual({ total: 4, working: 1, needs: 1 })
  expect(off.hidden.dynamic).toBe(3)
  expect(off.map.nodes.lead).toBeDefined()
  expect([...off.moved].sort()).toEqual(["s2", "s3"])
})

test("option off: an inactive one with an active descendant stays as a path; whatever the owner created far away comes under it; failure and open request count as active", () => {
  const deep: MindMap = {
    ...map,
    nodes: {
      ...map.nodes,
      s3: { ...map.nodes.s3, agent: sub("s3", "lead", "idle") },
      s31: { ...map.nodes.s31, agent: sub("s31", "s3", "working") },
      longe: node("longe", "proj", { order: 9, agent: { ...agent({ ref: "longe", state: "failed" }), harness: { createdBy: { kind: "session", ref: "lead" }, interaction: { human: false } } } }),
      pedido: node("pedido", "lead", { order: 5, agent: { ...sub("pedido", "lead", "idle"), pending: [{ id: "q", kind: "question" }] } }),
      arrastada: node("arrastada", "lead", { order: 6, agent: { ...agent({ ref: "arrastada", state: "done" }), harness: { createdBy: { kind: "session", ref: "lead" }, interaction: { human: true } } } }),
    },
  }
  const off = applyFilters(deep, { ...defaultFilters, dynamic: false }, now, none)
  expect(off.map.nodes.s3.parent).toBe("lead")
  expect(off.map.nodes.s31.parent).toBe("s3")
  expect(off.map.nodes.longe.parent).toBe("lead")
  expect(off.map.nodes.pedido.parent).toBe("lead")
  expect(off.map.nodes.s1).toBeUndefined()
  expect(off.map.nodes.arrastada.parent).toBe("lead")
  expect(off.map.nodes.velhaSub).toBeUndefined()
  expect(off.hidden.dynamic).toBe(2)
})

test("option off live: what finishes leaves, what starts appears; the rest does not move", () => {
  const off = (current: MindMap) => applyFilters(current, { ...defaultFilters, dynamic: false }, now, none)
  const before = off(map)
  const s3done: MindMap = { ...map, nodes: { ...map.nodes, s3: { ...map.nodes.s3, agent: sub("s3", "lead", "done") } } }
  const after = off(s3done)
  expect(after.map.nodes.s3).toBeUndefined()
  expect(after.map.nodes.s2).toEqual(before.map.nodes.s2)
  expect(after.hidden.dynamic).toBe(before.hidden.dynamic + 1)
  const s1back: MindMap = { ...s3done, nodes: { ...s3done.nodes, s1: { ...s3done.nodes.s1, agent: sub("s1", "lead", "working") } } }
  const again = off(s1back)
  expect(again.map.nodes.s1.parent).toBe("lead")
  expect(again.map.nodes.s1.order).toBeLessThan(again.map.nodes.s2.order)
  expect(again.map.nodes.s2).toEqual(before.map.nodes.s2)
})

test("option on does not change: section with everyone inside, active and inactive", () => {
  const on = applyFilters(map, defaultFilters, now, none)
  for (const id of ["s1", "s3"]) expect(on.map.nodes[id].parent).toBe(sectionId("lead"))
  expect(on.map.nodes.s31.parent).toBe(sectionId("s3"))
  expect(on.hidden.dynamic).toBe(0)
})

test("old and orphan sessions disappear; with a note, reference, recent, undated, failed or hand-arranged they stay", () => {
  const result = applyFilters(map, defaultFilters, now, none)
  for (const gone of ["velha", "velhaSub", "v1", "v2", "semGrupo"]) expect(result.map.nodes[gone]).toBeUndefined()
  for (const kept of ["comNota", "nota", "comRef", "recente", "semData", "falhou", "arrumada", "pasta", "soVelhas", "semGrupoMovida"]) expect(result.map.nodes[kept]).toBeDefined()
  expect(result.old).toEqual({ proj: { count: 1, hidden: true }, soVelhas: { count: 2, hidden: true }, "provider:simulated": { count: 1, hidden: true } })
  expect(result.hidden.old).toBe(4)
  expect(result.sections[sectionId("velha")]).toBeUndefined()
})

test("an old one with a subagent working or waiting for the user stays in view, also with the Subagents option off", () => {
  const busy: MindMap = { ...map, nodes: { ...map.nodes, velhaSub: { ...map.nodes.velhaSub, agent: sub("vs", "velha", "waiting_user") } } }
  expect(applyFilters(busy, defaultFilters, now, none).map.nodes.velha).toBeDefined()
  expect(applyFilters(busy, { ...defaultFilters, dynamic: false }, now, none).map.nodes.velha).toBeDefined()
})

test("the deadline in weeks decides; turning the options off shows everything; revealing on the spot applies per group", () => {
  expect(applyFilters(map, { ...defaultFilters, weeks: 5 }, now, none).map.nodes.velha).toBeDefined()
  expect(applyFilters(map, { ...defaultFilters, weeks: 5 }, now, none).map.nodes.v2).toBeUndefined()
  const all = applyFilters(map, { dynamic: true, old: false, weeks: 3, silent: false }, now, none)
  expect(all.hidden).toEqual({ dynamic: 0, old: 0, silent: 0 })
  expect(Object.keys(all.map.nodes).filter((id) => !id.startsWith("subs:")).sort()).toEqual(Object.keys(map.nodes).sort())
  const shown = applyFilters(map, defaultFilters, now, { old: new Map([["soVelhas", true]]) })
  expect(shown.map.nodes.v1).toBeDefined()
  expect(shown.old.soVelhas).toEqual({ count: 2, hidden: false })
  expect(shown.map.nodes.velha).toBeUndefined()
})

test("the date of the last activity is read in one place and is optional; invalid or old saved options return to the default", () => {
  expect(lastActivityOf(map.nodes.velha.agent!)).toBe(now - 30 * day)
  expect(lastActivityOf(map.nodes.semData.agent!)).toBeUndefined()
  expect(lastActivityOf({ ...agent({}), harness: { lastActivity: Number.NaN } })).toBeUndefined()
  expect(parseFilters(null)).toEqual(defaultFilters)
  expect(parseFilters("{")).toEqual(defaultFilters)
  expect(parseFilters('{"subagents":false,"old":false,"weeks":6}')).toEqual({ dynamic: true, old: false, weeks: 6, silent: true })
  expect(parseFilters('{"dynamic":false}')).toEqual({ ...defaultFilters, dynamic: false })
  expect(parseFilters('{"weeks":0}')).toEqual(defaultFilters)
})

test("the node being edited and the path to it are never hidden; harness group matches by stable id", () => {
  const editing = applyFilters({ ...map, nodes: { ...map.nodes, nota2: node("nota2", "velha") } }, defaultFilters, now, { ...none, keep: "nota2" })
  expect(editing.map.nodes.velha).toBeDefined()
  const facts = (key: string, title: string): Agent => ({ ...agent({ ref: "velha", last: 40 }), harness: { lastActivity: now - 40 * day, group: { key, title } } })
  const byId: MindMap = { ...map, nodes: { ...map.nodes, velha: { ...map.nodes.velha, agent: facts("proj", "outro nome") } } }
  expect(applyFilters(byId, defaultFilters, now, none).map.nodes.velha).toBeUndefined()
  const moved: MindMap = { ...map, nodes: { ...map.nodes, velha: { ...map.nodes.velha, agent: facts("soVelhas", "soVelhas-renomeado") } } }
  expect(applyFilters(moved, defaultFilters, now, none).map.nodes.velha).toBeDefined()
})

const session = (ref: string, interaction?: { human: boolean }, createdBy?: string, extra: Partial<Agent> = {}): Agent => ({
  ...agent({ ref, ...extra }),
  role: undefined,
  harness: {
    lastActivity: now,
    group: { key: "app", title: "app" },
    ...(interaction ? { interaction } : {}),
    ...(createdBy ? { createdBy: { kind: "session" as const, ref: createdBy } } : {}),
  },
})

const silentMap: MindMap = {
  rootId: "root",
  nodes: {
    root: node("root", null, {}),
    "project:app": node("project:app", "root", { side: "right", folder: "app" }),
    mae: node("mae", "project:app", { order: 1, agent: session("mae", { human: true }) }),
    maeSub: node("maeSub", "mae", { agent: { ...session("maeSub", { human: false }, "mae"), role: "subagent", owner: "mae" } }),
    filha: node("filha", "project:app", { order: 2, agent: session("filha", { human: false }, "mae") }),
    neta: node("neta", "project:app", { order: 3, agent: session("neta", { human: false }, "filha") }),
    auto: node("auto", "project:app", { order: 4, agent: { ...session("auto", { human: false }), harness: { lastActivity: now, group: { key: "app", title: "app" }, createdBy: { kind: "automation" }, interaction: { human: false } } } }),
    nova: node("nova", "project:app", { order: 5, agent: session("nova", { human: false }) }),
    semCampo: node("semCampo", "project:app", { order: 6, agent: session("semCampo") }),
    vista: node("vista", "project:app", { order: 7, agent: session("vista", { human: true }, "mae") }),
  },
}

test("unopened ones do not count dynamically created: only sessions without interaction that no session created", () => {
  const result = applyFilters(silentMap, defaultFilters, now, none)
  expect(result.silent).toEqual({ "project:app": { count: 2, hidden: true } })
  for (const gone of ["auto", "nova"]) expect(result.map.nodes[gone]).toBeUndefined()
  expect(result.map.nodes.filha.parent).toBe(sectionId("mae"))
  expect(result.map.nodes.neta.parent).toBe(sectionId("filha"))
  expect(result.map.nodes.maeSub.parent).toBe(sectionId("mae"))
  expect(result.map.nodes.vista.parent).toBe("project:app")
  expect(result.map.nodes.semCampo.parent).toBe("project:app")
  expect(result.sections[sectionId("mae")]).toEqual({ total: 3, working: 0, needs: 0 })
  expect(isSilent(silentMap.nodes.filha)).toBe(false)
  expect(isSilent(silentMap.nodes.nova)).toBe(true)
  expect(result.hidden.silent).toBe(2)
})

test("the unopened badge reveals in place; active, with a user node or a hand-made reference stays in view", () => {
  const opened = applyFilters(silentMap, defaultFilters, now, { ...none, silent: new Map([["project:app", true]]) })
  expect(opened.silent["project:app"]).toEqual({ count: 2, hidden: false })
  expect(opened.map.nodes.auto.parent).toBe("project:app")
  const with_ = (id: string, over: Partial<MapNode>): MindMap => ({ ...silentMap, nodes: { ...silentMap.nodes, [id]: { ...silentMap.nodes[id], ...over } } })
  expect(applyFilters(with_("nova", { agent: { ...silentMap.nodes.nova.agent!, state: "waiting_user" } }), defaultFilters, now, none).map.nodes.nova).toBeDefined()
  expect(applyFilters({ ...silentMap, nodes: { ...silentMap.nodes, nota: node("nota", "nova") } }, defaultFilters, now, none).map.nodes.nota).toBeDefined()
  expect(applyFilters(with_("nova", { references: [{ kind: "link", title: "x", target: "https://x", origin: "user" }] }), defaultFilters, now, none).map.nodes.nova).toBeDefined()
  expect(applyFilters(with_("nova", { references: [{ kind: "link", title: "x", target: "https://x", origin: "harness" }] }), defaultFilters, now, none).map.nodes.nova).toBeUndefined()
  const off = applyFilters(silentMap, { ...defaultFilters, silent: false }, now, none)
  expect(off.silent).toEqual({})
  expect(off.map.nodes.nova).toBeDefined()
})

test("creators in a cycle neither disappear nor become a cycle in the view", () => {
  const loop: MindMap = {
    rootId: "root",
    nodes: {
      root: node("root", null, {}),
      g: node("g", "root", { side: "right" }),
      a: node("a", "g", { order: 1, agent: session("a", { human: false }, "b") }),
      b: node("b", "g", { order: 2, agent: session("b", { human: false }, "c") }),
      c: node("c", "g", { order: 3, agent: session("c", { human: false }, "b") }),
      d: node("d", "a", { agent: session("d", { human: false }, "a") }),
      e: node("e", "g", { order: 4, agent: session("e", { human: false }, "f") }),
      f: node("f", "e", { agent: session("f", { human: false }, "g-ref") }),
    },
  }
  const result = applyFilters(loop, defaultFilters, now, none)
  for (const start of Object.keys(loop.nodes)) {
    const seen = new Set<string>()
    for (let at: string | null = start; at !== null; at = result.map.nodes[at]?.parent ?? null) {
      expect(seen.has(at)).toBe(false)
      seen.add(at)
    }
    expect(seen.has("root")).toBe(true)
  }
  expect(result.map.nodes.d.parent).toBe(sectionId("a"))
})

test("a real node with a section's id does not become a cycle; the option off does not change the rule for old ones", () => {
  const clash: MindMap = { ...map, nodes: { ...map.nodes, "subs:lead": node("subs:lead", "proj", { order: 9 }), s1: { ...map.nodes.s1, parent: "subs:lead" } } }
  const result = applyFilters(clash, defaultFilters, now, none)
  expect(result.map.nodes["subs:lead"].parent).toBe("proj")
  expect(result.map.nodes.s1.parent).toBe("subs:lead")
  expect(result.sections[sectionId("lead")]).toBeUndefined()
  const off = applyFilters({ ...clash, nodes: { ...clash.nodes, s1: { ...clash.nodes.s1, agent: agent({ ref: "s1" }) } } }, { ...defaultFilters, dynamic: false }, now, none)
  expect(off.map.nodes["subs:lead"]).toBeDefined()
  expect(off.map.nodes.s1.parent).toBe("subs:lead")
  const kept: MindMap = { ...map, nodes: { ...map.nodes, velhaSub: { ...map.nodes.velhaSub, references: [{ kind: "link", title: "x", target: "https://x", origin: "harness" }] } } }
  expect(applyFilters(kept, defaultFilters, now, none).map.nodes.velha).toBeDefined()
  expect(applyFilters(kept, { ...defaultFilters, dynamic: false }, now, none).map.nodes.velha).toBeDefined()
  expect(applyFilters(kept, { ...defaultFilters, dynamic: false }, now, none).donos.velhaSub).toBe("velha")
  const noted: MindMap = { ...map, nodes: { ...map.nodes, "subs:velha": node("subs:velha", "velha", { order: 5 }) } }
  expect(applyFilters(noted, defaultFilters, now, none).map.nodes["subs:velha"]).toBeDefined()
  const quietNote: MindMap = { ...silentMap, nodes: { ...silentMap.nodes, "subs:nova": node("subs:nova", "nova") } }
  expect(applyFilters(quietNote, defaultFilters, now, none).map.nodes["subs:nova"]).toBeDefined()
})

test("a subagent waiting for you leaves the collapsed section and sits right before it under its owner, still counted; the owner says how many need it", () => {
  const result = applyFilters(map, defaultFilters, now, none)
  expect(result.map.nodes.s2.parent).toBe("lead")
  expect(result.map.nodes.s2.order).toBeLessThan(result.map.nodes[sectionId("lead")].order)
  expect(result.alerts.lead).toEqual({ total: 4, working: 1, needs: 1 })
  expect(result.waiting).toEqual({ lead: 1 })
  const deeper: MindMap = { ...map, nodes: { ...map.nodes, s3: { ...map.nodes.s3, agent: sub("s3", "lead", "idle") }, s31: { ...map.nodes.s31, agent: sub("s31", "s3", "waiting_user") } } }
  const reach = (result: ReturnType<typeof applyFilters>, id: string): string[] => (id === "root" ? ["root"] : [...reach(result, result.map.nodes[id]!.parent!), id])
  const nested = applyFilters(deeper, defaultFilters, now, none)
  expect(nested.waiting).toEqual({ lead: 2, s3: 1 })
  expect(reach(nested, "s31")).toEqual(["root", "proj", "lead", "s3", "s31"])
  const hidden = applyFilters(deeper, { ...defaultFilters, dynamic: false }, now, none)
  expect(reach(hidden, "s31")).toEqual(["root", "proj", "lead", "s3", "s31"])
})

test("a subagent that failed does not call the user: its failure went to the owner session, which handles it; a session failing on its own still calls", () => {
  const owned = sub("s9", "lead", "failed")
  const harnessChild = { ...agent({ ref: "h9", state: "failed" }), harness: { parent: "lead" } } as Agent
  const alone = agent({ ref: "solo", state: "failed" })
  expect([failedAlone(owned), needsUser(owned)]).toEqual([false, false])
  expect([failedAlone(harnessChild), needsUser(harnessChild)]).toEqual([false, false])
  expect([failedAlone(alone), needsUser(alone)]).toEqual([true, true])
  const withFailed: MindMap = { ...map, nodes: { ...map.nodes, s9: node("s9", "lead", { order: 20, agent: owned }) } }
  const on = applyFilters(withFailed, defaultFilters, now, none)
  expect(on.map.nodes.s9.parent).toBe(sectionId("lead"))
  expect(on.sections[sectionId("lead")]?.needs).toBe(applyFilters(map, defaultFilters, now, none).sections[sectionId("lead")]?.needs)
})

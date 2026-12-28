import { expect, test } from "bun:test"
import type { MindMap } from "../../core/index"
import { isRecent, mentionsIn, parentsFirst, projectGroup, sessionHint, sessionMentions, slimMessage, otherMentions, soleCreator, spawnedWithin, type SessionInfo } from "./opencode-sessions"
import { recognize } from "./references"

const root: MindMap = { rootId: "root", nodes: { root: { id: "root", parent: null, order: 0, title: "Map" } } }

const session = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  projectID: "p1",
  model: { providerID: "claude-agent", id: "sonnet" },
  title: `title ${id}`,
  time: { updated: 1000 },
  location: { directory: "/a/b/proj" },
  ...extra,
})

const withGroup = (id: string, title: string): MindMap => ({
  rootId: "root",
  nodes: { ...root.nodes, [id]: { id, parent: "root", order: 1, title, folder: id.slice("project:".length) } },
})

test("the OpenCode project becomes the group hint: key is the path, name is the folder", () => {
  expect(projectGroup(root, "/a/b/proj")).toEqual({ group: { key: "/a/b/proj", title: "proj" }, renames: [] })
  expect(sessionHint(session("s", { parentID: "p" }), { key: "/a/b/proj", title: "proj" })).toEqual({
    ref: "s",
    title: "title s",
    model: "claude-agent/sonnet",
    parentRef: "p",
    parentFixed: true,
    group: { key: "/a/b/proj", title: "proj" },
    folder: "/a/b/proj",
    lastActivity: 1000,
    createdBy: { kind: "session", ref: "p" },
    interaction: { human: false },
  })
})

test("projects with the same folder name get names that tell them apart, in any order", () => {
  const outer = "/example/workspace/demo"
  const inner = "/example/workspace/demo/demo"
  expect(projectGroup(root, outer).group.title).toBe("demo")
  expect(projectGroup(withGroup(`project:${outer}`, "demo"), inner)).toEqual({
    group: { key: inner, title: "demo" },
    renames: [
      { type: "editTitle", id: `project:${outer}`, title: "workspace/demo" },
      { type: "editTitle", id: `project:${inner}`, title: "demo/demo" },
    ],
  })
})

test("the distinguishing name uses the shortest path suffix that separates all projects", () => {
  expect(projectGroup(withGroup("project:/a/dev/app", "app"), "/b/dev/app")).toEqual({
    group: { key: "/b/dev/app", title: "app" },
    renames: [
      { type: "editTitle", id: "project:/a/dev/app", title: "a/dev/app" },
      { type: "editTitle", id: "project:/b/dev/app", title: "b/dev/app" },
    ],
  })
})

test("an existing group renames nobody", () => {
  expect(projectGroup(withGroup("project:/a/b/proj", "proj"), "/a/b/proj").renames).toEqual([])
})

test("parents come before children and only recent or running sessions enter", () => {
  const list = [session("c", { parentID: "b" }), session("b", { parentID: "a" }), session("a")]
  expect(parentsFirst(list).map((s) => s.id)).toEqual(["a", "b", "c"])
  const day = 86_400_000
  const old = session("old", { time: { updated: 0 } })
  expect(isRecent(old, new Set(), 10 * day, 7)).toBe(false)
  expect(isRecent(old, new Set(["old"]), 10 * day, 7)).toBe(true)
  expect(isRecent(session("new", { time: { updated: 5 * day } }), new Set(), 10 * day, 7)).toBe(true)
})

const tool = (name: string, path: string, status = "completed") => ({ type: "tool", name, state: { status, input: { path } } })
const said = (text: string, ...parts: unknown[]) => ({ type: "assistant", content: [{ type: "text", text }, ...parts] })
const existing = (...targets: string[]) => (target: string) => targets.includes(target)

test("a link counts only in the user's text or the agent's answer; a local address stated in the answer enters, the same in a tool does not", () => {
  const messages = [
    { type: "user", text: "see https://example.com/guide" },
    said("running", { type: "tool", name: "shell", state: { status: "completed", input: { command: "curl http://localhost:9999/x" } } }),
    said("it is live at http://localhost:3000 and at `https://map.example.com`"),
    { type: "synthetic", text: "notice https://synthetic.dev" },
    { type: "system", text: "instruction https://system.dev" },
    { type: "assistant", content: [{ type: "reasoning", text: "thinking about https://reasoning.dev" }] },
  ]
  expect(recognize(sessionMentions(messages, "/p"), existing()).references.map((reference) => reference.target)).toEqual([
    "http://localhost:3000",
    "https://map.example.com",
    "https://example.com/guide",
  ])
})

test("a link inside a code block does not count (it is a command); in inline code mid-sentence it does", () => {
  const messages = [said("run:\n```bash\ncurl https://api.example.dev/v1\n```\nand open `https://example.dev/panel`")]
  const recognition = recognize(sessionMentions(messages, "/p"), existing())
  expect(recognition.references.map((reference) => reference.target)).toEqual(["https://example.dev/panel"])
  expect(recognition.rejected).toEqual(["https://api.example.dev/v1"])
})

test("a file counts when cited in the text and it exists; written by a tool and never cited, or cited and deleted, it does not", () => {
  const messages = [
    { type: "user", text: "read docs/plan.md and ~/notes/x.md" },
    said("writing", tool("write", "/p/src/app.ts"), tool("write", "/p/docs/report.md")),
    said("Done: `docs/plan.md:12` reviewed; see also /p/gone.md and README.md."),
  ]
  const recognition = recognize(sessionMentions(messages, "/Users/user/p"), existing("/Users/user/p/docs/plan.md", "/Users/user/notes/x.md", "/p/src/app.ts", "/p/docs/report.md"))
  expect(recognition.references).toEqual([
    { kind: "file", title: "docs/plan.md", target: "/Users/user/p/docs/plan.md" },
    { kind: "file", title: "/Users/user/notes/x.md", target: "/Users/user/notes/x.md" },
  ])
  expect(recognition.rejected).toEqual(expect.arrayContaining(["/p/src/app.ts", "/p/docs/report.md", "/p/gone.md", "/Users/user/p/README.md"]))
})

test("no repeats: the same page with an anchor or trailing slash is one (the first cited); order by most recent citation; truncated does not count", () => {
  const messages = [
    said("PR https://github.com/o/r/pull/1 and https://site.dev/"),
    said("comment https://github.com/o/r/pull/1#issuecomment-9 and https://…/pull/2"),
    said("again https://site.dev"),
  ]
  const recognition = recognize(sessionMentions(messages, "/p"), existing())
  expect(recognition.references.map((reference) => reference.target)).toEqual(["https://site.dev/", "https://github.com/o/r/pull/1"])
  expect(recognition.rejected.sort()).toEqual(["https://github.com/o/r/pull/1#issuecomment-9", "https://site.dev", "https://…/pull/2"])
})

test("balanced parentheses, apply_patch and ./ resolved; a slim message gives the same result", () => {
  const messages = [
    { type: "user", text: "see https://en.wikipedia.org/wiki/Mercury_(planet), and (https://site.com/a)." },
    said("x", { type: "tool", name: "apply_patch", state: { status: "completed", input: { patchText: "*** Begin Patch\n*** Update File: docs/guia.md\n@@\n-a\n+b\n*** End Patch" } } }),
    said("ok", { type: "tool", name: "write", state: { status: "completed", input: { path: "./a.md", content: "x".repeat(5000) }, content: [{ type: "text", text: "y".repeat(50000) }] } }),
  ]
  const slim = messages.map(slimMessage)
  expect(JSON.stringify(slim).length).toBeLessThan(600)
  const recognition = recognize(sessionMentions(slim, "/p"), existing())
  expect(recognition).toEqual(recognize(sessionMentions(messages, "/p"), existing()))
  expect(recognition.references.map((reference) => reference.target)).toEqual(["https://en.wikipedia.org/wiki/Mercury_(planet)", "https://site.com/a"])
  expect(recognition.rejected).toEqual(["/p/docs/guia.md", "/p/a.md"])
})

test("creation trail: only an id cited in the output or metadata of a tool, of a session created during the call; more than one possible creator assigns none", () => {
  const id = "ses_fixture0000000000000000008"
  expect(mentionsIn({ type: "tool", state: { input: { command: "x" }, content: [{ type: "text", text: `created ${id} and ${id}` }] } })).toEqual([id])
  expect(mentionsIn({ type: "tool", state: { input: {}, metadata: { sessionID: id } } })).toEqual([id])
  expect(mentionsIn({ type: "tool", state: { input: { command: `read ${id}` }, content: [{ type: "text", text: "ok" }] } })).toEqual([])
  expect(mentionsIn({ type: "text", text: id })).toEqual([])
  expect(mentionsIn({ type: "tool", state: { content: [{ type: "text", text: "ses_curto" }] } })).toEqual([])
  expect(spawnedWithin(10_000, 9_000, 11_000)).toBe(true)
  expect(spawnedWithin(10_000, 14_000)).toBe(true)
  expect(spawnedWithin(10_000, 20_000)).toBe(false)
  expect(spawnedWithin(10_000, 1_000, 2_000)).toBe(false)
  expect(spawnedWithin(undefined, 1_000)).toBe(false)
  expect(soleCreator(10_000, [{ by: "a", at: 9_000, until: 11_000 }, { by: "a", at: 9_500, until: 10_500 }, { by: "c", at: 50_000, until: 60_000 }])).toBe("a")
  expect(soleCreator(10_000, [{ by: "a", at: 9_000, until: 11_000 }, { by: "b", at: 9_800, until: 10_200 }])).toBeUndefined()
})

test("human interaction in OpenCode: only when the session was seen in an interface (time.viewed)", () => {
  const seen = sessionHint({ ...session("s"), time: { updated: 5, viewed: 4 } }, { key: "/p", title: "p" })
  expect(seen.interaction).toEqual({ human: true, viewedAt: 4 })
  expect(seen.createdBy).toBeUndefined()
  expect(sessionHint(session("s"), { key: "/p", title: "p" }, "ses_other").createdBy).toEqual({ kind: "session", ref: "ses_other" })
})

test("every other session cited in the output is a candidate for the trail; the session itself is not", () => {
  expect(otherMentions(["ses_a", "ses_self"], "ses_self")).toEqual(["ses_a"])
  expect(otherMentions(["ses_a", "ses_b"], "ses_self")).toEqual(["ses_a", "ses_b"])
  expect(otherMentions(["ses_self"], "ses_self")).toEqual([])
})

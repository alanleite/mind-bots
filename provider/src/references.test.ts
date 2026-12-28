import { expect, test } from "bun:test"
import type { MindMap, Reference } from "../../core/index"
import { linkReference, pathsIn, recognitionEvent, recognize, sentLimit, textMentions, textParts } from "./references"

const node = (references: Reference[], dismissedReferences?: string[]): MindMap => ({
  rootId: "root",
  nodes: {
    root: { id: "root", parent: null, order: 0, title: "root" },
    s: {
      id: "s",
      parent: "root",
      order: 0,
      title: "session",
      side: "right",
      references,
      ...(dismissedReferences ? { dismissedReferences } : {}),
      agent: { ref: "ses_1", provider: "opencode", model: "m", state: "idle", contextUsed: 0 },
    },
  },
})

test("paths: absolute from a snippet, extension with a number, space inside backticks, :line; without an extension and folders are left out", () => {
  expect(pathsIn("see /README.md, backup.7z, `docs/my plan.md` and `core/types.ts:12`; not `core/provider` nor v1.2 nor Makefile")).toEqual([
    "docs/my plan.md",
    "core/types.ts",
    "/README.md",
    "backup.7z",
  ])
})

test("a code block inside a quote is also code", () => {
  const { prose, code } = textParts("before\n> ```bash\n> curl https://x.dev/api\n> ```\nafter https://y.dev")
  expect(prose).toBe("before\nafter https://y.dev")
  expect(code).toContain("https://x.dev/api")
})

test("a file whose existence could not be checked neither enters nor is refused", () => {
  const mentions = textMentions("see docs/a.md e docs/b.md", 0, "/p")
  const recognition = recognize(mentions, (target) => (target === "/p/docs/a.md" ? true : undefined))
  expect(recognition.references.map((reference) => reference.target)).toEqual(["/p/docs/a.md"])
  expect(recognition.rejected).toEqual([])
})

test("the same page with another spelling uses the spelling the node already knows, so the deleted one does not come back and the present one is not duplicated", () => {
  const recognition = { references: [linkReference("https://site.dev/a#b"), linkReference("https://other.dev/x")], rejected: [] }
  const dismissed = recognitionEvent(node([], ["https://site.dev/a/"]), "ses_1", recognition)
  expect(dismissed).toMatchObject({ references: [{ target: "https://site.dev/a/" }, { target: "https://other.dev/x" }] })
  const present = recognitionEvent(node([{ ...linkReference("https://other.dev/x/"), origin: "harness" }]), "ses_1", recognition)
  expect(present).toMatchObject({ references: [{ target: "https://site.dev/a#b" }, { target: "https://other.dev/x/" }] })
})

test("a target that is on the node goes in the event even beyond the cap, so the old map does not take it for never cited", () => {
  const many = Array.from({ length: sentLimit + 5 }, (_, i) => linkReference(`https://l.dev/${i}`))
  const event = recognitionEvent(node([linkReference("https://l.dev/203")]), "ses_1", { references: many, rejected: [] })
  expect(event).toMatchObject({ type: "agentReferencesChanged" })
  const targets = event!.type === "agentReferencesChanged" ? event!.references.map((reference) => reference.target) : []
  expect(targets).toHaveLength(sentLimit + 1)
  expect(targets).toContain("https://l.dev/203")
})

test("two spellings of the same page on the node: the one cited first stays, the other leaves as repeated", () => {
  const map = node([linkReference("https://g.dev/pull/1#c"), linkReference("https://g.dev/pull/1")])
  const event = recognitionEvent(map, "ses_1", { references: [linkReference("https://g.dev/pull/1")], rejected: ["https://g.dev/pull/1#c"] })
  expect(event).toMatchObject({ references: [{ target: "https://g.dev/pull/1" }], rejected: ["https://g.dev/pull/1#c"] })
  const flipped = recognitionEvent(node([linkReference("https://g.dev/pull/1#c"), linkReference("https://g.dev/pull/1/")]), "ses_1", { references: [linkReference("https://g.dev/pull/1")], rejected: [] })
  expect(flipped).toMatchObject({ references: [{ target: "https://g.dev/pull/1/" }], rejected: ["https://g.dev/pull/1#c"] })
})

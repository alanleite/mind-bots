import { expect, test } from "bun:test"
import { hasReferences, opens, referencesOf, refLine, restoredReference, shortFolder, resolvePath } from "./ref-line"

test("a deleted target comes back as a reference: link with the address without scheme, file with the path", () => {
  expect(restoredReference("https://example.com/a/")).toEqual({ kind: "link", title: "example.com/a", target: "https://example.com/a/" })
  expect(restoredReference("docs/old.md")).toEqual({ kind: "file", title: "docs/old.md", target: "docs/old.md" })
  expect(restoredReference("https://")).toEqual({ kind: "link", title: "https://", target: "https://" })
})

test("only http(s) links open; files do not", () => {
  expect(opens({ kind: "link", title: "x", target: "https://x.com" })).toBe(true)
  expect(opens({ kind: "link", title: "x", target: "ftp://x.com" })).toBe(false)
  expect(opens({ kind: "file", title: "a.md", target: "/a.md" })).toBe(false)
})

test("node references: all with the index, by-hand only on a node with a session, deleted ones restored and the left-out count", () => {
  const agent = { ref: "s", provider: "p", model: "m", state: "idle" as const, contextUsed: 0 }
  const plain = {
    id: "n",
    parent: "r",
    order: 0,
    title: "n",
    references: [
      { kind: "file" as const, title: "a.md", target: "/a.md", origin: "harness" as const },
      { kind: "link" as const, title: "x.com", target: "https://x.com", origin: "user" as const },
    ],
    dismissedReferences: ["https://y.com/"],
    moreReferences: 3,
  }
  const node = { ...plain, agent }
  const refs = referencesOf(node)
  expect(refs.items.map((item) => [item.index, item.reference.target, item.hand])).toEqual([
    [0, "/a.md", false],
    [1, "https://x.com", true],
  ])
  expect(refs.gone).toEqual([{ kind: "link", title: "y.com", target: "https://y.com/" }])
  expect(refs.more).toBe(3)
  expect(referencesOf(plain).items.every((item) => !item.hand)).toBe(true)
  expect(hasReferences(node)).toBe(true)
  expect(hasReferences({ ...plain, references: [], dismissedReferences: [], moreReferences: undefined })).toBe(false)
  expect(hasReferences({ ...plain, references: [], dismissedReferences: ["/a"], moreReferences: undefined })).toBe(true)
  expect(hasReferences({ ...plain, references: [], dismissedReferences: [], moreReferences: 1 })).toBe(true)
})

test("link: the line is the whole title, with no folder", () => {
  expect(refLine({ kind: "link", title: "github.com/example/app" })).toEqual({ name: "github.com/example/app", folder: "" })
})

test("file: name highlighted and the folder beside it", () => {
  expect(refLine({ kind: "file", title: "front/src/main.ts" })).toEqual({ name: "main.ts", folder: "front/src" })
  expect(refLine({ kind: "file", title: "README.md" })).toEqual({ name: "README.md", folder: "" })
  expect(refLine({ kind: "file", title: "/a.md" })).toEqual({ name: "a.md", folder: "/" })
  expect(refLine({ kind: "file", title: "docs/" })).toEqual({ name: "docs", folder: "" })
})

test("files with the same name in different folders stay distinct", () => {
  const a = refLine({ kind: "file", title: "/home/user/work/projects/app/front/AGENTS.md" })
  const b = refLine({ kind: "file", title: "/home/user/work/projects/app/core/AGENTS.md" })
  expect(a.name).toBe(b.name)
  expect(a.folder).not.toBe(b.folder)
  expect(a.folder).toBe("…/work/projects/app/front")
  expect(b.folder).toBe("…/work/projects/app/core")
})

test("a long folder keeps its end, which is what distinguishes it", () => {
  expect(shortFolder("src/a")).toBe("src/a")
  expect(shortFolder("/home/user/Library/Shared Archive Storage/Backup Volume Archive/Documents")).toBe("…/Documents")
  expect(shortFolder("a/" + "x".repeat(40))).toBe(`…/${"x".repeat(40)}`)
  expect(shortFolder("/home/user/work/projects/app/lab/widgets/stub").length).toBeLessThanOrEqual(28)
})

test("a relative path resolves against the session folder like the provider's file references; absolute, home and drive paths stay", () => {
  expect(resolvePath("../team-vault/projects/a b.md", "/home/user/work/project")).toBe("/home/user/work/team-vault/projects/a b.md")
  expect(resolvePath("./notes/a.md", "/srv/repo")).toBe("/srv/repo/notes/a.md")
  expect(resolvePath("notes/a.md", "/srv/repo/")).toBe("/srv/repo/notes/a.md")
  expect(resolvePath("/etc/hosts", "/srv/repo")).toBe("/etc/hosts")
  expect(resolvePath("~/a.md", "/srv/repo")).toBe("~/a.md")
  expect(resolvePath("C:\\a.md", "/srv/repo")).toBe("C:\\a.md")
  expect(resolvePath("notes/a.md", undefined)).toBe("notes/a.md")
})

test("a relative path against a Windows folder keeps the drive and the folder's separator", () => {
  expect(resolvePath("../notes/a.md", "C:\\work\\app")).toBe("C:\\work\\notes\\a.md")
  expect(resolvePath("notes/a.md", "D:/repo")).toBe("D:/repo/notes/a.md")
  expect(resolvePath("\\\\server\\share\\a.md", "C:\\work")).toBe("\\\\server\\share\\a.md")
})

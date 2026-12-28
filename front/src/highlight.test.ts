import { expect, test } from "bun:test"
import { highlight, maxHighlight, splitLines, type Token } from "./highlight"

const kinds = (tokens: Token[]) => tokens.filter((token) => token.kind !== "plain").map((token) => `${token.kind}:${token.text}`)

test("bash: command at the start of the line and after && or |, strings, numbers and comments", () => {
  const tokens = highlight("gh release download v0.0.0-fixture -p 'demo-artifact-*'\nshasum -a 256 -c x.sha256 && chmod +x demo-artifact # example\nls | grep a", "bash")
  expect(kinds(tokens)).toEqual(["command:gh", "string:'demo-artifact-*'", "command:shasum", "number:256", "command:chmod", "comment:# example", "command:ls", "command:grep"])
  expect(tokens.map((token) => token.text).join("")).toBe("gh release download v0.0.0-fixture -p 'demo-artifact-*'\nshasum -a 256 -c x.sha256 && chmod +x demo-artifact # example\nls | grep a")
})

test("bash: an assignment before the command does not become a command and the value stays whole", () => {
  expect(kinds(highlight("MV_URL=http://127.0.0.1:4580 ./app --control", "sh"))).toEqual(["command:./app"])
  expect(kinds(highlight("X=1 bun test", "sh"))).toEqual(["command:bun"])
})

test("typescript: keywords, strings of several kinds, numbers and line and block comments", () => {
  const tokens = highlight('const soma = (a: number) => a + 1 // fim\n/* bloco\nde duas */ return `x${a}` + "y"', "ts")
  expect(kinds(tokens)).toEqual(["keyword:const", "keyword:number", "number:1", "comment:// fim", "comment:/* bloco\nde duas */", "keyword:return", "string:`x${a}`", "string:\"y\""])
})

test("linguagem desconhecida ou texto grande fica sem realce", () => {
  expect(highlight("root = Stack([a])", "openui-lang")).toEqual([{ kind: "plain", text: "root = Stack([a])" }])
  expect(highlight("const a = 1", undefined)).toEqual([{ kind: "plain", text: "const a = 1" }])
  expect(highlight("x".repeat(maxHighlight + 1), "ts")).toHaveLength(1)
  expect(highlight("", "ts")).toEqual([])
})

test("lines split even in the middle of a block comment, with empty lines preserved", () => {
  const lines = splitLines(highlight("a\n/* b\n\nc */", "ts"))
  expect(lines).toHaveLength(4)
  expect(lines[2]).toEqual([])
  expect(lines[3]).toEqual([{ kind: "comment", text: "c */" }])
})

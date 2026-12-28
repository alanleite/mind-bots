import { expect, test } from "bun:test"
import { parseSse } from "./sse"

test("splits complete events and returns the partial rest", () => {
  const first = parseSse('data: {"a":1}\n\n: heartbeat\n\ndata: {"b"')
  expect(first.events).toEqual([{ a: 1 }])
  expect(first.rest).toBe('data: {"b"')
  const second = parseSse(first.rest + ":2}\n\n")
  expect(second.events).toEqual([{ b: 2 }])
  expect(second.rest).toBe("")
})

import { expect, test } from "bun:test"
import { tabStep } from "./tabs"

test("arrows move between tabs and wrap around; Home and End go to the ends; other keys do nothing", () => {
  expect(tabStep("ArrowRight", 0, 2)).toBe(1)
  expect(tabStep("ArrowRight", 1, 2)).toBe(0)
  expect(tabStep("ArrowLeft", 0, 3)).toBe(2)
  expect(tabStep("Home", 2, 3)).toBe(0)
  expect(tabStep("End", 0, 3)).toBe(2)
  expect(tabStep("Enter", 0, 2)).toBeNull()
  expect(tabStep("ArrowDown", 0, 2)).toBeNull()
  expect(tabStep("ArrowRight", 0, 0)).toBeNull()
})

import { expect, test } from "bun:test"
import { GROUP_COLORS } from "./core"
import { contrast, inkOn, inks, mix, parseTheme, resolveTheme, themeColors } from "./theme"

test("a stored choice wins; with no choice it follows the system", () => {
  expect(parseTheme(null)).toBe("system")
  expect(parseTheme("qualquer")).toBe("system")
  expect(resolveTheme(parseTheme("dark"), false)).toBe("dark")
  expect(resolveTheme(parseTheme("light"), true)).toBe("light")
  expect(resolveTheme("system", true)).toBe("dark")
  expect(resolveTheme("system", false)).toBe("light")
})

test("tint and glow blend the color with the theme base", () => {
  expect(mix("#1971c2", "#ffffff", 0.15)).toBe("#ddeaf6")
  expect(mix("#4dabf7", "#000000", 0.26)).toBe("#142c40")
  expect(mix("#123456", "#ffffff", 1)).toBe("#123456")
})

test("project colors have comfortable contrast on each theme's background", () => {
  for (const color of inks.light.palette) expect(contrast(color, "#faf9f6")).toBeGreaterThan(3)
  for (const color of inks.dark.palette) expect(contrast(color, "#000000")).toBeGreaterThan(6)
})

test("text on a solid color picks black or white by the highest contrast", () => {
  for (const color of [...inks.light.palette, ...inks.dark.palette, inks.light.outside, inks.dark.outside, inks.light.root, inks.dark.root]) {
    expect(contrast(color, inkOn(color))).toBeGreaterThan(4.5)
  }
  expect(inkOn("#2b2b2b")).toBe("#ffffff")
  expect(inkOn("#ededeb")).toBe("#000000")
})

test("lines outside a project stay visible on the background", () => {
  expect(contrast(inks.dark.outsideLine, "#000000")).toBeGreaterThan(3)
})

test("each project palette name has one tone per theme, readable, distinct from the others and far from the state colors", () => {
  const states = { light: ["#2f9e44", "#f08c00", "#e03131", "#c2410c"], dark: ["#51cf66", "#ffa94d", "#ff6b6b", "#ff922b"] }
  const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
  const apart = (a: string, b: string) => Math.hypot(...rgb(a).map((value, index) => value - rgb(b)[index]))
  for (const theme of ["light", "dark"] as const) {
    const tones = GROUP_COLORS.map((name) => inks[theme].groups[name])
    expect(new Set(tones).size).toBe(GROUP_COLORS.length)
    for (const tone of tones) {
      expect(contrast(tone, theme === "light" ? "#faf9f6" : "#000000")).toBeGreaterThan(theme === "light" ? 3.5 : 6)
      expect(contrast(tone, inkOn(tone))).toBeGreaterThan(4.5)
      for (const state of states[theme]) expect(apart(tone, state)).toBeGreaterThan(40)
    }
  }
})

test("the browser bar color is the map background of each theme", async () => {
  const page = await Bun.file(new URL("../index.html", import.meta.url)).text()
  const light = /:root \{[^}]*--bg: (#[0-9a-f]+)/.exec(page)?.[1]
  const dark = /:root\[data-theme="dark"\] \{[^}]*--bg: (#[0-9a-f]+)/.exec(page)?.[1]
  const expand = (hex: string | undefined) => (hex && hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex)
  expect(themeColors.light).toBe(expand(light)!)
  expect(themeColors.dark).toBe(expand(dark)!)
  expect(page).toContain(`content="${themeColors.light}"`)
  expect(page).toContain(`"dark"?"${themeColors.dark}":"${themeColors.light}"`)
})

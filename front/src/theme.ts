import type { GroupColor } from "./core"

export type ThemeChoice = "system" | "light" | "dark"
export type Theme = "light" | "dark"

export const themeKey = "mv-tema"

export const parseTheme = (raw: string | null): ThemeChoice => (raw === "light" || raw === "dark" ? raw : "system")

export const themeColors: Record<Theme, string> = { light: "#faf9f6", dark: "#000000" }

export const resolveTheme = (choice: ThemeChoice, systemDark: boolean): Theme => (choice === "system" ? (systemDark ? "dark" : "light") : choice)

export type Ink = { palette: string[]; groups: Record<GroupColor, string>; outside: string; outsideLine: string; root: string; base: string; tint: number; glint: number }

export const inks: Record<Theme, Ink> = {
  light: {
    palette: ["#1971c2", "#7048e8", "#ae3ec9", "#0c8599", "#495b8c", "#c0268e"],
    groups: { red: "#b02a55", orange: "#9c6233", yellow: "#8f7d00", green: "#0c7f6a", teal: "#0889b0", blue: "#2563d0", purple: "#6e4ad8", pink: "#b5339e" },
    outside: "#8f8c84", outsideLine: "#b3b0a8", root: "#2b2b2b", base: "#ffffff", tint: 0.15, glint: 0.4 },
  dark: {
    palette: ["#4dabf7", "#9775fa", "#da77f2", "#3bc9db", "#91a7ff", "#f783ac"],
    groups: { red: "#f2589c", orange: "#d4936a", yellow: "#f2e27a", green: "#8fc4a0", teal: "#3fc8d8", blue: "#5f9ef7", purple: "#a987fb", pink: "#f09ad8" },
    outside: "#8f8d87", outsideLine: "#66635d", root: "#ededeb", base: "#000000", tint: 0.26, glint: 0.5 },
}

export const mix = (hex: string, base: string, keep: number): string => {
  const channel = (at: number) =>
    Math.round(parseInt(base.slice(at, at + 2), 16) + (parseInt(hex.slice(at, at + 2), 16) - parseInt(base.slice(at, at + 2), 16)) * keep)
      .toString(16)
      .padStart(2, "0")
  return `#${channel(1)}${channel(3)}${channel(5)}`
}

const luminance = (hex: string): number => {
  const linear = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
}

export const contrast = (a: string, b: string): number => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

export const inkOn = (hex: string): string => (contrast(hex, "#000000") >= contrast(hex, "#ffffff") ? "#000000" : "#ffffff")

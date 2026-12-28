import type { AgentState } from "./core"
import type { Tally } from "./filters"
import { t } from "./i18n"

export type Mood = AgentState | "tired" | "delegating"

export const tiredAt = 0.8

export const moodOf = (agent: { state: AgentState; contextUsed: number }, helpers = 0): Mood =>
  agent.state === "idle" && helpers > 0 ? "delegating" : (agent.state === "working" || agent.state === "idle") && agent.contextUsed >= tiredAt ? "tired" : agent.state

export const helpersOf = (alerts: Record<string, Tally>, id: string): number => alerts[id]?.working ?? 0

export const helpersText = (count: number): string => count === 1 ? t("robot.helpersOne", { n: count }) : t("robot.helpersMany", { n: count })

export const waitingText = (count: number): string => count === 1 ? t("robot.needsOne", { n: count }) : t("robot.needsMany", { n: count })

export const stateText = (state: AgentState, helpers: number, labels: Record<AgentState, string>, waiting = 0): string => {
  const base = state === "idle" && helpers > 0 ? `${labels.idle} · ${helpersText(helpers)}` : labels[state]
  return waiting > 0 ? `${base} · ${waitingText(waiting)}` : base
}

const filled = new Set<Mood>(["waiting_user", "failed", "done"])

const eyes: Record<Mood, string> = {
  idle: '<circle cx="5.6" cy="8.4" r="1.1"/><circle cx="10.4" cy="8.4" r="1.1"/>',
  working: '<g class="r-eyes"><circle cx="5.6" cy="8.2" r="1.25"/><circle cx="10.4" cy="8.2" r="1.25"/></g>',
  waiting_user: '<circle cx="5.6" cy="7.9" r="1.55"/><circle cx="10.4" cy="7.9" r="1.55"/>',
  failed: '<path class="r-line" d="M4.5 7.1l2.2 2.2M6.7 7.1l-2.2 2.2M9.3 7.1l2.2 2.2M11.5 7.1l-2.2 2.2"/>',
  done: '<path class="r-line" d="M4.4 9l1.2-1.3 1.2 1.3M9.2 9l1.2-1.3 1.2 1.3"/>',
  tired: '<path d="M4.3 8.1h2.6a1.3 1.3 0 0 1-2.6 0zM9.1 8.1h2.6a1.3 1.3 0 0 1-2.6 0z"/><path class="r-line" d="M4.1 7.6h2.9M8.9 7.6h2.9"/>',
  delegating: '<circle cx="5.6" cy="8.2" r="1.1"/><circle cx="9.6" cy="8.2" r="1.1"/>',
}

const mouth: Record<Mood, string> = {
  idle: '<path class="r-line" d="M6.2 11.4h3.6"/>',
  working: '<path class="r-line" d="M6.2 11.1q1.8 1 3.6 0"/>',
  waiting_user: '<circle class="r-line" cx="8" cy="11.4" r=".9"/>',
  failed: '<path class="r-line" d="M5.8 11.8q1.1-1 2.2 0t2.2 0"/>',
  done: '<path class="r-line" d="M5.8 10.8q2.2 1.8 4.4 0"/>',
  tired: '<path class="r-line" d="M6.2 11.6q.9-.6 1.8 0t1.8 0"/>',
  delegating: '<path class="r-line" d="M5.2 11.1q1.4.9 2.8 0"/>',
}

const badge = (count: number): string => {
  const label = count > 9 ? "9+" : count > 0 ? String(count) : ""
  return [
    '<g class="r-team">',
    '<circle class="r-badge" cx="13" cy="12.8" r="4.4"/>',
    label ? `<text class="r-count${label.length > 1 ? " r-wide" : ""}" x="13" y="15.05" text-anchor="middle">${label}</text>` : "",
    "</g>",
  ].join("")
}

export const robotSvg = (mood: Mood, helpers = 0): string => {
  const solid = filled.has(mood)
  return [
    `<svg class="robot r-${mood}${solid ? " r-solid" : ""}" viewBox="0 0 16 16" aria-hidden="true">`,
    mood === "tired"
      ? '<path class="r-antenna" d="M8 3.7q0-1.5-1.6-2"/><circle class="r-bulb" cx="5.9" cy="1.7" r="1.1"/>'
      : '<path class="r-antenna" d="M8 1.9v1.8"/><circle class="r-bulb" cx="8" cy="1.6" r="1.1"/>',
    `<rect class="r-head" x="2.2" y="3.8" width="11.6" height="10.4" rx="3"/>`,
    `<g class="r-face">${eyes[mood]}${mouth[mood]}</g>`,
    mood === "tired" ? '<path class="r-drop" d="M14.3 2.4q1.6 2 0 3.3q-1.6-1.3 0-3.3z"/>' : "",
    mood === "delegating" ? badge(helpers) : "",
    "</svg>",
  ].join("")
}

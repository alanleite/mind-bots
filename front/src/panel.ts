export type Camera = { x: number; y: number }
export type Area = { w: number; h: number }
export type Box = { x: number; y: number; w: number; h: number }

export const narrowScreen = 720
export const minPanel = 400
export const minMap = 320
export const panelStep = 32
export const panelKey = "mv-panel-width"
export const glideMs = 550

export const keyboardInset = (layoutHeight: number, visibleHeight: number, visibleTop: number): number => Math.max(0, Math.round(layoutHeight - visibleHeight - visibleTop))

export const fullPanel = (screen: number): boolean => screen <= narrowScreen

export const clampPanel = (width: number, screen: number): number =>
  fullPanel(screen) ? screen : Math.round(Math.max(Math.min(screen - minMap, Math.max(minPanel, width)), Math.min(minPanel, screen / 2)))

export const preferredPanel = (raw: string | null): number | null => {
  const value = raw === null || raw.trim() === "" ? NaN : Number(raw)
  return Number.isFinite(value) && value > 0 ? value : null
}

export const shownPanel = (preferred: number | null, screen: number): number => clampPanel(preferred ?? screen / 2, screen)

export const storedPanel = (raw: string | null, screen: number): number => shownPanel(preferredPanel(raw), screen)

export const centeredOn = (box: Box, zoom: number, area: Area): Camera => ({
  x: Math.round(area.w / 2 - (box.x + box.w / 2) * zoom),
  y: Math.round(area.h / 2 - (box.y + box.h / 2) * zoom),
})

export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

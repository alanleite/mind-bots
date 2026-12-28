export type WheelSample = {
  t: number
  mode: number
  dx: number
  dy: number
  legacy: number
  ctrl: boolean
  meta: boolean
  shift: boolean
}

export type WheelKind = "pinch" | "zoom" | "pan"

export type WheelMemory = { kind: "zoom" | "pan"; last: number } | null

export const wheelGap = 250

const lineQuantum = 4.000244140625

const onQuantum = (value: number): boolean => {
  const steps = Math.abs(value) / lineQuantum
  return !Number.isInteger(value) && steps >= 1 && Math.abs(steps - Math.round(steps)) < 1e-6
}

export const looksLikeNotch = (sample: WheelSample): boolean => {
  if (sample.mode !== 0) return sample.dy !== 0
  if (sample.dx !== 0 || sample.dy === 0) return false
  if (Math.abs(sample.dy) >= 50) return true
  if (onQuantum(sample.dy)) return true
  return sample.legacy !== 0 && sample.legacy % 120 === 0 && sample.legacy !== -3 * sample.dy
}

export const wheelKind = (sample: WheelSample, memory: WheelMemory): { kind: WheelKind; memory: WheelMemory } => {
  if (sample.ctrl || sample.meta) return { kind: "pinch", memory: null }
  if (sample.shift) return { kind: "pan", memory: null }
  const fresh = !memory || sample.t - memory.last > wheelGap
  const before = fresh ? (looksLikeNotch(sample) ? "zoom" : "pan") : memory.kind
  const kind = before === "zoom" && sample.dx !== 0 && sample.mode === 0 ? "pan" : before
  return { kind, memory: { kind, last: sample.t } }
}

export const notches = (sample: WheelSample): number => {
  const size = sample.mode === 1 ? 3 : sample.mode === 2 ? 1 : onQuantum(sample.dy) ? lineQuantum : 100
  return Math.min(2, Math.abs(sample.dy) / size)
}

export const notchFactor = (sample: WheelSample): number => Math.pow(1.2, -Math.sign(sample.dy) * notches(sample))

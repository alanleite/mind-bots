export const tickIntervalMs = 1000

export const startClock = (
  tick: () => Promise<void>,
  every: (run: () => void, ms: number) => () => void = (run, ms) => {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
): (() => void) => {
  let running = false
  const run = () => {
    if (running) return
    running = true
    void tick()
      .catch((error) => console.error(`schedule: ${String(error)}`))
      .finally(() => (running = false))
  }
  run()
  return every(run, tickIntervalMs)
}

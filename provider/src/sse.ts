export const parseSse = (buffer: string): { events: unknown[]; rest: string } => {
  const blocks = buffer.split("\n\n")
  const rest = blocks.pop() ?? ""
  const events = blocks.flatMap((block) =>
    block
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6))),
  )
  return { events, rest }
}

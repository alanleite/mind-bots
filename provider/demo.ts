import { defaultRequest, makeProvider, runUntilIdle } from "./src/run"

const [kind = "", ...rest] = process.argv.slice(2)
const begin = Date.now()

await runUntilIdle(makeProvider(kind), rest.join(" ") || defaultRequest(kind), (event) =>
  console.log(`${String(Date.now() - begin).padStart(6)}ms ${JSON.stringify(event)}`),
)

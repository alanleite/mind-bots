import { mkdirSync } from "node:fs"
import { join } from "node:path"

const root = import.meta.dir
const out = join(root, "dist")
const target = process.argv[2] ?? "bun-darwin-arm64"

mkdirSync(out, { recursive: true })
const front = await Bun.build({ entrypoints: [join(root, "../front/src/main.ts")], target: "browser", minify: true })
if (!front.success) {
  console.error(front.logs)
  process.exit(1)
}
const script = await front.outputs[0]!.text()
const indexHtml = await Bun.file(join(root, "../front/index.html")).text()
await Bun.write(join(out, "assets.ts"), `export const indexHtml = ${JSON.stringify(indexHtml)}\nexport const script = ${JSON.stringify(script)}\n`)

const compiled = await Bun.build({
  entrypoints: [join(root, "main.ts")],
  compile: { target: target as "bun-darwin-arm64", outfile: join(out, "mind-bots") },
})
if (!compiled.success) {
  console.error(compiled.logs)
  process.exit(1)
}
console.log(`binary at ${join(out, "mind-bots")}`)

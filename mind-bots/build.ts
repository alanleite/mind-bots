import { copyFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const root = import.meta.dir
const out = join(root, "dist")

mkdirSync(out, { recursive: true })
const front = await Bun.build({ entrypoints: [join(root, "../front/src/main.ts")], target: "browser", minify: true })
if (!front.success) {
  console.error(front.logs)
  process.exit(1)
}
const script = await front.outputs[0]!.text()
const indexHtml = await Bun.file(join(root, "../front/index.html")).text()
await Bun.write(join(out, "assets.ts"), `export const indexHtml = ${JSON.stringify(indexHtml)}\nexport const script = ${JSON.stringify(script)}\n`)

const beside: Bun.BunPlugin = {
  name: "wasm-beside-the-bundle",
  setup: (build) => {
    build.onLoad({ filter: /node-sqlite3-wasm\.js$/ }, async (args) => ({ contents: (await Bun.file(args.path).text()).replaceAll("__dirname", "__bundleDir").replaceAll("__filename", "__bundleFile"), loader: "js" }))
  },
}
const banner = `#!/usr/bin/env node\nimport { dirname as __dirnameOf } from "node:path"\nimport { fileURLToPath as __pathOf } from "node:url"\nconst __bundleFile = __pathOf(import.meta.url)\nconst __bundleDir = __dirnameOf(__bundleFile)`
const bundled = await Bun.build({ entrypoints: [join(root, "main.ts")], target: "node", format: "esm", minify: { whitespace: true, syntax: true }, outdir: join(out, "node"), naming: "mind-bots.js", banner, plugins: [beside] })
if (!bundled.success) {
  console.error(bundled.logs)
  process.exit(1)
}
copyFileSync(join(root, "../node_modules/node-sqlite3-wasm/dist/node-sqlite3-wasm.wasm"), join(out, "node", "node-sqlite3-wasm.wasm"))
console.log(`bundle at ${join(out, "node", "mind-bots.js")}`)

import { build } from 'esbuild'
import { rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = resolve(here, '..', 'src')
const entry = resolve(here, 'font-readiness.test.ts')
const outfile = resolve(here, '.build', 'font-readiness.test.mjs')

await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'warning',
  alias: { '@': srcDir },
})

try {
  await import(pathToFileURL(outfile).href)
} finally {
  rmSync(resolve(here, '.build'), { recursive: true, force: true })
}

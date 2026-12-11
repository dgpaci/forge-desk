// Builds the desktop app artifact: bundles main.ts with the mod's own modules and inlines the
// bundle into template.html, giving dist/index.html, the one file the artifact publishes.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ESBUILD = 'esbuild@0.23.1'
const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, 'dist')
mkdirSync(dist, { recursive: true })

execFileSync('npx', ['--yes', ESBUILD, join(here, 'main.ts'), '--bundle', '--format=iife', '--target=es2022',
  '--platform=browser', `--outfile=${join(dist, 'app.js')}`, '--log-level=warning'], { stdio: 'inherit' })

// Nothing in the script may close the <script> element it is inlined in.
const script = readFileSync(join(dist, 'app.js'), 'utf8').replace(/<\/script/gi, '<\\/script')
const page = readFileSync(join(here, 'template.html'), 'utf8').replace('/*APP*/', () => script)
writeFileSync(join(dist, 'index.html'), page)
console.log(`artifact/dist/index.html: ${page.length} bytes`)

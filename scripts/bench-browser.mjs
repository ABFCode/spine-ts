// Browser/worker benchmark: the README's perf numbers should hold in the
// primary deployment environment (a Web Worker in a real browser), not just
// Node. Runs the same measurement protocol in both and prints them side by
// side. Usage: pnpm build && pnpm bench:browser
//
// The browser side runs in a module Worker inside headless Chromium (via
// playwright-core, a devDependency — the runtime stays zero-extra-deps).
// dist/index.js imports bare 'fflate', which browsers can't resolve, so a
// bench-only self-contained bundle is built with esbuild first.
//
// Validity caveat, stated honestly: Node measures dist/index.js (tsup) with
// fflate's node export; the browser measures an esbuild bundle of src with
// fflate's browser export — each side runs what its consumers actually run.
// Neither is minified, and the hot path (inflateSync/strFromU8) is identical
// across fflate builds, so the residual skew is small but nonzero.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { existsSync, readFileSync, readdirSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const benchDir = join(root, '.bench-browser')
mkdirSync(benchDir, { recursive: true })

// ── executable resolution: env override > playwright cache > system chrome ──
function findChromium() {
  if (process.env.SPINE_CHROME && existsSync(process.env.SPINE_CHROME)) return process.env.SPINE_CHROME
  const cache = join(homedir(), '.cache', 'ms-playwright')
  if (existsSync(cache)) {
    // numeric-aware sort: 'chromium-1228' must beat 'chromium-999'
    const entries = readdirSync(cache).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const entry of entries) {
      for (const candidate of [
        join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        join(cache, entry, 'chrome-linux64', 'chrome'),
        join(cache, entry, 'chrome-linux', 'headless_shell'),
        join(cache, entry, 'chrome-linux', 'chrome'),
        join(cache, entry, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        join(cache, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        join(cache, entry, 'chrome-win', 'chrome.exe'),
      ]) {
        if (existsSync(candidate)) return candidate
      }
    }
  }
  const system = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ]
  for (const sys of system) {
    if (existsSync(sys)) return sys
  }
  return null
}

const executablePath = findChromium()
if (!executablePath) {
  console.error(
    'bench-browser: no Chromium found. Set SPINE_CHROME=/path/to/chrome or run: npx playwright-core install chromium',
  )
  process.exit(1)
}

// ── bench-only self-contained ESM bundle (fflate inlined) ────────────────────
// esbuild isn't hoisted under pnpm; resolve it through tsup (a direct devDep).
const esbuild = createRequire(realpathSync(join(root, 'node_modules', 'tsup', 'package.json')))('esbuild')
esbuild.buildSync({
  entryPoints: [join(root, 'src', 'index.ts')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outfile: join(benchDir, 'spine.browser.js'),
})

// ── fixtures: the shipped corpus, plus the 3k-chapter scale book if generated ─
const fixtures = readdirSync(join(root, 'test/fixtures'))
  .filter((f) => f.endsWith('.epub'))
  .map((f) => ({ name: f, path: join(root, 'test/fixtures', f) }))
const scale = join(root, '.conformance', 'webnovel-3000.epub')
if (existsSync(scale)) fixtures.push({ name: 'webnovel-3000.epub', path: scale })
else console.log('note: .conformance/webnovel-3000.epub missing — run `pnpm conformance` once to include the scale row\n')

// ── the measurement protocol — identical string runs in worker and Node ─────
// median of ITERS timed runs per task, after one warmup.
const PROTOCOL = `
export async function measure(parse, bytes) {
  const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  const time = (fn, iters) => {
    fn()
    const samples = []
    for (let i = 0; i < iters; i++) {
      const t0 = performance.now()
      fn()
      samples.push(performance.now() - t0)
    }
    return median(samples)
  }
  const iters = bytes.byteLength > 4_000_000 ? 5 : 15
  return {
    metadata: time(() => parse(bytes), Math.max(iters, 25)),
    fullExtract: time(() => parse(bytes).chunks({ mode: 'size', maxChars: 2000 }), iters),
    chapters: time(() => parse(bytes).chapters(), iters),
  }
}
`

const WORKER_JS = `
import { parse } from '/spine.browser.js'
import { measure } from '/protocol.js'
self.onmessage = async (e) => {
  // async rejections don't reach worker.onerror — report explicitly so the
  // page fails fast instead of hanging to the playwright timeout
  try {
    const res = await fetch('/fixture/' + e.data)
    const bytes = new Uint8Array(await res.arrayBuffer())
    self.postMessage(await measure(parse, bytes))
  } catch (err) {
    self.postMessage({ error: String(err && err.stack ? err.stack : err) })
  }
}
`

const PAGE_HTML = `<!doctype html><script type="module">
const worker = new Worker('/worker.js', { type: 'module' })
window.bench = (name) => new Promise((resolveP, rejectP) => {
  worker.onmessage = (e) => (e.data && e.data.error ? rejectP(new Error(e.data.error)) : resolveP(e.data))
  worker.onerror = (e) => rejectP(new Error(e.message))
  worker.postMessage(name)
})
window.ready = true
</script>`

// ── static server ────────────────────────────────────────────────────────────
const server = createServer((req, res) => {
  const url = req.url ?? '/'
  const send = (body, type) => {
    res.writeHead(200, { 'content-type': type })
    res.end(body)
  }
  if (url === '/') return send(PAGE_HTML, 'text/html')
  if (url === '/worker.js') return send(WORKER_JS, 'text/javascript')
  if (url === '/protocol.js') return send(PROTOCOL, 'text/javascript')
  if (url === '/spine.browser.js') return send(readFileSync(join(benchDir, 'spine.browser.js')), 'text/javascript')
  if (url.startsWith('/fixture/')) {
    const fixture = fixtures.find((f) => f.name === decodeURIComponent(url.slice('/fixture/'.length)))
    if (fixture) return send(readFileSync(fixture.path), 'application/epub+zip')
  }
  res.writeHead(404).end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

// ── run both sides ───────────────────────────────────────────────────────────
const { parse } = await import(join(root, 'dist', 'index.js'))
const { measure } = await import(
  'data:text/javascript,' + encodeURIComponent(PROTOCOL)
)

const browser = await chromium.launch({ executablePath, headless: true })
try {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.waitForFunction('window.ready === true')
  const chromeVersion = await page.evaluate('navigator.userAgent.match(/(?:HeadlessChrome|Chrome)\\/[\\d.]+/)?.[0]')

  const fmt = (ms) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2))
  const rows = []
  for (const fixture of fixtures) {
    const bytes = new Uint8Array(readFileSync(fixture.path))
    const node = await measure(parse, bytes)
    const worker = await page.evaluate((name) => window.bench(name), fixture.name)
    rows.push({
      fixture: `${fixture.name} (${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB)`,
      'metadata node': fmt(node.metadata),
      'metadata worker': fmt(worker.metadata),
      'extract node': fmt(node.fullExtract),
      'extract worker': fmt(worker.fullExtract),
      'chapters node': fmt(node.chapters),
      'chapters worker': fmt(worker.chapters),
    })
  }
  console.log(`\nbrowser: ${chromeVersion} (module Worker) · node: ${process.version} · median ms\n`)
  console.table(rows)
} finally {
  await browser.close()
  server.close()
}

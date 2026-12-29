// Real-Chrome rendered fidelity check. Structural oracles cannot prove that a
// preserved stylesheet still affects the document, so this gate loads source
// and rewritten chapters through an HTTP origin and compares computed styles
// plus element pixels. A deliberately detached stylesheet is the negative
// control proving the check can turn red.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright-core'
import { findChromium } from './runtime-discovery.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const executablePath = findChromium()
if (!executablePath) throw new Error('fidelity-render: real Chrome/Chromium not found')

const { parse } = await import(join(root, '.inner', 'index.js'))
const { bookToSpec, writeEpub } = await import(join(root, '.inner', 'write.js'))

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid"><metadata><dc:identifier id="uid">render-fidelity</dc:identifier><dc:title>Render fidelity</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-07-16T00:00:00Z</meta></metadata><manifest><item id="chapter" href="text/chapter.xhtml" media-type="application/xhtml+xml"/><item id="css" href="styles/book.css" media-type="text/css"/></manifest><spine><itemref idref="chapter"/></spine></package>`
const XHTML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Render fidelity</title><meta name="viewport" content="width=device-width"/><link id="theme" rel="stylesheet" type="text/css" media="screen" title="Main" href="../styles/book.css"/></head><body class="reader"><p class="lead">Rendered stylesheet fidelity must survive normalization.</p></body></html>`
const CSS = `body.reader { background: rgb(247, 241, 223); color: rgb(12, 34, 56); direction: ltr; }
p.lead { font-family: Georgia, serif; font-size: 23px; font-weight: 700; line-height: 37px; margin-left: 19px; text-indent: 11px; }`

function syntheticEpub() {
  return zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(CONTAINER),
    'OEBPS/content.opf': strToU8(OPF),
    'OEBPS/text/chapter.xhtml': strToU8(XHTML),
    'OEBPS/styles/book.css': strToU8(CSS),
  })
}

function detachedStylesheet(epub, documentPath) {
  const files = unzipSync(epub)
  files[documentPath] = strToU8(
    strFromU8(files[documentPath]).replace(/<link\b[^>]*\brel=["'][^"']*stylesheet[^"']*["'][^>]*\/?\s*>/iu, ''),
  )
  return zipSync(files)
}

function archive(epub) {
  return new Map(Object.entries(unzipSync(epub)).map(([path, bytes]) => [path.replace(/^\.\//u, ''), bytes]))
}

const syntheticSource = syntheticEpub()
const syntheticOutput = writeEpub(bookToSpec(parse(syntheticSource)))
const syntheticMutant = detachedStylesheet(syntheticOutput, 'OEBPS/text/chapter.xhtml')

const aliceSource = new Uint8Array(readFileSync(join(root, 'test', 'fixtures', 'alice.epub')))
const aliceBook = parse(aliceSource)
const aliceOutput = writeEpub(bookToSpec(aliceBook))
const aliceDocument = aliceBook.spine.find((item) => {
  const document = aliceBook.openTextResource(item.href) ?? ''
  return document.includes('<p') && document.length > 2_000
})?.href
if (!aliceDocument) throw new Error('fidelity-render: no styled Alice chapter found')

const archives = new Map([
  ['synthetic/source', archive(syntheticSource)],
  ['synthetic/output', archive(syntheticOutput)],
  ['synthetic/mutant', archive(syntheticMutant)],
  ['alice/source', archive(aliceSource)],
  ['alice/output', archive(aliceOutput)],
])

function contentType(path) {
  if (/\.x?html?$/iu.test(path)) return 'application/xhtml+xml; charset=utf-8'
  if (/\.css$/iu.test(path)) return 'text/css; charset=utf-8'
  if (/\.svg$/iu.test(path)) return 'image/svg+xml'
  if (/\.png$/iu.test(path)) return 'image/png'
  if (/\.jpe?g$/iu.test(path)) return 'image/jpeg'
  return 'application/octet-stream'
}

const server = createServer((request, response) => {
  const parts = decodeURIComponent((request.url ?? '/').slice(1)).split('/')
  const key = `${parts.shift()}/${parts.shift()}`
  const path = parts.join('/')
  const bytes = archives.get(key)?.get(path)
  if (!bytes) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'content-type': contentType(path), 'cache-control': 'no-store' })
  response.end(bytes)
})
await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
const port = server.address().port

const styleProperties = [
  'backgroundColor',
  'color',
  'direction',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'marginLeft',
  'textAlign',
  'textIndent',
]

async function rendered(page, key, path, selector) {
  await page.goto(`http://127.0.0.1:${port}/${key}/${path}`, { waitUntil: 'networkidle' })
  const element = page.locator(selector).first()
  await element.waitFor()
  const detail = await element.evaluate((node, properties) => {
    const style = getComputedStyle(node)
    return {
      text: node.textContent?.replace(/\s+/gu, ' ').trim() ?? '',
      style: Object.fromEntries(properties.map((property) => [property, style[property]])),
      stylesheetCount: document.styleSheets.length,
      bodyClass: document.body?.getAttribute('class') ?? '',
    }
  }, styleProperties)
  const screenshot = await element.screenshot()
  return { ...detail, pixels: createHash('sha256').update(screenshot).digest('hex') }
}

async function paragraphStyles(page, key, path) {
  await page.goto(`http://127.0.0.1:${port}/${key}/${path}`, { waitUntil: 'networkidle' })
  return page.locator('p').evaluateAll((nodes, properties) => nodes.map((node) => {
    const style = getComputedStyle(node)
    return {
      text: node.textContent?.replace(/\s+/gu, ' ').trim() ?? '',
      style: Object.fromEntries(properties.map((property) => [property, style[property]])),
      stylesheetCount: document.styleSheets.length,
      bodyClass: document.body?.getAttribute('class') ?? '',
    }
  }), styleProperties)
}

const browser = await chromium.launch({ executablePath, headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1 })
  const userAgent = await page.evaluate(() => navigator.userAgent)

  const source = await rendered(page, 'synthetic/source', 'OEBPS/text/chapter.xhtml', 'p.lead')
  const output = await rendered(page, 'synthetic/output', 'OEBPS/text/chapter.xhtml', 'p.lead')
  const mutant = await rendered(page, 'synthetic/mutant', 'OEBPS/text/chapter.xhtml', 'p.lead')
  if (JSON.stringify(source) !== JSON.stringify(output)) {
    throw new Error(`synthetic rendered fidelity changed\nsource=${JSON.stringify(source)}\noutput=${JSON.stringify(output)}`)
  }
  if (JSON.stringify(output.style) === JSON.stringify(mutant.style) || output.pixels === mutant.pixels) {
    throw new Error('rendered negative control did not detect the detached stylesheet')
  }

  const aliceSourceParagraphs = await paragraphStyles(page, 'alice/source', aliceDocument)
  const aliceOutputParagraphs = await paragraphStyles(page, 'alice/output', aliceDocument)
  const outputByText = new Map(aliceOutputParagraphs.map((paragraph) => [paragraph.text, paragraph]))
  const aliceBefore = aliceSourceParagraphs.find(
    (paragraph) => paragraph.text.length >= 40 && outputByText.has(paragraph.text),
  )
  const aliceAfter = aliceBefore ? outputByText.get(aliceBefore.text) : undefined
  if (!aliceBefore || !aliceAfter) {
    throw new Error(`Alice rendered fidelity found no identical paragraph in ${aliceDocument}`)
  }
  if (
    JSON.stringify(aliceBefore.style) !== JSON.stringify(aliceAfter.style) ||
    aliceBefore.stylesheetCount !== aliceAfter.stylesheetCount ||
    aliceBefore.bodyClass !== aliceAfter.bodyClass
  ) {
    throw new Error(
      `Alice rendered style changed in ${aliceDocument}\n` +
      `source=${JSON.stringify(aliceBefore)}\noutput=${JSON.stringify(aliceAfter)}`,
    )
  }

  console.log(`fidelity-render OK: ${userAgent.match(/(?:HeadlessChrome|Chrome)\/[\d.]+/)?.[0]}`)
  console.log('  synthetic computed styles + pixels preserved; detached-link negative control detected')
  console.log(`  Alice real-book computed style preserved: ${aliceDocument}`)
} finally {
  await browser.close()
  server.close()
}

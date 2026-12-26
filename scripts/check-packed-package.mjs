// Exercise the package consumers actually install, rather than resolving
// against this checkout. The clean temp app verifies all three export paths
// at runtime and asks the project's TypeScript version to resolve their types.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(resolve(tmpdir(), 'spine-packed-consumer-'))
let tarball

const run = (command, args, cwd = root) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

try {
  const pack = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts']))
  if (pack.length !== 1 || !pack[0]?.filename) throw new Error('npm pack did not report exactly one tarball')
  tarball = resolve(root, pack[0].filename)

  writeFileSync(resolve(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], temp)

  writeFileSync(
    resolve(temp, 'consumer.ts'),
    `import { indexAt, parse, type Book, type Chunk, type ParseOptions } from '@abfcode/spine'
import { writeEpub, type EpubSpec, type WriteOptions } from '@abfcode/spine/write'
import { textToBook, type TextIngestOptions, type WarningCode } from '@abfcode/spine/text'
import { kindleToSpec, type KindleOptions } from '@abfcode/spine/kindle'

const config: ParseOptions = { maxInflatedBytes: 1024, fallbacks: { generateToc: false } }
const spec: EpubSpec = { metadata: { title: 'Packed types' }, chapters: [{ title: 'One', content: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Body' }] }] }] }
const options: WriteOptions = { compressionLevel: 9 }
const bytes: Uint8Array<ArrayBuffer> = writeEpub(spec, options)
const parsed: Book = parse(bytes, config)
const ingest: TextIngestOptions = { metadata: { title: 'Text types' } }
const fromText: Book = textToBook('Chapter 1\\n\\nBody', ingest)
const warning: WarningCode | undefined = fromText.warnings[0]?.code
const kindle: KindleOptions = { maxInflatedBytes: 1024 }
const read: (bytes: Uint8Array) => EpubSpec = (bytes) => kindleToSpec(bytes, kindle)
void [parsed, warning, read]
`,
  )
  writeFileSync(
    resolve(temp, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler' }, include: ['consumer.ts'] }),
  )
  run(resolve(root, 'node_modules/.bin/tsc'), ['--project', resolve(temp, 'tsconfig.json')], temp)

  writeFileSync(
    resolve(temp, 'runtime.mjs'),
    `import { parse } from '@abfcode/spine'
import { writeEpub } from '@abfcode/spine/write'
import { textToBook } from '@abfcode/spine/text'
import { kindleToBook } from '@abfcode/spine/kindle'
const bytes = writeEpub({ metadata: { title: 'Packed runtime' }, chapters: [{ title: 'One', content: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Body' }] }] }] })
if (parse(bytes).metadata.title !== 'Packed runtime') throw new Error('packed writer/parser round-trip failed')
if (textToBook('Chapter 1\\n\\nBody').chapters().length !== 1) throw new Error('packed text ingestion failed')
try { kindleToBook(bytes); throw new Error('packed kindle reader took an EPUB') } catch (e) { if (e.code !== 'unsupported_format') throw e }
`,
  )
  run(process.execPath, [resolve(temp, 'runtime.mjs')], temp)

  const installed = JSON.parse(readFileSync(resolve(temp, 'node_modules/@abfcode/spine/package.json'), 'utf8'))
  console.log(`packed package OK: @abfcode/spine ${installed.version}, runtime and TypeScript consumer`)
} finally {
  if (tarball) rmSync(tarball, { force: true })
  rmSync(temp, { recursive: true, force: true })
}

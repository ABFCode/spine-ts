// Exercise the package consumers actually install, rather than resolving
// against this checkout. The clean temp app verifies all export paths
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
    `import { isSpineError, openBook, type Book, type OpenOptions, type Span } from '@abfcode/spine'
import { editBook, writeEpub, type NewBook } from '@abfcode/spine/write'
import { bookFromText, findChapters, type TextChapter } from '@abfcode/spine/text'
import { openKindle } from '@abfcode/spine/kindle'
import { elementAt, spanOfRange } from '@abfcode/spine/dom'

const options: OpenOptions = { maxUnpackedFileBytes: 1024 }
const made: NewBook = { metadata: { title: 'Packed types' }, chapters: [{ title: 'One', content: { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Body' }] }] } }] }
const { bytes, problems } = writeEpub(made)
const book: Book = openBook(bytes, options)
const span: Span | undefined = book.chapters[0]?.own
const draft = editBook(book)
draft.metadata.title = 'Changed'
const chapters: readonly TextChapter[] = findChapters('Chapter 1\\n\\nBody')
const fromText: NewBook = bookFromText('Chapter 1\\n\\nBody', { chapters })
const read: (bytes: Uint8Array) => Book = (bytes) => openKindle(bytes)
const select = (range: Range, root: Element) => { const at = spanOfRange(range); return at && elementAt(root, at.start) }
void [span, problems, writeEpub(draft), fromText, read, select, isSpineError(undefined, 'protected')]
`,
  )
  writeFileSync(
    resolve(temp, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler' }, include: ['consumer.ts'] }),
  )
  run(resolve(root, 'node_modules/.bin/tsc'), ['--project', resolve(temp, 'tsconfig.json')], temp)

  writeFileSync(
    resolve(temp, 'runtime.mjs'),
    `import { isSpineError, openBook } from '@abfcode/spine'
import { writeEpub } from '@abfcode/spine/write'
import { bookFromText } from '@abfcode/spine/text'
import { openKindle } from '@abfcode/spine/kindle'
import '@abfcode/spine/dom'
const { bytes } = writeEpub(bookFromText('Chapter 1\\n\\nBody', { metadata: { title: 'Packed runtime' } }))
const book = openBook(bytes)
if (book.metadata.title !== 'Packed runtime' || book.chapters.length !== 1) throw new Error('packed writer and reader do not agree')
try { openKindle(bytes); throw new Error('packed kindle reader took an EPUB') } catch (e) { if (!isSpineError(e, 'wrong_format')) throw e }
`,
  )
  run(process.execPath, [resolve(temp, 'runtime.mjs')], temp)

  const installed = JSON.parse(readFileSync(resolve(temp, 'node_modules/@abfcode/spine/package.json'), 'utf8'))
  console.log(`packed package OK: @abfcode/spine ${installed.version}, runtime and TypeScript consumer`)
} finally {
  if (tarball) rmSync(tarball, { force: true })
  rmSync(temp, { recursive: true, force: true })
}

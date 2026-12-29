// The docs hold: each example stands in the guide as it is, each piece of code there and in the README fits the
// types, and the reference says what the types say.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { declarations, reference } from '../scripts/api-reference.mjs'

const read = (path: string) => readFileSync(path, 'utf8')
const guide = read('docs/GUIDE.md')

it.each(readdirSync('examples'))('the guide shows examples/%s as it is', (name) => expect(guide).toContain('```ts\n' + read(`examples/${name}`) + '```'))

describe('the code in the docs', () => {
  /** What a reader takes as given. */
  const GIVEN = `import * as spine from '@abfcode/spine'
import * as write from '@abfcode/spine/write'
import * as texts from '@abfcode/spine/text'
declare global {
  const { openBook, detectFormat, isSpineError, spanIn, offsetIn }: typeof spine
  const { writeEpub, editBook }: typeof write
  const { openKindle }: typeof import('@abfcode/spine/kindle')
  const { bookFromText, decodeText, findChapters }: typeof texts
  const bytes: Uint8Array<ArrayBuffer>, jpeg: Uint8Array, png: Uint8Array
  const old: { spineIndex: number; blockIndex: number }, books: spine.Book[]
  type Book = spine.Book
  type Block = spine.Block
  type Place = spine.Place
  const save: (what: unknown) => void
  const book: spine.Book, chapter: spine.Chapter, other: spine.Chapter, span: spine.Span, stored: spine.Bookmark
  const draft: write.Draft
  const text: string, chapters: texts.FoundChapter[]
  const article: HTMLElement
  const show: (...what: unknown[]) => void, warn: (text: string) => void, speak: (text: string) => Promise<void>
}
export {}
`
  it('fits the types', () => {
    const folder = '.doc-check'
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(folder)
    writeFileSync(`${folder}/given.ts`, GIVEN)
    let count = 0
    for (const path of ['docs/GUIDE.md', 'README.md']) {
      for (const [, code] of read(path).matchAll(/```[jt]s\n([\s\S]*?)```/g)) {
        if (existsSync('examples') && readdirSync('examples').some((name) => read(`examples/${name}`) === code)) continue
        const lines = code.split('\n')
        const isImport = (line: string) => /^import /.test(line)
        writeFileSync(`${folder}/${path.replace(/\W/g, '-')}-${count++}.ts`, `${lines.filter(isImport).join('\n')}\nexport async function run() {\n${lines.filter((line) => !isImport(line)).join('\n').replace(/^export /gm, '')}\n}\n`)
      }
    }
    expect(count).toBeGreaterThan(20)
    writeFileSync(`${folder}/tsconfig.json`, JSON.stringify({ extends: '../tsconfig.json', compilerOptions: { noEmit: true, noUnusedLocals: false }, include: ['*.ts'] }))
    let said = ''
    try {
      execFileSync('node_modules/.bin/tsc', ['-p', folder], { encoding: 'utf8' })
    } catch (error) {
      said = (error as { stdout: string }).stdout
    }
    expect(said).toBe('')
    rmSync(folder, { recursive: true, force: true })
  }, 60_000)
})

describe.skipIf(!existsSync('dist/index.d.ts'))('the reference', () => {
  it('says what the types say: `pnpm build && node scripts/api-reference.mjs`', () => {
    expect(read('docs/API.md').split('\n')).toEqual(reference(read('docs/API.template.md')).split('\n'))
  })

  it('has every name that can be imported', () => {
    const page = read('docs/API.md')
    const names = readdirSync('dist').filter((name) => name.endsWith('.d.ts')).flatMap((name) => [...read(`dist/${name}`).matchAll(/^export (?:declare )?(?:interface|type|class|function|const) (\w+)|^export (?:type )?\{([^}]+)\}/gm)].flatMap(([, one, more]) => one ?? more.split(',').map((part) => part.trim().replace(/^type /, ''))))
    expect(names.length).toBeGreaterThan(70)
    expect(names.filter((name) => !new RegExp(`^(?:interface|type|function|const) ${name}\\b`, 'm').test(page))).toEqual([])
  })

  it('knows every declaration', () => expect(declarations().get('Place')).toContain('A string to store'))
})

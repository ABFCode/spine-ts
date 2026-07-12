// API-surface snapshot (docs/PLAN-hardening-1.0.md §1): the public type
// contract of every entry point, golden-filed. Any export added, removed,
// or reshaped — including in the shared chunks where most public types
// live — shows up as a reviewable diff. Regenerate after an intentional
// change:
//
//   UPDATE_API=1 pnpm vitest --run test/api-surface.test.ts
//
// Normalization: chunk filenames lose their content hash (so unrelated
// chunk changes don't churn import lines), comments are stripped (the TYPE
// surface is the contract; prose belongs to docs/API.md), indentation and
// module-specifier quote style are canonicalized, and blank runs collapse.
// Declaration bundlers can reshuffle internal re-export aliases — those remain
// visible because the diff also proves how each public entry point is wired.
//
// Requires a build (CI builds before testing). Locally without dist/ the
// suite skips loudly rather than passing vacuously.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'

const DIST = resolve('dist')
const GOLDEN_DIR = resolve('test/api-surface')
const UPDATE = process.env.UPDATE_API === '1'
const hasDist = existsSync(join(DIST, 'index.d.ts'))

/** 'book-DteAE0Fg' → 'book' (hash suffix is content-derived churn). Only a
 *  hash-LIKE segment is stripped — it must carry a digit or mixed case — so
 *  a real hyphenated name ('epub-writer') can never lose its last word.
 *  (tsup hashes are mixed-charset base64-ish; all-lowercase ones are ~2%
 *  rare, and a miss there just means one reviewable rename diff.) */
const stripHash = (name: string) =>
  name.replace(/-([A-Za-z0-9_-]{6,12})(?=\.(d\.ts|js)$)/, (m, seg: string) =>
    /\d/.test(seg) || (/[A-Z]/.test(seg) && /[a-z]/.test(seg)) ? '' : m,
  )

function normalize(src: string): string {
  const cleaned = src
    // The VERSION literal type changes every release BY DESIGN — it is
    // release metadata, not API shape, so it must not churn the golden
    // (a version bump failed CI before this line existed).
    .replace(/declare const VERSION = ["'][^"']+["'];/, 'declare const VERSION = "<version>";')
    // hash-named chunk references in import/export specifiers
    .replace(/["']\.\/([A-Za-z0-9_-]+)\.js["']/g, (_, base) => `'./${stripHash(base + '.js').replace(/\.js$/, '')}.js'`)
    // block comments (JSDoc included), then line comments
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  // Infer the printer's indentation unit, then retain nesting with a stable
  // four-space unit. This works for both tsup's historical four spaces and
  // tsdown's two without coupling future goldens to either formatter.
  const widths = [...cleaned.matchAll(/^( +)\S/gm)].map((match) => match[1].length)
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const unit = widths.reduce(gcd, 0)
  const indented = unit > 1
    ? cleaned.replace(/^( +)(?=\S)/gm, (spaces) => ' '.repeat((spaces.length / unit) * 4))
    : cleaned

  return indented + '\n'
}

/** All d.ts files in dist, keyed by hash-stripped stable name. */
function generateSurface(): Map<string, string> {
  const out = new Map<string, string>()
  for (const file of readdirSync(DIST).filter((f) => f.endsWith('.d.ts')).sort()) {
    const stable = stripHash(file)
    if (out.has(stable)) throw new Error(`surface name collision after hash-strip: ${stable}`)
    out.set(stable, normalize(readFileSync(join(DIST, file), 'utf8')))
  }
  return out
}

describe.skipIf(!hasDist)('API surface', () => {
  const surface = hasDist ? generateSurface() : new Map<string, string>()

  it('matches the golden surface files', () => {
    if (UPDATE) {
      rmSync(GOLDEN_DIR, { recursive: true, force: true })
      mkdirSync(GOLDEN_DIR, { recursive: true })
      for (const [name, content] of surface) writeFileSync(join(GOLDEN_DIR, name + '.golden'), content)
      return
    }
    // A contract guard must not bootstrap itself: absent goldens fail (a
    // deleted/never-committed golden dir would otherwise pass green in CI
    // forever). First-time setup is explicit: UPDATE_API=1.
    expect(existsSync(GOLDEN_DIR), 'test/api-surface missing — run UPDATE_API=1 once and commit it').toBe(true)
    const goldenFiles = readdirSync(GOLDEN_DIR).filter((f) => f.endsWith('.golden')).sort()
    // file-set drift (a chunk appearing/disappearing) is itself a surface change
    expect([...surface.keys()].sort().map((n) => n + '.golden')).toEqual(goldenFiles)
    for (const [name, content] of surface) {
      // line arrays give usable diffs in CI logs; whole-string toBe truncates
      expect(content.split('\n'), `API surface drift in ${name} — review, then UPDATE_API=1 to accept`).toEqual(
        readFileSync(join(GOLDEN_DIR, name + '.golden'), 'utf8').split('\n'),
      )
    }
  })
})

describe.skipIf(hasDist)('API surface (no dist)', () => {
  it('skipped loudly: run pnpm build first', () => {
    console.warn('api-surface: dist/ missing — surface not checked this run')
    expect(hasDist).toBe(false)
  })
})

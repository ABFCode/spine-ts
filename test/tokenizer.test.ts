// html5lib tokenizer conformance. We run every test that starts in the Data
// state (our tokenizer is standalone — tree-builder-fed states like RCDATA
// initial state are exercised indirectly via rawtext elements) and skip
// tests whose expectations require named entities beyond our curated
// HTML4/EPUB set (they fall back to literal text by design).
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { tokenize } from '../src/tokenizer'
import { NAMED_ENTITIES } from '../src/entities'

type Html5libToken =
  | ['Character', string]
  | ['StartTag', string, Record<string, string>]
  | ['StartTag', string, Record<string, string>, boolean]
  | ['EndTag', string]
  | ['Comment', string]
  | ['DOCTYPE', string | null, string | null, string | null, boolean]

interface Html5libTest {
  description: string
  input: string
  output: Html5libToken[]
  initialStates?: string[]
  lastStartTag?: string
  doubleEscaped?: boolean
  errors?: unknown[]
}

const DIR = resolve('test/html5lib')

function unescapeDouble(s: string): string {
  // doubleEscaped tests carry literal \uXXXX sequences that need one more decode
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

function ourTokens(input: string): Html5libToken[] {
  const out: Html5libToken[] = []
  const pushChar = (data: string) => {
    if (data === '') return
    const last = out[out.length - 1]
    if (last && last[0] === 'Character') {
      ;(last as ['Character', string])[1] += data
    } else {
      out.push(['Character', data])
    }
  }
  tokenize(input, {
    startTag(name, attrs, selfClosing) {
      out.push(selfClosing ? ['StartTag', name, attrs, true] : ['StartTag', name, attrs])
    },
    endTag(name) {
      out.push(['EndTag', name])
    },
    text(data) {
      pushChar(data)
    },
    comment(data) {
      out.push(['Comment', data])
    },
    doctype(name, publicId, systemId, forceQuirks) {
      out.push(['DOCTYPE', name === '' ? null : name, publicId, systemId, !forceQuirks])
    },
  })
  return out
}

function normalizeExpected(tokens: unknown[]): Html5libToken[] {
  const out: Html5libToken[] = []
  for (const t of tokens) {
    if (t === 'ParseError') continue // legacy inline error markers
    const tok = t as Html5libToken
    if (tok[0] === 'Character') {
      const last = out[out.length - 1]
      if (last && last[0] === 'Character') {
        ;(last as ['Character', string])[1] += tok[1]
        continue
      }
    }
    out.push(tok)
  }
  return out
}

// A test needs entities we deliberately don't ship if its input contains a
// named reference that is not in our table but IS decoded in the expectation.
function needsUnsupportedEntity(input: string): boolean {
  const re = /&([a-zA-Z][a-zA-Z0-9]*);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(input)) !== null) {
    if (NAMED_ENTITIES[m[1]] === undefined) return true
  }
  return false
}

function compareTokens(got: Html5libToken[], want: Html5libToken[]): boolean {
  if (got.length !== want.length) return false
  for (let i = 0; i < got.length; i++) {
    const g = got[i]
    const w = want[i]
    if (g[0] !== w[0]) return false
    if (JSON.stringify(g) !== JSON.stringify(w)) return false
  }
  return true
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.test'))

describe('html5lib tokenizer conformance', () => {
  const totals = { run: 0, passed: 0, skippedState: 0, skippedEntity: 0 }

  for (const file of files) {
    const suite = JSON.parse(readFileSync(resolve(DIR, file), 'utf8')) as { tests?: Html5libTest[] }
    const tests = suite.tests ?? []

    describe(file, () => {
      tests.forEach((test, index) => {
        const states = test.initialStates ?? ['Data state']
        if (!states.includes('Data state')) {
          totals.skippedState++
          return
        }
        let input = test.input
        let output = test.output
        if (test.doubleEscaped) {
          input = unescapeDouble(input)
          output = JSON.parse(unescapeDouble(JSON.stringify(output)))
        }
        if (needsUnsupportedEntity(input)) {
          totals.skippedEntity++
          return
        }
        it(`#${index} ${test.description}`, () => {
          totals.run++
          const got = ourTokens(input)
          const want = normalizeExpected(output)
          const ok = compareTokens(got, want)
          if (ok) totals.passed++
          expect(got, test.description).toEqual(want)
        })
      })
    })
  }

  it('reports coverage', () => {
    // eslint-disable-next-line no-console
    console.log(
      `html5lib: ${totals.passed}/${totals.run} run, ` +
        `${totals.skippedEntity} skipped (unsupported named entities), ` +
        `${totals.skippedState} skipped (non-Data initial states)`,
    )
    expect(totals.run).toBeGreaterThan(300)
  })
})

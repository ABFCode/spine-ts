// Independent text oracle (see visible-text.ts): every line a DOM shows must
// come out of the block parser on its own line, in order, and nothing else.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as fc from 'fast-check'
import { unzipSync } from 'fflate'
import { decodeText } from '../src/container'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blockSegments, domSegments } from './visible-text'

const RUNS = Number(process.env.PBT_RUNS ?? 150)
const SEED = Number(process.env.PBT_SEED ?? 1729)
const FIXTURES = resolve('test/fixtures')

const page = (body: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`

function domText(source: string): string[] {
  const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml')
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0)
  return domSegments(doc.documentElement)
}

describe('visible text matches an independent DOM reading', () => {
  for (const file of readdirSync(FIXTURES).filter((f) => f.endsWith('.epub'))) {
    it(file, { timeout: 120000 }, () => {
      const entries = Object.entries(unzipSync(new Uint8Array(readFileSync(resolve(FIXTURES, file)))))
      const docs = entries.filter(([name]) => /\.x?html?$/i.test(name))
      expect(docs.length).toBeGreaterThan(0)
      for (const [name, bytes] of docs) {
        const source = decodeText(bytes)
        expect(blockSegments(parseXhtmlBlocks(source)), name).toEqual(domText(source))
      }
    })
  }

  it('holds for arbitrarily nested block and inline markup', async () => {
    const wrap = (tags: string[], inner: fc.Arbitrary<string>, min = 0) =>
      fc
        .tuple(fc.constantFrom(...tags), fc.array(inner, { minLength: min, maxLength: 4 }), fc.boolean())
        .map(([tag, children, spaced]) => `<${tag}>${children.join(spaced ? '\n ' : '')}</${tag}>`)
    const { node } = fc.letrec<{ node: string }>((tie) => ({
      node: fc.oneof(
        { maxDepth: 5, depthSize: 'large' },
        { weight: 4, arbitrary: fc.integer({ min: 0, max: 999 }).map((n) => `w${n}`) },
        { weight: 1, arbitrary: fc.constantFrom('<br/>', '<hr/>', '<img src="a" alt=""/>', '<a id="q"></a>', ' ') },
        { weight: 3, arbitrary: wrap(['div', 'p', 'section', 'aside', 'blockquote', 'pre', 'h2', 'dl', 'dt', 'dd'], tie('node')) },
        { weight: 2, arbitrary: wrap(['em', 'span', 'a', 'code', 'strong'], tie('node')) },
        { weight: 2, arbitrary: wrap(['ul', 'ol'], wrap(['li'], tie('node')), 1) },
        {
          weight: 1,
          arbitrary: fc
            .tuple(tie('node'), tie('node'), tie('node'))
            .map(([a, b, c]) => `<table><caption>${a}</caption><tr><td>${b}</td><td>${c}</td></tr></table>`),
        },
        {
          weight: 1,
          arbitrary: fc
            .tuple(tie('node'), tie('node'))
            .map(([a, b]) => `<figure>${a}<figcaption>${b}</figcaption></figure>`),
        },
      ),
    }))
    await fc.assert(
      fc.property(fc.array(node, { maxLength: 5 }), (nodes) => {
        const source = page(nodes.join(''))
        const got = blockSegments(parseXhtmlBlocks(source))
        const want = domText(source)
        // The model keeps a table apart from the text around it in a cell or
        // caption, so there only the lines are comparable, not their order.
        if (/<(?:td|caption|figcaption)>.*<table/s.test(source)) {
          expect(got.sort()).toEqual(want.sort())
        } else {
          expect(got).toEqual(want)
        }
      }),
      { numRuns: RUNS * 4, seed: SEED },
    )
  })
})

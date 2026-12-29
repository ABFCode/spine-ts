// Deterministic fuzz: the reliability property a hand-rolled tokenizer must
// prove is that NO input — however mangled — hangs it or crashes it. Every
// entry point must terminate and either succeed or fail with an Error.
// Seeded PRNG keeps runs reproducible; failures print the seed to replay.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { tokenize } from '../src/tokenizer'
import { openBook } from '../src/api/openBook'
import { exerciseBook } from './exercise'
import { parseXhtmlBlocks } from '../src/xhtml'
import { parseXmlLenient } from '../src/minidom'
import { parse, isSpineError } from './engine'

// mulberry32 — tiny deterministic PRNG
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NASTY = ['<', '>', '&', '"', "'", '</', '<!', '<!--', '-->', '<![CDATA[', ']]>', '&#', '&#x', '=',
  '/', '<a', '<script>', '</script', String.fromCharCode(0), String.fromCharCode(0xfffd), 'é', '😀']

function mutate(source: string, rand: () => number): string {
  const ops = 1 + Math.floor(rand() * 4)
  let s = source
  for (let i = 0; i < ops; i++) {
    const at = Math.floor(rand() * (s.length + 1))
    const op = rand()
    if (op < 0.35) {
      s = s.slice(0, at) + NASTY[Math.floor(rand() * NASTY.length)] + s.slice(at)
    } else if (op < 0.6) {
      s = s.slice(0, at) + s.slice(Math.min(s.length, at + 1 + Math.floor(rand() * 50)))
    } else if (op < 0.8) {
      s = s.slice(0, at) // truncate
    } else {
      const ch = String.fromCharCode(Math.floor(rand() * 0xffff))
      s = s.slice(0, at) + ch + s.slice(at)
    }
  }
  return s
}

const NOOP_SINK = { startTag() {}, endTag() {}, text() {}, comment() {}, doctype() {} }

describe('fuzz: tokenizer and parsers terminate on any input', () => {
  const alice = new Uint8Array(readFileSync(resolve('test/fixtures/alice.epub')))
  const docs: string[] = []
  const raw = unzipSync(alice)
  for (const name of Object.keys(raw)) {
    if (/\.x?html?$/i.test(name)) docs.push(strFromU8(raw[name]))
  }

  it('mutated real documents (2,000 cases)', () => {
    const rand = prng(0x5eed1)
    expect(docs.length).toBeGreaterThan(0)
    for (let i = 0; i < 2000; i++) {
      const base = docs[i % docs.length]
      const start = Math.floor(rand() * base.length * 0.8)
      const slice = base.slice(start, start + 500 + Math.floor(rand() * 4000))
      const input = mutate(slice, rand)
      tokenize(input, NOOP_SINK)
      tokenize(input, NOOP_SINK, { xml: true })
      parseXhtmlBlocks(input)
      parseXmlLenient(input)
    }
  }, 30000)

  it('pure tag soup (2,000 cases)', () => {
    const rand = prng(0x5eed2)
    for (let i = 0; i < 2000; i++) {
      let s = ''
      const parts = 1 + Math.floor(rand() * 40)
      for (let p = 0; p < parts; p++) {
        s += rand() < 0.6
          ? NASTY[Math.floor(rand() * NASTY.length)]
          : String.fromCharCode(32 + Math.floor(rand() * 96))
      }
      tokenize(s, NOOP_SINK)
      tokenize(s, NOOP_SINK, { xml: true })
      parseXhtmlBlocks(s)
      parseXmlLenient(s)
    }
  }, 30000)

  it('corrupted zips (300 cases): parse() throws SpineError or returns a Book', () => {
    const rand = prng(0x5eed3)
    for (let i = 0; i < 300; i++) {
      const bytes = alice.slice()
      const flips = 1 + Math.floor(rand() * 30)
      for (let f = 0; f < flips; f++) {
        bytes[Math.floor(rand() * bytes.length)] = Math.floor(rand() * 256)
      }
      const truncated = rand() < 0.3 ? bytes.slice(0, Math.floor(rand() * bytes.length)) : bytes
      try {
        const book = parse(truncated)
        // parseable-despite-corruption is fine; APIs must still not crash
        book.chapters()
        exerciseBook(openBook(truncated))
      } catch (e) {
        expect(e instanceof Error, `seed case ${i} threw a non-Error`).toBe(true)
        if (!isSpineError(e)) {
          // Only zip/structure errors are expected; anything else is a bug.
          throw new Error(`fuzz case ${i}: unexpected error type: ${String(e)}`)
        }
      }
    }
  }, 60000)
})

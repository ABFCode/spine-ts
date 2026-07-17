// Differential validation: drive the SAME block state machine from (a) our
// streaming tokenizer and (b) a jsdom DOMParser pre-order walk (the exact
// event source used before 0.4.0), over every content document of every
// corpus book. Output must be identical.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { createBlockParser, parseXhtmlBlocks } from '../src/xhtml'
import type { Block } from '../src/types'

const FIXTURE_DIR = resolve('test/fixtures')

function blocksViaDomWalk(source: string): Block[] {
  const doc = new DOMParser().parseFromString(source, 'text/html')
  const parser = createBlockParser()
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        parser.onText((child as Text).data)
      } else if (child.nodeType === 1) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        const attrs: Record<string, string> = {}
        for (const a of Array.from(el.attributes)) attrs[a.name.toLowerCase()] = a.value
        parser.onStart(tag, attrs)
        walk(el)
        parser.onEnd(tag)
      }
    }
  }
  walk(doc.documentElement)
  return parser.finish()
}

// jsdom's tree construction clones active formatting elements (like an
// unclosed/self-closed <a id=...>) into following blocks, duplicating their
// anchor ids. Ids are unique per spec, so normalize both sides to the first
// occurrence before comparing.
function dedupeAnchors(blocks: Block[]): Block[] {
  const seen = new Set<string>()
  return blocks
    .map((b) => {
      if (!b.anchors || b.anchors.length === 0) return b
      const anchors = b.anchors.filter((a) => {
        if (seen.has(a)) return false
        seen.add(a)
        return true
      })
      return { ...b, anchors }
    })
    // A cloned trailing anchor can become an anchor-only block before this
    // normalization; remove it if every cloned id was just de-duplicated.
    .filter((b) => (b.anchors?.length ?? 0) > 0 || (b.inlines?.length ?? 0) > 0 || b.table || b.figure)
}

describe('tokenizer vs DOMParser differential (corpus)', () => {
  for (const fixture of readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.epub'))) {
    // generous timeout: the jsdom reference side is slow on CI runners
    it(fixture, { timeout: 120000 }, () => {
      const raw = unzipSync(new Uint8Array(readFileSync(resolve(FIXTURE_DIR, fixture))))
      let docs = 0
      for (const name of Object.keys(raw)) {
        const l = name.toLowerCase()
        if (!l.endsWith('.xhtml') && !l.endsWith('.html') && !l.endsWith('.htm')) continue
        const source = strFromU8(raw[name])
        const viaTokenizer = dedupeAnchors(parseXhtmlBlocks(source))
        const viaDom = dedupeAnchors(blocksViaDomWalk(source))
        expect(viaTokenizer, name).toEqual(viaDom)
        docs++
      }
      expect(docs).toBeGreaterThan(0)
    })
  }
})

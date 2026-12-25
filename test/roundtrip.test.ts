// Model-based round-trip harness: a generator assembles random valid
// document structures from a model it understands, serializes them to
// XHTML (with randomized formatting whitespace), parses them with the real
// parser, and compares the result against what the model PREDICTS — an
// independent, much simpler computation of the expected blocks.
//
// This catches the class of bug hand-written tests structurally miss:
// state-machine bookkeeping errors on shapes no human thought to write
// (same-tag nesting inside epub:type scopes, anchor-only <a> inside links,
// etc. — both real, review-found bugs this harness reproduces mechanically).
//
// Comparison is whitespace-insensitive at the word level: the serializer
// always separates sibling inline nodes with whitespace, so every model
// word must come back as a distinct word with the right attribution
// (emph/strong flags, link href, epub:type, anchors, block kind/level).
// Deterministic PRNG: failures print the case index; shapes are identical
// on every run.
import { describe, it, expect } from 'vitest'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blocksToXhtml } from '../src/write/xhtmlWriter'
import type { Block, Inline } from '../src/types'
import { parse } from '../src/index'
import { writeEpub } from '../src/write/index'

// ── deterministic PRNG ───────────────────────────────────────────────────────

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

const pick = <T>(rand: () => number, arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]
const chance = (rand: () => number, p: number): boolean => rand() < p
const rint = (rand: () => number, min: number, max: number): number =>
  min + Math.floor(rand() * (max - min + 1))

// ── the model ────────────────────────────────────────────────────────────────

type MInline =
  | { t: 'words'; words: string[] }
  | { t: 'em' | 'strong'; children: MInline[] }
  | { t: 'link'; href: string; epubType?: string; children: MInline[] }
  | { t: 'anchor'; name: string } // <a name=...></a>
  | { t: 'img'; src: string; alt: string }
  | { t: 'br' }

interface MCell {
  header: boolean
  colspan?: number
  rowspan?: number
  inlines: MInline[]
  nested?: MCell[][] // one nested table: rows of cells
}

type MBlock =
  | { t: 'p'; id?: string; epubType?: string; inlines: MInline[] }
  | { t: 'h'; level: number; id?: string; inlines: MInline[] }
  | { t: 'wrapper'; tag: 'div' | 'section' | 'aside'; id?: string; epubType?: string; children: MBlock[] }
  | { t: 'blockquote'; children: MBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: { id?: string; inlines: MInline[] }[] }
  | { t: 'table'; id?: string; rows: MCell[][] }
  | { t: 'hr' }

const WORDS = ['alpha', 'bravo', 'copper', 'delta', 'ember', 'falcon', 'grove', 'harbor', 'iris', 'jade']
const EPUB_TYPES = ['footnote', 'endnote', 'sidebar', 'rearnote']

let uid = 0
const nextId = (prefix: string) => `${prefix}${++uid}`

function genWords(rand: () => number): MInline {
  const n = rint(rand, 1, 4)
  return { t: 'words', words: Array.from({ length: n }, () => pick(rand, WORDS)) }
}

function genInlines(rand: () => number, depth: number, inLink: boolean): MInline[] {
  const out: MInline[] = []
  const n = rint(rand, 1, 5)
  for (let i = 0; i < n; i++) {
    const r = rand()
    if (r < 0.45 || depth >= 3) {
      out.push(genWords(rand))
    } else if (r < 0.6) {
      out.push({ t: pick(rand, ['em', 'strong'] as const), children: genInlines(rand, depth + 1, inLink) })
    } else if (r < 0.75 && !inLink) {
      out.push({
        t: 'link',
        href: `ch${rint(rand, 1, 5)}.xhtml`,
        epubType: chance(rand, 0.3) ? 'noteref' : undefined,
        children: genInlines(rand, depth + 1, true),
      })
    } else if (r < 0.85) {
      out.push({ t: 'anchor', name: nextId('an') })
    } else if (r < 0.95) {
      out.push({ t: 'img', src: `img/${pick(rand, WORDS)}.png`, alt: pick(rand, WORDS) })
    } else {
      out.push({ t: 'br' })
    }
  }
  return out
}

function genCell(rand: () => number, allowNested: boolean): MCell {
  const cell: MCell = {
    header: chance(rand, 0.2),
    inlines: [genWords(rand)],
  }
  if (chance(rand, 0.15)) cell.colspan = rint(rand, 2, 3)
  if (chance(rand, 0.1)) cell.rowspan = rint(rand, 2, 3)
  if (allowNested && chance(rand, 0.12)) {
    cell.nested = Array.from({ length: rint(rand, 1, 2) }, () =>
      Array.from({ length: rint(rand, 1, 2) }, () => genCell(rand, false)),
    )
  }
  return cell
}

function genBlocks(rand: () => number, depth: number): MBlock[] {
  const out: MBlock[] = []
  const n = rint(rand, 1, depth === 0 ? 6 : 3)
  for (let i = 0; i < n; i++) {
    const r = rand()
    if (r < 0.35 || depth >= 3) {
      out.push({
        t: 'p',
        id: chance(rand, 0.25) ? nextId('p') : undefined,
        epubType: chance(rand, 0.1) ? pick(rand, EPUB_TYPES) : undefined,
        inlines: genInlines(rand, 0, false),
      })
    } else if (r < 0.5) {
      out.push({ t: 'h', level: rint(rand, 1, 6), id: chance(rand, 0.3) ? nextId('h') : undefined, inlines: genInlines(rand, 0, false) })
    } else if (r < 0.7) {
      // wrappers nest freely — including same-tag nesting (the bug-A shape)
      out.push({
        t: 'wrapper',
        tag: pick(rand, ['div', 'section', 'aside'] as const),
        id: chance(rand, 0.2) ? nextId('w') : undefined,
        epubType: chance(rand, 0.4) ? pick(rand, EPUB_TYPES) : undefined,
        children: genBlocks(rand, depth + 1),
      })
    } else if (r < 0.78) {
      out.push({
        t: 'blockquote',
        children: Array.from({ length: rint(rand, 1, 2) }, () => ({
          t: 'p' as const,
          inlines: genInlines(rand, 0, false),
        })),
      })
    } else if (r < 0.88) {
      const ordered = chance(rand, 0.5)
      out.push({
        t: 'list',
        ordered,
        start: ordered && chance(rand, 0.3) ? rint(rand, 2, 5) : 1,
        items: Array.from({ length: rint(rand, 1, 4) }, () => ({
          id: chance(rand, 0.15) ? nextId('li') : undefined,
          inlines: genInlines(rand, 1, false),
        })),
      })
    } else if (r < 0.96) {
      out.push({
        t: 'table',
        id: chance(rand, 0.2) ? nextId('t') : undefined,
        rows: Array.from({ length: rint(rand, 1, 3) }, () =>
          Array.from({ length: rint(rand, 1, 3) }, () => genCell(rand, true)),
        ),
      })
    } else {
      out.push({ t: 'hr' })
    }
  }
  return out
}

// ── serializer: model -> XHTML with randomized formatting whitespace ─────────

const ws = (rand: () => number) => pick(rand, [' ', '  ', '\n', '\n  ', '\t'])

function serializeInlines(nodes: MInline[], rand: () => number): string {
  // Sibling inline nodes are ALWAYS whitespace-separated so model words
  // stay distinct words (deliberate fusion is covered by unit tests).
  return nodes
    .map((node) => {
      switch (node.t) {
        case 'words':
          return node.words.join(ws(rand))
        case 'em':
          return `<em>${serializeInlines(node.children, rand)}</em>`
        case 'strong':
          return `<strong>${serializeInlines(node.children, rand)}</strong>`
        case 'link': {
          const et = node.epubType ? ` epub:type="${node.epubType}"` : ''
          return `<a href="${node.href}"${et}>${serializeInlines(node.children, rand)}</a>`
        }
        case 'anchor':
          return chance(rand, 0.5) ? `<a name="${node.name}"></a>` : `<a name="${node.name}"/>`
        case 'img':
          return `<img src="${node.src}" alt="${node.alt}"/>`
        case 'br':
          return '<br/>'
      }
    })
    .join(ws(rand))
}

function serializeCell(cell: MCell, rand: () => number): string {
  const tag = cell.header ? 'th' : 'td'
  const cs = cell.colspan ? ` colspan="${cell.colspan}"` : ''
  const rs = cell.rowspan ? ` rowspan="${cell.rowspan}"` : ''
  const nested = cell.nested
    ? `<table>${cell.nested.map((r) => `<tr>${r.map((c) => serializeCell(c, rand)).join(ws(rand))}</tr>`).join(ws(rand))}</table>`
    : ''
  return `<${tag}${cs}${rs}>${serializeInlines(cell.inlines, rand)}${ws(rand)}${nested}</${tag}>`
}

function serializeBlocks(blocks: MBlock[], rand: () => number): string {
  return blocks
    .map((b) => {
      const id = 'id' in b && b.id ? ` id="${b.id}"` : ''
      switch (b.t) {
        case 'p': {
          const et = b.epubType ? ` epub:type="${b.epubType}"` : ''
          return `<p${id}${et}>${serializeInlines(b.inlines, rand)}</p>`
        }
        case 'h':
          return `<h${b.level}${id}>${serializeInlines(b.inlines, rand)}</h${b.level}>`
        case 'wrapper': {
          const et = b.epubType ? ` epub:type="${b.epubType}"` : ''
          return `<${b.tag}${id}${et}>${ws(rand)}${serializeBlocks(b.children, rand)}${ws(rand)}</${b.tag}>`
        }
        case 'blockquote':
          return `<blockquote>${ws(rand)}${serializeBlocks(b.children, rand)}${ws(rand)}</blockquote>`
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul'
          const start = b.ordered && b.start !== 1 ? ` start="${b.start}"` : ''
          const items = b.items
            .map((it) => `<li${it.id ? ` id="${it.id}"` : ''}>${serializeInlines(it.inlines, rand)}</li>`)
            .join(ws(rand))
          return `<${tag}${start}>${ws(rand)}${items}${ws(rand)}</${tag}>`
        }
        case 'table': {
          const rows = b.rows
            .map((r) => `<tr>${ws(rand)}${r.map((c) => serializeCell(c, rand)).join(ws(rand))}${ws(rand)}</tr>`)
            .join(ws(rand))
          return `<table${id}>${ws(rand)}${rows}${ws(rand)}</table>`
        }
        case 'hr':
          return '<hr/>'
      }
    })
    .join(ws(rand))
}

// ── predictor: model -> expected blocks (independent of the parser) ──────────

interface Token {
  w?: string
  img?: string
  alt?: string
  emph: boolean
  strong: boolean
  href?: string
  linkType?: string
}

interface PCell {
  header: boolean
  colspan?: number
  rowspan?: number
  tokens: Token[]
  nested?: PCell[][]
}

interface PBlock {
  kind: string
  level?: number
  epubType?: string
  anchors: string[]
  ordered?: boolean
  listIndex?: number
  tokens: Token[]
  table?: PCell[][]
}

/** How many ids end the inlines read last, and whether there was anything else. */
let closing = { ids: 0, content: false }

function predictTokens(
  nodes: MInline[],
  ctx: { emph: boolean; strong: boolean; link?: { href: string; epubType?: string } },
  anchors: string[],
): Token[] {
  const out: Token[] = []
  for (const node of nodes) {
    switch (node.t) {
      case 'words':
        for (const w of node.words) {
          closing = { ids: 0, content: true }
          out.push({
            w,
            emph: ctx.emph,
            strong: ctx.strong,
            href: ctx.link?.href,
            linkType: ctx.link?.epubType,
          })
        }
        break
      case 'em':
        out.push(...predictTokens(node.children, { ...ctx, emph: true }, anchors))
        break
      case 'strong':
        out.push(...predictTokens(node.children, { ...ctx, strong: true }, anchors))
        break
      case 'link':
        out.push(
          ...predictTokens(node.children, { ...ctx, link: { href: node.href, epubType: node.epubType } }, anchors),
        )
        break
      case 'anchor':
        anchors.push(node.name) // lands on the containing block, or on the next if nothing follows
        if (closing.content) closing.ids++
        break
      case 'img':
        closing = { ids: 0, content: true }
        out.push({ img: node.src, alt: node.alt, emph: false, strong: false, href: ctx.link?.href })
        break
      case 'br':
        closing.content = true
        break // whitespace-level; invisible to word comparison
    }
  }
  return out
}

function predictCell(cell: MCell): PCell {
  const anchors: string[] = []
  const p: PCell = {
    header: cell.header,
    colspan: cell.colspan,
    rowspan: cell.rowspan,
    tokens: predictTokens(cell.inlines, { emph: false, strong: false }, anchors),
  }
  if (cell.nested) p.nested = cell.nested.map((r) => r.map(predictCell))
  return p
}

function predict(blocks: MBlock[]): PBlock[] {
  const out: PBlock[] = []
  let last: { block: PBlock; ids: number } | null = null // its closing ids go to the next block
  let pending: string[] = [] // ids seen while no block exists yet (parser's pendingAnchors)
  let epubCtx: string[] = []
  let bqDepth = 0

  const emit = (block: Omit<PBlock, 'anchors'>, ownIds: string[], inheritEpub: boolean): PBlock => {
    const p: PBlock = {
      ...block,
      epubType: block.epubType ?? (inheritEpub && epubCtx.length > 0 ? epubCtx[epubCtx.length - 1] : undefined),
      anchors: [...(last ? last.block.anchors.splice(last.block.anchors.length - last.ids) : []), ...pending, ...ownIds],
    }
    pending = []
    last = p.kind !== 'table' && p.kind !== 'heading' && closing.content && closing.ids > 0 ? { block: p, ids: closing.ids } : null
    out.push(p)
    return p
  }

  const visit = (list: MBlock[]) => {
    for (const b of list) {
      switch (b.t) {
        case 'p': {
          if (b.epubType) epubCtx.push(b.epubType)
          const anchors: string[] = b.id ? [b.id] : []
          closing = { ids: 0, content: false }
          const tokens = predictTokens(b.inlines, { emph: false, strong: false }, anchors)
          if (b.epubType) epubCtx.pop()
          emit(
            { kind: bqDepth > 0 ? 'blockquote' : 'paragraph', tokens, epubType: b.epubType },
            anchors,
            true,
          )
          break
        }
        case 'h': {
          const anchors: string[] = b.id ? [b.id] : []
          closing = { ids: 0, content: false }
          const tokens = predictTokens(b.inlines, { emph: false, strong: false }, anchors)
          emit({ kind: 'heading', level: b.level, tokens }, anchors, true)
          break
        }
        case 'wrapper': {
          if (b.id) pending.push(b.id)
          if (b.epubType) epubCtx.push(b.epubType)
          visit(b.children)
          if (b.epubType) epubCtx.pop()
          break
        }
        case 'blockquote':
          bqDepth++
          visit(b.children)
          bqDepth--
          break
        case 'list': {
          let index = b.start - 1
          for (const item of b.items) {
            index++
            const anchors: string[] = item.id ? [item.id] : []
            closing = { ids: 0, content: false }
            const tokens = predictTokens(item.inlines, { emph: false, strong: false }, anchors)
            emit({ kind: 'list_item', tokens, ordered: b.ordered, listIndex: index }, anchors, true)
          }
          break
        }
        case 'table': {
          emit({ kind: 'table', tokens: [], table: b.rows.map((r) => r.map(predictCell)) }, b.id ? [b.id] : [], true)
          break
        }
        case 'hr':
          // the parser emits hr without epubType and without draining pendings
          out.push({ kind: 'hr', anchors: [], tokens: [] })
          break
      }
    }
  }
  visit(blocks)
  last = null // nothing follows: they stay
  if (pending.length > 0) emit({ kind: 'paragraph', tokens: [] }, [], false)
  return out
}

// ── extraction: parser output -> the same comparable shape ───────────────────

function extractTokens(inlines: Inline[] | undefined): Token[] {
  const out: Token[] = []
  for (const inline of inlines ?? []) {
    if (inline.kind === 'image') {
      out.push({ img: inline.src ?? '', alt: inline.alt ?? '', emph: false, strong: false, href: inline.href })
      continue
    }
    for (const w of (inline.text ?? '').split(/\s+/)) {
      if (w === '') continue
      out.push({
        w,
        emph: inline.emph === true,
        strong: inline.strong === true,
        href: inline.kind === 'link' ? inline.href : undefined,
        linkType: inline.kind === 'link' ? inline.epubType : undefined,
      })
    }
  }
  return out
}

interface ParsedCell {
  header?: boolean
  colspan?: number
  rowspan?: number
  inlines: Inline[]
  tables?: { rows: { cells: ParsedCell[] }[] }[]
}

function extractCell(cell: ParsedCell): PCell {
  const p: PCell = {
    header: cell.header === true,
    colspan: cell.colspan,
    rowspan: cell.rowspan,
    tokens: extractTokens(cell.inlines),
  }
  if (cell.tables && cell.tables.length > 0) {
    // the model nests at most one table per cell
    p.nested = cell.tables[0].rows.map((r) => r.cells.map(extractCell))
  }
  return p
}

function extract(blocks: Block[]): PBlock[] {
  return blocks.map((b) => {
    const p: PBlock = {
      kind: b.kind,
      level: b.kind === 'heading' ? b.level : undefined,
      epubType: b.epubType,
      anchors: b.anchors ?? [],
      ordered: b.ordered,
      listIndex: b.listIndex,
      tokens: extractTokens(b.inlines),
    }
    if (b.table) p.table = b.table.rows.map((r) => r.cells.map((c) => extractCell(c as never)))
    return p
  })
}

// tokens use undefined-heavy objects; normalize for deep equality
const normalize = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null))

// ── the harness ──────────────────────────────────────────────────────────────

const CASES = 1500

describe('model-based round-trip (generated documents)', () => {
  it(`${CASES} generated documents parse exactly as the model predicts`, () => {
    const rand = prng(0xb00c)
    for (let i = 0; i < CASES; i++) {
      uid = 0
      const model = genBlocks(rand, 0)
      const html = `<html><body>${serializeBlocks(model, rand)}</body></html>`
      const expected = predict(model)
      const parsed = parseXhtmlBlocks(html)
      const actual = extract(parsed)
      try {
        expect(normalize(actual)).toEqual(normalize(expected))
      } catch (e) {
        throw new Error(
          `round-trip mismatch at case ${i}\nhtml:\n${html.slice(0, 2000)}\n\n${(e as Error).message}`,
        )
      }
      // writer lane: parser-canonical blocks -> blocksToXhtml -> parse must
      // reproduce the model EXACTLY (byte-equal Block[], not just tokens)
      const rewritten = blocksToXhtml(parsed, { bodyOnly: false, title: 'rt' })
      const reparsed = parseXhtmlBlocks(rewritten)
      const aStr = JSON.stringify(normalize(parsed))
      const bStr = JSON.stringify(normalize(reparsed))
      if (aStr !== bStr) {
        let detail = `lengths ${parsed.length} vs ${reparsed.length}`
        for (let k = 0; k < Math.max(parsed.length, reparsed.length); k++) {
          const x = JSON.stringify(normalize(parsed[k] ?? null))
          const y = JSON.stringify(normalize(reparsed[k] ?? null))
          if (x !== y) {
            detail = `first differing block ${k}\n  orig: ${x.slice(0, 600)}\n  new:  ${y.slice(0, 600)}`
            break
          }
        }
        throw new Error(`WRITER round-trip mismatch at case ${i}\n${detail}`)
      }
    }
  }, 60000)
})

// R3.4: sub/sup survive the full write → parse round-trip.
describe('sub/sup round-trip', () => {
  it('flags survive writer serialization and re-parse', () => {
    const blocks: Block[] = [
      {
        kind: 'paragraph',
        inlines: [
          { kind: 'text', text: 'H' },
          { kind: 'text', text: '2', sub: true },
          { kind: 'text', text: 'O and x' },
          { kind: 'text', text: '2', sup: true, strong: true },
        ],
      },
    ]
    const book = parse(
      writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'C', content: blocks }] }),
    )
    const round = book.blocks(0)
    const flat = round.flatMap((b) => b.inlines ?? [])
    const sub = flat.find((i) => i.sub)
    const sup = flat.find((i) => i.sup)
    expect(sub?.text).toBe('2')
    expect(sup?.text).toBe('2')
    expect(sup?.strong).toBe(true)
  })
})

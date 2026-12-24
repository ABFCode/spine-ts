// An independent reading of a content document: its visible text, in order,
// split wherever a block-level element starts or ends. Computed from a DOM
// and an HTML element list, sharing nothing with src/xhtml.ts, so it can
// catch mistakes in the block state machine itself. (differential.test.ts
// drives that same machine from two event sources and cannot.)
import type { Block, Inline, Table } from '../src/types'

const HIDDEN = new Set(['head', 'script', 'style', 'noscript', 'rt', 'rp'])
const BLOCK_LEVEL = new Set(
  ('address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption ' +
    'figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr legend li main menu nav ol p pre section summary ' +
    'table tbody td tfoot th thead tr ul br').split(' '),
)

const squeeze = (s: string) => s.replace(/[\t\n\r\f ]+/g, ' ').trim()

export function domSegments(root: Element): string[] {
  const out: string[] = []
  let run = ''
  const end = () => {
    if (squeeze(run)) out.push(squeeze(run))
    run = ''
  }
  const walk = (node: Node, inPre: boolean) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        const [first, ...rest] = inPre ? (child as Text).data.split('\n') : [(child as Text).data]
        run += first
        for (const line of rest) {
          end()
          run = line
        }
      } else if (child.nodeType === 1) {
        const tag = (child as Element).localName.toLowerCase()
        if (HIDDEN.has(tag)) continue
        const block = BLOCK_LEVEL.has(tag)
        if (block) end()
        walk(child, inPre || tag === 'pre')
        if (block) end()
      }
    }
  }
  walk(root, false)
  end()
  return out
}

export function blockSegments(blocks: Block[]): string[] {
  const out: string[] = []
  const lines = (inlines: Inline[] | undefined) => {
    const text = (inlines ?? []).map((i) => (i.kind === 'image' ? '' : (i.text ?? ''))).join('')
    out.push(...text.split('\n').map(squeeze).filter(Boolean))
  }
  const table = (t: Table) => {
    for (const row of t.rows) {
      for (const cell of row.cells) {
        let from = 0
        cell.tables?.forEach((nested, i) => {
          const at = cell.tablesAt?.[i] ?? cell.inlines.length
          lines(cell.inlines.slice(from, at))
          from = at
          table(nested)
        })
        lines(cell.inlines.slice(from))
      }
    }
  }
  for (const b of blocks) {
    lines(b.inlines)
    if (b.table) table(b.table)
    if (b.figure) lines(b.figure.caption)
  }
  return out
}

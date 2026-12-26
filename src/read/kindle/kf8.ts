// The newer format (KF8, in AZW3 files): real XHTML pages and stylesheets, cut
// into skeletons and the fragments that go into them. Links name a fragment and
// a place in it; pictures, fonts, and stylesheets have numbers.
import type { KindleHeader } from './header'
import { readIndex, type KindleIndex } from './indx'
import { ascii, NONE, u32, type PalmDatabase } from './palm'
import { latin1 } from './text'

export interface Kf8Page {
  /** One character for each byte. */
  source: string
}
export interface Place {
  page: number
  /** Bytes from the start of the page. */
  offset: number
}
export interface Kf8Text {
  pages: Kf8Page[]
  /** Stylesheets and drawings, by their number; the first is the text itself. */
  flows: string[]
  resolve(fragment: number, offset: number): Place | undefined
}

/** Numbers in links: 0-9, then A-V. */
export const base32 = (text: string): number => parseInt(text, 32)
export const LINK = /kindle:pos:fid:([0-9A-V]{1,8}):off:([0-9A-V]{1,10})/g

const first = (index: KindleIndex['entries'][number], tag: number, at = 0): number => index.tags.get(tag)?.[at] ?? 0

/** Where the parts of the text begin and end. */
function readFlows(db: PalmDatabase, header: KindleHeader, text: Uint8Array): Uint8Array[] {
  const table = header.flows >= NONE ? new Uint8Array(0) : db.record(header.base + header.flows)
  if (ascii(table, 0, 4) !== 'FDST') return [text]
  const flows: Uint8Array[] = []
  for (let i = 0; i < Math.min(u32(table, 8), (table.length - 12) >> 3); i++) {
    flows.push(text.subarray(u32(table, 12 + i * 8), u32(table, 16 + i * 8)))
  }
  return flows.length > 0 ? flows : [text]
}

export function readKf8(db: PalmDatabase, header: KindleHeader, bytes: Uint8Array): Kf8Text {
  const flows = readFlows(db, header, bytes).map(latin1)
  const text = flows[0]
  const at = (index: number) => (index >= NONE ? undefined : readIndex(db, header.base + index))
  const skeletons = at(header.skeletons)?.entries ?? []
  const fragments = (at(header.fragments)?.entries ?? []).map((entry) => ({ insert: Number(latin1(entry.label)), length: first(entry, 6, 1) }))

  const pages: Kf8Page[] = []
  /** Where each page starts in the text, whose places are those of the finished pages. */
  const starts: number[] = []
  let next = 0
  for (const skeleton of skeletons) {
    const [count, start, length] = [first(skeleton, 1), first(skeleton, 6), first(skeleton, 6, 1)]
    let from = start + length
    // pieces in order, joined once: a page may have thousands of fragments
    const source = text.slice(start, from)
    const pieces: { at: number; text: string }[] = []
    let isSimple = true
    for (let i = 0; i < count && next < fragments.length; i++, next++) {
      const { insert, length } = fragments[next]
      const place = insert - start
      const piece = text.slice(from, from + length)
      if (pieces.length > 0 && place !== pieces[pieces.length - 1].at + pieces[pieces.length - 1].text.length) isSimple = false
      pieces.push({ at: place, text: piece })
      from += length
    }
    pages.push({ source: insertPieces(source, pieces, isSimple) })
    starts.push(start)
  }
  if (pages.length === 0) {
    pages.push({ source: text })
    starts.push(0)
  }

  return {
    pages,
    flows,
    resolve(fragment, offset) {
      const found = fragments[fragment]
      if (!found || !Number.isFinite(found.insert)) return undefined
      const place = found.insert + offset
      let page = starts.length - 1
      while (page > 0 && starts[page] > place) page--
      return { page, offset: place - starts[page] }
    },
  }
}

/** Each piece goes in at a place of the page as it is with those before it. */
function insertPieces(source: string, pieces: readonly { at: number; text: string }[], isSimple: boolean): string {
  if (pieces.length === 0) return source
  if (isSimple) {
    const at = Math.max(0, Math.min(source.length, pieces[0].at))
    return source.slice(0, at) + pieces.map(({ text }) => text).join('') + source.slice(at)
  }
  let page = source
  for (const { at, text } of pieces) {
    const place = Math.max(0, Math.min(page.length, at))
    page = page.slice(0, place) + text + page.slice(place)
  }
  return page
}

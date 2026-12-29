// Read-aloud audio: SMIL files that tie each piece of a page to a piece of a recording. Where text goes
// to another page its audio goes along, and what is no longer in the book is no longer read.
import { escapeAttr } from '../../escape'
import { tokenize } from '../../tokenizer'
import { isExternalHref, posixDir, resolvePath } from '../../util'
import type { ChapterSpec, EpubSpec, ResourceSpec } from '../../write/model'
import { decodeText } from '../../container'
import { firstOf } from '../spans'
import { relativeTo } from './links'

export const isOverlay = ({ mediaType = '', href }: Pick<ResourceSpec, 'mediaType' | 'href'>): boolean => /\bsmil\b/i.test(mediaType) || /\.smil$/i.test(href)

interface Attribute {
  start: number
  end: number
  name: string
  /** As an archive path. */
  href: string
}

/** A `par`, a `seq`, or the body around them. */
interface Voice {
  name: string
  start: number
  end: number
  /** The page and id that it is of. */
  text?: Attribute | undefined
  audio: Attribute[]
  /** Undefined if the file does not say. */
  seconds: number | undefined
  inside: Voice[]
}

/** "0:14:20.500", "12.5s", "1.5min", "860.5" */
export function secondsOf(clock: string | undefined): number | undefined {
  const text = clock?.trim() ?? ''
  const parts = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/.exec(text)
  if (parts) return Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3])
  const [, count, unit = 's'] = /^(\d+(?:\.\d+)?)(h|min|s|ms)?$/.exec(text) ?? []
  return count === undefined ? undefined : Number(count) * { h: 3600, min: 60, s: 1, ms: 0.001 }[unit as 'h']
}

export function clockOf(seconds: number): string {
  const all = Math.round(seconds * 1000)
  const two = (part: number) => String(Math.floor(part)).padStart(2, '0')
  return `${Math.floor(all / 3_600_000)}:${two((all / 60_000) % 60)}:${two((all / 1000) % 60)}.${String(all % 1000).padStart(3, '0')}`
}

/** As the tokenizer counts. */
const textOf = (source: string): string => source.replace(/\r\n?/g, '\n')

/** `source` is from `textOf`. */
function readOverlay(source: string, href: string): Voice | undefined {
  const folder = posixDir(href)
  const at = { from: 0, to: 0 }
  let body: Voice | undefined
  const open: { tag: string; voice?: Voice }[] = []
  const local = (tag: string) => tag.slice(tag.indexOf(':') + 1)
  const around = () => [...open].reverse().find(({ voice }) => voice)?.voice
  const addressIn = (name: string, raw: string | undefined): Attribute | undefined => {
    if (!raw || isExternalHref(raw)) return undefined
    const tag = source.slice(at.from, at.to)
    const found = new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*')`).exec(tag)
    if (!found) return undefined
    const end = at.from + found.index + found[0].length
    return { start: end - found[1].length, end, name, href: resolvePath(folder, raw.trim()) }
  }
  tokenize(source, {
    startTag(tag, attrs, isSingle) {
      const name = local(tag)
      const parent = around()
      let voice: Voice | undefined
      if (name === 'body' || name === 'seq' || name === 'par') {
        voice = { name, start: at.from, end: at.to, text: name === 'par' ? undefined : addressIn('epub:textref', attrs['epub:textref']), audio: [], seconds: 0, inside: [] }
        if (name === 'body') body = voice
        else parent?.inside.push(voice)
      } else if (name === 'text' && parent?.name === 'par') parent.text = addressIn('src', attrs['src'])
      else if (name === 'audio' && parent?.name === 'par') {
        const audio = addressIn('src', attrs['src'])
        if (audio) parent.audio.push(audio)
        const [from, to] = [secondsOf(attrs['clipBegin'] ?? attrs['clipbegin'] ?? '0'), secondsOf(attrs['clipEnd'] ?? attrs['clipend'])]
        parent.seconds = from === undefined || to === undefined || parent.seconds === undefined ? undefined : parent.seconds + Math.max(0, to - from)
      }
      if (!isSingle) open.push({ tag, ...(voice && { voice }) })
    },
    endTag(tag) {
      if (open.at(-1)?.tag !== tag) return
      const { voice } = open.pop()!
      if (voice) voice.end = at.to
    },
    text() {},
  }, { xml: true, at })
  return body
}

const parsIn = (voice: Voice): Voice[] => (voice.name === 'par' ? [voice] : voice.inside.flatMap(parsIn))

export interface Texts {
  /** Where an address leads now; null if what it named is gone, or is no longer read. */
  now(href: string): string | null
  /** The ids of a page of the new book, in order; undefined if there is no such page. */
  idsOf(page: string): ReadonlyMap<string, number> | undefined
  /** The same of a page as it was. */
  idsBefore(page: string): ReadonlyMap<string, number> | undefined
  freeName(like: string): string
}

interface Edit {
  start: number
  end: number
  text: string
}

/** The most of these numbers that follow one another without going back, by their places in the list. */
function longestRising(numbers: readonly number[]): Set<number> {
  /** Of each length, the place of the smallest number that such a row can end with. */
  const ends: number[] = []
  const before: number[] = []
  numbers.forEach((number, i) => {
    const at = firstOf(ends.length, (k) => numbers[ends[k]] > number)
    before.push(at === 0 ? -1 : ends[at - 1])
    ends[at] = i
  })
  const kept = new Set<number>()
  for (let i = ends[ends.length - 1] ?? -1; i !== -1; i = before[i]) kept.add(i)
  return kept
}

const withEdits = (source: string, edits: readonly Edit[], from = 0, to = source.length): string => {
  let text = ''
  let at = from
  for (const edit of [...edits].filter(({ start, end }) => start >= from && end <= to).sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (edit.start < at) continue
    text += source.slice(at, edit.start) + edit.text
    at = edit.end
  }
  return text + source.slice(at, to)
}

/** Brings the overlays of a book in line with its pages. Gives how long all of them are now, null if there are none, undefined if nothing has changed. */
export function followTexts(spec: EpubSpec, texts: Texts): string | null | undefined {
  const files = (spec.resources ?? []).filter((resource) => isOverlay(resource) && resource.bytes)
  if (files.length === 0) return undefined
  const pageOf = (href: string) => href.split('#')[0]
  const all = files.map((file) => {
    const source = textOf(decodeText(file.bytes!))
    return { file, source, body: readOverlay(source, file.href), edits: [] as Edit[], added: 0, removed: 0 }
  })
  /** What goes to another page: where to, and as it stood. */
  const moving = new Map<string, { voice: Voice; from: (typeof all)[number] }[]>()
  /** Of each page, the file that has its audio. */
  const owners = new Map<string, (typeof all)[number]>()
  const targets = new Map<Voice, string>()

  for (const one of all) {
    if (!one.body) continue
    let last: string | undefined
    for (const par of parsIn(one.body)) {
      const target = par.text && texts.now(par.text.href)
      const ids = target ? texts.idsOf(pageOf(target)) : undefined
      if (!par.text || !target || !ids) continue
      const [page, id] = target.split('#') as [string, string | undefined]
      // an id that got lost in a page: what was read before it is the nearest
      const isThere = id === undefined || ids.has(id) || ids.has(decode(id))
      const found = isThere ? target : last !== undefined && pageOf(last) === page ? last : page
      targets.set(par, found)
      last = found
      if (page === pageOf(par.text.href)) owners.set(page, owners.get(page) ?? one)
    }
  }
  /** The address of a `seq`, whose pieces are in this page now. */
  const within = (href: string, page: string): string => {
    const target = texts.now(href)
    return target !== null && pageOf(target) === page ? target : page
  }
  const positionIn = (ids: ReadonlyMap<string, number> | undefined, href: string): number => {
    const id = href.split('#')[1]
    return id === undefined ? -1 : (ids?.get(id) ?? ids?.get(decode(id)) ?? -1)
  }
  /** Where chapters of one page have changed places, what is no longer behind the one before it. */
  const outOfOrder = new Set<Voice>()
  const isHere = (par: Voice) => targets.has(par) && pageOf(targets.get(par)!) === pageOf(par.text!.href)
  for (const { body } of all) {
    const byPage = new Map<string, Voice[]>()
    for (const par of body ? parsIn(body).filter(isHere) : []) {
      const page = pageOf(par.text!.href)
      const others = byPage.get(page)
      if (others) others.push(par)
      else byPage.set(page, [par])
    }
    for (const [page, pars] of byPage) {
      const rises = (places: readonly number[]) => places.every((place, i) => i === 0 || place >= places[i - 1])
      const now = pars.map((par) => positionIn(texts.idsOf(page), targets.get(par)!))
      if (rises(now) || !rises(pars.map((par) => positionIn(texts.idsBefore(page), par.text!.href)))) continue
      const kept = longestRising(now)
      pars.forEach((par, i) => !kept.has(i) && outOfOrder.add(par))
    }
  }
  /** Still read in the page where it was. */
  const stays = (par: Voice) => isHere(par) && !outOfOrder.has(par)
  for (const one of all) {
    if (!one.body) continue
    const { edits } = one
    const place = (voice: Voice): void => {
      const pars = parsIn(voice)
      const pages = new Set(pars.map((par) => (targets.has(par) ? pageOf(targets.get(par)!) : undefined)))
      const [page] = pages
      const seconds = pars.reduce((sum, par) => sum + (par.seconds ?? 0), 0)
      const isOne = voice.name !== 'body' && pages.size === 1
      if (isOne && page !== undefined && !pars.some(stays)) {
        const others = moving.get(page)
        if (others) others.push({ voice, from: one })
        else moving.set(page, [{ voice, from: one }])
      } else if (voice.name === 'par' && page !== undefined) {
        if (targets.get(voice) !== voice.text!.href) edits.push(addressed(voice.text!, targets.get(voice)!, one.file.href))
        return
      } else if (!isOne || page !== undefined) {
        voice.inside.forEach(place)
        const staying = pars.find(stays)
        const first = staying && targets.get(staying)
        // what has nothing left in it goes
        if (!staying && voice.name === 'seq' && pars.length > 0) edits.push({ start: voice.start, end: voice.end, text: '' })
        if (voice.text && first !== undefined) {
          const next = within(voice.text.href, pageOf(first))
          if (next !== voice.text.href) edits.push(addressed(voice.text, next, one.file.href))
        }
        return
      }
      // it goes to another page, or nothing of it is in the book
      edits.push({ start: voice.start, end: voice.end, text: '' })
      one.removed += seconds
    }
    place(one.body)
  }

  if (all.every(({ edits }) => edits.length === 0)) return undefined
  const fresh: { file: ResourceSpec; seconds: number }[] = []
  for (const [page, units] of moving) {
    const owner = owners.get(page)
    const placeOf = (voice: Voice) => positionIn(texts.idsOf(page), targets.get(parsIn(voice)[0]) ?? '')
    const seconds = units.reduce((sum, { voice }) => sum + parsIn(voice).reduce((part, par) => part + (par.seconds ?? 0), 0), 0)
    units.sort((a, b) => placeOf(a.voice) - placeOf(b.voice))
    const textFor = ({ voice, from }: (typeof units)[number], href: string) => {
      const edits: Edit[] = []
      const look = (one: Voice) => {
        const next = one.name === 'par' ? targets.get(one)! : one.text && within(one.text.href, page)
        if (one.text && next) edits.push(addressed(one.text, next, href))
        for (const audio of one.audio) edits.push(addressed(audio, audio.href, href))
        one.inside.forEach(look)
      }
      look(voice)
      return withEdits(from.source, edits, voice.start, voice.end)
    }
    if (owner?.body) {
      const own = parsIn(owner.body).filter((par) => stays(par) && pageOf(par.text!.href) === page)
      for (const unit of units) {
        const next = own.find((par) => placeOf(par) > placeOf(unit.voice))
        const at = next ? next.start : own[own.length - 1].end
        owner.edits.push({ start: at, end: at, text: next ? `${textFor(unit, owner.file.href)}\n` : `\n${textFor(unit, owner.file.href)}` })
      }
      owner.added += seconds
    } else {
      const { from } = units[0]
      const href = texts.freeName(from.file.href)
      const head = from.source.slice(0, from.body!.start)
      const file: ResourceSpec = { href, mediaType: from.file.mediaType ?? 'application/smil+xml', bytes: new TextEncoder().encode(`${head}<body>\n${units.map((unit) => textFor(unit, href)).join('\n')}\n</body>\n</smil>\n`) }
      fresh.push({ file, seconds })
      for (const holder of holdersOf(spec, page)) holder.mediaOverlayHref = href
    }
  }

  const gone = new Set<string>()
  let total: number | undefined = 0
  for (const one of all) {
    const { file, source, edits, body } = one
    const said = file.refinements?.find(({ property }) => property === 'media:duration')
    const before = secondsOf(said?.value)
    if (body && edits.length > 0 && !parsIn(body).some(stays)) {
      gone.add(file.href)
      continue
    }
    if (edits.length > 0) file.bytes = new TextEncoder().encode(withEdits(source, edits))
    const seconds = Math.max(0, (before ?? 0) - one.removed + one.added)
    if (before !== undefined && one.added !== one.removed) file.refinements = file.refinements!.map((one) => (one === said ? { ...one, value: clockOf(seconds) } : one))
    total = before === undefined || total === undefined ? undefined : total + seconds
  }
  for (const { file, seconds } of fresh) {
    file.refinements = [{ property: 'media:duration', value: clockOf(seconds) }]
    if (total !== undefined) total += seconds
  }
  spec.resources = [...(spec.resources ?? []).filter(({ href }) => !gone.has(href)), ...fresh.map(({ file }) => file)]
  // a page has the file that reads it, and no other
  const readers = new Map<string, string>([...owners].map(([page, { file }]) => [page, file.href]))
  for (const holder of [...spec.chapters, ...spec.resources]) {
    const { mediaOverlayHref, href } = holder
    if (mediaOverlayHref === undefined || href === undefined) continue
    if (gone.has(mediaOverlayHref) || (!readers.has(href) && !fresh.some(({ file }) => file.href === mediaOverlayHref))) delete holder.mediaOverlayHref
  }
  return !spec.resources.some(isOverlay) ? null : total === undefined ? undefined : clockOf(total)
}

const holdersOf = (spec: EpubSpec, page: string): (ChapterSpec | ResourceSpec)[] => [...spec.chapters, ...(spec.resources ?? [])].filter(({ href }) => href === page)
const addressed = ({ start, end }: Attribute, href: string, base: string): Edit => ({ start, end, text: `"${escapeAttr(relativeTo(href, base))}"` })
const decode = (id: string): string => {
  try {
    return decodeURIComponent(id)
  } catch {
    return id
  }
}

/** Every address in an overlay. */
export function overlayLinks(source: string, href: string): string[] {
  const links: string[] = []
  const look = (voice: Voice) => {
    if (voice.text) links.push(voice.text.href)
    links.push(...voice.audio.map((audio) => audio.href))
    voice.inside.forEach(look)
  }
  const body = readOverlay(textOf(source), href)
  if (body) look(body)
  return links
}

// What a Kindle file says about its book.
import { decodeEntities } from '../../entities'
import type { WriteIdentifier, WriteMetadata, WritePerson } from '../../write/model'
import type { KindleHeader } from './header'
import { u32 } from './palm'
import { decode } from './text'

/** Languages by the number Windows gives them, for files that do not say it in words. */
const LANGUAGES: Record<number, string> = Object.fromEntries(
  ('1 ar,2 bg,3 ca,4 zh,5 cs,6 da,7 de,8 el,9 en,10 es,11 fi,12 fr,13 he,14 hu,15 is,16 it,17 ja,18 ko,19 nl,20 no,21 pl,22 pt,24 ro,25 ru,26 hr,27 sk,28 sq,29 sv,30 th,31 tr,' +
    '32 ur,33 id,34 uk,35 be,36 sl,37 et,38 lv,39 lt,41 fa,42 vi,43 hy,44 az,45 eu,47 mk,54 af,55 ka,57 hi,62 ms,63 kk,65 sw,69 bn,70 pa,71 gu,73 ta,74 te,75 kn,76 ml,78 mr,79 sa')
    .split(',')
    .map((entry) => entry.split(' ')),
)

/** No book has longer descriptions, or more authors or subjects. */
const MAX_VALUE = 100_000
const MAX_VALUES = 1000
/** The title is on every page. */
const MAX_TITLE = 1000

/** Not in the middle of a character. */
const cut = (text: string, length: number): string => (text.length <= length ? text : text.slice(0, length).replace(/[\ud800-\udbff]$/, ''))

/** Three languages share a number, and differ above it. */
const languageOf = (locale: number): string =>
  (locale & 0x3ff) === 26 ? ({ 0: 'hr', 1: 'hr', 4: 'hr', 5: 'bs', 8: 'bs' } as Record<number, string>)[(locale & 0xffff) >> 10] ?? 'sr' : (LANGUAGES[locale & 0x3ff] ?? 'und')
/** "en_US" is en-US, and "English" no language tag. */
function languageTag(language: string | undefined): string | undefined {
  const tag = language?.trim().replace(/[_\s]+/g, '-')
  return tag && /^[a-z]{2,3}(?:-[a-z\d]{1,8}){0,6}$/i.test(tag) ? tag : undefined
}

export function readMetadata(header: KindleHeader): { metadata: WriteMetadata; isFixedLayout: boolean; size?: { width: number; height: number } } {
  const texts = (type: number): string[] =>
    (header.exth.get(type) ?? []).slice(0, MAX_VALUES).map((value) => decodeEntities(cut(decode(value.subarray(0, MAX_VALUE), header.charset), MAX_VALUE - 4)).trim()).filter((value) => value !== '')
  const text = (type: number): string | undefined => texts(type)[0]

  const identifiers: WriteIdentifier[] = []
  const identify = (value: string | undefined, scheme?: string) => {
    if (value && !identifiers.some((known) => known.value === value)) identifiers.push(scheme ? { value, scheme } : { value })
  }
  const asin = text(113)
  identify(asin, /^B[\dA-Z]{9}$/.test(asin ?? '') ? 'ASIN' : undefined)
  for (const isbn of texts(104)) identify(isbn, 'ISBN')

  const size = /^([1-9]\d{1,4})\s*x\s*([1-9]\d{1,4})$/i.exec(text(126) ?? text(307) ?? '')
  const direction = `${text(527) ?? ''} ${text(525) ?? ''}`
  const metadata: WriteMetadata = {
    title: cut(text(503) ?? (decodeEntities(decode(header.title, header.charset)).trim() || 'Untitled'), MAX_TITLE),
    authors: texts(100).filter((name) => name !== 'Unknown').map(personOf), // so calibre says that there is none
    language: languageTag(text(524)) ?? languageOf(header.locale),
  }
  if (identifiers.length > 0) metadata.identifiers = identifiers
  const set = <K extends keyof WriteMetadata>(name: K, value: WriteMetadata[K] | undefined) => {
    if (value !== undefined && !(Array.isArray(value) && value.length === 0)) metadata[name] = value
  }
  set('publisher', text(101))
  set('description', text(103))
  set('subjects', [...new Set(texts(105).flatMap((subject) => subject.split(';')).map((subject) => subject.trim()).filter(Boolean))])
  // calibre writes "2010-02-23 00:00:00-03:00"
  const date = text(106)?.replace(/^(\d{4}-\d\d-\d\d) (?=\d\d:)/, '$1T')
  set('date', date?.startsWith('0101-') ? undefined : date) // and the year 101 for none
  // calibre names itself as the maker of the file
  set('contributors', texts(108).map((name) => (/^calibre \(/.test(name) ? { name, role: 'bkp' } : name)))
  set('rights', text(109))
  set('dublinCore', texts(112).length > 0 ? { source: texts(112) } : undefined)
  set('pageProgression', /\brtl\b|-rl\b/.test(direction) ? 'rtl' : undefined)
  return {
    metadata,
    isFixedLayout: text(122) === 'true',
    ...(size ? { size: { width: Number(size[1]), height: Number(size[2]) } } : {}),
  }
}

/** "Rowling, J. K." is how a name is sorted, not how it is written. But two names may
 *  have a comma between them, and a publisher its country: "Jane Doe, John Roe", "A Press, USA". */
function personOf(name: string): string | WritePerson {
  const [last, first, ...others] = name.split(',').map((part) => part.trim())
  if (!last || !first || others.length > 0 || /[;&]/.test(name) || last.split(' ').length > 3 || /^(?:jr|sr|ii|iii|iv|ph\.?\s?d|m\.?\s?d|inc|ltd|llc|esq)\b/i.test(first)) return name
  if ((/\s/.test(last) && /\s/.test(first) && !/(?:^|\s)\p{L}\./u.test(first)) || (/^\p{Lu}{2,}$/u.test(first) && /\p{Ll}/u.test(last))) return name
  return { name: `${first} ${last}`, fileAs: name }
}

/** A field that holds a number. */
export function numberIn(header: KindleHeader, type: number): number | undefined {
  const value = header.exth.get(type)?.[0]
  return value && value.length >= 4 ? u32(value, 0) : undefined
}

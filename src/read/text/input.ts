// Input normalization for text ingestion: bytes → string (BOM + UTF-8/UTF-16
// in-tree via decodeText/decodeUtf16; named legacy encodings via the platform
// TextDecoder; caller-supplied decode as the escape valve), then line-ending
// and BOM cleanup. See docs/PLAN-text-ingestion.md §3.5.
import { decodeText, decodeUtf16 } from '../../container'
import { invalidInput, SpineError } from '../../errors'
import { stripIllegalXml } from '../../write/escape'
import type { WarningCode } from '../../types'

/** One document, or an ordered list of named parts (the multi-file case). */
export type TextInput = string | Uint8Array | readonly TextPart[]

/** One file of several, as text or as bytes. Its name, usually a file name,
 *  gives untitled chapters a title and warnings their `path`. */
export type TextPart =
  | { name: string; text: string; bytes?: undefined; /** `normalizeText` was here already. */ isNormal?: boolean }
  | { name: string; bytes: Uint8Array; text?: undefined }

export interface DecodeOptions {
  /** Decode label for Uint8Array input (e.g. 'gb18030', 'shift-jis',
   *  'windows-1251'), resolved via the platform TextDecoder. A byte-order mark
   *  in the file wins over the label. BOM + UTF-8 and UTF-16 LE/BE are handled
   *  in-tree with no option needed. */
  encoding?: string
  /** Caller-supplied decoder for platforms whose TextDecoder lacks the
   *  encoding (Hermes, some edge runtimes) or for exotic charsets. Takes
   *  precedence over `encoding` resolution when provided. */
  decode?: (bytes: Uint8Array, encoding?: string) => string
}

/** A normalized part: decoded, newline-normalized, BOM-stripped. */
export interface NormalizedPart {
  name: string
  text: string
  /** Position in the caller's input, before empty parts are dropped. */
  index: number
}

export type Warn = (code: WarningCode, message: string, path?: string) => void

// Labels decoded in-tree, TextDecoder never required. WHATWG maps bare
// 'utf-16'/'unicode' to LE.
const UTF8_LABELS = new Set(['utf-8', 'utf8', 'unicode-1-1-utf-8'])
const UTF16LE_LABELS = new Set(['utf-16le', 'utf16le', 'utf-16', 'utf16', 'unicode'])
const UTF16BE_LABELS = new Set(['utf-16be', 'utf16be'])

/** Cross-realm-safe Uint8Array check (instanceof fails across realms, e.g.
 *  buffers created in another worker/iframe/vm context). */
function isBytes(v: unknown): v is Uint8Array {
  return Object.prototype.toString.call(v) === '[object Uint8Array]'
}

function hasUtf16Bom(b: Uint8Array): boolean {
  return b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))
}

const hasUtf8Bom = (b: Uint8Array): boolean => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf

/** Decode, and say so when the result shows the encoding was not right. */
function decodeBytes(bytes: Uint8Array, opts: DecodeOptions, path: string, warn: Warn): string {
  const text = decodeRaw(bytes, opts, path, warn)
  const lost = text.split('\ufffd').length - 1
  const nuls = text.split('\0').length - 1
  if (lost + nuls > 0) {
    warn(
      'lossy_decoding',
      `${lost + nuls} character(s) did not decode as ${opts.encoding ?? 'UTF-8'}; ` +
        `${nuls > lost ? 'the file looks like UTF-16 without a byte-order mark' : 'the file may use another encoding'} (see the encoding option)`,
      path,
    )
  }
  return text
}

function decodeRaw(bytes: Uint8Array, opts: DecodeOptions, path: string, warn: Warn): string {
  if (opts.decode) {
    const text: unknown = opts.decode(bytes, opts.encoding)
    return typeof text === 'string' ? text : invalidInput('decode must return a string')
  }
  const label = opts.encoding?.trim().toLowerCase() ?? ''
  const isUtf16Label = UTF16LE_LABELS.has(label) || UTF16BE_LABELS.has(label)
  // A half code unit at the end of UTF-16 input is silently unrepresentable;
  // surface it instead of quietly shortening the text.
  if ((isUtf16Label || hasUtf16Bom(bytes)) && bytes.length % 2 !== 0) {
    warn('truncated_utf16', 'odd byte length; the trailing byte was dropped', path)
  }
  // The file's own mark beats a label, which often covers a whole batch.
  if (hasUtf16Bom(bytes) || hasUtf8Bom(bytes)) return decodeText(bytes)
  if (isUtf16Label) {
    // In-tree, TextDecoder-free
    return decodeUtf16(bytes, UTF16LE_LABELS.has(label), 0)
  }
  // letters of UTF-8 are never 0; in UTF-16 one half of each Latin letter and line end is
  if (label === '') {
    // `一` and the wide space of Chinese have their 0 on the other side: line ends and spaces tell more
    const blanks = [0, 0]
    const isBlank = (byte: number | undefined) => byte === 0x0a || byte === 0x0d || byte === 0x20
    const nuls = [0, 0]
    for (let i = bytes.indexOf(0), n = 0; i !== -1 && n < 10_000; i = bytes.indexOf(0, i + 1), n++) {
      nuls[i % 2]++
      if (isBlank(bytes[i % 2 === 0 ? i + 1 : i - 1])) blanks[i % 2]++
    }
    if (Math.max(...blanks) > 2 && Math.min(...blanks) * 10 < Math.max(...blanks)) return decodeUtf16(bytes, blanks[1] > blanks[0], 0)
    const [even, odd] = nuls
    if (Math.max(even, odd) > 1 && Math.min(even, odd) * 50 < Math.max(even, odd) && (even + odd) * 500 > Math.min(bytes.length, 10_000)) return decodeUtf16(bytes, odd > even, 0)
  }
  if (label === '' || UTF8_LABELS.has(label)) return decodeText(bytes)
  if (typeof TextDecoder !== 'function') {
    throw new SpineError(
      'unsupported_encoding',
      `encoding "${opts.encoding}" requested but this platform has no TextDecoder (${path})`,
    )
  }
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(label)
  } catch (cause) {
    throw new SpineError(
      'unsupported_encoding',
      `encoding "${opts.encoding}" is not one that this platform knows (${path})`,
      { cause },
    )
  }
  return decoder.decode(bytes)
}

/** Strip a leading BOM (survives fs reads of UTF-8 strings and caller-supplied
 *  decoders) and characters no EPUB can hold (a DOS file's closing Ctrl-Z), and
 *  normalize \r\n / lone \r to \n. Clean LF-only input (the common case)
 *  returns the same string — no scan-and-copy for nothing. */
export function normalizeText(text: string): string {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  // all of the below at once, which few texts have any of
  if (!/[\0-\x08\v\f\x0e-\x1f\x85\u200b\u2028\u2029\u2060\ufeff\ufffe\uffff]/.test(text)) return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
  // line ends of other systems, and what separated fields on old ones
  if (/[\u0085\u2028\u2029\u001c-\u001f]/.test(text)) text = text.replace(/[\u0085\u2028\u2029]/g, '\n').replace(/[\u001c-\u001f]/g, ' ')
  if (/[\v\f]/.test(text)) text = text.replace(/\v/g, '\n').replace(/([^\n\r])\f(?=[^\n\r])/g, '$1\n\n')
  text = stripIllegalXml(text)
  if (text.includes('\r')) text = text.replace(/\r\n?/g, '\n')
  // spaces without width that hide a blank line or the start of a heading
  return /[\u200b\u2060\ufeff]/.test(text) ? text.replace(/(^|\n)[\u200b\u2060\ufeff]+/g, '$1') : text
}

const hasContent = (text: string): boolean => /\S/.test(text)

/** Resolve any TextInput shape into decoded, normalized parts. Throws
 *  `empty_input` when there is no content at all and `invalid_input` for
 *  malformed part entries. */
export function normalizeInput(input: TextInput, opts: DecodeOptions, warn: Warn): NormalizedPart[] {
  if (typeof input === 'string') {
    const text = normalizeText(input)
    if (!hasContent(text)) throw new SpineError('empty_input', 'empty input')
    return [{ name: '', text, index: 0 }]
  }
  if (isBytes(input)) {
    if (input.byteLength === 0) throw new SpineError('empty_input', 'empty input')
    const text = normalizeText(decodeBytes(input, opts, 'input', warn))
    if (!hasContent(text)) throw new SpineError('empty_input', 'empty input')
    return [{ name: '', text, index: 0 }]
  }
  if (!Array.isArray(input)) {
    throw new SpineError('invalid_input', 'input must be a string, Uint8Array, or array of parts')
  }
  if (input.length === 0) throw new SpineError('empty_input', 'empty input')
  const parts: NormalizedPart[] = []
  for (let i = 0; i < input.length; i++) {
    const part = input[i]
    const path = part?.name || `parts[${i}]`
    if (!part || typeof part !== 'object') {
      throw new SpineError('invalid_input', `part ${path} must be an object`)
    }
    if (typeof part.name !== 'string' || part.name === '') {
      throw new SpineError('invalid_input', `part ${path} needs a non-empty name`)
    }
    if (part.text !== undefined && part.bytes !== undefined) {
      throw new SpineError('invalid_input', `part ${path} has both text and bytes; supply one`)
    }
    let text: string
    if (typeof part.text === 'string') {
      text = part.text
    } else if (isBytes(part.bytes)) {
      text = decodeBytes(part.bytes, opts, path, warn)
    } else {
      throw new SpineError('invalid_input', `part ${path} needs text or bytes`)
    }
    parts.push({ name: part.name, text: part.isNormal ? text : normalizeText(text), index: i })
  }
  if (!parts.some((p) => hasContent(p.text))) throw new SpineError('empty_input', 'empty input')
  return parts
}

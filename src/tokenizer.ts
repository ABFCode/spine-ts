// Streaming HTML/XML tokenizer. Emits start/text/end events — the same
// event shape the block/nav state machines were built on. It follows WHATWG
// tokenizer behavior (tags, attributes, character references, comments,
// doctype, rawtext/RCDATA elements; CDATA in XML mode) and recovers from
// malformed input instead of failing. Conformance is checked against the
// html5lib tokenizer suite in test/tokenizer.test.ts.
import { decodeEntities } from './entities'

export interface TokenSink {
  startTag(name: string, attrs: Record<string, string>, selfClosing: boolean): void
  endTag(name: string): void
  text(data: string): void
  comment?(data: string): void
  doctype?(name: string | null, publicId: string | null, systemId: string | null, forceQuirks: boolean): void
}

export interface TokenizeOptions {
  /**
   * XML mode: names keep their case, CDATA sections become text, and no
   * rawtext content model is applied.
   */
  xml?: boolean
  /** Read CDATA sections as text, as XHTML does. Always on in XML mode. */
  cdata?: boolean
  /** Give the names of tags and attributes as written, as always in XML mode. */
  keepCase?: boolean
  /** @internal Told, before each event, where its tag or text stands in the source, with line ends as `\n`. */
  at?: { from: number; to: number }
}

// Content of these elements is raw text: no tags, no character references.
const RAWTEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes'])
// RCDATA: no tags, but character references apply.
const RCDATA = new Set(['title', 'textarea'])

// Case-insensitive end-tag finders, searched against the ORIGINAL source.
// Offsets from `source.toLowerCase()` are not valid in `source`: 'İ' (U+0130)
// lowercases to two code units, shifting everything after it. Without the `u`
// flag, `i` never folds a non-ASCII character onto an ASCII one.
const RAW_END = new Map([...RAWTEXT, ...RCDATA].map((name) => [name, new RegExp('</' + name, 'gi')]))

const NUL = String.fromCharCode(0)
const REPLACEMENT = String.fromCharCode(0xfffd)


function isWs(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 12
}

function isLetter(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

const COMMENT_END = /--!?>/g

export function tokenize(source: string, sink: TokenSink, opts?: TokenizeOptions): void {
  const xml = opts?.xml === true
  const keepCase = xml || opts?.keepCase === true
  // Input preprocessing: normalize CRLF / lone CR to LF.
  if (source.includes('\r')) source = source.replace(/\r\n?/g, '\n')
  const n = source.length
  const at = opts?.at
  let i = 0
  /** Where the name that was read last ends. */
  let afterName = 0
  // asked once for the whole source, not for each piece of it
  const hasNul = source.includes(NUL)
  const hasReferences = source.includes('&')
  const fixNul = (s: string): string => (hasNul ? s.split(NUL).join(REPLACEMENT) : s)

  const emitText = (raw: string, decode: boolean, from: number) => {
    if (raw === '') return
    if (at) [at.from, at.to] = [from, from + raw.length]
    sink.text(decode && hasReferences ? decodeEntities(raw, false, xml) : raw)
  }

  while (i < n) {
    const lt = source.charCodeAt(i) === 60 ? i : source.indexOf('<', i) // often right here
    if (lt === -1) {
      emitText(source.slice(i), true, i)
      break
    }
    if (lt > i) emitText(source.slice(i, lt), true, i)
    i = lt

    const next = i + 1 < n ? source.charCodeAt(i + 1) : -1
    if (next === 47 /* / */) {
      i = readEndTag(i)
    } else if (isLetter(next)) {
      i = readStartTag(i)
    } else if (next === 33 /* ! */) {
      i = readMarkupDeclaration(i)
    } else if (next === 63 /* ? */) {
      i = readBogus(i + 1) // <? ... > processing instruction (bogus comment)
    } else {
      // lone '<': literal text
      emitText('<', false, i)
      i++
    }
  }

  function readName(from: number): string {
    let j = from
    let isLower = true // most are, and `toLowerCase` takes longer than to look
    while (j < n) {
      const c = source.charCodeAt(j)
      if (c < 97 || c > 122) {
        if (isWs(c) || c === 47 || c === 62) break
        if ((c >= 65 && c <= 90) || c > 127) isLower = false
      }
      j++
    }
    afterName = j
    const raw = fixNul(source.slice(from, j))
    return keepCase || isLower ? raw : raw.toLowerCase()
  }

  function readEndTag(from: number): number {
    const start = from + 2
    if (start >= n) {
      emitText('</', false, from)
      return n
    }
    if (!isLetter(source.charCodeAt(start))) {
      // '</>' is dropped; '</ ...' is a bogus comment
      if (source.charCodeAt(start) === 62) return start + 1
      return readBogus(start)
    }
    const name = readName(start)
    const gt = source.charCodeAt(afterName) === 62 ? afterName : source.indexOf('>', afterName)
    if (gt === -1) return n // EOF inside tag: emit nothing
    if (at) [at.from, at.to] = [from, gt + 1]
    sink.endTag(name)
    return gt + 1
  }

  function readStartTag(from: number): number {
    const name = readName(from + 1)
    const attrs: Record<string, string> = {}
    let j = afterName
    let selfClosing = false
    let closed = false

    while (j < n) {
      // skip whitespace and stray '/'
      while (j < n) {
        const c = source.charCodeAt(j)
        if (isWs(c)) {
          j++
        } else if (c === 47) {
          if (j + 1 < n && source.charCodeAt(j + 1) === 62) {
            selfClosing = true
            closed = true
            j += 2
            break
          }
          j++
        } else {
          break
        }
      }
      if (closed || j >= n) break
      if (source.charCodeAt(j) === 62) {
        closed = true
        j++
        break
      }

      // attribute name; a leading '=' is consumed into the name (spec:
      // unexpected-equals-sign-before-attribute-name)
      let nameEnd = j
      let isLower = true
      if (nameEnd < n && source.charCodeAt(nameEnd) === 61) nameEnd++
      while (nameEnd < n) {
        const c = source.charCodeAt(nameEnd)
        if (c < 97 || c > 122) {
          if (isWs(c) || c === 61 || c === 47 || c === 62) break
          if ((c >= 65 && c <= 90) || c > 127) isLower = false
        }
        nameEnd++
      }
      let attrName = fixNul(source.slice(j, nameEnd))
      if (!keepCase && !isLower) attrName = attrName.toLowerCase()
      j = nameEnd
      while (j < n && isWs(source.charCodeAt(j))) j++

      let value = ''
      if (j < n && source.charCodeAt(j) === 61 /* = */) {
        j++
        while (j < n && isWs(source.charCodeAt(j))) j++
        if (j < n) {
          const q = source.charCodeAt(j)
          if (q === 34 || q === 39) {
            const end = source.indexOf(q === 34 ? '"' : "'", j + 1)
            if (end === -1) {
              // EOF in attribute value: no token
              return n
            }
            value = source.slice(j + 1, end)
            j = end + 1
          } else {
            let end = j
            while (end < n) {
              const c = source.charCodeAt(end)
              if (isWs(c) || c === 62) break
              end++
            }
            value = source.slice(j, end)
            j = end
          }
          value = fixNul(value)
          if (hasReferences && value.includes('&')) value = decodeEntities(value, true, xml)
        }
      }
      if (attrName !== '' && attrs[attrName] === undefined) attrs[attrName] = value
    }

    if (!closed) return n // EOF inside tag: emit nothing

    if (at) [at.from, at.to] = [from, j]
    sink.startTag(name, attrs, selfClosing)

    if (xml || selfClosing) return j
    const kind = keepCase ? name.toLowerCase() : name
    return RAWTEXT.has(kind) || RCDATA.has(kind) ? readRawContent(j, name, RCDATA.has(kind)) : j
  }

  function readRawContent(from: number, name: string, decode: boolean): number {
    // scan for </name followed by whitespace, '/', or '>'
    const endTag = RAW_END.get(name.toLowerCase())!
    endTag.lastIndex = from
    for (let m = endTag.exec(source); m; m = endTag.exec(source)) {
      const close = m.index
      const after = endTag.lastIndex
      const c = after < n ? source.charCodeAt(after) : -1
      if (c === -1 || isWs(c) || c === 47 || c === 62) {
        emitText(source.slice(from, close), decode, from)
        const gt = source.indexOf('>', after)
        const end = gt === -1 ? n : gt + 1
        if (at) [at.from, at.to] = [close, end]
        sink.endTag(name)
        return end
      }
    }
    emitText(source.slice(from), decode, from)
    return n
  }

  function readMarkupDeclaration(from: number): number {
    // from points at '<'; from+1 is '!'
    if (source.startsWith('--', from + 2)) {
      return readComment(from + 4)
    }
    if (source.startsWith('[CDATA[', from + 2)) {
      if (xml || opts?.cdata) {
        const end = source.indexOf(']]>', from + 9)
        emitText(source.slice(from + 9, end === -1 ? n : end), false, from + 9)
        return end === -1 ? n : end + 3
      }
      // HTML: bogus comment up to the first '>'
      return readBogus(from + 2)
    }
    if (source.slice(from + 2, from + 9).toLowerCase() === 'doctype') {
      return readDoctype(from + 9)
    }
    return readBogus(from + 2)
  }

  // `from` points just past '<!--'. What the WHATWG comment states come to.
  function readComment(from: number): number {
    const emit = (data: string) => sink.comment?.(fixNul(data))
    const empty = source.startsWith('>', from) ? 1 : source.startsWith('->', from) ? 2 : 0
    if (empty > 0) {
      emit('')
      return from + empty
    }
    COMMENT_END.lastIndex = from
    const end = COMMENT_END.exec(source)
    emit(end ? source.slice(from, end.index) : source.slice(from).replace(/--!?$|-$/, ''))
    return end ? end.index + end[0].length : n
  }

  // WHATWG doctype states. `from` points just past 'doctype'.
  function readDoctype(from: number): number {
    let j = from
    let name: string | null = null
    let publicId: string | null = null
    let systemId: string | null = null
    let quirks = false

    const emit = (ret: number): number => {
      sink.doctype?.(name, publicId, systemId, quirks)
      return ret
    }
    const skipWs = () => {
      while (j < n && isWs(source.charCodeAt(j))) j++
    }

    skipWs()
    if (j >= n) {
      quirks = true
      return emit(n)
    }
    if (source.charCodeAt(j) === 62) {
      quirks = true
      return emit(j + 1)
    }

    // doctype name
    let nameEnd = j
    while (nameEnd < n) {
      const c = source.charCodeAt(nameEnd)
      if (isWs(c) || c === 62) break
      nameEnd++
    }
    name = fixNul(source.slice(j, nameEnd))
    if (!xml) name = name.toLowerCase()
    j = nameEnd
    if (j >= n) {
      quirks = true
      return emit(n)
    }
    skipWs()
    if (j >= n) {
      quirks = true
      return emit(n)
    }
    if (source.charCodeAt(j) === 62) return emit(j + 1)

    // PUBLIC / SYSTEM keyword
    const keyword = source.slice(j, j + 6).toUpperCase()
    const readQuoted = (): string | null => {
      // returns null when there is no quote at j
      const q = source.charCodeAt(j)
      if (q !== 34 && q !== 39) return null
      let end = j + 1
      while (end < n) {
        const c = source.charCodeAt(end)
        if (c === q || c === 62) break
        end++
      }
      const value = fixNul(source.slice(j + 1, end))
      if (end >= n) {
        j = n
        quirks = true
      } else if (source.charCodeAt(end) === 62) {
        j = end // abrupt: '>' closes the doctype
        quirks = true
      } else {
        j = end + 1
      }
      return value
    }
    const bogusToGt = (setQuirks: boolean): number => {
      if (setQuirks) quirks = true
      const gt = source.indexOf('>', j)
      return emit(gt === -1 ? n : gt + 1)
    }

    if (keyword === 'PUBLIC') {
      j += 6
      skipWs()
      if (j >= n) {
        quirks = true
        return emit(n)
      }
      const pub = readQuoted()
      if (pub === null) return bogusToGt(true)
      publicId = pub
      if (j >= n) {
        quirks = true
        return emit(n)
      }
      if (source.charCodeAt(j) === 62) return emit(j + 1)
      skipWs()
      if (j >= n) {
        quirks = true
        return emit(n)
      }
      if (source.charCodeAt(j) === 62) return emit(j + 1)
      const sys = readQuoted()
      if (sys === null) return bogusToGt(true)
      systemId = sys
    } else if (keyword === 'SYSTEM') {
      j += 6
      skipWs()
      if (j >= n) {
        quirks = true
        return emit(n)
      }
      const sys = readQuoted()
      if (sys === null) return bogusToGt(true)
      systemId = sys
    } else {
      return bogusToGt(true)
    }

    // after system id
    if (j >= n) {
      quirks = true
      return emit(n)
    }
    if (source.charCodeAt(j) === 62) return emit(j + 1)
    skipWs()
    if (j >= n) {
      quirks = true
      return emit(n)
    }
    if (source.charCodeAt(j) === 62) return emit(j + 1)
    // junk after system id: bogus but NOT quirks
    const gt = source.indexOf('>', j)
    return emit(gt === -1 ? n : gt + 1)
  }

  function readBogus(from: number): number {
    const gt = source.indexOf('>', from)
    sink.comment?.(fixNul(source.slice(from, gt === -1 ? n : gt)))
    return gt === -1 ? n : gt + 1
  }
}

// Void elements never produce end tags in HTML; the DOM-walk emitted a
// matching end event for them, so the adapter synthesizes one.
export const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/**
 * Drive a start/text/end event machine from HTML source, synthesizing end
 * events for void and self-closed elements (matching a DOM pre-order walk).
 */
export function walkHtml(
  source: string,
  events: {
    onStart(tag: string, attrs: Record<string, string>): void
    onEnd(tag: string): void
    onText(raw: string): void
  },
): void {
  tokenize(source, {
    startTag(name, attrs, selfClosing) {
      events.onStart(name, attrs)
      if (selfClosing || VOID_ELEMENTS.has(name)) events.onEnd(name)
    },
    endTag(name) {
      events.onEnd(name)
    },
    text(data) {
      events.onText(data)
    },
  }, { cdata: true })
}

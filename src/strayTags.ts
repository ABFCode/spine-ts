// "<Glory of Heaven>" and "<Level Up!>" are words of a story, not markup, but
// a parser takes them for elements and drops them. Readers show nothing either,
// or refuse the page; the words are still part of the book.

export const ELEMENTS: ReadonlySet<string> = new Set(
  ('a abbr acronym address applet area article aside audio b base basefont bdi bdo big blink blockquote body br ' +
    'button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em ' +
    'embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i ' +
    'iframe image img input ins kbd label legend li link main map mark marquee math menu meta meter nav nobr noembed ' +
    'noframes noscript object ol optgroup option output p param picture plaintext pre progress q rb rp rt rtc ruby s ' +
    'samp script search section select slot small source span strike strong style sub summary sup svg table tbody td ' +
    'template textarea tfoot th thead time title tr track tt u ul var video wbr xmp ' +
    'bgsound isindex keygen layer listing multicol nextid spacer').split(' '),
)

/** What stands in these shows only where a drawing uses it. */
export const UNDRAWN: ReadonlySet<string> = new Set(['defs', 'symbol', 'pattern', 'mask', 'marker', 'clippath'])

/** Words in brackets are a phrase, not a page. */
const MAX_WORDS = 1000

/** Could this start tag be words? Cheap, to find the few pages worth a second look. */
export function mayBeWords(tag: string, attrs: Record<string, string>, isElement = ELEMENTS.has(tag)): boolean {
  let isBare = true
  for (const name in attrs) {
    if (attrs[name] !== '') return false
    isBare = false
  }
  if (isElement) return !isBare // "<S Rank>"
  return !/:./.test(tag) // a namespace prefix; but "<Rage: 10>" is words
}

// Their content is text already.
const RAW = /^(?:script|style|xmp|iframe|noembed|noframes|title|textarea)$/i
/** Attributes that are never words of a story. */
const ATTRIBUTE = /^(?:xmlns|id|hidden|style|lang|title|class|name|type|value|data|alt|src|href|width|height|data-.*)$/i
/** The attributes of HTML; pages may leave them empty or without a value. */
const HTML_ATTRIBUTES = new Set(
  ('abbr accept accesskey action align alink allow alt archive async autocomplete autofocus autoplay axis background ' +
    'behavior bgcolor border bordercolor cellpadding cellspacing char charoff charset checked cite class classid clear ' +
    'code codebase codetype color cols colspan compact content contenteditable controls coords data datetime declare ' +
    'default defer dir direction dirname disabled draggable enctype face for form frame frameborder headers height ' +
    'hidden high href hreflang hspace id ismap itemid itemprop itemref itemscope itemtype kind label lang language ' +
    'link list longdesc loop low lowsrc marginheight marginwidth max maxlength media method min multiple muted name ' +
    'nohref noresize noshade novalidate nowrap object open optimum pattern placeholder poster preload profile prompt ' +
    'readonly rel required rev reversed role rows rowspan rules sandbox scheme scope scrolling selected shape size ' +
    'sizes span spellcheck src srcdoc srclang srcset standby start step style summary tabindex target text title ' +
    'translate type usemap valign value valuetype version vlink vspace width wrap xmlns').split(' '),
)
/** The ones that are written without a value on purpose. */
const BARE = /^(?:nowrap|noshade|compact|selected|checked|disabled|readonly|required|multiple|hidden|ismap|autofocus|controls|reversed)$/i

/** Where a tag ends, past any `>` inside a quoted value. */
function tagEnd(source: string, from: number): number {
  const stop = /[>"']/g
  stop.lastIndex = from
  for (let m = stop.exec(source); m; m = stop.exec(source)) {
    if (m[0] === '>') return m.index + 1
    if (source[m.index - 1] !== '=') continue
    const close = source.indexOf(m[0], m.index + 1)
    if (close === -1) break
    stop.lastIndex = close + 1
  }
  return source.length
}

/** What a short tag holds; empty if it does not end. */
function insideOf(source: string, at: number): string {
  const end = source.slice(at, at + MAX_WORDS).search(/>|(?!^)</)
  return end !== -1 && source[at + end] === '>' ? source.slice(at + 1, at + end) : ''
}

/** The words of an unknown tag, or undefined if it is an element after all. */
function wordsOf(name: string, inside: string, closed: ReadonlySet<string>): string | undefined {
  const isClosed = closed.has(name.toLowerCase())
  if (/:./.test(name) || (name.includes('-') && isClosed)) return undefined
  const rest = inside.slice(name.length)
  if (rest.includes('=')) {
    // what an XML tool makes of it: <glory of="" heaven="">
    const parts = rest.split(/\s+/).filter((part) => part !== '' && part !== '/')
    const words = parts.map((part) => /^([^="']+)=(?:""|'')\/?$/.exec(part)?.[1])
    const isMarkup = words.some((word) => word === undefined || /^xmlns$/i.test(word)) || words.every((word) => ATTRIBUTE.test(word!))
    return isMarkup ? undefined : [name, ...words].join(' ')
  }
  // real but unknown: <pagebreak/>, <Break/>, <lettrine>T</lettrine>
  if (/[\p{L}\p{N}]/u.test(rest)) return inside
  return /^\p{Lu}/u.test(name) && !isClosed && !rest.includes('/') ? inside : undefined
}

/** "one of the <top>, the queen" as an XML tool leaves it: `<top>, the queen</top></p>`.
 *  A space or mark behind the word is what shows it: few elements begin so, but for the
 *  line breaks and page numbers of some.
 *  `ends`: where the next end tag of each name is. */
function isLostWord(name: string, source: string, after: number, closed: ReadonlySet<string>, ends: Map<string, number>): boolean {
  if (!closed.has(name) || !/^\p{Ll}[\p{L}'’]*$/u.test(name)) return false
  const lead = source.slice(Math.max(0, after - name.length - 22), after - name.length - 2).trimEnd()
  const isInSentence = lead !== '' && !lead.endsWith('>')
  if (!/^ [^\s<\d]/.test(source.slice(after, after + 2)) && !(isInSentence && /[,.;:!?…)\]*`”’"']/.test(source[after] ?? ''))) return false
  let end = ends.get(name) ?? -2
  if (end !== -1 && end < after) ends.set(name, (end = source.indexOf(`</${name}>`, after)))
  if (end < 0 || end - after > 10_000) return false // no paragraph is longer
  return !/\s/.test(source[end - 1]) && /^\s*<\//.test(source.slice(end + name.length + 3, end + name.length + 60))
}

/** "<S Rank>", "<Time Stop>": begins like an element of HTML, goes on in words. */
function isPhrase(name: string, inside: string, closed: ReadonlySet<string>): boolean {
  if (!/^\p{Lu}/u.test(name) || (name.length > 1 && closed.has(name))) return false // `</Div>`, spelled the same
  const words = inside.slice(name.length).split(/[\s=]+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
  const isAttribute = (word: string) => HTML_ATTRIBUTES.has(word.toLowerCase()) || /^(?:xml:|data-|aria-)/i.test(word)
  if (words.some((word) => !isAttribute(word))) return true
  // "<A Class>" and "<Link Start>", but not `<A CLASS>`, `<a class>` or `<B Class>x</B>`
  return words.length > 0 && !closed.has(name) && words.every((word) => /^\p{Lu}\p{Ll}/u.test(word) && !BARE.test(word))
}

/** Escape tags that are words; the rest of the source stays as it is. */
export function escapeWords(source: string): string {
  const closed = new Set<string>()
  for (const [, name] of source.matchAll(/<\/([^\s<>/]+)/g)) closed.add(name).add(name.toLowerCase())
  const tagName = /[a-z][^\s<>/=]*/iy
  const ends = new Map<string, number>()
  let out = ''
  let copied = 0
  let inGraphic = 0 // formulas and drawings have elements of their own
  for (let at = source.indexOf('<'); at !== -1; ) {
    let next = at + 1
    tagName.lastIndex = next
    const name = tagName.exec(source)?.[0]
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4)
      next = end === -1 ? source.length : end + 3
    } else if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at)
      next = end === -1 ? source.length : end + 3
    } else if (name === undefined) {
      if (inGraphic > 0 && /^<\/(?:math|svg)\s*>/i.test(source.slice(at, at + 40))) inGraphic--
    } else if (ELEMENTS.has(name.toLowerCase()) && !(inGraphic === 0 && isPhrase(name, insideOf(source, at), closed))) {
      next = tagEnd(source, tagName.lastIndex)
      if (/^(?:math|svg)$/i.test(name) && source[next - 2] !== '/') inGraphic++
      if (RAW.test(name) && source[next - 2] !== '/') {
        const close = new RegExp(`</${name}`, 'gi')
        close.lastIndex = next
        next = close.exec(source)?.index ?? source.length
      }
    } else if (inGraphic === 0) {
      const inside = insideOf(source, at)
      const words = inside && (wordsOf(name, inside, closed) ?? (inside === name && isLostWord(name, source, at + name.length + 2, closed, ends) ? name : undefined))
      if (words) {
        out += `${source.slice(copied, at)}&lt;${words}&gt;`
        copied = next = at + inside.length + 2
      }
    }
    at = source.indexOf('<', next)
  }
  return out + source.slice(copied)
}

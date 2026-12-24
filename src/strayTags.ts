// "<Glory of Heaven>" and "<Level Up!>" are words of a story, not markup, but
// a parser takes them for elements and drops them. Readers show nothing either,
// or refuse the page; the words are still part of the book.

const ELEMENTS = new Set(
  ('a abbr acronym address applet area article aside audio b base basefont bdi bdo big blink blockquote body br ' +
    'button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em ' +
    'embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i ' +
    'iframe image img input ins kbd label legend li link main map mark marquee math menu meta meter nav nobr noembed ' +
    'noframes noscript object ol optgroup option output p param picture plaintext pre progress q rb rp rt rtc ruby s ' +
    'samp script search section select slot small source span strike strong style sub summary sup svg table tbody td ' +
    'template textarea tfoot th thead time title tr track tt u ul var video wbr xmp').split(' '),
)

/** Could this start tag be words? Cheap, to find the few pages worth a second look. */
export function mayBeWords(tag: string, attrs: Record<string, string>): boolean {
  if (ELEMENTS.has(tag)) return false
  for (const name in attrs) if (attrs[name] !== '') return false
  return !/:./.test(tag) // a namespace prefix; but "<Rage: 10>" is words
}

/**
 * Escape tags that are words. Real but unknown elements (`<pagebreak/>`,
 * `<lettrine>T</lettrine>`) have values, no other words, or an end tag.
 */
export function escapeWords(source: string): string {
  const closed = new Set<string>()
  for (const [, name] of source.matchAll(/<\/([^\s<>/]+)/g)) closed.add(name.toLowerCase())
  let inGraphic = 0 // formulas and drawings have elements of their own
  return source.replace(/<([^<>]*)>/g, (whole, inside: string) => {
    if (/^(?:math|svg)(?![^\s/])/i.test(inside) && !inside.endsWith('/')) inGraphic++
    else if (inGraphic > 0 && /^\/(?:math|svg)\s*$/i.test(inside)) inGraphic--
    if (inGraphic > 0) return whole
    const name = /^[a-z][^\s/=]*/i.exec(inside)?.[0]
    if (!name || ELEMENTS.has(name.toLowerCase()) || /:./.test(name)) return whole
    const rest = inside.slice(name.length)
    if (rest.includes('=')) {
      // what an XML tool makes of it: <glory of="" heaven="">
      const words = rest.split(/\s+/).filter((word) => word !== '' && word !== '/')
      const empty = words.map((word) => /^([^="']+)=(?:""|'')\/?$/.exec(word)?.[1])
      return name.includes('-') || empty.includes(undefined) ? whole : `&lt;${[name, ...empty].join(' ')}&gt;`
    }
    // real but unknown: <pagebreak/>, <lettrine>T</lettrine>
    const isWords = /[\p{L}\p{N}]/u.test(rest) || (/^\p{Lu}/u.test(name) && !closed.has(name.toLowerCase()))
    return isWords ? `&lt;${inside}&gt;` : whole
  })
}

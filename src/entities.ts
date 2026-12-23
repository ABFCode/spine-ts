// Character-reference decoding. The named table is the full HTML4 entity set
// (252 names) — which is also exactly the set EPUB2's XHTML 1.1 DTD defines,
// so it is the ebook-relevant subset — plus the XML predefined five. Numeric
// references (dec/hex) always work; unknown named references stay literal.

const REPLACEMENT = String.fromCharCode(0xfffd)

// C1 control codepoints remap to windows-1252 per the WHATWG spec.
const C1_REMAP: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
}

function fromCodepoint(cp: number): string {
  if (cp === 0) return REPLACEMENT
  if (C1_REMAP[cp] !== undefined) return String.fromCodePoint(C1_REMAP[cp])
  if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return REPLACEMENT
  return String.fromCodePoint(cp)
}

// name -> codepoint(s). Multi-codepoint values are strings.
export const NAMED_ENTITIES: Record<string, string> = {}

function def(names: string, from: number): void {
  // consecutive codepoints starting at `from`
  let cp = from
  for (const name of names.split(' ')) {
    NAMED_ENTITIES[name] = String.fromCodePoint(cp)
    cp++
  }
}

function one(name: string, cp: number): void {
  NAMED_ENTITIES[name] = String.fromCodePoint(cp)
}

// XML predefined
one('amp', 38); one('lt', 60); one('gt', 62); one('quot', 34); one('apos', 39)

// Latin-1 (0x00A0-0x00FF, contiguous)
def(
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr ' +
    'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
    'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
    'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
    'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml ' +
    'eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml',
  0xa0,
)

// Latin Extended + ligatures
one('OElig', 0x152); one('oelig', 0x153); one('Scaron', 0x160); one('scaron', 0x161)
one('Yuml', 0x178); one('fnof', 0x192); one('circ', 0x2c6); one('tilde', 0x2dc)

// Greek
def('Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho', 0x391)
def('Sigma Tau Upsilon Phi Chi Psi Omega', 0x3a3)
def('alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega', 0x3b1)
one('thetasym', 0x3d1); one('upsih', 0x3d2); one('piv', 0x3d6)

// General punctuation
one('ensp', 0x2002); one('emsp', 0x2003); one('thinsp', 0x2009)
one('zwnj', 0x200c); one('zwj', 0x200d); one('lrm', 0x200e); one('rlm', 0x200f)
one('ndash', 0x2013); one('mdash', 0x2014)
one('lsquo', 0x2018); one('rsquo', 0x2019); one('sbquo', 0x201a)
one('ldquo', 0x201c); one('rdquo', 0x201d); one('bdquo', 0x201e)
one('dagger', 0x2020); one('Dagger', 0x2021); one('bull', 0x2022); one('hellip', 0x2026)
one('permil', 0x2030); one('prime', 0x2032); one('Prime', 0x2033)
one('lsaquo', 0x2039); one('rsaquo', 0x203a); one('oline', 0x203e); one('frasl', 0x2044)
one('euro', 0x20ac); one('image', 0x2111); one('weierp', 0x2118); one('real', 0x211c)
one('trade', 0x2122); one('alefsym', 0x2135)

// Arrows
one('larr', 0x2190); one('uarr', 0x2191); one('rarr', 0x2192); one('darr', 0x2193)
one('harr', 0x2194); one('crarr', 0x21b5)
one('lArr', 0x21d0); one('uArr', 0x21d1); one('rArr', 0x21d2); one('dArr', 0x21d3); one('hArr', 0x21d4)

// Math
one('forall', 0x2200); one('part', 0x2202); one('exist', 0x2203); one('empty', 0x2205)
one('nabla', 0x2207); one('isin', 0x2208); one('notin', 0x2209); one('ni', 0x220b)
one('prod', 0x220f); one('sum', 0x2211); one('minus', 0x2212); one('lowast', 0x2217)
one('radic', 0x221a); one('prop', 0x221d); one('infin', 0x221e); one('ang', 0x2220)
one('and', 0x2227); one('or', 0x2228); one('cap', 0x2229); one('cup', 0x222a); one('int', 0x222b)
one('there4', 0x2234); one('sim', 0x223c); one('cong', 0x2245); one('asymp', 0x2248)
one('ne', 0x2260); one('equiv', 0x2261); one('le', 0x2264); one('ge', 0x2265)
one('sub', 0x2282); one('sup', 0x2283); one('nsub', 0x2284); one('sube', 0x2286); one('supe', 0x2287)
one('oplus', 0x2295); one('otimes', 0x2297); one('perp', 0x22a5); one('sdot', 0x22c5)
one('lceil', 0x2308); one('rceil', 0x2309); one('lfloor', 0x230a); one('rfloor', 0x230b)
one('lang', 0x2329); one('rang', 0x232a); one('loz', 0x25ca)
one('spades', 0x2660); one('clubs', 0x2663); one('hearts', 0x2665); one('diams', 0x2666)

// Uppercase aliases that exist as distinct entities.
one('AMP', 38); one('LT', 60); one('GT', 62); one('QUOT', 34)
one('COPY', 169); one('REG', 174); one('TRADE', 0x2122)

// Names that may legally appear without a trailing semicolon (the WHATWG
// legacy list): the Latin-1 block plus the core uppercase/lowercase names.
// 'apos' and everything newer require the semicolon.
const LEGACY = new Set(['amp', 'AMP', 'lt', 'LT', 'gt', 'GT', 'quot', 'QUOT', 'COPY', 'REG'])
for (const name of Object.keys(NAMED_ENTITIES)) {
  const cp = NAMED_ENTITIES[name].codePointAt(0) ?? 0
  if (cp >= 0xa0 && cp <= 0xff) LEGACY.add(name) // Latin-1 block names
}

const MAX_NAME_LEN = 10 // longest name is 'thetasym'/'alefsym' + margin

/**
 * Decode character references in `s`. In attribute mode a legacy
 * (semicolon-less) named reference followed by '=' or an alphanumeric is
 * left literal, per spec. In XML mode there are no legacy forms at all —
 * every named reference requires its semicolon.
 */
export function decodeEntities(s: string, inAttribute = false, xmlStrict = false): string {
  const amp = s.indexOf('&')
  if (amp === -1) return s
  let out = s.slice(0, amp)
  let i = amp
  const n = s.length
  while (i < n) {
    const ch = s.charCodeAt(i)
    if (ch !== 38 /* & */) {
      const next = s.indexOf('&', i + 1)
      if (next === -1) {
        out += s.slice(i)
        break
      }
      out += s.slice(i, next)
      i = next
      continue
    }
    // numeric reference
    if (i + 2 < n && s[i + 1] === '#') {
      let j = i + 2
      let hex = false
      if (j < n && (s[j] === 'x' || s[j] === 'X')) {
        hex = true
        j++
      }
      let digits = ''
      while (j < n && isDigitOf(s.charCodeAt(j), hex)) {
        digits += s[j]
        j++
      }
      if (digits !== '') {
        const cp = parseInt(digits, hex ? 16 : 10)
        out += fromCodepoint(cp)
        if (j < n && s[j] === ';') j++
        i = j
        continue
      }
      out += '&'
      i++
      continue
    }
    // named reference: longest match wins
    let j = i + 1
    let name = ''
    while (j < n && j - i - 1 < MAX_NAME_LEN + 1) {
      const c = s.charCodeAt(j)
      const alnum = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
      if (!alnum) break
      name += s[j]
      j++
    }
    if (name === '') {
      out += '&'
      i++
      continue
    }
    const hasSemi = j < n && s[j] === ';'
    if (hasSemi && Object.hasOwn(NAMED_ENTITIES, name)) {
      out += NAMED_ENTITIES[name]
      i = j + 1
      continue
    }
    // legacy: longest prefix of `name` that is in the legacy set
    let matched = ''
    if (!xmlStrict) {
      for (let len = Math.min(name.length, MAX_NAME_LEN); len >= 2; len--) {
        const prefix = name.slice(0, len)
        if (LEGACY.has(prefix)) {
          matched = prefix
          break
        }
      }
    }
    if (matched !== '') {
      const after = i + 1 + matched.length
      const afterCh = after < n ? s.charCodeAt(after) : -1
      const blockLegacy =
        inAttribute &&
        (afterCh === 61 /* = */ ||
          (afterCh >= 48 && afterCh <= 57) ||
          (afterCh >= 65 && afterCh <= 90) ||
          (afterCh >= 97 && afterCh <= 122))
      if (!blockLegacy) {
        out += NAMED_ENTITIES[matched]
        i = after
        continue
      }
    }
    out += '&'
    i++
  }
  return out
}

function isDigitOf(c: number, hex: boolean): boolean {
  if (c >= 48 && c <= 57) return true
  if (!hex) return false
  return (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
}

const NAMED_REF = /&([a-zA-Z][a-zA-Z0-9]*);/g

/**
 * Names used as `&name;` in `source` that are not in the shipped table
 * (they will render literally). Deduplicated, in order of first appearance.
 * Used to surface a warning — not part of the decode hot path.
 */
export function findUnknownEntities(source: string): string[] {
  if (!source.includes('&')) return []
  const out: string[] = []
  const seen = new Set<string>()
  let m: RegExpExecArray | null
  NAMED_REF.lastIndex = 0
  while ((m = NAMED_REF.exec(source)) !== null) {
    const name = m[1]
    if (!Object.hasOwn(NAMED_ENTITIES, name) && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

// Chapters in languages without rules of their own, and Chinese, Japanese and
// Korean words that also have other uses. Most of these words are ordinary ones
// ("Глава семьи" is the head of a family, باب a door), so one is believed only in
// a book that counts with it: 1, 2, 3, in digits, numerals, or words.

import { ROMAN } from './headingWords'

/** Lower case, without accents, vowel points, and other ways to write one letter. */
export const foldAll = (text: string): string =>
  text.normalize('NFKD').replace(/[\p{M}\u0640]/gu, '').normalize('NFC').toLowerCase().replace(/ς/g, 'σ').replace(/[ىی]/g, 'ي').replace(/ک/g, 'ك').replace(/\u200c/g, ' ')

/** All that is more than a small or capital letter: not plain letters, most of Greek,
 *  Russian, and Chinese, dashes, and quotation marks. `Σ` is, as it has two small ones. */
const CHANGING =
  /[^\0-\x7f\xa1-\xa7\xab\xb7\xbb\xbf\u0391-\u03a1\u03a4-\u03a9\u03b1-\u03c1\u03c3-\u03c9\u0410-\u0418\u041a-\u0438\u043a-\u044f\u0454-\u0456\u2012-\u2016\u2018-\u2023\u3001\u3002\u4e00-\u9fff]/g
const MAY_CHANGE = new RegExp(CHANGING.source)

const folded = new Map<string, string>()
function foldLetter(letter: string): string {
  let is = folded.get(letter)
  if (is === undefined) folded.set(letter, (is = foldAll(letter)))
  return is
}

/** `foldAll`, for the many lines of a book. In these alphabets few letters change, and
 *  without its marks none joins the next, so those few can be looked up one by one. */
export const fold = (text: string): string =>
  /[^\0-\u052f\u1e00-\u2fff\u3001\u3002\u4e00-\u9fff]/.test(text) ? foldAll(text) : text.replace(CHANGING, foldLetter).toLowerCase()

/** Words for a chapter, a part, or an act; then how "first", "second", and "third" begin. */
const LANGUAGES: readonly (readonly [string, string, string, string])[] = [
  ['глава|раздел|розділ|раздзел|поглавље|поглавје|действие|явление|дія|часть|частина|част|книга|том', 'перв|перш|първ|прв', 'втор|друг', 'трет|трећ'],
  ['rozdział|kapitola|poglavlje|poglavje|część|část|časť|dějství|jednání|akt|księga|kniha', 'pierwsz|prvn|prv', 'drug|druh', 'trzeci|třet|tret|treć'],
  ['fejezet|rész|felvonás|jelenet|kötet', 'első', 'második', 'harmadik'],
  ['luku|osa|näytös|kirja|peatükk', 'ensimmäi|esime', 'toinen|teine', 'kolmas'],
  ['nodaļa|daļa|skyrius|dalis|knyga', 'pirm', 'antr|otr', 'treč|treš'],
  ['capitolul|partea|actul|cartea', 'întâi|prim|intii', 'doi|doua', 'trei'],
  ['bölüm|kısım|kisim|perde|kitap', 'birinci|bir|ilk', 'ikinci|iki', 'üçüncü|üç'],
  ['κεφάλαιο|κεφάλαιον|μέρος|σκηνή|πράξις|πράξη|τόμος|βιβλίο|βιβλίον', 'πρωτ', 'δευτερ', 'τριτ'],
  ['chương|hồi|phần|quyển', 'một|nhất', 'hai|nhì', 'ba'],
  ['bab|bagian', 'satu|pertama|kesatu', 'dua|kedua', 'tiga|ketiga'],
  ['الفصل|الباب|الجزء|القسم|فصل|باب|بخش', 'الاول|اول|يكم', 'الثان|دوم|ثاني', 'الثالث|سوم|ثالث'],
  ['פרק|חלק|מערכה|שער', 'ראשו', 'שני', 'שליש'],
  ['अध्याय|भाग|परिच्छेद', 'एक|पहल|प्रथम', 'दो|दूसर|द्वितीय', 'तीन|तीसर|तृतीय'],
  ['บทที่|ตอนที่|ภาคที่', 'หนึ่ง', 'สอง', 'สาม'],
  ['kapittel|kapitlet|kapitel|handling|akt|del|delen', 'første|första|förste', 'anden|andre|andra|annet', 'tredje'],
  ['akt|aufzug|teil|buch', 'erste', 'zweite', 'dritte'],
  ['ĉapitro|akto|parto|libro', 'unua', 'dua', 'tria'],
  ['caput|liber|pars|actus', 'prim', 'secund', 'terti'],
  ['hoofdstuk|deel|bedrijf|boek', 'eerste', 'tweede', 'derde'],
  ['chapitre|partie|acte|livre', 'premi', 'deuxi|second', 'troisi'],
  ['capitolo|capítulo|capítol|parte|atto|acto|libro', 'prim', 'second|segund|segon', 'terz|terc'],
  ['kafli|caibidil|pennod|kapitulua|kapitulli|kabanata|գլուխ|თავი|অধ্যায়|ជំពូក', '', '', ''],
]
/** Greek and Hebrew letters are numbers too: 1 to 9, then tens. */
const LETTERS: Record<string, number> = Object.fromEntries(
  ['αβγδεϛζηθ', 'אבגדהוזחט'].flatMap((ones) => [...ones].map((c, i) => [c, i + 1])).concat(['ικλμν', 'יכלמנסעפצ'].flatMap((tens) => [...tens].map((c, i) => [c, (i + 1) * 10]))),
)

/** Greek numbers need their mark: "Η σκηνή" is "The scene". */
const GREEK = "[ικλμν]?[α-θϛ]|[ικλμν]"
const NUMBER = `(\\p{Nd}+|${ROMAN}|${GREEK}|[יכלמנסעפצ]["״]?[א-ט]|ט["״]?[וז]|[א-ת])(?!['’]\\p{L})['’׳΄´ʹ\`]?(?![\\p{L}\\p{N}])`
const ENDS = '(?=[\\s.:：、—–-]|$)'
const HAN = '[0-9零〇○一二兩两三四五六七八九十廿卅百千]+'
const HAN_PIECES = new RegExp(`^第\\s?(${HAN})\\s?([章回節节部話话則则篇集幕折齣出講讲課课編编夜場场輯辑冊册卷])${ENDS}`, 'u')
const KOREAN_PIECES = new RegExp(`^(?:제\\s?(\\d+)\\s?([장화부권편막절회])|(\\d+)\\s?([장화부]))${ENDS}`, 'u')

interface Compiled {
  /** Глава 1; Глава первая; 1. глава; Первая глава */
  forms: readonly [RegExp, RegExp, RegExp, RegExp]
  ordinals: readonly RegExp[]
}

/** The languages of each word: few lines have one, and all lines are looked at. */
let byWord: Map<string, Compiled[]> | undefined
function compile(): Map<string, Compiled[]> {
  const map = new Map<string, Compiled[]>()
  for (const [words, ...ordinals] of LANGUAGES) {
    const w = `(${fold(words)})`
    const some = '((?:[\\p{L}\\d]+[\\s-]){0,3}[\\p{L}\\d]+)' // "сто двадцать первая"
    const language: Compiled = {
      forms: [`${w}(?:\\s+${NUMBER}|\\s*(\\p{Nd}+)(?![\\p{L}\\p{N}]))`, `${w}\\s+${some}(?=\\s*(?:[.:—–]|-\\s|$))`, `(\\p{Nd}+|${ROMAN}|(?:${GREEK})(?=['΄´ʹ]))['΄´ʹ]?[.ºª)]?\\s+${w}(?![\\p{L}\\p{N}])`, `${some}\\s+${w}(?=\\s*(?:[.:—–]|-\\s|$))`].map(
        (form) => new RegExp(`^${form}`, 'u'),
      ) as unknown as Compiled['forms'],
      ordinals: ordinals.map((stems) => new RegExp(stems === '' ? '^$^' : `^(?:al?\\s|thu\\s)?(?:${fold(stems)})\\p{L}{0,4}$`, 'u')),
    }
    for (const word of fold(words).split('|')) map.set(word, [...(map.get(word) ?? []), language])
  }
  return map
}

/** Few lines have a word that begins like one of these. */
const HAS_WORD = new RegExp(`(?:^|\\s)(?:${fold(LANGUAGES.map(([words]) => words).join('|'))})`, 'i')
/** A number of four words may stand before the word for a chapter. */
const MAX_WORDS = 5
function languagesOf(text: string): readonly Compiled[] {
  byWord ??= compile()
  for (let from = 0, words = 0; from < text.length && words < MAX_WORDS; words++) {
    const space = text.indexOf(' ', from)
    const to = space === -1 ? text.length : space
    const word = text.slice(from, to)
    let end = word.length
    if (!/[a-z,;!?]$/.test(word)) while (end > 0 && /[\d.:—–\p{Nd}-]/u.test(word[end - 1])) end--
    // some scripts put no space before the number
    const found = byWord.get(word.slice(0, end))
    if (found) return found
    from = to + 1
  }
  return []
}

const HAN_DIGITS = '零一二三四五六七八九'
function hanNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text)
  let total = 0
  let digit = 0
  for (const c of text) {
    const value = HAN_DIGITS.indexOf(c === '两' || c === '兩' ? '二' : c === '〇' || c === '○' ? '零' : c)
    if (value >= 0) digit = value
    else if (c === '廿' || c === '卅') total += c === '廿' ? 20 : 30
    else {
      total += (digit || 1) * (c === '十' ? 10 : c === '百' ? 100 : 1000)
      digit = 0
    }
  }
  return total + digit
}

const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
const ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0x9e6, 0xe50, 0x17e0]
function valueOf(text: string): number | undefined {
  if (/^\p{Nd}/u.test(text)) {
    return [...text].reduce((sum, c) => sum * 10 + Math.max(0, c.codePointAt(0)! - (ZEROS.filter((zero) => zero <= c.codePointAt(0)!).at(-1) ?? 0)), 0)
  }
  const letters = [...text].flatMap((c) => LETTERS[c] ?? [])
  if (letters.length > 0) return letters.reduce((sum, value) => sum + value, 0)
  if (!/^[ivxlcdm]+$/.test(text)) return undefined
  return [...text].reduce((sum, c, i) => sum + (ROMAN_VALUES[c] < (ROMAN_VALUES[text[i + 1]] ?? 0) ? -ROMAN_VALUES[c] : ROMAN_VALUES[c]), 0)
}

interface Counted {
  word: string
  /** Undefined for "двадцать первая", or anything else that is no number here. */
  n: number | undefined
  inWords: boolean
  /** Could as well stand in a sentence, so it needs a line of its own. */
  isWeak: boolean
}

/** Longer lines are paragraphs. */
const MAX_LINE = 80

/** Does the line end with the number, or go on with a title? */
function isTitle(raw: string, text: string, number: string): boolean {
  if (/^\s*(?:[.:：—–]|-\s|$)/.test(text.slice(number.length))) return true
  // folding changes the length of a line, but not its words
  const rest = raw.split(/\s+/).slice(number.split(' ').length).join(' ')
  return /^["'«“„(]?(?!\p{Ll}|\d)[^]*[^.!?…,;。！？，；]$/u.test(rest)
}

/** Volumes, whose number is part of the name of a book. */
const VOLUME = new RegExp(`^(?:${fold('том|книга|kniha|księga|knyga|kirja|kötet|kitap|quyển|libro|liber|livre|boek|buch|cartea|βιβλίο|τόμος')})`, 'u')
/** Is this the first chapter, as the title of the first page may say? */
export function isFirstChapter(title: string): boolean {
  const counted = countedChapter(title)
  return counted?.n === 1 && !counted.inWords && !VOLUME.test(counted.word)
}

/** What a line counts, if it may be the title of a chapter. */
export function countedChapter(line: string): Counted | undefined {
  const raw = line.trim()
  if (raw === '' || raw.length > MAX_LINE) return undefined
  // a sentence goes on in small letters
  if (/^(?!\p{sc=Geor})\p{Ll}/u.test(raw)) return undefined
  let text = MAY_CHANGE.test(raw) ? fold(raw) : raw
  if (!/^[\d제第]/.test(text) && !HAS_WORD.test(text)) return undefined
  text = text.toLowerCase().replace(/\s+/g, ' ')
  const han = text.startsWith('第') ? HAN_PIECES.exec(text) : null
  if (han) return { word: han[2], n: hanNumber(han[1]), inWords: false, isWeak: false }
  const korean = KOREAN_PIECES.exec(text)
  if (korean) return { word: korean[2] ?? korean[4], n: Number(korean[1] ?? korean[3]), inWords: false, isWeak: korean[1] === undefined }
  // "akt" is a word in more than one language
  let unclear: Counted | undefined
  for (const { forms, ordinals } of languagesOf(text)) {
    const figure = forms[0].exec(text)
    // "Глава 5 Дорога", not "Del 1 al 7 de marzo estuvimos en Madrid."
    if (figure && !isTitle(raw, text, figure[0])) return undefined
    if (figure) return { word: figure[1], n: valueOf(figure[2] ?? figure[3]), inWords: false, isWeak: false }
    const before = forms[2].exec(text)
    if (before) return { word: before[2], n: valueOf(before[1]), inWords: false, isWeak: false }
    const after = forms[1].exec(text)
    const [, x = '', y = ''] = after ?? forms[3].exec(text) ?? []
    if (x === '') continue
    const [word, count] = after ? [x, y] : [y, x]
    // "двадцать первая" is not the first
    const at = ordinals.findIndex((ordinal) => ordinal.test(count))
    if (at >= 0) return { word, n: at + 1, inWords: true, isWeak: false }
    unclear ??= { word, n: undefined, inWords: true, isWeak: true }
  }
  return unclear
}

/** The lines that count with a word the book does count with. */
export function countedLines<T>(lines: readonly (readonly [line: T, counted: Counted])[]): T[] {
  // how many numbers in a row lead up to each
  const runs = new Map<string, Map<number, number>>()
  const believed = new Set<string>()
  const spelled = new Map<string, number>()
  for (const [, { word, n, inWords }] of lines) {
    if (n === undefined) continue
    if (inWords) spelled.set(word, (spelled.get(word) ?? 0) + 1)
    const run = runs.get(word) ?? new Map<number, number>()
    runs.set(word, run)
    run.set(n, Math.max(run.get(n) ?? 0, (run.get(n - 1) ?? 0) + 1))
    if (run.get(n)! >= 3) believed.add(word)
  }
  return lines.filter(([, { word, n }]) => believed.has(word) && (n !== undefined || (spelled.get(word) ?? 0) >= 2)).map(([line]) => line)
}

const FRONT_BACK = new Set(
  (
    'пролог|эпилог|епілог|предисловие|послесловие|вступление|введение|передмова|післямова|предговор|przedmowa|posłowie|wstęp|zakończenie|předmluva|doslov|předslov|' +
    'önsöz|sonsöz|son söz|giriş|πρόλογος|επίλογος|εισαγωγή|lời nói đầu|lời mở đầu|lời kết|المقدمة|مقدمة|الخاتمة|خاتمة|تمهيد|הקדמה|פתח דבר|אחרית דבר|פרולוג|אפילוג|' +
    'előszó|utószó|esipuhe|förord|forord|efterord|voorwoord|nawoord|प्रस्तावना|คำนำ|บทนำ|楔子|引子|序|序章|序言|前言|自序|终章|終章|尾声|尾聲|后记|後記|跋|番外|' +
    'あとがき|まえがき|はじめに|おわりに|プロローグ|エピローグ|프롤로그|에필로그|머리말|서문|서장|종장|후기|작가의 말'
  ).split('|').map(fold),
)
const LONGEST = Math.max(...[...FRONT_BACK].map((name) => name.length))
/** "Prologue" and the like, alone on its line. */
export function isFrontOrBack(line: string): boolean {
  if (line.length > MAX_LINE) return false
  // most lines have too many letters
  for (let i = 0, letters = 0; i < line.length; i++) {
    const letter = line.charCodeAt(i) | 32
    if (letter >= 97 && letter <= 122 && ++letters > LONGEST) return false
  }
  return FRONT_BACK.has(fold(line).replace(/[^\p{L}\s]/gu, '').trim())
}

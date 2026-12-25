// How books in several languages announce a chapter. Shared by the text
// importer and by the chapters of EPUBs whose contents list is of no use.

// Spelled-out numbers ("Chapter One", "Chapter Twenty-Two") and ordinals
// ("Capítulo primero"). Deliberately closed lists — a bare [a-z]+ would turn
// "Chapter and verse..." prose into a break.
const NUM_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|' +
  'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|' +
  'thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|' +
  'first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)'
const ORDINAL =
  '(?:premi[eè]re?|deuxi[eè]me|second[eo]?|troisi[eè]me|quatri[eè]me|cinqui[eè]me|' +
  'sixi[eè]me|septi[eè]me|huiti[eè]me|neuvi[eè]me|dixi[eè]me|' +
  'primer[oa]?|primeir[oa]|segund[oa]|segon|tercer[oa]?|terceir[oa]|cuart[oa]|quart[oa]?|cinqu[eè]|sis[eè]|set[eè]|vuit[eè]|quint[oa]|' +
  'sext[oa]|s[eé]ptim[oa]|octav[oa]|noven[oa]|d[eé]cim[oa]|' +
  'prim[oa]|terz[oa]|sest[oa]|ottav[oa]|non[oa]|unic[oa]|[uú]ltim[oa])'
const GERMAN_ORDINAL =
  '(?:erste|zweite|dritte|vierte|f[uü]nfte|sechste|sieben?te|achte|neunte|zehnte|elfte|zw[oö]lfte|' +
  '(?:drei|vier|f[uü]nf|sech|sieb|acht|neun)zehnte|\\d+\\.)[rs]?'
// "Chapter the Last", not "Book last minute flights"
const LAST = '(?:the\\s+)?last(?=[\\s.:—–-]*$|\\s?[.:—–]|\\s-\\s)'
// canonical numerals only: 'd' of "part d'une" is not five hundred
const ROMAN = '(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,4})'
export const NUMBERISH = `(?:\\d+[ºª]?|${ROMAN}|${NUM_WORD}(?:[-\\s]${NUM_WORD})*|${ORDINAL}|${LAST})(?:(?=[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}])|(?![\\p{L}\\p{N}'’]))`
const CHAPTER = 'chapter|ch\\.?|chapitre|chap\\.?|cap[ií]tulo|cap\\.?|capítol|capitolo|kapitel|hoofdstuk|canto|chant|gesang'
const PART = 'part|book|volume|vol\\.?|livre|tome|partie|libro|llibre|parte|buch|teil|band'

/** "Chapter 12", "Capítulo primero", "Zweites Kapitel" */
export const CHAPTER_WORD = new RegExp(`^(?:(?:${CHAPTER})\\s+${NUMBERISH}|${GERMAN_ORDINAL}\\s+(?:kapitel|gesang)(?!\\p{L}))`, 'iu')

/** "Part Two", "Volume III", "Zweiter Teil" */
export const PART_WORD = new RegExp(
  `^(?:(?:${PART})\\s+${NUMBERISH}|${GERMAN_ORDINAL}\\s+(?:buch|teil|band)(?!\\p{L})|${ORDINAL}\\s+(?:partie|parte|livre)(?!\\p{L}))`,
  'iu',
)

/** "Prologue", alone or with a title set off by punctuation */
export const FRONT_BACK =
  /^(?:prologue|epilogue|introduction|foreword|afterword|preface|conclusion|pr[eé]face|avant-propos|[eé]pilogue|pr[oó]logo|ep[ií]logo|introducci[oó]n|vorwort|nachwort|prolog|epilog|einleitung|prefazione|introduzione)(?=[\s.:—–-]*$|\s?[.-]\s|\s?[:：—–]|\s(?:\d+|[ivx]+)$|\s\([^)]*\)$)|^(?:prologue|epilogue|prolog|epilog)\s.{0,50}[^\s.,;]$/iu

/** The same in other languages, alone on the line */
export const OTHER_FRONT_BACK =
  /^(?:пролог|эпилог|епілог|предисловие|послесловие|вступление|введение|передмова|przedmowa|wst[eę]p|zako[nń]czenie|p[řr]edmluva|[öo]ns[öo]z|son\s?s[öo]z|πρόλογος|επίλογος|l[ờo]i\s(?:n[óo]i\s[đd][ầa]u|m[ởo]\s[đd][ầa]u)|المقدمة|مقدمة|الخاتمة|خاتمة|הקדמה|אחרית\sדבר|楔子|引子|序|序章|序言|前言|自序|终章|終章|尾声|尾聲|后记|後記|跋|あとがき|まえがき|はじめに|おわりに|プロローグ|エピローグ|프롤로그|에필로그|머리말|서문|서장|종장|후기)(?=[^\p{L}\p{N}]*$)/iu

/** 第12章 */
export const CJK_CHAPTER = /^第[0-9０-９一二三四五六七八九十百千万零〇○两]+[章回节節卷部]/

/** 卷二 or 漢書 卷二, as in the classics; also how prose cites one */
export const CJK_VOLUME =
  /^卷之?[一二三四五六七八九十百零〇]+(?=\s|$)|^\p{sc=Han}{1,8}\s{1,4}卷之?[一二三四五六七八九十百零〇]+$/u

// Chapters in other languages, and Chinese words for a piece of a book that also
// have other uses. Believed only when several stand alone in a book that marks
// its chapters in no way above.
const WORDS =
  'глава|раздел|розділ|раздзел|поглавље|поглавје|rozdzia[łl]|kapitola|poglavlje|poglavje|fejezet|luku|peat[uü]kk|noda[ļl]a|' +
  'skyrius|capitolul|b[oö]l[uü]m|κεφ[αά]λαιον?|ch[uư][oơ]ng|h[oồ]i|bab|cap[ií]tol|kapitulua|caput|capitulum|' +
  'kapittel|kapitlet|kafli|caibidil|pennod|[ĉc]apitro|kapitulli|الفصل|الباب|فصل|باب|פרק|अध्याय|অধ্যায়|บทที่|ตอนที่|ជំពូក|գլուխ|თავი|' +
  'akto|felvon[aá]s|n[aä]yt[oö]s|jedn[aá]n[ií]|d[eě]jstv[ií]|действие|явление|дія|σκην[ηή]|πρ[αά]ξι[ςσ]|acte'
/** Languages that put the number first: "Első fejezet", "Birinci Bölüm". */
const LAST_WORDS = `${WORDS}|jelenet|(?<=(?:f[øo]rste?|f[öo]rsta|and(?:en|re|ra)|tredje|fj[äe]rd[ea]|femt[ea])\\s)(?:handling(?:en)?|akt(?:en)?)|chapitre|cap[ií]tulo|capitolo|kapitel|hoofdstuk`
const WORD = "[\\p{L}\\p{M}'’׳״]+"
const DIGITS = `(?:\\p{Nd}+|${ROMAN})(?![\\p{L}\\p{N}])`
const HAN_NUMBER = '[0-9０-９一二三四五六七八九十百千零〇○两]+'
const TITLE_FOLLOWS = '(?=[\\s.:：、—–-]|$)'

/** "Глава 3", "Rozdział pierwszy", "Birinci Bölüm", 第五則, 제1장 */
export const OTHER_CHAPTER = new RegExp(
  [
    `(?:${WORDS})\\s*${DIGITS}`,
    `(?:${WORDS})\\s+${WORD}(?:\\s${WORD})?(?=[\\s.:—–-]*$|[.:])`,
    `(?:\\p{Nd}+|${ROMAN})[.ºª]?\\s+(?:${LAST_WORDS})(?![\\p{L}\\p{N}])`,
    `${WORD}(?:\\s${WORD})?\\s+(?:${LAST_WORDS})(?=[\\s.:—–-]*$)`,
    `第\\s?${HAN_NUMBER}\\s?[章回節节部話话則则篇集幕折齣出講讲課课編编夜場场輯辑冊册]${TITLE_FOLLOWS}`,
    `제\\s?\\d+\\s?[장화부권편막절회]${TITLE_FOLLOWS}`,
    `\\d+\\s?장(?=[.:：]|\\s|$)`,
  ].map((form) => `^${form}`).join('|'),
  'iu',
)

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
  'primer[oa]?|primeir[oa]|segund[oa]|tercer[oa]?|terceir[oa]|cuart[oa]|quart[oa]|quint[oa]|' +
  'sext[oa]|s[eé]ptim[oa]|octav[oa]|noven[oa]|d[eé]cim[oa]|' +
  'prim[oa]|terz[oa]|sest[oa]|ottav[oa]|non[oa]|unic[oa]|[uú]ltim[oa])'
const GERMAN_ORDINAL =
  '(?:erste|zweite|dritte|vierte|f[uü]nfte|sechste|sieben?te|achte|neunte|zehnte|elfte|zw[oö]lfte|' +
  '(?:drei|vier|f[uü]nf|sech|sieb|acht|neun)zehnte|' +
  '(?:(?:ein|zwei|drei|vier|f[uü]nf|sechs|sieben|acht|neun)und)?(?:zwanzig|drei(?:ß|ss)ig|vierzig|f[uü]nfzig|sechzig|siebzig|achtzig|neunzig)ste|\\d+\\.)[rs]?'
// "Chapter the Last", not "Book last minute flights"
const LAST = '(?:the\\s+)?last(?=[\\s.:—–-]*$|\\s?[.:—–]|\\s-\\s)'
// canonical numerals only: 'd' of "part d'une" is not five hundred
export const ROMAN = '(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,4})'
export const NUMBERISH = `(?:\\d+[ºª]?|${ROMAN}|${NUM_WORD}(?:[-\\s]${NUM_WORD})*|${ORDINAL}|${LAST})(?:(?=[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}])|(?![\\p{L}\\p{N}'’]))`
const CATALAN = `(?:${NUMBERISH}|(?:segon|quart|(?:cinqu|sis|set|vuit|nov|des)[eè])(?!\\p{L}))`
const CHAPTER = 'chapter|ch\\.?|chapitre|chap\\.?|cap[ií]tulo|cap\\.?|capitolo|kapitel|hoofdstuk|canto|chant|gesang'
const PART = 'part|book|volume|vol\\.?|livre|tome|partie|libro|parte|buch|teil|band'

/** "Chapter 12", "Capítulo primero", "Zweites Kapitel" */
export const CHAPTER_WORD = new RegExp(`^(?:(?:${CHAPTER})\\s+${NUMBERISH}|capítol\\s+${CATALAN}|${GERMAN_ORDINAL}\\s+(?:kapitel|gesang)(?!\\p{L}))`, 'iu')

/** "Part Two", "Volume III", "Zweiter Teil" */
export const PART_WORD = new RegExp(
  `^(?:(?:${PART})\\s+${NUMBERISH}|llibre\\s+${CATALAN}|${GERMAN_ORDINAL}\\s+(?:buch|teil|band)(?!\\p{L})|${ORDINAL}\\s+(?:partie|parte|livre)(?!\\p{L}))`,
  'iu',
)

/** "Prologue", alone or with a title set off by punctuation */
export const FRONT_BACK =
  /^(?:prologue|epilogue|introduction|foreword|afterword|preface|conclusion|pr[eé]face|avant-propos|[eé]pilogue|pr[oó]logo|ep[ií]logo|introducci[oó]n|vorwort|nachwort|prolog|epilog|einleitung|prefazione|introduzione)(?=[\s.:—–-]*$|\s?[.-]\s|\s?[:：—–]|\s(?:\d+|[ivx]+)$|\s\([^)]*\)$)|^(?:prologue|epilogue|prolog|epilog)\s.{0,50}[^\s.,;]$/iu

/** 第12章 */
export const CJK_CHAPTER = /^第[0-9０-９一二三四五六七八九十百千万零〇○两]+[章回节節卷部]/

/** 卷二 or 漢書 卷二, as in the classics; also how prose cites one */
export const CJK_VOLUME =
  /^卷之?[一二三四五六七八九十百零〇]+(?=\s|$)|^\p{sc=Han}{1,8}\s{1,4}卷之?[一二三四五六七八九十百零〇]+$/u

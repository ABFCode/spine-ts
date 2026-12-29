// What a chapter is, in Spine's own words: by what the book says of it, else by its title.
import type { ChapterRole } from './types'

/** Words of the EPUB vocabulary, and of the older guide. */
const BY_TYPE: Record<string, ChapterRole> = {
  cover: 'cover', covertitle: 'title', titlepage: 'title', 'title-page': 'title', halftitlepage: 'title', fulltitle: 'title', halftitle: 'title',
  toc: 'contents', 'copyright-page': 'copyright', copyright: 'copyright', colophon: 'copyright', imprint: 'copyright', imprimatur: 'copyright',
  dedication: 'dedication', foreword: 'foreword', preface: 'preface', introduction: 'introduction', prologue: 'prologue', epilogue: 'epilogue',
  afterword: 'afterword', conclusion: 'conclusion', appendix: 'appendix', acknowledgments: 'acknowledgments', acknowledgements: 'acknowledgments',
  footnote: 'notes', endnote: 'notes', rearnote: 'notes', footnotes: 'notes', endnotes: 'notes', rearnotes: 'notes', notes: 'notes', bibliography: 'bibliography', glossary: 'glossary', index: 'index',
}

export const roleOfType = (type: string | undefined): ChapterRole | undefined =>
  (type ?? '').toLowerCase().split(/\s+/).map((word) => (Object.hasOwn(BY_TYPE, word) ? BY_TYPE[word] : undefined)).find(Boolean)

/** Roles that hold for what stands below as well. A title page may be the top of all chapters. */
export const isForAllBelow = (role: ChapterRole | undefined): boolean => role !== undefined && ['notes', 'appendix', 'bibliography', 'glossary', 'index', 'copyright'].includes(role)

// Whole titles only: "Notes from the Underground" is no list of notes.
const BY_TITLE: readonly [role: ChapterRole, title: RegExp][] = [
  ['cover', /^(?:front )?(?:cover|couverture|umschlag|cubierta|portada|copertina|capa|omslag|обложка|okładka|封面|表紙)(?: (?:page|image))?$/iu],
  ['title', /^(?:half )?(?:title ?page|page de titre|titelseite|titelblatt|portadilla|frontespizio|folha de rosto|титульный лист|strona tytułowa|扉|書名頁)$/iu],
  ['contents', /^(?:table of )?contents$|^(?:toc|table des mati[eè]res|sommaire|inhalt|inhaltsverzeichnis|[ií]ndice(?: general)?|contenido|sommario|sum[aá]rio|inhoud(?:sopgave)?|содержание|оглавление|spis treści|目录|目錄|目次|もくじ|차례|목차|innehåll|indhold|innhold|sisällys)$/iu],
  ['copyright', /^(?:copyright(?: (?:page|notice|information))?|(?:the )?(?:full )?project gutenberg(?:™|\(tm\)|-tm)? licen[cs]e|imprint|colophon|impressum|mentions l[eé]gales|cr[eé]ditos|colofon|выходные данные|版权(?:信息|页)?|版權(?:頁)?|奥付)$/iu],
  ['dedication', /^(?:dedication|d[eé]dicace|widmung|dedicatoria|dedica|dedicat[oó]ria|opdracht|посвящение|献词|献辞)$/iu],
  ['foreword', /^(?:foreword|avant-propos|geleitwort|voorwoord|förord|предисловие|przedmowa|序|序言)$/iu],
  ['preface', /^(?:preface|pr[eé]face|vorwort|prefacio|pr[oó]logo del autor|prefazione|pref[aá]cio|前言|まえがき|はじめに|머리말)$/iu],
  ['introduction', /^(?:introduction|einleitung|einf[uü]hrung|introducci[oó]n|introduzione|introdu[cç][aã]o|inleiding|введение|wstęp|导言|引言|序論|들어가며)$/iu],
  ['afterword', /^(?:afterword|postface|nachwort|ep[ií]logo del autor|postfazione|posf[aá]cio|nawoord|послесловие|posłowie|后记|後記|あとがき)$/iu],
  ['appendix', /^(?:appendix|appendices|annexes?|anhang|ap[eé]ndice|appendice|bijlage|приложение|附录|附錄|付録)(?: [a-z\d]{1,3})?$/iu],
  ['notes', /^(?:foot|end)?notes$|^(?:anmerkungen|fu(?:ß|ss)noten|notas|note|noten|примечания|przypisy|注释|註釋|注|脚注)$/iu],
  ['bibliography', /^(?:(?:selected )?bibliography|works cited|references|bibliographie|literatur(?:verzeichnis)?|bibliograf[ií]a|bibliografia|библиография|参考文献|參考文獻)$/iu],
  ['glossary', /^(?:glossary|glossaire|glossar|glosario|glossario|gloss[aá]rio|глоссарий|słownik|术语表)$/iu],
  ['index', /^(?:index|sachregister|register|stichwortverzeichnis|[ií]ndice anal[ií]tico|索引)$/iu],
  ['acknowledgments', /^(?:acknowledge?ments|remerciements|danksagung|agradecimientos|ringraziamenti|agradecimentos|dankwoord|благодарности|致谢|致謝|謝辞)$/iu],
]

export function roleOfTitle(title: string): ChapterRole | undefined {
  if (title.length > 60) return undefined
  const letters = [...title.replace(/\s+/g, ' ')]
  const isMark = (letter: string | undefined) => letter !== undefined && /[\s\p{P}]/u.test(letter)
  while (isMark(letters[0])) letters.shift()
  while (isMark(letters.at(-1))) letters.pop()
  const bare = letters.join('')
  return BY_TITLE.find(([, pattern]) => pattern.test(bare))?.[0]
}

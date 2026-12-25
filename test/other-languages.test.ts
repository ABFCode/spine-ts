// Chapters in languages beside the ones with rules of their own, and the
// safeguards: these words count only in a book that marks no usual chapters.
import { describe, expect, it } from 'vitest'
import { parse } from '../src/index'
import { textToSpec } from '../src/read/text'
import { CONTAINER_XML, makeZip } from './helpers'

const titles = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => c.title)
const TEXT = 'Some words of the story stand here, one after the other. '.repeat(8)
const book = (headings: string[]) => headings.map((h) => `${h}\n\n${TEXT}\n`).join('\n')

describe('chapters in other languages', () => {
  it.each<[string, string[]]>([
    ['Russian', ['Пролог', 'Глава первая', 'Глава вторая. Дорога', 'Глава третья — Мост', 'Глава сто двадцать первая', 'Эпилог']],
    ['Russian in figures', ['Предисловие', 'Глава 1', 'ГЛАВА II. Дорога', 'Глава 3 – Мост', 'Глава 4: Река', 'Послесловие']],
    ['Ukrainian', ['Розділ 1', 'Розділ другий', 'Розділ 3']],
    ['Polish', ['Rozdział I', 'Rozdział drugi', 'ROZDZIAŁ III']],
    ['Czech', ['Kapitola 1', '2. kapitola', 'Kapitola třetí']],
    ['Hungarian', ['Első fejezet', 'II. fejezet', '3. FEJEZET']],
    ['Finnish', ['Ensimmäinen luku', 'II luku', 'Luku 3']],
    ['Catalan', ['Llibre primer', 'Capítol primer', 'CAPÍTOL II', 'Capítol segon']],
    ['Romanian', ['Capitolul 1', 'Capitolul II', 'Capitolul 3: Drumul']],
    ['Turkish', ['Birinci Bölüm', 'Bölüm 2', '3. BÖLÜM']],
    ['Greek', ['ΠΡΟΛΟΓΟΣ', 'ΚΕΦΑΛΑΙΟ Α΄', 'Κεφάλαιο Βʹ', 'Κεφάλαιο τρίτο']],
    ['Vietnamese', ['Lời nói đầu', 'Chương 1', 'Chương 2: Con đường', 'CHƯƠNG III']],
    ['Vietnamese, decomposed', ['Chương 1', 'Chương 2', 'Chương 3'].map((t) => t.normalize('NFD'))],
    ['Indonesian', ['BAB I', 'Bab 2', 'Bab 3']],
    ['Arabic', ['الفصل الأول', 'الفصل الثاني', 'الفصل الثالث']],
    ['Arabic with vowels', ['الفَصْلُ الأَوَّل', 'الفَصْلُ الثَّانِي', 'الفَصْلُ الثَّالِث']],
    ['Persian', ['فصل یکم', 'فصل دوم', 'فصل سوم', 'فصل بیست‌ویکم']],
    ['Hebrew', ["פרק א'", "פרק ב'", 'פרק ג', "פרק י'", 'פרק י״א', 'פרק טז']],
    ['Hindi', ['अध्याय 1', 'अध्याय २', 'अध्याय तीन']],
    ['Thai', ['บทที่ 1', 'บทที่ ๒', 'บทที่ 3']],
    ['Korean', ['프롤로그', '제1장', '제 2 장 길', '제３장', '에필로그']],
    ['Korean, short', ['1화', '2화 길', '3화']],
    ['Japanese', ['プロローグ', '第一話 道', '第2話', '第三話', 'あとがき']],
    ['Chinese stories', ['楔子', '第一則 路', '第二則', '第三則：水', '後記']],
    ['Norwegian', ['Forord', 'Første kapittel', 'Annet kapittel', 'Tredje kapittel']],
    ['Swedish', ['Första kapitlet', 'Andra kapitlet', 'Tredje kapitlet', 'Fjärde kapitlet']],
    ['Russian parts', ['Часть первая', 'Часть вторая', 'Часть третья']],
    ['plays', ['FØRSTE HANDLING.', 'ANDEN HANDLING.', 'TREDJE HANDLING.']],
    ['plays in Greek', ['ΣΚΗΝΗ ΠΡΩΤΗ', 'ΣΚΗΝΗ ΔΕΥΤΕΡΑ', 'ΣΚΗΝΗ ΤΡΙΤΗ', 'ΣΚΗΝΗ ΤΕΤΑΡΤΗ']],
    ['plays in Esperanto', ['UNUA AKTO', 'DUA AKTO', 'TRIA AKTO']],
  ])('%s', (_, headings) => {
    expect(titles(book(headings)).map((t) => t.normalize('NFKC'))).toEqual(headings.map((t) => t.normalize('NFKC')))
  })

  it('are not taken from one or two lines', () => {
    expect(titles(book(['Глава 1', 'Глава 2']))).toHaveLength(1)
  })

  it('leave a book with usual chapters as it is', () => {
    const usual = ['第一章', '第二章', '第三章']
    expect(titles(book(usual.flatMap((h) => [h, '第一場', '第二集'])))).toEqual(usual)
    const english = ['Chapter 1', 'Chapter 2', 'Chapter 3']
    expect(titles(book(english.flatMap((h) => [h, 'Bab 1', 'Luku 5'])))).toEqual(english)
  })

  it('are not taken from sentences', () => {
    const prose = ['Глава семьи вошла в комнату и села.', '第三集團軍到了。', '第一夜他就走了，沒有回來。', '제1장군이 왔다.', 'Bab al-Mandab lies to the south of here.', 'Luku on suuri ja vanha kirja.', '序章是最長的一章。', 'Proper handling', 'Safe handling']
    expect(titles(book([...prose, ...prose, ...prose]))).toHaveLength(1)
  })

  // each made a chapter while three such lines were enough
  it.each([
    [['فتح الباب.', 'أغلق الباب.', 'عند الباب.', 'باب البيت.', 'فصل الربيع.']],
    [['Глава семьи.', 'Глава государства.', 'Раздел имущества.', 'Явление природы.', 'Действие началось.']],
    [['Hoi mam.', 'Hoi Jan.', 'Hoi allemaal.', 'Hoi polloi.', 'Capitol Hill.', 'Bab said.', 'Bab el Mandeb.', 'Caput mortuum.']],
    [['თავი დაანებე.', 'თავი მტკივა.', 'פרק זמן.', 'פרק היד.', 'Suuri luku.', 'Luku kasvoi.', 'Pieni luku.']],
    [['Acte gratuit.', 'Quel acte.', 'Acte manqué.', 'Bölüm başkanı.', 'Bölüm sonu.', 'Yeni bölüm.', 'Skyrius uždarytas.']],
    [['2장 정도 남았다.', '3장 더 주세요.', '10장 넘게 썼다.', 'Capitoli tre.', 'Babi Yar', 'Acted upon', 'Hoid smiled']],
    [['Part quart, part pint.', 'Book quart bottles early.', 'Part set aside.']],
  ])('are not taken from everyday lines: %j', (lines) => {
    expect(titles(book([...lines, ...lines, ...lines]))).toHaveLength(1)
    const parts = ['Part I', 'Part II', 'Part III']
    expect(titles(book(parts.flatMap((h) => [h, ...lines])))).toEqual(parts)
    const numbers = ['1', '2', '3', '4']
    expect(titles(book(numbers.flatMap((h) => [h, ...lines.map((l) => `${l} ${TEXT}`)])))).toEqual(numbers)
  })

  // Whatever the lines are, a book that is cut already stays as it was.
  const LINES: string[][] = [
    ['Del 1 al 7 de marzo estuvimos en Madrid.', 'Del 2 al 9 de abril, en Sevilla.', 'Del 3 al 5 de mayo volvimos a casa.'],
    ['Часть 1 статьи 15 Конституции гласит иное.', 'Часть 2 статьи 15 о договорах.', 'Часть 3 статьи 15 о правах.'],
    ['Bab 1', 'Bab 2', 'Bab 3'],
    ['1절', '2절', '3절'],
    ['第一集', '第二集', '第三集'],
    ['Глава 1', 'Глава 2', 'Глава 3'],
  ]
  it.each<[string, string[]]>([
    ['numbers', ['1', '2', '3', '4', '5', '6']],
    ['numerals', ['I', 'II', 'III', 'IV', 'V', 'VI']],
    ['capitals', ['THE ARRIVAL', 'A LONG ROAD', 'THE BRIDGE', 'NIGHT FALLS']],
    ['parts', ['Part I', 'Part II', 'Part III']],
    ['chapters', ['Chapter 1', 'Chapter 2', 'Chapter 3']],
  ])('leave a book cut by %s as it is', (_, headings) => {
    const plain = titles(book(headings))
    expect(plain).toHaveLength(headings.length)
    for (const lines of LINES) expect(titles(book(headings.flatMap((h, i) => [h, ...(i < lines.length ? [lines[i]] : [])])))).toEqual(plain)
  })

  it('are not taken from sentences with a number, or from lists', () => {
    for (const lines of LINES.slice(0, 2)) expect(titles(book([...lines, ...lines]))).toHaveLength(1)
    expect(titles(`${TEXT}\n\n第1課 挨拶\n第2課 買い物\n第3課 天気\n\n${TEXT}`)).toHaveLength(1)
    const tomes = [1, 2, 3].map((n) => ({ name: `${n}.txt`, text: `${TEXT}\n\nТом ${n}, с. 5\n\n${TEXT}` }))
    expect(textToSpec(tomes, { metadata: { title: 'T' } }).chapters).toHaveLength(3)
  })

  it('are found below a contents list, not in it', () => {
    const headings = ['Пролог', ...Array.from({ length: 30 }, (_, i) => `Глава ${i + 1}. Дорога`), 'Эпилог']
    expect(titles(`Содержание\n\n${headings.join('\n')}\n\n${book(headings)}`).slice(-headings.length)).toEqual(headings)
    expect(titles(`Содержание\n\n${headings.join('\n')}\n\n${book(headings)}`).length).toBeLessThanOrEqual(headings.length + 1)
    const chinese = ['序', ...Array.from({ length: 30 }, (_, i) => `第${i + 1}章 道路漫長`), '后记']
    const cut = titles(`目录\n\n${chinese.join('\n')}\n\n${book(chinese)}`)
    expect(cut.filter((t) => t === '序')).toHaveLength(1)
  })

  it('work in an EPUB whose contents list is of no use, where nothing else does', () => {
    const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title></head><body>${body}</body></html>`
    const cut = (headings: string[]) => {
      const body = headings.map((h) => `<p>${h}</p>${`<p>${TEXT}</p>`.repeat(24)}`).join('')
      const files = { 'a.xhtml': page('<p>x</p>'), 'b.xhtml': page(body) }
      const opf = `<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest>${Object.keys(files).map((n) => `<item id="${n}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}<item id="t" href="t.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="t"><itemref idref="a.xhtml"/><itemref idref="b.xhtml"/></spine></package>`
      const ncx = '<ncx><navMap><navPoint><navLabel><text>Start</text></navLabel><content src="a.xhtml"/></navPoint></navMap></ncx>'
      const zip = makeZip({ 'META-INF/container.xml': CONTAINER_XML.replace('OEBPS/content.opf', 'c.opf'), 'c.opf': opf, 't.ncx': ncx, ...files })
      return parse(zip).chapters().map((c) => c.title)
    }
    const russian = ['Пролог', ...Array.from({ length: 12 }, (_, i) => `Глава ${i + 1}`), 'Эпилог']
    expect(cut(russian)).toEqual(['Start', ...russian])
    const numbers = Array.from({ length: 12 }, (_, i) => `${i + 1}`)
    expect(cut(numbers.flatMap((n) => [n, `Глава ${n}`]).slice(0, 24)).length).toBeGreaterThanOrEqual(12)
    expect(cut(Array.from({ length: 14 }, (_, i) => ['Глава семьи.', 'Bab said.', 'فتح الباب.'][i % 3]))).toEqual(['Start'])
  })

  it('do not name the book', () => {
    expect(textToSpec(book(['# Глава 1', '# Глава 2'])).metadata.title).toBe('Untitled')
    for (const title of ['Другая книга', 'Bir Kitap', '第七夜', 'Libro Primavera', "Bab I'm Sorry", 'Del C. Smith', 'Том 1. Война', 'Andra delen']) {
      expect(textToSpec(`# ${title}\n\n${TEXT}`).metadata.title).toBe(title)
    }
  })
})

// Chapters in languages beside the ones with rules of their own, and the
// safeguards: these words count only in a book that marks no usual chapters.
import { describe, expect, it } from 'vitest'
import { textToSpec } from '../src/read/text'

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
    ['Persian', ['فصل اول', 'فصل دوم', 'فصل سوم', 'فصل بیست‌ویکم']],
    ['Hebrew', ["פרק א'", "פרק ב'", 'פרק ג', "פרק י'", 'פרק י״א']],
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

  it('do not name the book', () => {
    expect(textToSpec(book(['# Глава 1', '# Глава 2'])).metadata.title).toBe('Untitled')
  })
})

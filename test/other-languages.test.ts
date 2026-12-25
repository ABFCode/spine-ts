// Chapters in languages beside the ones with rules of their own, and the
// safeguards: these words count only in a book that marks no usual chapters.
import { describe, expect, it } from 'vitest'
import { textToSpec } from '../src/read/text'

const titles = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => c.title)
const TEXT = 'Some words of the story stand here, one after the other. '.repeat(8)
const book = (headings: string[]) => headings.map((h) => `${h}\n\n${TEXT}\n`).join('\n')

describe('chapters in other languages', () => {
  it.each<[string, string[]]>([
    ['Russian', ['Пролог', 'Глава 1', 'ГЛАВА II. Дорога', 'Глава третья', 'Глава двадцать первая', 'Эпилог']],
    ['Ukrainian', ['Розділ 1', 'Розділ другий', 'Розділ 3']],
    ['Polish', ['Rozdział I', 'Rozdział drugi', 'ROZDZIAŁ III']],
    ['Czech', ['Kapitola 1', '2. kapitola', 'Kapitola třetí']],
    ['Hungarian', ['Első fejezet', 'II. fejezet', '3. FEJEZET']],
    ['Finnish', ['Ensimmäinen luku', 'II luku', 'Luku 3']],
    ['Catalan', ['Llibre primer', 'Capítol primer', 'CAPÍTOL II', 'Capítol segon']],
    ['Romanian', ['Capitolul 1', 'Capitolul II', 'Capitolul 3: Drumul']],
    ['Turkish', ['Birinci Bölüm', 'Bölüm 2', '3. BÖLÜM']],
    ['Greek', ['ΚΕΦΑΛΑΙΟΝ Α', 'Κεφάλαιο 2', 'Κεφάλαιο τρίτο']],
    ['Vietnamese', ['Chương 1', 'Chương 2: Con đường', 'CHƯƠNG III']],
    ['Indonesian', ['BAB I', 'Bab 2', 'Bab 3']],
    ['Arabic', ['الفصل الأول', 'الفصل 2', 'الفصل الثالث']],
    ['Persian', ['فصل اول', 'فصل ۲', 'فصل 3']],
    ['Hebrew', ["פרק א'", 'פרק 2', 'פרק שלישי']],
    ['Hindi', ['अध्याय 1', 'अध्याय २', 'अध्याय तीन']],
    ['Thai', ['บทที่ 1', 'บทที่ ๒', 'บทที่ 3']],
    ['Korean', ['프롤로그', '제1장', '제 2 장 길', '3장', '에필로그']],
    ['Japanese', ['プロローグ', '第一話 道', '第2話', '第三話', 'あとがき']],
    ['Chinese stories', ['楔子', '第一則 路', '第二則', '第三則：水', '後記']],
    ['Danish and Swedish', ['Første kapittel', 'Andra kapitlet', 'Tredje kapitel']],
    ['plays', ['FØRSTE HANDLING.', 'ANDEN HANDLING.', 'TREDJE HANDLING.']],
    ['plays in Greek and Esperanto', ['ΣΚΗΝΗ ΔΕΥΤΕΡΑ', 'ΣΚΗΝΗ ΤΡΙΤΗ', 'UNUA AKTO', 'Dua akto']],
  ])('%s', (_, headings) => {
    expect(titles(book(headings))).toEqual(headings)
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

  it('do not name the book', () => {
    expect(textToSpec(book(['# Глава 1', '# Глава 2'])).metadata.title).toBe('Untitled')
  })
})

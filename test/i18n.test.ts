// Internationalization coverage (docs/PLAN-hardening-1.0.md §6): RTL, CJK,
// ruby, and fixed-layout — the golden corpus is otherwise 100% English
// horizontal reflowable. Books are synthesized through the writer so each
// property is asserted precisely (not buried in a snapshot hash); the
// writer↔parser round-trip is itself the coverage.
import { describe, it, expect } from 'vitest'
import { parse } from '../src/book'
import { writeEpub } from '../src/write/writeEpub'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blockToText } from '../src/chunk'

describe('RTL (right-to-left scripts)', () => {
  it('page-progression rtl round-trips, and Arabic/Hebrew text is preserved verbatim', () => {
    const book = parse(
      writeEpub({
        metadata: { title: 'مرحبا بالعالم', language: 'ar', authors: ['مؤلف'], pageProgression: 'rtl' },
        chapters: [
          { title: 'الفصل الأول', content: { text: 'كان يا ما كان في قديم الزمان.\n\nنص عربي من اليمين إلى اليسار.' } },
          { title: 'פרק ראשון', content: { text: 'טקסט עברי מימין לשמאל.' } },
        ],
      }),
    )
    expect(book.pageProgression).toBe('rtl')
    expect(book.metadata.title).toBe('مرحبا بالعالم')
    expect(book.metadata.authors).toEqual(['مؤلف'])
    const chapters = book.chapters()
    expect(chapters[0].title).toBe('الفصل الأول')
    expect(chapters[0].text).toContain('كان يا ما كان في قديم الزمان.')
    expect(chapters[1].text).toContain('טקסט עברי מימין לשמאל.')
    // no bidi mangling: the extracted text is byte-identical to the source
    expect(chapters[1].title).toBe('פרק ראשון')
  })

  it('ltr remains the default when unspecified', () => {
    const book = parse(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'C', content: { text: 'x' } }] }))
    expect(book.pageProgression).toBe('default')
  })
})

describe('CJK', () => {
  it('no space is injected between Han characters or across inline boundaries', () => {
    const blocks = parseXhtmlBlocks('<html><body><p>第一章<em>修炼</em>开始，<strong>李凡</strong>站在山顶。</p></body></html>')
    expect(blockToText(blocks[0])).toBe('第一章修炼开始，李凡站在山顶。')
  })

  it('full-width numerals in CJK chapter markers extract intact', () => {
    const blocks = parseXhtmlBlocks('<html><body><h1>第１２章　転章</h1></body></html>')
    expect(blockToText(blocks[0])).toBe('第１２章　転章')
  })

  it('mixed CJK + Latin keeps Latin word spacing but no CJK spacing', () => {
    const blocks = parseXhtmlBlocks('<html><body><p>北京 Beijing 市</p></body></html>')
    expect(blockToText(blocks[0])).toBe('北京 Beijing 市')
  })

  it('a CJK book round-trips through the writer with chapters intact', () => {
    const book = parse(
      writeEpub({
        metadata: { title: '修炼之路', language: 'zh', pageProgression: 'ltr' },
        chapters: [
          { title: '第一章', content: { text: '李凡站在山顶，望着远方的云海。' } },
          { title: '第二章', content: { text: '三个月后，他终于突破了。' } },
        ],
      }),
    )
    expect(book.metadata.title).toBe('修炼之路')
    expect(book.chapters().map((c) => c.title)).toEqual(['第一章', '第二章'])
    expect(book.chapters()[0].text).toBe('李凡站在山顶，望着远方的云海。')
  })
})

describe('ruby (furigana / pinyin)', () => {
  // Policy (§6): rt (reading) and rp (fallback parens) are pronunciation
  // aids, NOT content — dropped, ruby base kept. The right text for
  // search/TTS/RAG. Before this policy, extraction interleaved base and
  // reading ("漢かん字じ").
  it('drops rt annotations, keeps the ruby base', () => {
    const blocks = parseXhtmlBlocks('<html><body><p><ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を読む</p></body></html>')
    expect(blockToText(blocks[0])).toBe('漢字を読む')
  })

  it('drops rp fallback parentheses too', () => {
    const html = '<html><body><p><ruby>東<rp>(</rp><rt>とう</rt><rp>)</rp>京<rp>(</rp><rt>きょう</rt><rp>)</rp></ruby></p></body></html>'
    expect(blockToText(parseXhtmlBlocks(html)[0])).toBe('東京')
  })

  it('surrounding text is unaffected by ruby suppression', () => {
    const blocks = parseXhtmlBlocks('<html><body><p>前<ruby>漢<rt>かん</rt></ruby>後</p></body></html>')
    expect(blockToText(blocks[0])).toBe('前漢後')
  })

  // The suppression is a state machine, not a depth counter, precisely
  // because rt/rp have OPTIONAL end tags (an unclosed <rt> is spec-legal) and
  // a counter would strand — silently blanking the rest of the document.
  const text = (html: string) =>
    parseXhtmlBlocks(`<html><body>${html}</body></html>`)
      .map((b) => blockToText(b))
      .filter(Boolean)

  it('an unclosed <rt> does not blank following content (no stranding)', () => {
    expect(text('<p><ruby>漢<rt>かん</ruby>字を読む</p><p>次の段落</p>')).toEqual(['漢字を読む', '次の段落'])
  })

  it('even an unclosed <ruby> recovers at the next block boundary (lenient)', () => {
    expect(text('<p><ruby>漢<rt>かん字を読む</p><p>次の段落は消えない</p>')).toEqual(['漢', '次の段落は消えない'])
  })

  it('consecutive <rt> without <rp> keep only the base', () => {
    expect(text('<p><ruby>漢<rt>かん<rt>じ</ruby></p>')).toEqual(['漢'])
  })
})

describe('fixed-layout (pre-paginated)', () => {
  it('rendition properties survive to metadata.properties', () => {
    const book = parse(
      writeEpub({
        metadata: {
          title: 'Fixed',
          language: 'ja',
          properties: {
            'rendition:layout': 'pre-paginated',
            'rendition:orientation': 'portrait',
            'rendition:spread': 'none',
          },
        },
        chapters: [{ title: 'P1', content: { text: 'ページ一。' } }],
        options: { fixedLayout: { width: 1200, height: 1600 } },
      }),
    )
    expect(book.metadata.properties['rendition:layout']).toEqual(['pre-paginated'])
    expect(book.metadata.properties['rendition:orientation']).toEqual(['portrait'])
    expect(book.metadata.properties['rendition:spread']).toEqual(['none'])
  })
})

describe('documented limitation: vertical writing-mode is presentational', () => {
  // writing-mode: vertical-rl is CSS, and the parser runs no CSS engine, so
  // "verticalness" is not a surfaced property (there is nothing in the OPF to
  // read — unlike page-progression-direction, which IS surfaced above). The
  // CONTENT still extracts correctly; only the presentational orientation is
  // out of scope. This test pins that contract so the gap is intentional, not
  // a silent miss.
  it('vertical Japanese content extracts correctly; orientation is simply not modeled', () => {
    const blocks = parseXhtmlBlocks(
      '<html><body><p style="writing-mode: vertical-rl">吾輩は猫である。名前はまだ無い。</p></body></html>',
    )
    expect(blockToText(blocks[0])).toBe('吾輩は猫である。名前はまだ無い。')
    // (no book.writingMode / block.orientation exists by design)
  })
})

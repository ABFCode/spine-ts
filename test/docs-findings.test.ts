// Found by building small apps with nothing but the documentation.
import { describe, expect, it } from 'vitest'
import { blocksToText, blockToText, indexAt, parse, parseXhtmlBlocks } from '../src/index'
import { kindleToSpec } from '../src/read/kindle'
import { finishPage } from '../src/read/kindle/finishPage'
import { findChapters, textToSpec } from '../src/read/text'
import { blocksToXhtml, bookToSpec, extractDocumentMetadata, textToParagraphBlocks, writeEpub, type EpubSpec } from '../src/write'
import { isWellFormed } from '../src/write/wellFormed'
import { CONTAINER_XML, makeZip } from './helpers'
import { newBook, oldBook } from './kindle-file'

const spec = (chapter: Partial<EpubSpec['chapters'][number]>, more: Partial<EpubSpec> = {}): EpubSpec => ({ metadata: { title: 'T', language: 'he' }, chapters: [{ title: 'A', content: { text: 'x' }, ...chapter }], ...more })
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

describe('language and direction', () => {
  it('of a page are told, the body before the root', () => {
    const page = (root: string, body: string) => parse(writeEpub(spec({ content: { xhtml: `<html xmlns="http://www.w3.org/1999/xhtml"${root}><head><title>a &lt;body dir="ltr"></title></head><body${body}><p>x</p></body></html>` } }))).pageInfo(0)
    expect(page(' lang="he" dir="rtl"', '')).toEqual({ language: 'he', dir: 'rtl' })
    expect(page(' xml:lang="he" dir="ltr"', ' lang="ar" dir="RTL"')).toEqual({ language: 'ar', dir: 'rtl' })
    expect(page('', ' dir="sideways"')).toEqual({})
    expect(page('><!-- <body dir="ltr"> --><x', ' dir="rtl"><svg><foreignObject><html lang="fr"></html></foreignObject></svg><p')).toEqual({ dir: 'rtl' })
    expect(parse(writeEpub(spec({ dir: 'rtl', language: 'ar' }))).pageInfo(0)).toEqual({ language: 'ar', dir: 'rtl' })
    expect(parse(writeEpub(spec({}))).pageInfo(7)).toEqual({})
  })

  it('of an element hold for the blocks in it', () => {
    const attrs = (html: string) => parseXhtmlBlocks(html, { blockAttributes: true }).map((block) => block.attrs)
    expect(attrs('<div dir="rtl" xml:lang="he" class="c"><p>a</p><section lang="ar"><h2 dir="ltr">b</h2><ul><li>c</li></ul></section></div><p>d</p>')).toEqual([
      { lang: 'he', dir: 'rtl' }, { lang: 'ar', dir: 'ltr' }, { lang: 'ar', dir: 'rtl' }, undefined,
    ])
    // the paragraph of an item still gives it its class
    expect(attrs('<div lang="he"><ul><li><p class="p">a</p></li></ul></div>')).toEqual([{ class: 'p', lang: 'he' }])
    expect(attrs('<ul class="u" lang="de" dir="rtl">x<li>a</li></ul><p xml:lang="fr" lang="en">b</p><div lang="fr"><p lang="">c</p></div>')).toEqual([{ lang: 'de', dir: 'rtl' }, { lang: 'de', dir: 'rtl' }, { lang: 'fr' }, undefined])
    expect(parseXhtmlBlocks('<div dir="rtl"><p>a</p></div>')[0].attrs).toBeUndefined()
  })
})

describe('what a reader has to know', () => {
  const book = (files: Record<string, string | Uint8Array>, spine: string) =>
    parse(makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest>${['a', 'b'].map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${spine}</spine></package>`,
      ...files,
    }))
  const page = '<html><head><title>First</title></head><body><p>x<img src="p.png"/></p></body></html>'

  it('warns at once of pages that are not in the file', () => {
    const { warnings } = book({ 'OEBPS/a.xhtml': page }, '<itemref idref="a"/><itemref idref="b"/>')
    expect(warnings.filter(({ code }) => code === 'spine').map(({ message }) => message)).toEqual(['1 page(s) of the reading order are not in the file: OEBPS/b.xhtml'])
  })

  it('says that title and cover are guesses', () => {
    const guessed = book({ 'OEBPS/a.xhtml': page, 'OEBPS/p.png': PNG }, '<itemref idref="a"/>')
    expect([guessed.metadata.title, guessed.cover()?.href]).toEqual(['First', 'OEBPS/p.png'])
    expect(guessed.warnings.map(({ code, path }) => [code, path])).toEqual([['metadata', 'OEBPS/a.xhtml'], ['metadata', 'OEBPS/p.png']])
  })

  it('does not call a cover a guess that the guide names, and counts a lost page once', () => {
    const guide = (href: string) => parse(makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0"><metadata><dc:title>T</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="b"/></spine><guide><reference type="cover" title="Cover" href="${href}"/></guide></package>`,
      'OEBPS/a.xhtml': page,
      'OEBPS/p.png': PNG,
    }))
    const about = (code: string, book: ReturnType<typeof guide>) => book.warnings.filter((w) => w.code === code).map(({ message }) => message)
    expect([about('metadata', guide('a.xhtml')), about('metadata', guide('p.png')), about('metadata', guide('b.xhtml')).length]).toEqual([[], [], 1])
    expect(about('spine', guide('a.xhtml'))).toEqual(['1 page(s) of the reading order are not in the file: OEBPS/b.xhtml'])
  })

  it('does not nest without end', () => {
    const blocks = parseXhtmlBlocks(`${'<blockquote>'.repeat(5000)}a${'</blockquote>'.repeat(5000)}${'<ul><li>b'.repeat(5000)}`)
    expect(Math.max(...blocks.map(({ level = 0 }) => level))).toBe(100)
  })
})

describe('writing', () => {
  it('knows the pictures of a srcset', () => {
    const { mediaHrefs } = extractDocumentMetadata('<p><img src="a.png" srcset="a2.png 2x, a3.png 3x"/></p><picture><source srcset="s.png"/><img src="data:image/png;base64,AA=="/></picture>', 'text/c.xhtml')
    expect(mediaHrefs).toEqual(expect.arrayContaining(['text/a.png', 'text/a2.png', 'text/a3.png', 'text/s.png']))
    const files = (srcset: string) => extractDocumentMetadata(`<img srcset="${srcset}"/>`).mediaHrefs
    expect([files('a.png 1x,b.png 2x'), files('a.png ,b.png 2x,'), files(' a,b.png 100w , c.png'), files(' , '), files('a.png'), files('data:image/png;base64,AA== 1x, d.png')]).toEqual([
      ['a.png', 'b.png'], ['a.png', 'b.png'], ['a,b.png', 'c.png'], [], ['a.png'], ['data:image/png;base64,AA==', 'd.png'],
    ])
    const warnings: string[] = []
    writeEpub(spec({ content: { xhtml: '<p><img alt="" src="a.png" srcset="a2.png 2x"/></p>' }, href: 'c.xhtml' }, { resources: [{ href: 'a.png', bytes: PNG }] }), { onWarning: ({ message }) => warnings.push(message) })
    expect(warnings).toEqual([expect.stringContaining('a2.png')])
  })

  it('joins wrapped Japanese also where a line ends or begins with a long vowel or dots', () => {
    const line = 'あいうえおかきくけこさしすせそたちつて'
    for (const [end, start] of [['ー', ''], ['・', ''], ['……', ''], ['――', ''], ['か', 'ーか'], ['か', '……か']]) {
      const text = [line + end, start + line, line + 'と', 'あい。'].join('\n')
      expect(blocksToText(textToParagraphBlocks(text)), end + start).toBe(text.replace(/\n/g, ''))
    }
    expect(blocksToText(textToParagraphBlocks('He waited for a very long time indeed…\nand left'))).toBe('He waited for a very long time indeed… and left')
  })
})

describe('pages of Kindle files', () => {
  const xhtml = (file: Uint8Array) => (kindleToSpec(file).chapters[0].content as { xhtml: string }).xhtml
  const newer = (body: string, head = '') => xhtml(newBook([`<html><head><title>t</title>${head}</head><body cid="b" linkified="3">${body}</body></html>`]))

  it('have only attributes that EPUB knows, but all in a drawing', () => {
    const page = newer('<p cid="c1" class="k" data-x="1" aria-label="l">a</p><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0" pathLength="2"/></svg><table border="3" cellspacing="0" cellpadding="4"><tr><td>b</td></tr></table>', '<meta content="made by"/><meta name="author" content="A"/>')
    expect(page).toContain('<body><p class="k" data-x="1" aria-label="l">a</p>')
    expect(page).toContain('<path d="M0" pathLength="2"/>')
    expect(page).toContain('<table border="1" style="border-spacing: 0"><tr><td>b</td></tr></table>')
    expect(page).not.toContain('made by')
    expect(page).toContain('<meta name="author" content="A"/>')
  })

  it('have CSS for the looks that HTML no longer has, and all of a drawing whose names have a prefix', () => {
    const page = newer('<table bgcolor="#FFFF00"><tr><td bgcolor="red" nowrap="nowrap">a</td></tr></table><p><font color="red" size="5" face="Arial;x">b</font></p>')
    expect(page).toContain('<table style="background-color: #ffff00"><tr><td style="background-color: red; white-space: nowrap">a</td></tr></table><p><span style="color: red; font-size: x-large; font-family: Arialx">b</span></p>')
    const drawing = '<svg:svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><svg:path d="M0" fill="red"/></svg:svg>'
    expect(newer(`<div>${drawing}<p cid="1">c</p></div>`)).toContain(`<div>${drawing}<p>c</p></div>`)
  })

  it('take no time for nesting without end', () => {
    const n = 40_000
    const start = performance.now()
    for (const body of [`<p>${'<span>'.repeat(n)}${'<hr/>'.repeat(n)}`, '<span>'.repeat(n) + '</b>'.repeat(n), '<i>'.repeat(n) + '<li value="1"/>'.repeat(n)]) finishPage(`<html><body>${body}</body></html>`, 't')
    expect(performance.now() - start).toBeLessThan(5000)
  })

  it('number only the items of numbered lists', () => {
    const lists = '<ul><li value="1">a</li></ul><ol><li value="4">b<ul><li value="1">c</li></ul></li><li value="6">d</li></ol>'
    const numbers = (page: string) => [...page.matchAll(/<li( value="\d")?>/g)].map(([, value]) => value)
    expect(numbers(newer(lists))).toEqual([undefined, ' value="4"', undefined, ' value="6"'])
    expect(numbers(xhtml(oldBook(`<html><body>${lists}</body></html>`)))).toEqual([undefined, ' value="4"', undefined, ' value="6"'])
  })

  it('have a div where a span holds a block', () => {
    const page = newer('<span class="a">x <span id="i"><div>y</div></span> z</span><p><span>in</span></p><p><span><div>no room</div></span></p>')
    expect(page).toContain('<div class="a">x <div id="i"><div>y</div></div> z</div><p><span>in</span></p><p><span><div>no room</div></span></p>')
    expect(isWellFormed(page, false)).toBe(true)
  })
})

it('a rewritten book keeps the direction of its pages', () => {
  const source = writeEpub(spec({ content: { xhtml: '<html xmlns="http://www.w3.org/1999/xhtml" lang="he"><head><title>T</title></head><body dir="rtl"><p>x</p></body></html>' } }))
  for (const documents of ['repair', 'rebuild'] as const) expect(parse(writeEpub(bookToSpec(parse(source), { documents }))).pageInfo(0)).toEqual({ language: 'he', dir: 'rtl' })
})

describe('chunks', () => {
  const sentence = 'The road went on over the hill. '
  const page = `<h2 id="one">One</h2><p>${sentence.repeat(3)}</p><p id="mark"></p><h2 id="two">Two</h2><p>${sentence.repeat(40)}</p><p>Short.</p>`
  const book = parse(writeEpub(spec({ content: { xhtml: page }, href: 'a.xhtml' }, { toc: [{ label: 'One', href: 'a.xhtml#one' }, { label: 'Two', href: 'a.xhtml#two' }] })))

  it('tell where the piece of a long paragraph stands in it', () => {
    const chunks = book.chunks({ mode: 'size', maxChars: 300 })
    const pieces = chunks.filter(({ textRange }) => textRange)
    expect(pieces.length).toBeGreaterThan(3)
    for (const { text, start, textRange } of pieces) expect(blockToText(book.blocks(start.spineIndex)[textRange!.blockIndex]).slice(textRange!.start, textRange!.end)).toBe(text)
    for (const chunk of chunks) expect('textRange' in chunk).toBe(pieces.includes(chunk))
  })

  it('have text of one chapter if asked', () => {
    const chapters = book.chapters()
    const mixed = (splitAtChapters?: boolean) => book.chunks({ mode: 'size', maxChars: 2000, splitAtChapters }).filter(({ text }) => text.includes('One') && text.includes('Two')).length
    expect([mixed(), mixed(false), mixed(true)]).toEqual([1, 1, 0])
    const chunks = book.chunks({ mode: 'size', maxChars: 2000, splitAtChapters: true })
    expect(chunks.map(({ start }) => indexAt(chapters, start))).toEqual([0, 1])
    expect(chunks[0].end).toEqual(chapters[1].start)
    // still every block once
    expect(blocksToText(chunks.flatMap(({ start, end }) => book.blocksInRange(start, end)))).toBe(blocksToText(book.blocks(0)))
    // blocks without text above a chapter are none of it
    const blank = '<p>\u00a0</p>'
    const gaps = parse(writeEpub(spec({ content: { xhtml: `${blank}<h2 id="one">One</h2><p>${sentence}</p><p id="gone"></p><p><br/></p><h2 id="two">Two</h2><p>x</p>` }, href: 'a.xhtml' }, { toc: [{ label: 'One', href: 'a.xhtml#one' }, { label: 'Two', href: 'a.xhtml#two' }] })))
    const starts = gaps.chapters().map(({ start }) => start)
    for (const { start, text } of gaps.chunks({ mode: 'size', maxChars: 2000, splitAtChapters: true })) expect(starts, text).toContainEqual(start)
    expect(() => book.chunks({ mode: 'size', splitAtChapters: 'yes' as never })).toThrow('splitAtChapters must be a boolean')
  })
})

describe('text import', () => {
  const PROSE = 'The road went on over the hill, and nobody spoke of what had happened there. '.repeat(12)
  const titles = (...parts: string[]) => findChapters(parts.join('\n\n\n')).filter(({ include }) => include).map(({ title }) => title)

  it('joins number and title where the contents page has both on lines of their own', () => {
    const list = 'CONTENTS\n\nCHAPTER I\nTHE MILL\n\nCHAPTER II\nTHE FARM\n\nCHAPTER III\nTHE INN'
    const chapters = [['I', 'THE MILL'], ['II', 'THE FARM'], ['III', 'THE INN']].flatMap(([n, name]) => [`CHAPTER ${n}\n\n${name}`, PROSE])
    expect(titles(list, ...chapters)).toEqual(['CHAPTER I: THE MILL', 'CHAPTER II: THE FARM', 'CHAPTER III: THE INN'])
  })

  it('nor the only chapter of a part, what every number has below it, or the year above', () => {
    const chaptersOf = (...lines: string[]) => lines.map((line) => (/^(?:PART|BOOK|CHAPTER) /.test(line) ? line : `${line}\n\n${PROSE}`))
    const parts = ['PART I', 'THE ARRIVAL', 'THE STAY', 'PART II', 'THE LEAVING', 'PART III', 'THE RETURN', 'THE FEAST', 'PART IV', 'THE END OF IT']
    expect(titles(`CONTENTS\n\n${parts.join('\n')}`, ...chaptersOf(...parts))).toEqual(parts)
    const books = ['I', 'II', 'III', 'IV'].flatMap((n) => [`BOOK ${n}`, 'THE ARGUMENT'])
    expect(titles(...chaptersOf(...books)).some((title) => title.includes(': '))).toBe(false)
    const listed = ['To the Reader', 'CHAPTER I', 'The Mill', 'CHAPTER II', 'The River', 'CHAPTER III', 'The Sea', 'CHAPTER IV', 'The Shore']
    expect(titles(`CONTENTS\n\n${listed.join('\n')}`, 'LONDON\n1892', ...chaptersOf(...listed))[0]).toBe('To the Reader')
  })

  it('but not a part and the first of its chapters', () => {
    const list = 'CONTENTS\n\nPART ONE\nThe Mill\nThe Farm\nPART TWO\nThe Inn\nThe Ford'
    const text = ['PART ONE\n\nThe Mill', PROSE, 'The Farm', PROSE, 'PART TWO\n\nThe Inn', PROSE, 'The Ford', PROSE]
    expect(titles(list, ...text)).toEqual(['PART ONE', 'The Mill', 'The Farm', 'PART TWO', 'The Inn', 'The Ford'])
  })

  it('takes no number for a chapter that stands within a sentence, as a page number does', () => {
    const numbers = [1, 2, 3, 4].flatMap((n) => [String(n), PROSE])
    expect(titles(...numbers, 'He went on to the farm and', '92', 'nobody saw him there again.', PROSE)).toEqual(['1', '2', '3', '4'])
    expect(titles(...numbers, 'He went on to the farm.', '5', 'Nobody saw him there again.', PROSE)).toEqual(['1', '2', '3', '4', '5'])
  })

  it('keeps how far the lines of a poem are set in', () => {
    const poem = '  The tide comes in,\n      the tide\tgoes out;\n  and none can say\n\n\tA second verse\n  of two lines'
    const lines = (text: string) => (textToSpec(text, { lineBreaks: 'preserve', chapters: 'none' }).chapters[0].content as { inlines: { text: string }[] }[]).map(({ inlines }) => inlines.map(({ text }) => text).join(''))
    expect(lines(poem)).toEqual(['The tide comes in,\n\u00a0\u00a0\u00a0\u00a0the tide goes out;\nand none can say', '\u00a0\u00a0A second verse\nof two lines'])
    expect(lines(`a\n${' '.repeat(60)}b`)).toEqual(['a\nb']) // set to the right
    const letter = '<p>\u00a0\u00a0I write to you.<br/>\u00a0\u00a0\u00a0\u00a0In haste,<br/>\u00a0\u00a0Ann</p><p>\u00a0\u00a0\u00a0Dear<br/>\u00a0Bob</p><p>\u00a0One line.</p>'
    expect(blocksToText(parseXhtmlBlocks(letter))).toBe('I write to you.\n\u00a0\u00a0In haste,\nAnn\n\n\u00a0\u00a0Dear\nBob\n\nOne line.')
    const book = parse(writeEpub(textToSpec(poem, { lineBreaks: 'preserve', metadata: { title: 'P' } })))
    expect(book.blocks(0)[0].inlines?.[2].text).toBe('\u00a0\u00a0\u00a0\u00a0the tide goes out;')
  })
})

describe('elements with an epub:type', () => {
  const again = (html: string) => blocksToXhtml(parseXhtmlBlocks(html), { bodyOnly: true, prettyPrint: false })

  it('are written once, not on each block in them', () => {
    // not as an aside, which reading apps hide in its place
    const notes = '<aside id="n1" epub:type="footnote"><p>a</p><p>b</p></aside><aside id="n2" epub:type="footnote"><p>c</p></aside>'
    expect(again(notes)).toBe('<div id="n1" epub:type="footnote"><p>a</p><p>b</p></div><p id="n2" epub:type="footnote">c</p>')
    expect(again('<section id="c" epub:type="chapter"><h3>I</h3><p>a</p><ul><li>b</li></ul><p id="x">c</p></section><p>d</p>')).toBe('<section epub:type="chapter"><h3 id="c">I</h3><p>a</p><ul><li>b</li></ul><p id="x">c</p></section><p>d</p>')
    expect(again('<p epub:type="epigraph">a</p><ol epub:type="endnotes"><li id="e1">b</li><li id="e2">c</li></ol>')).toBe('<p epub:type="epigraph">a</p><ol><li id="e1" epub:type="endnotes">b</li><li id="e2" epub:type="endnotes">c</li></ol>')
  })

  it('do not cut a list or a quotation', () => {
    for (const html of [
      '<blockquote><p>a</p></blockquote><section epub:type="x"><blockquote><p>b</p></blockquote><p>c</p></section>',
      '<ul><li>a</li></ul><section epub:type="x"><p>b</p><ul><li>c</li></ul></section><ul><li>d</li></ul>',
    ]) {
      const blocks = parseXhtmlBlocks(html)
      expect(parseXhtmlBlocks(blocksToXhtml(blocks, { bodyOnly: true }))).toEqual(blocks)
    }
  })

  it('stay on the blocks of EPUB2 as nothing, and take no time in a long page', () => {
    expect(blocksToXhtml(parseXhtmlBlocks('<aside id="n" epub:type="footnote"><p>a</p><p>b</p></aside>'), { bodyOnly: true, target: 'epub2', prettyPrint: false })).toBe('<p id="n">a</p><p>b</p>')
    const start = performance.now()
    blocksToXhtml(parseXhtmlBlocks(`<ul><li>x</li></ul><section epub:type="x"><ul><li>y</li></ul>${'<p>a</p>'.repeat(40_000)}</section>`))
    expect(performance.now() - start).toBeLessThan(4000)
  })
})

it('says why a fragment is rebuilt, and that pages of HTML5 do not fit EPUB2', () => {
  const messages = (xhtml: string, target: EpubSpec['target']) => {
    const all: string[] = []
    writeEpub(spec({ content: { xhtml }, href: 'a.xhtml' }, { target }), { onWarning: ({ message }) => all.push(message) })
    return all.join('\n')
  }
  expect(messages('<p>a<br>b</p>', 'epub3')).toContain('(it is not well-formed XML, as with <br> for <br/>); rebuilt')
  expect(messages('<section><p>a</p></section>', 'epub2')).toContain('(EPUB2 has no <section>); rebuilt')
  expect(messages('<p role="note">a</p>', 'epub2')).toContain('(EPUB2 has no role on <p>); rebuilt')
  expect(messages('<p>a</p>', 'epub2')).toBe('')
  const whole = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body class="b">${body}</body></html>`
  expect(messages(whole('<section><p>a</p></section>'), 'epub2')).toContain('1 page(s) are HTML5')
  expect(messages(whole('<p>a</p>'), 'epub2')).toBe('')
  expect(messages('<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>a</p></body></html>', 'epub2')).toContain('1 page(s) are HTML5')
})

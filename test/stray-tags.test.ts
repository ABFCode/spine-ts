import { describe, it, expect } from 'vitest'
import { blocksToText, parse, parseXhtmlBlocks } from '../src/index'
import { escapeWords } from '../src/strayTags'
import { blocksToXhtml } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const read = (html: string) => blocksToText(parseXhtmlBlocks(`<html><body>${html}</body></html>`))

describe('words in angle brackets', () => {
  it.each([
    ['<p>He got <Glory of Heaven> today.</p>', 'He got <Glory of Heaven> today.'],
    ['<p><Rage: 10></p><p>next</p>', '<Rage: 10>\n\nnext'],
    ["<p>the <Hero's Sword (A+)> fell</p>", "the <Hero's Sword (A+)> fell"],
    ['<p><Settings></p>', '<Settings>'],
    ['<p>HP <Current HP 10/20></p>', 'HP <Current HP 10/20>'],
    ['<p>x <dungeon capture:="" a="" saint=""></dungeon> y</p>', 'x <dungeon capture: a saint> y'],
    ['<p>x <Dungeon Capture=""/> y</p>', 'x <Dungeon Capture> y'],
    ['<p>2 <b>bold <Top Player></b> z</p>', '2 bold <Top Player> z'],
    // what an XML tool makes of one word: an element up to the end of the paragraph
    ['<p>one of the <top>, the queen</top></p>', 'one of the <top>, the queen'],
    ['<p><em>remove the <poison> inside</poison></em></p>', 'remove the <poison> inside'],
    ['<p>known in the <river>.</river></p>', 'known in the <river>.'],
    ['<p>the <top>, a</top></p><p>the <top>, b</top></p>', 'the <top>, a\n\nthe <top>, b'],
  ])('keeps %s', (html, text) => expect(read(html)).toBe(text))

  it('keeps elements it does not know as elements', () => {
    for (const html of [
      '<p>a<pagebreak/>b</p>', '<p>a<pagebreak number="5"/>b</p>', '<p><lettrine>T</lettrine>he</p>', '<p><Drop>T</Drop>he</p>',
      '<p><smallcaps>All of it</smallcaps></p>', '<p>a <note> b</note> c</p>', '<p>a <foo><i>b</i></foo></p>',
      '<p>a<mbp:pagebreak/>b</p>', '<p><st1:place w:st="on">Rome</st1:place></p>', '<p><o:p></o:p>x</p>', '<p><my-widget hidden="">x</my-widget></p>',
      '<p>x<svg><g><path d="M0"/></g></svg></p>', '<p><math><mi>x</mi><mfenced open="" close=""><mn>1</mn></mfenced></math></p>', '<p><video controls="">x</video></p>', '<p><img alt="" src=""/>x</p>',
    ]) expect([html, escapeWords(html)]).toEqual([html, html])
  })

  it('keeps an element that begins with a mark, or holds nothing', () => {
    for (const html of [
      '<blockquote><p>a</p><attribution>— Shakespeare</attribution></blockquote>', '<p><line>“Tyger Tyger,</line></p>', '<p>See <pagenum>[12]</pagenum></p>', '<p>He said <sc>“No.”</sc></p>',
      '<table><tr><td><money>$5</money></td></tr></table>', '<div><my-widget> </my-widget></div>', '<div><poem>\n  <line>a</line></poem></div>', '<p><note> a </note></p>', '<p>a <top>, b</p>', '<p><pagenum> 12</pagenum></p>', '<div><poem>\n  Roses are red</poem></div>', '<p><sc>, the queen</sc></p>',
      `<p>one of the <top>, the queen ${'x '.repeat(6000)}x</top></p>`,
    ]) expect([html, escapeWords(html)]).toEqual([html, html])
  })

  it('leaves elements alone whose attributes are empty or that end', () => {
    for (const html of ['<p>a<Pagebreak/>b</p>', '<p>a<SPACER>b</p>', '<p><widget hidden="">x</widget></p>', '<p><anchor id=""/>x</p>', '<p><custom xmlns="">x</custom></p>', '<p><my-widget hidden>x</my-widget></p>']) {
      expect([html, escapeWords(html)]).toEqual([html, html])
    }
    expect(read('<p>the <Half-Elf Warrior> left</p>')).toBe('the <Half-Elf Warrior> left')
  })

  it('does not break the tags around them', () => {
    expect(read('<p><Level Up></p><p><span title="see <Foo">text</span> after</p>')).toBe('<Level Up>\n\ntext after')
    expect(read('<p><Level Up></p><p><img src="a.jpg" alt="a<b" title=""/>caption</p>')).toBe('<Level Up>\n\na<bcaption')
    expect(escapeWords('<p><Level Up></p><xmp>a <Foo Bar> b</xmp><!-- <Foo Bar> --><script>a <b c> d</script>')).toBe('<p>&lt;Level Up&gt;</p><xmp>a <Foo Bar> b</xmp><!-- <Foo Bar> --><script>a <b c> d</script>')
  })

  it('keeps them in the contents list as well', () => {
    const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>P</title></head><body>${body}</body></html>`
    const book = parse(makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
      'OEBPS/n.xhtml': page('<nav epub:type="toc"><ol><li><a href="c.xhtml">Chapter 1 <Level Up></a></li></ol></nav>'),
      'OEBPS/c.xhtml': page('<h1>Chapter 1 <Level Up></h1>'),
    }))
    expect(book.toc[0].label).toBe('Chapter 1 <Level Up>')
    expect(book.chapters()[0]).toMatchObject({ title: 'Chapter 1 <Level Up>', text: 'Chapter 1 <Level Up>' })
  })

  it('goes on after a formula', () => {
    expect(read('<p><math><mi>x</mi></math> and <Level Up></p>')).toBe('x and <Level Up>')
  })

  it('survives a rewrite', () => {
    const [block] = parseXhtmlBlocks('<p>He got <Glory of Heaven> & more.</p>')
    expect(parseXhtmlBlocks(blocksToXhtml([block]))).toEqual([block])
  })

  it('stays linear', () => {
    const start = performance.now()
    for (const evil of ['<a b '.repeat(100_000), '<x y>'.repeat(100_000), `<x ${'a="" '.repeat(100_000)}>`, `<x ${' '.repeat(200_000)}`, `<x ${'='.repeat(200_000)}>`, '<Xy>'.repeat(50_000) + '</Q>'.repeat(50_000), '<title>'.repeat(50_000), '<a b="'.repeat(50_000), '<math>'.repeat(50_000), '<!--'.repeat(50_000)]) {
      parseXhtmlBlocks(evil)
      escapeWords(evil)
    }
    expect(performance.now() - start).toBeLessThan(3000)
  })
})

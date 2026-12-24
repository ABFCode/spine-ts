import { describe, it, expect } from 'vitest'
import { blocksToText, parseXhtmlBlocks } from '../src/index'
import { escapeWords } from '../src/strayTags'
import { blocksToXhtml } from '../src/write'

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
  ])('keeps %s', (html, text) => expect(read(html)).toBe(text))

  it('keeps elements it does not know as elements', () => {
    for (const html of [
      '<p>a<pagebreak/>b</p>', '<p>a<pagebreak number="5"/>b</p>', '<p><lettrine>T</lettrine>he</p>', '<p><Drop>T</Drop>he</p>',
      '<p>a<mbp:pagebreak/>b</p>', '<p><st1:place w:st="on">Rome</st1:place></p>', '<p><o:p></o:p>x</p>', '<p><my-widget hidden="">x</my-widget></p>',
      '<p>x<svg><g><path d="M0"/></g></svg></p>', '<p><math><mi>x</mi><mfenced open="" close=""><mn>1</mn></mfenced></math></p>', '<p><video controls="">x</video></p>', '<p><img alt="" src=""/>x</p>',
    ]) expect([html, escapeWords(html)]).toEqual([html, html])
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
    for (const evil of ['<a b '.repeat(100_000), '<x y>'.repeat(100_000), `<x ${'a="" '.repeat(100_000)}>`, `<x ${' '.repeat(200_000)}`, `<x ${'='.repeat(200_000)}>`, '<Xy>'.repeat(50_000) + '</Q>'.repeat(50_000)]) {
      parseXhtmlBlocks(evil)
      escapeWords(evil)
    }
    expect(performance.now() - start).toBeLessThan(3000)
  })
})

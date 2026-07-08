// Phase 3: lineBreaks handling, Gutenberg boilerplate stripping, and
// authored-heading title derivation (docs/PLAN-text-ingestion.md §5 phase 3).
import { describe, it, expect } from 'vitest'
import { strToU8 } from 'fflate'
import { textToSpec, textToBook } from '../src/read/text/index'
import { textToBlocks } from '../src/read/text/paragraphs'
import { collectWarnings as collect } from './helpers'

describe('lineBreaks', () => {
  it("'space' (default): wrapped lines join with spaces", () => {
    const book = textToBook('One line\nwrapped at 72 cols.\n\nSecond para.', {
      chapters: 'none',
      metadata: { title: 'T' },
    })
    const paras = book.blocks(0)
    expect(paras[0].inlines?.[0].text).toBe('One line wrapped at 72 cols.')
    expect(paras).toHaveLength(2)
  })

  it("'preserve': single newlines become <br/> and survive the round-trip", () => {
    const book = textToBook('Roses are red\nviolets are blue\n\nSecond stanza.', {
      chapters: 'none',
      lineBreaks: 'preserve',
      metadata: { title: 'T' },
    })
    const inlines = book.blocks(0)[0].inlines ?? []
    expect(inlines.map((i) => i.text)).toEqual(['Roses are red', '\n', 'violets are blue'])
    // extraction respects the hard break too
    expect(book.chapters()[0].text).toContain('Roses are red\nviolets are blue')
  })

  it("'preserve' composes with heuristic splitting (heading + hard-break body)", () => {
    const book = textToBook('Chapter 1\n\nline one\nline two', {
      lineBreaks: 'preserve',
      metadata: { title: 'T' },
    })
    const blocks = book.blocks(0)
    expect(blocks[0].kind).toBe('heading')
    expect(blocks[1].inlines?.map((i) => i.text)).toEqual(['line one', '\n', 'line two'])
  })

  it('textToBlocks unit: a whitespace-only line separates paragraphs (writer parity); inner runs collapse', () => {
    const blocks = textToBlocks('a  b\n   \nc\td', 'preserve')
    expect(blocks).toHaveLength(2)
    expect(blocks[0].inlines?.map((i) => i.text)).toEqual(['a b'])
    expect(blocks[1].inlines?.map((i) => i.text)).toEqual(['c d'])
    const hard = textToBlocks('a\nb', 'preserve')
    expect(hard[0].inlines?.map((i) => i.text)).toEqual(['a', '\n', 'b'])
  })
})

describe('stripBoilerplate', () => {
  const PG = [
    'The Project Gutenberg eBook of Test, by Anon',
    'This eBook is for the use of anyone anywhere...',
    '*** START OF THE PROJECT GUTENBERG EBOOK TEST ***',
    'Chapter 1',
    '',
    'Real content.',
    '*** END OF THE PROJECT GUTENBERG EBOOK TEST ***',
    'End matter license text.',
  ].join('\n')

  it('removes PG header and footer with warnings; content splits normally', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec(PG, { stripBoilerplate: true, metadata: { title: 'T' }, onWarning })
    expect(spec.chapters.map((c) => c.title)).toEqual(['Chapter 1'])
    const strips = warnings.filter((w) => w.code === 'boilerplate_stripped')
    expect(strips).toHaveLength(2)
    expect(strips[0].message).toContain('header')
    expect(strips[1].message).toContain('footer')
    // license text contributed nothing
    const body = JSON.stringify(spec.chapters)
    expect(body).not.toContain('license')
    expect(body).not.toContain('anyone anywhere')
  })

  it('off by default: sentinels remain content', () => {
    const spec = textToSpec(PG, { metadata: { title: 'T' } })
    expect(JSON.stringify(spec.chapters)).toContain('anyone anywhere')
  })

  it('text without sentinels is untouched and unwarned', () => {
    const { warnings, onWarning } = collect()
    textToSpec('Just a book.\n\nNothing special.', { stripBoilerplate: true, metadata: { title: 'T' }, onWarning })
    expect(warnings.some((w) => w.code === 'boilerplate_stripped')).toBe(false)
  })

  it('a part that is ALL boilerplate is skipped; all-boilerplate input throws empty_input', () => {
    // nothing between the markers: the region between START and END is where
    // the book text lives in real PG files
    const allPg =
      'header license text\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\n\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\nfooter license text'
    expect(() => textToSpec(allPg, { stripBoilerplate: true, metadata: { title: 'T' } })).toThrowError(
      expect.objectContaining({ code: 'empty_input' }),
    )
  })

  it('an END sentinel with no content before it is ignored (no data loss)', () => {
    // review finding: a footer fragment at the top used to classify the
    // whole body as license text
    const { warnings, onWarning } = collect()
    const text = '*** END OF THE PROJECT GUTENBERG EBOOK X ***\n\nActual body here.'
    const spec = textToSpec(text, { stripBoilerplate: true, metadata: { title: 'T' }, onWarning })
    expect(JSON.stringify(spec.chapters)).toContain('Actual body here.')
    expect(warnings.some((w) => w.code === 'boilerplate_stripped')).toBe(false)
  })

  it("'THIS' sentinel variant and missing footer strip header only", () => {
    const text = 'header junk\n*** START OF THIS PROJECT GUTENBERG EBOOK Y ***\nBody line.'
    const { warnings, onWarning } = collect()
    const spec = textToSpec(text, { stripBoilerplate: true, metadata: { title: 'T' }, onWarning })
    expect(JSON.stringify(spec.chapters)).toContain('Body line.')
    expect(JSON.stringify(spec.chapters)).not.toContain('header junk')
    expect(warnings.filter((w) => w.code === 'boilerplate_stripped')).toHaveLength(1)
  })
})

describe('title derivation from an authored heading', () => {
  it("an opening '# Title' becomes the book title, demoted to a title page — never a duplicate heading", () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec('# My Actual Book\n\nContent.\n\n## Chapter One\n\nMore.', { onWarning })
    expect(spec.metadata.title).toBe('My Actual Book')
    expect(warnings.some((w) => w.code === 'title_derived')).toBe(true)
    expect(warnings.some((w) => w.code === 'title_defaulted')).toBe(false)
    // the consumed heading is NOT re-emitted: chapter 1 is a title page with
    // the preamble text and no heading block, chapter 2 the real chapter
    expect(spec.chapters.map((c) => c.title)).toEqual(['My Actual Book', 'Chapter One'])
    expect(spec.chapters[0].content).toEqual({ text: 'Content.' })
  })

  it('a bodiless opening title line vanishes entirely after being consumed', () => {
    const spec = textToSpec('# My Book\n\n## Chapter One\n\nBody.')
    expect(spec.metadata.title).toBe('My Book')
    expect(spec.chapters.map((c) => c.title)).toEqual(['Chapter One'])
  })

  it('an authored H1 outranks the filename of a sole named part', () => {
    // review finding: the filename fallback used to shadow the authored title
    const { warnings, onWarning } = collect()
    const spec = textToSpec([{ name: 'my-book.txt', text: '# The Real Title\n\nContent.' }], { onWarning })
    expect(spec.metadata.title).toBe('The Real Title')
    expect(warnings.some((w) => w.code === 'title_derived')).toBe(true)
  })

  it('derivation searches past a front-matter-only first part', () => {
    const spec = textToSpec([
      { name: '00-notes.txt', text: 'Translator notes, no headings.' },
      { name: '01-book.txt', text: '# Real Title\n\n## Chapter One\n\nBody.' },
    ])
    expect(spec.metadata.title).toBe('Real Title')
  })

  it("a detected 'Chapter 1' line is NOT promoted to book title", () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec('Chapter 1\n\nContent.', { onWarning })
    expect(spec.metadata.title).toBe('Untitled')
    expect(warnings.some((w) => w.code === 'title_defaulted')).toBe(true)
  })

  it('explicit title always wins over an authored heading (heading stays a chapter)', () => {
    const spec = textToSpec('# Kept As Chapter\n\nContent.', { metadata: { title: 'Right' } })
    expect(spec.metadata.title).toBe('Right')
    expect(spec.chapters[0].title).toBe('Kept As Chapter')
  })
})

describe('CLI parity (per-part multi-file ingest)', () => {
  it('named byte parts with per-part mode mirror the text-dir-to-epub flow', () => {
    const enc = strToU8
    const book = textToBook(
      [
        { name: '01-intro.txt', bytes: enc('Intro text.') },
        { name: '02-body.md', bytes: enc('Body text.') },
      ],
      { chapters: 'per-part', metadata: { title: 'Dir' } },
    )
    expect(book.chapters().map((c) => c.title)).toEqual(['01 intro', '02 body'])
  })
})

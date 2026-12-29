// Phase 2: the chapter-splitting engine — per-rule coverage, mode dispatch,
// consistency guards, false-positive fixtures, and the warning stream that
// pins every decision (docs/PLAN-text-ingestion.md §3).
import { describe, it, expect } from 'vitest'
import { textToSpec, textToBook, BUILTIN_RULES } from './engine'
import { splitByBlankRuns } from '../src/read/text/split'
import { splitByRules } from './engine'
import type { Warning, Block } from '../src/types'
import { collectWarnings as collect } from './helpers'

const warnSink = () => {
  const warnings: Warning[] = []
  return { warnings, warn: (code: Warning['code'], message: string, path = '') => warnings.push({ code, message, path }) }
}
const titles = (spec: { chapters: { title: string }[] }) => spec.chapters.map((c) => c.title)

describe('built-in rules (heuristic mode)', () => {
  it.each([
    ['arabic', 'Chapter 1'],
    ['arabic with title', 'Chapter 12: The Storm'],
    ['roman', 'CHAPTER IV'],
    ['abbreviated', 'Ch. 3'],
    ['worded', 'Chapter One'],
    ['worded compound', 'Chapter Twenty-Two'],
  ])('chapter-word matches %s (%s)', (_label, heading) => {
    const spec = textToSpec(`Intro.\n\n${heading}\n\nBody text.`, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['T', heading])
  })

  it.each([
    ['part', 'Part Two'],
    ['book', 'BOOK II'],
    ['volume', 'Volume 3'],
  ])('part-word matches %s (%s)', (_label, heading) => {
    const spec = textToSpec(`Intro.\n\n${heading}\n\nBody.`, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['T', heading])
  })

  it('front-back matches prologue/epilogue when isolated', () => {
    const text = 'Prologue\n\nOnce upon a time.\n\nChapter 1\n\nIt began.\n\nEpilogue\n\nIt ended.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['Prologue', 'Chapter 1', 'Epilogue'])
  })

  it('takes the volumes of a classic for chapters, not a citation of one', () => {
    const cut = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => c.title)
    expect(cut(['一', '二', '三'].map((n) => `漢書　卷${n}\n\n正文正文正文。`).join('\n\n'))).toEqual(['漢書 卷一', '漢書 卷二', '漢書 卷三'])
    expect(cut(['一', '二', '三'].map((n) => `第${n}章\n\n正文正文正文。\n\n詳見 卷${n === '一' ? '三' : '五章'}\n\n正文\n卷三\n正文`).join('\n\n'))).toEqual(['第一章', '第二章', '第三章'])
  })
  it('cjk-chapter matches hanzi and arabic numerals', () => {
    const text = '第一章 起点\n\n正文。\n\n第12章 转折\n\n更多正文。\n\n第三卷 终结\n\n结束。'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['第一章 起点', '第12章 转折', '第三卷 终结'])
  })

  it('md-heading matches #/##/### and strips the markers from the title', () => {
    const text = '# One\n\nBody.\n\n## Two\n\nMore.\n\n#### not a chapter\n\nStill more.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['One', 'Two'])
  })

  it('numbered-only fires with >= 3 isolated bare numbers', () => {
    const text = 'Preamble.\n\n1.\n\nFirst.\n\n2.\n\nSecond.\n\n3.\n\nThird.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['T', '1.', '2.', '3.'])
  })

  it('the break line becomes a real heading block; body starts after it', () => {
    const book = textToBook('Chapter 1\n\nFirst paragraph.', { metadata: { title: 'T' } })
    const blocks = book.blocks(0)
    expect(blocks[0].kind).toBe('heading')
    expect(blocks[0].inlines?.[0].text).toBe('Chapter 1')
    expect(blocks[1].kind).toBe('paragraph')
    expect(blocks[1].inlines?.[0].text).toBe('First paragraph.')
    // the heading line is not duplicated as a paragraph
    expect(blocks.filter((b: Block) => b.kind === 'paragraph')).toHaveLength(1)
  })
})

describe('false positives (bias: under-split)', () => {
  it('a single ALL-CAPS dedication does not split (consistency guard)', () => {
    const { warnings, onWarning } = collect()
    const text = 'FOR MY MOTHER\n\nA long novel begins here with no chapter markers at all.\n\nAnd continues.'
    const spec = textToSpec(text, { metadata: { title: 'T' }, onWarning })
    expect(spec.chapters).toHaveLength(1)
    expect(warnings.map((w) => w.code)).toContain('weak_rule_skipped')
    expect(warnings.map((w) => w.code)).toContain('no_chapter_breaks')
  })

  it('>= 3 consistent ALL-CAPS headings do split', () => {
    const text = 'THE BEGINNING\n\nOne.\n\nTHE MIDDLE\n\nTwo.\n\nTHE LAST\n\nThree.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['THE BEGINNING', 'THE MIDDLE', 'THE LAST'])
  })

  it('an abundance of ALL-CAPS lines (a play) does NOT split — upper-bound guard', () => {
    // §5 oracle finding: allcaps-short fired 35k times at 3.5% precision on
    // play-heavy books (character names). > maxMatches ⇒ not a heading
    // convention ⇒ the whole rule is dropped, book stays one chapter.
    const { warnings, onWarning } = collect()
    const names = ['HAMLET', 'OPHELIA', 'CLAUDIUS', 'GERTRUDE', 'POLONIUS', 'LAERTES']
    const play = Array.from({ length: 120 }, (_, i) => `${names[i % names.length]}\n\nA line of dialogue number ${i}.`).join('\n\n')
    const spec = textToSpec(play, { metadata: { title: 'Play' }, onWarning })
    expect(spec.chapters).toHaveLength(1)
    expect(warnings.some((w) => w.code === 'weak_rule_skipped' && /upper bound/.test(w.message))).toBe(true)
  })

  it('bare-number page-number runs (> maxMatches) do NOT split', () => {
    const paged = Array.from({ length: 80 }, (_, i) => `${i + 1}\n\nPage body text ${i}.`).join('\n\n')
    const spec = textToSpec(paged, { metadata: { title: 'T' } })
    expect(spec.chapters).toHaveLength(1)
  })

  it('"Chapter and verse" prose is not a break (worded numbers are a closed list)', () => {
    const text = 'Chapter and verse were quoted at length.\n\nMore prose.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(spec.chapters).toHaveLength(1)
  })

  it('a bare number mid-paragraph is not a break (isolation guard)', () => {
    const text = 'He counted:\n42\nand moved on.\n\nSecond paragraph here.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(spec.chapters).toHaveLength(1)
  })

  // requireBlankAbove guards (mutation-testing survivors, §8): a weak-rule
  // line glued to preceding text is not an isolated heading.
  it('ALL-CAPS lines without a blank line above do NOT split (requireBlankAbove)', () => {
    const glued = 'body one\nTHE STORM\nbody\nTHE CALM\nmore\nTHE LAST'
    expect(textToSpec(glued, { metadata: { title: 'T' } }).chapters).toHaveLength(1)
    // with blank lines above, they split (leading 'body one' becomes the title page 'T')
    const spaced = 'body one\n\nTHE STORM\n\nbody\n\nTHE CALM\n\nmore\n\nTHE LAST'
    expect(titles(textToSpec(spaced, { metadata: { title: 'T' } }))).toEqual(['T', 'THE STORM', 'THE CALM', 'THE LAST'])
  })

  it('front/back matter without a blank line above does NOT split', () => {
    expect(textToSpec('some text\nPROLOGUE\nbody', { metadata: { title: 'T' } }).chapters).toHaveLength(1)
    expect(titles(textToSpec('some text\n\nPrologue\n\nbody', { metadata: { title: 'T' } }))).toEqual(['T', 'Prologue'])
  })

  it('ALL-CAPS lines longer than 60 chars are not headings (upper length bound)', () => {
    const long = 'A'.repeat(61)
    const text = [long, 'x', long, 'y', long].join('\n\n')
    expect(textToSpec(text, { metadata: { title: 'T' } }).chapters).toHaveLength(1)
    // 59-char consistent ALL-CAPS still split
    const short = 'B'.repeat(58)
    expect(titles(textToSpec([`X${short}`, 'x', `Y${short}`, 'y', `Z${short}`].join('\n\n'), { metadata: { title: 'T' } }))).toEqual([`X${short}`, `Y${short}`, `Z${short}`])
  })

  it('scene breaks (* * *) are not chapter breaks', () => {
    const text = 'Chapter 1\n\nScene one.\n\n* * *\n\nScene two, same chapter.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['Chapter 1'])
  })

  it('a 40k-line wall with no markers stays one chapter', () => {
    const wall = Array.from({ length: 40000 }, (_, i) => `Line ${i} of relentless prose.`).join('\n')
    const { warnings, onWarning } = collect()
    const spec = textToSpec(wall, { metadata: { title: 'T' }, onWarning })
    expect(spec.chapters).toHaveLength(1)
    expect(warnings.map((w) => w.code)).toContain('no_chapter_breaks')
  })
})

describe('modes', () => {
  it("'headings' uses only md-heading (+ caller rules): Chapter lines are ignored", () => {
    const text = '# Real\n\nBody.\n\nChapter 2\n\nNot a break in headings mode.'
    const spec = textToSpec(text, { chapters: 'headings', metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['Real'])
  })

  it('{ match } uses only the caller regex, with break-line titles', () => {
    const text = 'intro\n\n=== one ===\n\nfirst\n\n=== two ===\n\nsecond'
    const spec = textToSpec(text, { chapters: { match: /^=== .+ ===$/ }, metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['T', '=== one ===', '=== two ==='])
  })

  it("'blank-runs' splits on runs of >= blankRunSize blank lines", () => {
    const text = `One.\n\n\n\n\nTwo.\n\n\n\n\nThree.` // runs of 4 blank lines
    const { warnings, onWarning } = collect()
    const spec = textToSpec(text, { chapters: 'blank-runs', blankRunSize: 4, metadata: { title: 'T' }, onWarning })
    expect(titles(spec)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3'])
    expect(warnings.filter((w) => w.code === 'chapter_break')).toHaveLength(2)
  })

  it("'blank-runs' below the threshold stays whole", () => {
    const spec = textToSpec('One.\n\nTwo.', { chapters: 'blank-runs', metadata: { title: 'T' } })
    expect(spec.chapters).toHaveLength(1)
  })

  it("caller rules run first in 'headings' mode too (uniform contract)", () => {
    // review finding: md-heading used to shadow caller rules in this mode
    const spec = textToSpec('# raw line\n\nBody.', {
      chapters: 'headings',
      metadata: { title: 'T' },
      rules: [{ name: 'hash', match: /^# .+$/, title: () => 'CUSTOM WON' }],
    })
    expect(spec.chapters[0].title).toBe('CUSTOM WON')
  })

  it('caller rules run before built-ins in heuristic mode', () => {
    const text = 'intro\n\n~ONE~\n\nBody.\n\nChapter 2\n\nMore.'
    const spec = textToSpec(text, {
      metadata: { title: 'T' },
      rules: [{ name: 'tilde', match: /^~.+~$/, title: (line) => line.replace(/~/g, '') }],
    })
    expect(titles(spec)).toEqual(['T', 'ONE', 'Chapter 2'])
  })

  it('heuristic still splits inside each part of multi-part input', () => {
    const spec = textToSpec(
      [
        { name: 'vol1.txt', text: 'Chapter 1\n\nA.\n\nChapter 2\n\nB.' },
        { name: 'vol2.txt', text: 'Chapter 3\n\nC.' },
      ],
      { metadata: { title: 'T' } },
    )
    expect(titles(spec)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3'])
  })
})

describe('warning stream (decisions are auditable)', () => {
  it('every break emits chapter_break with the rule name and line index', () => {
    const { warnings, onWarning } = collect()
    textToSpec('intro\n\nChapter 1\n\nBody.\n\n# Two\n\nMore.', { metadata: { title: 'T' }, onWarning })
    const breaks = warnings.filter((w) => w.code === 'chapter_break')
    expect(breaks).toHaveLength(2)
    expect(breaks[0].message).toContain('chapter-word')
    expect(breaks[0].message).toContain('line 3')
    expect(breaks[1].message).toContain('md-heading')
  })
})

describe('engine unit level', () => {
  it('front matter before the first break becomes a leading untitled segment', () => {
    const { warn } = warnSink()
    const segs = splitByRules('Front matter.\n\nChapter 1\n\nBody.', BUILTIN_RULES, warn, '')
    expect(segs.map((s) => [s.title, s.leading ?? false])).toEqual([
      ['', true],
      ['Chapter 1', false],
    ])
    expect(segs[0].text).toContain('Front matter.')
  })

  it('consecutive breaks yield an empty-bodied titled segment (part page)', () => {
    const { warn } = warnSink()
    const segs = splitByRules('Part One\n\nChapter 1\n\nBody.', BUILTIN_RULES, warn, '')
    expect(segs.map((s) => s.title)).toEqual(['Part One', 'Chapter 1'])
    expect(segs[0].text.trim()).toBe('')
  })

  it('a caller regex with /g flag cannot skip lines via lastIndex', () => {
    const { warn } = warnSink()
    const rule = { name: 'g-rule', match: /^BREAK$/g }
    const segs = splitByRules('BREAK\na\nBREAK\nb\nBREAK\nc', [rule], warn, '')
    expect(segs.map((s) => s.title)).toEqual(['BREAK', 'BREAK', 'BREAK'])
  })

  it('splitByBlankRuns keeps whitespace-bearing blank lines as separators', () => {
    const { warn } = warnSink()
    const segs = splitByBlankRuns('A\n \n\t\nB', 2, warn, '')
    expect(segs.map((s) => s.text)).toEqual(['A', 'B'])
  })
})

describe('review-finding regressions (phase 2)', () => {
  it('invalid blankRunSize throws invalid_input (0 would shred, fractions never match)', () => {
    for (const size of [0, -1, 2.5, NaN]) {
      expect(() =>
        textToSpec('a\n\nb', { chapters: 'blank-runs', blankRunSize: size, metadata: { title: 'T' } }),
      ).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
    }
  })

  it("a title() returning '' falls back to the break line — content is never deleted", () => {
    const spec = textToSpec('intro\n\nSECTION \n\nbody', {
      chapters: { match: /^SECTION\b/ },
      metadata: { title: 'T' },
    })
    // custom rules have no title fn; use rules to exercise the title-fn path
    const spec2 = textToSpec('intro\n\nSECTION ONE\n\nbody', {
      metadata: { title: 'T' },
      rules: [{ name: 'section', match: /^SECTION\b/, title: () => '' }],
    })
    expect(spec.chapters.at(-1)?.title).toBe('SECTION')
    expect(spec2.chapters.at(-1)?.title).toBe('SECTION ONE')
  })

  it('a stronger rule claiming a heading cannot starve a weak rule below its threshold', () => {
    // PROLOGUE is claimed by front-back; allcaps-short still counts it toward
    // consistency, so THE MIDDLE / THE LAST survive.
    const text = 'PROLOGUE\n\nzero.\n\nTHE MIDDLE\n\ntwo.\n\nTHE LAST\n\nthree.'
    const spec = textToSpec(text, { metadata: { title: 'T' } })
    expect(titles(spec)).toEqual(['PROLOGUE', 'THE MIDDLE', 'THE LAST'])
  })

  it('irregular whitespace in break lines is canonicalized (round-trip-stable titles)', () => {
    const book = textToBook('Chapter 1:  The\tStorm\n\nBody.', { metadata: { title: 'T' } })
    expect(book.chapters()[0].title).toBe('Chapter 1: The Storm')
    // heading block and TOC label agree after the round-trip
    expect(book.blocks(0)[0].inlines?.[0].text).toBe('Chapter 1: The Storm')
  })

  it("later-part front matter takes the part name, never a colliding 'Chapter N'", () => {
    const spec = textToSpec(
      [
        { name: 'vol1.txt', text: 'Chapter 1\n\nA.\n\nChapter 2\n\nB.' },
        { name: 'vol2.txt', text: 'Some front matter.\n\nChapter 3\n\nC.' },
      ],
      { metadata: { title: 'T' } },
    )
    expect(titles(spec)).toEqual(['Chapter 1', 'Chapter 2', 'vol2', 'Chapter 3'])
  })

  it('md heading levels survive to the block model (## → h2)', () => {
    const book = textToBook('# One\n\nA.\n\n## Two\n\nB.', { metadata: { title: 'T' } })
    const headings = [book.blocks(0)[0], book.blocks(1)[0]]
    expect(headings.map((h) => [h.kind, h.level])).toEqual([
      ['heading', 1],
      ['heading', 2],
    ])
  })

  it('segments carry rule provenance', () => {
    const { warn } = warnSink()
    const segs = splitByRules('Chapter 1\n\nA.\n\n# Two\n\nB.', BUILTIN_RULES, warn, '')
    expect(segs.map((s) => s.rule)).toEqual(['chapter-word', 'md-heading'])
  })

  it('BUILTIN_RULES is frozen — extension goes through opts.rules', () => {
    expect(Object.isFrozen(BUILTIN_RULES)).toBe(true)
    expect(Object.isFrozen(BUILTIN_RULES[0])).toBe(true)
    expect(() => (BUILTIN_RULES as unknown as unknown[]).push({})).toThrow()
  })
})

describe('end-to-end through the round-trip', () => {
  it('a heuristically split book has real chapters with TOC titles', () => {
    const text = 'Chapter 1\n\nIt began.\n\nChapter 2\n\nIt continued.\n\nEpilogue\n\nIt ended.'
    const book = textToBook(text, { metadata: { title: 'Novel', authors: ['A'] } })
    expect(book.chapters().map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2', 'Epilogue'])
    expect(book.toc.map((t) => t.label)).toEqual(['Chapter 1', 'Chapter 2', 'Epilogue'])
    expect(book.chapters()[0].text).toContain('It began.')
    expect(book.warnings).toEqual([])
  })
})

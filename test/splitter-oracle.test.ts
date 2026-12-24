import { describe, expect, it } from 'vitest'
import {
  alignedDetected,
  cjkOrdinal,
  metricDeltas,
  normTitle,
  parseOracleRows,
  parseGuardRejection,
  summarizeMetrics,
  titlesMatch,
} from '../scripts/splitter-oracle-lib'

describe('splitter oracle title alignment', () => {
  it('normalizes canonical roman numerals without converting roman-letter words', () => {
    expect(normTitle('CHAPTER IV. The Storm')).toBe('chapter 4 the storm')
    expect(normTitle('Chapter civil duties')).toBe('chapter civil duties')
  })

  it('matches token prefixes but not chapter-number substrings', () => {
    expect(titlesMatch('chapter 1', 'chapter 1 the storm')).toBe(true)
    expect(titlesMatch('chapter 1', 'chapter 10')).toBe(false)
  })

  it('extracts arabic, full-width, and hanzi CJK chapter ordinals', () => {
    expect(cjkOrdinal('第12章 Start')).toBe(12)
    expect(cjkOrdinal('第１２回 Start')).toBe(12)
    expect(cjkOrdinal('第四十卷 Start')).toBe(40)
    for (const zero of ['○', '〇']) expect(cjkOrdinal(`第一${zero}回`)).toBe(10)
    expect(cjkOrdinal('第一一回')).toBe(11)
    expect(cjkOrdinal('Appendix')).toBeUndefined()
  })

  it('does not credit reversed chapters as two correct detections', () => {
    const matched = alignedDetected(['chapter 1', 'chapter 2'], ['chapter 2', 'chapter 1'])
    expect(matched.size).toBe(1)
  })

  it('aligns duplicate titles monotonically without reusing a detection', () => {
    const matched = alignedDetected(['preface', 'chapter 1', 'preface'], ['preface', 'chapter 1', 'preface'])
    expect([...matched].sort()).toEqual([0, 1, 2])
  })

  it('summarizes selected rows without changing their denominators', () => {
    expect(summarizeMetrics([
      { epubChapters: 10, detected: 8, matched: 7 },
      { epubChapters: 5, detected: 2, matched: 1 },
    ])).toEqual({ epubChapters: 15, detected: 10, matched: 8 })
  })

  it('extracts structured consistency-guard rejection evidence', () => {
    expect(parseGuardRejection(
      'rule allcaps-short matched 2 line(s), below its consistency threshold of 3; not used',
    )).toEqual({ rule: 'allcaps-short', count: 2, reason: 'below-min' })
    expect(parseGuardRejection(
      'rule numbered-only claimed 61 break(s), above its upper bound of 60 (not a heading convention); not used',
    )).toEqual({ rule: 'numbered-only', count: 61, reason: 'above-max' })
    expect(parseGuardRejection('unrelated warning')).toBeUndefined()
  })

  it('parses committed rows and reports only changed per-book metrics', () => {
    const previous = parseOracleRows([
      '# id\tepubCh\tdetected\tmatched\ttopRule\trejected',
      '205\t20\t8\t3\tallcaps-short\t-',
      '2542\t9\t0\t0\t-\tallcaps-short:above-max:90',
    ].join('\n'))
    expect(metricDeltas(previous, [
      { id: '205', epubChapters: 20, detected: 8, matched: 3 },
      { id: '2542', epubChapters: 9, detected: 3, matched: 3 },
      { id: '3333', epubChapters: 14, detected: 0, matched: 0 },
    ])).toEqual([
      { id: '2542', epubChapters: 0, detected: 3, matched: 3 },
      { id: '3333', epubChapters: 14, detected: 0, matched: 0 },
    ])
  })

  it('reports changed denominators and removed books', () => {
    expect(metricDeltas(
      [
        { id: 'one', epubChapters: 5, detected: 2, matched: 1 },
        { id: 'gone', epubChapters: 7, detected: 3, matched: 2 },
      ],
      [{ id: 'one', epubChapters: 6, detected: 2, matched: 1 }],
    )).toEqual([
      { id: 'one', epubChapters: 1, detected: 0, matched: 0 },
      { id: 'gone', epubChapters: -7, detected: -3, matched: -2 },
    ])
  })
})

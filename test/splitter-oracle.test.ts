import { describe, expect, it } from 'vitest'
import { alignedDetected, cjkOrdinal, normTitle, titlesMatch } from '../scripts/splitter-oracle-lib'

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
})

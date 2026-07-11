import { describe, expect, it } from 'vitest'
import { scalingViolations } from '../scripts/scale-check-lib.mjs'

describe('scale regression gate', () => {
  it('accepts approximately linear doubling curves', () => {
    expect(scalingViolations([
      { chapters: 750, totalMs: 100 },
      { chapters: 1500, totalMs: 205 },
      { chapters: 3000, totalMs: 430 },
    ])).toEqual([])
  })

  it('rejects quadratic-looking growth and malformed chapter steps', () => {
    expect(scalingViolations([
      { chapters: 750, totalMs: 100 },
      { chapters: 1500, totalMs: 390 },
      { chapters: 2500, totalMs: 700 },
    ])).toEqual([
      '750 -> 1500 chapters scaled 3.90x (limit 3.25x)',
      'chapter counts must double (1500 -> 2500)',
    ])
  })
})

import { describe, it, expect } from 'vitest'
import { numberOf as hanNumber } from '../src/read/text/serial'
import { numberOf } from '../src/recoverChapters'

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

/** 1234 as 一千二百三十四, with 零 for a gap, and 十二 rather than 一十二. */
function han(n: number): string {
  const digits = '零一二三四五六七八九'
  let out = ''
  let gap = false
  for (const [unit, name] of [[1000, '千'], [100, '百'], [10, '十'], [1, '']] as const) {
    const d = Math.floor(n / unit) % 10
    if (d === 0) {
      gap = out !== ''
      continue
    }
    if (gap) out += '零'
    gap = false
    out += (d === 1 && unit === 10 && out === '' ? '' : digits[d]) + name
  }
  return out
}

function roman(n: number): string {
  let out = ''
  for (const [value, name] of [[100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const) for (; n >= value; n -= value) out += name
  return out
}

const UNITS = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' ')
const TENS = 'Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ')
const word = (n: number): string => (n < 20 ? UNITS[n - 1] : n < 100 ? TENS[Math.floor(n / 10) - 2] + (n % 10 ? `-${UNITS[(n % 10) - 1]}` : '') : `${UNITS[Math.floor(n / 100) - 1]} Hundred${n % 100 ? ` and ${word(n % 100)}` : ''}`)

describe('chapter numbers', () => {
  it('reads Chinese numbers', () => {
    expect([han(12), han(105), han(1234), han(2010)]).toEqual(['十二', '一百零五', '一千二百三十四', '二千零一十'])
    for (const n of range(2500)) expect([han(n), hanNumber(han(n))]).toEqual([han(n), n])
    expect(['两百', '一〇五', '一○五', '二三', '100', '12.5'].map(hanNumber)).toEqual([200, 105, 105, 23, 100, 12.5])
  })

  it('reads digits, roman numerals, and words', () => {
    for (const n of range(389)) expect([roman(n), numberOf(roman(n))]).toEqual([roman(n), n])
    for (const n of range(399)) expect([word(n), numberOf(word(n)), numberOf(word(n).toUpperCase())]).toEqual([word(n), n, n])
    expect(['7', '- 12 -', '* IV *', '~ Seven ~', 'TWENTY ONE.', '#3', '999'].map(numberOf)).toEqual([7, 12, 4, 7, 21, 3, 999])
  })

  it('takes nothing else for a number', () => {
    for (const text of ['', '-', '007', '1943', '0', 'seven', 'twenty one', 'Seven?', '“Four?”', 'Seven Dwarfs', 'IIII I', 'Mix', 'IC', 'One, two', '3 4']) expect([text, numberOf(text)]).toEqual([text, undefined])
  })
})

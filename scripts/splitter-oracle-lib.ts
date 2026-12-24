// Pure title normalization/alignment helpers for the TXT-vs-EPUB oracle.
// Kept outside src/: this is audit tooling, not public/runtime product code.
const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
const CANONICAL_ROMAN = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/

function romanToArabic(s: string): string {
  if (!CANONICAL_ROMAN.test(s)) return s
  let total = 0
  let prev = 0
  for (let i = s.length - 1; i >= 0; i--) {
    const value = ROMAN[s[i]]
    total += value < prev ? -value : value
    prev = value
  }
  return String(total)
}

/** Comparable key: lowercase, canonical roman -> arabic, alphanumeric words. */
export function normTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(romanToArabic)
    .join(' ')
    .trim()
}

/** Equal, or the shorter title is a token-prefix of the longer. */
export function titlesMatch(a: string, b: string): boolean {
  if (!a || !b) return false
  const at = a.split(' ')
  const bt = b.split(' ')
  const [short, long] = at.length <= bt.length ? [at, bt] : [bt, at]
  return short.every((token, index) => token === long[index])
}

const CJK_DIGIT: Record<string, number> = {
  '零': 0, '〇': 0, '○': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
}
const CJK_UNIT: Record<string, number> = { '十': 10, '百': 100, '千': 1000, '万': 10_000 }

/** Extract an integer from 第十二回 / 第12章 / 第１２卷 headings. */
export function cjkOrdinal(title: string): number | undefined {
  const match = title.match(/^第([0-9０-９一二三四五六七八九十百千万零〇○两]+)[章回节節卷部]/)
  if (!match) return undefined
  const token = match[1].replace(/[０-９]/g, (char) => String(char.charCodeAt(0) - 0xff10))
  if (/^\d+$/.test(token)) return Number(token)
  // 一○三 is written like 103
  if (![...token].some((char) => char in CJK_UNIT)) return Number([...token].map((char) => CJK_DIGIT[char] ?? char).join(''))
  let total = 0
  let digit = 0
  for (const char of token) {
    if (char in CJK_DIGIT) {
      digit = CJK_DIGIT[char]
    } else if (char in CJK_UNIT) {
      total += (digit || 1) * CJK_UNIT[char]
      digit = 0
    } else {
      return undefined
    }
  }
  return total + digit
}

/** Maximum fuzzy-title alignment preserving chapter order. */
export function alignedDetected(epub: string[], detected: string[]): Set<number> {
  const width = detected.length + 1
  const dp = new Uint16Array((epub.length + 1) * width)
  const at = (i: number, j: number) => i * width + j
  for (let i = 1; i <= epub.length; i++) {
    for (let j = 1; j <= detected.length; j++) {
      const diagonal = titlesMatch(epub[i - 1], detected[j - 1]) ? dp[at(i - 1, j - 1)] + 1 : 0
      dp[at(i, j)] = Math.max(dp[at(i - 1, j)], dp[at(i, j - 1)], diagonal)
    }
  }
  const matched = new Set<number>()
  let i = epub.length
  let j = detected.length
  while (i > 0 && j > 0) {
    if (titlesMatch(epub[i - 1], detected[j - 1]) && dp[at(i, j)] === dp[at(i - 1, j - 1)] + 1) {
      matched.add(j - 1)
      i--
      j--
    } else if (dp[at(i - 1, j)] >= dp[at(i, j - 1)]) {
      i--
    } else {
      j--
    }
  }
  return matched
}

export interface MetricRow {
  epubChapters: number
  detected: number
  matched: number
}

export interface IdentifiedMetricRow extends MetricRow {
  id: string
}

export function summarizeMetrics(rows: readonly MetricRow[]) {
  return rows.reduce(
    (summary, row) => ({
      epubChapters: summary.epubChapters + row.epubChapters,
      detected: summary.detected + row.detected,
      matched: summary.matched + row.matched,
    }),
    { epubChapters: 0, detected: 0, matched: 0 },
  )
}

/** Read stable integer rows back from a committed oracle report. */
export function parseOracleRows(report: string): IdentifiedMetricRow[] {
  const rows: IdentifiedMetricRow[] = []
  for (const line of report.split('\n')) {
    const match = line.match(/^(\S+)\t(\d+)\t(\d+)\t(\d+)\t/)
    if (!match) continue
    rows.push({
      id: match[1],
      epubChapters: Number(match[2]),
      detected: Number(match[3]),
      matched: Number(match[4]),
    })
  }
  return rows
}

export interface MetricDelta {
  id: string
  epubChapters: number
  detected: number
  matched: number
}

/** Per-book behavior changes relative to the committed report. */
export function metricDeltas(
  previous: readonly IdentifiedMetricRow[],
  current: readonly IdentifiedMetricRow[],
): MetricDelta[] {
  const before = new Map(previous.map((row) => [row.id, row]))
  const after = new Map(current.map((row) => [row.id, row]))
  const changed = current.flatMap((row) => {
    const old = before.get(row.id)
    if (!old) return [{ id: row.id, epubChapters: row.epubChapters, detected: row.detected, matched: row.matched }]
    const epubChapters = row.epubChapters - old.epubChapters
    const detected = row.detected - old.detected
    const matched = row.matched - old.matched
    return epubChapters === 0 && detected === 0 && matched === 0
      ? []
      : [{ id: row.id, epubChapters, detected, matched }]
  })
  for (const row of previous) {
    if (!after.has(row.id)) changed.push({
      id: row.id,
      epubChapters: -row.epubChapters,
      detected: -row.detected,
      matched: -row.matched,
    })
  }
  return changed
}

export interface GuardRejection {
  rule: string
  count: number
  reason: 'below-min' | 'above-max'
}

/** Parse the controlled weak-rule warnings without exposing them as API. */
export function parseGuardRejection(message: string): GuardRejection | undefined {
  const below = message.match(/^rule (\S+) matched (\d+) line\(s\), below /)
  if (below) return { rule: below[1], count: Number(below[2]), reason: 'below-min' }
  const above = message.match(/^rule (\S+) claimed (\d+) break\(s\), above /)
  if (above) return { rule: above[1], count: Number(above[2]), reason: 'above-max' }
  return undefined
}

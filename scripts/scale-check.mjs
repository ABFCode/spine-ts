// Scaling gate: a near-4x slowdown when chapters double indicates a quadratic
// regression (for example, rescanning the central directory per access).
// Uses the built package and the same generator as every other scale
// harness; run `pnpm verify:scale`.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openBook } from '../dist/index.js'
import { writeEpub } from '../.inner/write.js'
import { makeWebNovelSpec } from './webnovel-fixture.mjs'
import { MAX_DOUBLING_RATIO, SCALE_CHAPTER_COUNTS, scalingViolations } from './scale-check-lib.mjs'
export { MAX_DOUBLING_RATIO, SCALE_CHAPTER_COUNTS, scalingViolations }

function measure(epub) {
  const t0 = performance.now()
  const book = openBook(epub)
  const t1 = performance.now()
  for (const { own } of book.chapters) book.text(own)
  const t2 = performance.now()
  return { parseMs: t1 - t0, chaptersMs: t2 - t1, totalMs: t2 - t0 }
}

export function runScaleCheck() {
  const points = []
  for (const chapters of SCALE_CHAPTER_COUNTS) {
    const epub = writeEpub(makeWebNovelSpec({ chapters }))
    measure(epub) // warm caches/JIT before collecting comparable samples
    const samples = Array.from({ length: 3 }, () => measure(epub))
      .sort((left, right) => left.totalMs - right.totalMs)
    const point = { chapters, ...samples[Math.floor(samples.length / 2)] }
    points.push(point)
    console.log(
      `${chapters} chapters: parse ${point.parseMs.toFixed(0)}ms, ` +
      `chapters ${point.chaptersMs.toFixed(0)}ms, total ${point.totalMs.toFixed(0)}ms (median of 3)`,
    )
  }
  const violations = scalingViolations(points)
  if (violations.length > 0) {
    for (const violation of violations) console.error(`scale-check: ${violation}`)
    return false
  }
  console.log(`scale-check: approximately linear (all doubling ratios <= ${MAX_DOUBLING_RATIO.toFixed(2)}x)`)
  return true
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!runScaleCheck()) process.exitCode = 1
}

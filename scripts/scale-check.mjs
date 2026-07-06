// Scaling curve: if time grows ~4x when chapters double, the per-access
// central-directory rescan in Archive.bytes() is quadratic and needs fixing.
import { makeWebNovel } from '../test/webnovel.ts'
import { parse } from '../src/index.ts'

for (const chapters of [750, 1500, 3000, 6000]) {
  const epub = makeWebNovel({ chapters })
  const t0 = performance.now()
  const book = parse(epub)
  const t1 = performance.now()
  book.chapters()
  const t2 = performance.now()
  console.log(
    `${chapters} chapters: parse ${(t1 - t0).toFixed(0)}ms, chapters ${(t2 - t1).toFixed(0)}ms, total ${(t2 - t0).toFixed(0)}ms`,
  )
}

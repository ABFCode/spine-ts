// Thin test wrapper around the ONE canonical workload used by tests,
// conformance, Node benchmarks, and the browser Worker.
import { writeEpub } from '../src/write'
import { makeWebNovelSpec } from '../scripts/webnovel-fixture.mjs'
import type { WebNovelOptions } from '../scripts/webnovel-fixture.mjs'
export { makeWebNovelSpec, webNovelTextChars } from '../scripts/webnovel-fixture.mjs'
export type { WebNovelOptions } from '../scripts/webnovel-fixture.mjs'

/** Build the synthetic EPUB. Defaults produce about 3,000 chapters / 14 MB of text. */
export function makeWebNovel(opts?: WebNovelOptions): Uint8Array {
  return writeEpub(makeWebNovelSpec(opts))
}

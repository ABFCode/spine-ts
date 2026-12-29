// Guard the parser subpath boundary. tsup/esbuild code-splits the multi-entry
// build into shared chunks, so measuring dist/index.js alone is meaningless —
// it can be (and is) a small re-export shim. This reads esbuild's metafile
// (tsup.config.ts sets `metafile: true`; do not drop one without the other),
// walks the parser entry's transitive output graph, and asserts:
//
//  1. Structure: no writer (src/write/) or ingestion (src/read/) source module
//     may be an input of any output in the parser closure. The metafile is
//     authoritative — minify-proof, and it includes dynamic imports, unlike
//     regex-scanning the bundled JS.
//  2. Size: the closure stays within a byte budget so shared-core creep is
//     visible. Baseline: 85,466 bytes at 0.8.0 (index shim + parser chunk +
//     shared core chunk). NOTE the historical 50,000 figure guarded only
//     index.js and had been near-vacuous since the writer split the shared
//     chunk out; 0.8.0 passed it with 2 bytes to spare while the real
//     closure was already 85KB. The 2026-07 fidelity pass added 726
//     unminified bytes for package-version, block-style, empty-link, and
//     trailing-anchor preservation; the closure moved from 91,807 to 92,533
//     bytes. The 2026-12 lost-text fixes (block boundaries, percent-encoded
//     paths) added 4,367 more, to 96,900: 0.7KB minified and gzipped. The
//     rewriting fixes that followed read the nav's landmarks, entry types, and
//     unlinked headings and the unique identifier, for 1,412 more: 98,312. The safety
//     fixes (enforced inflation cap, owned bytes, rootfile recovery) added
//     1,478, to 99,790. 0.17.0 reads the metadata, guide, and page lists that
//     rewriting used to drop, for a net 1,703 more: 101,493. Books from other
//     sources than Gutenberg needed picture and foreign pages, fallbacks,
//     name/content metadata, repeated roles, and the place of nested tables:
//     3,591 more, to 105,084. Finding chapters without a usable contents list,
//     which 18% of 670 converted books lack, added 14,453 to the 105,752 of
//     0.19.0: 120,205. A quarter of it is chapter words, shared with the importer.
//     Telling words in angle brackets from elements, by a list of HTML's, and
//     reading the older encoding a page names added 5,916: 126,121. The bugs a
//     review of reading found (doctypes with declarations, missing `</head>`,
//     ids, list numbers, UTF-16 without a mark) took 5,368 more: 131,489. More
//     such fixes, and for 0.20.0 the checks of options and refinements as a
//     list, brought it to about 141,200. Chapters in some forty more languages
//     took 14,300, half of it the words themselves: 155,600.
//     Pictures in drawings and chapters from a contents page without links added
//     5,800, to 162,800 (47.7KB gzipped, unminified); the limit went to 170,000.
//     Metadata about metadata, chapter titles run into the text, better places to cut
//     chunks, and fixes of two reviews: about 170,000; the limit went to 175,000.
//     Reading books in less than half the time (one table of tags, the unzipper of
//     the runtime, paths that are clean already) took 5,000; the limit went to 180,000.
//     An unzipper and UTF-8 of its own, in place of the last dependency, took 11,000: 189,400;
//     the limit went to 195,000. A minified app got 5,000 smaller.
//     Where blocks stand in the source, for the new API, took 7,000: 201,900; the limit went to 205,000.
//     It will grow until the old API goes.
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const meta = JSON.parse(readFileSync(resolve(root, 'dist/metafile-esm.json'), 'utf8'))

const ENTRY = 'dist/index.js'
if (!meta.outputs?.[ENTRY]) {
  throw new Error(`metafile has no output for ${ENTRY} — build layout changed; update this guard`)
}

/** Entry + transitively imported outputs (static AND dynamic). */
function closure(entry) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const imp of meta.outputs[file]?.imports ?? []) {
      if (!imp.external) queue.push(imp.path)
    }
  }
  return [...seen]
}

const files = closure(ENTRY)
// Self-check against vacuous passes: the parser entry is a re-export shim
// over chunks, so a single-file closure means the walk itself is broken.
if (files.length < 2) {
  throw new Error(`parser closure collapsed to ${files.join(', ')} — guard is broken, not the build`)
}

const offenders = []
for (const f of files) {
  for (const input of Object.keys(meta.outputs[f].inputs ?? {})) {
    if (/^src\/(?:write|read|api\/(?:write|text)\/|api\/kindle)/.test(input)) offenders.push(`${f}: ${input}`)
  }
}
if (offenders.length > 0) {
  throw new Error(`writer/ingestion modules leaked into the parser closure:\n  ${offenders.join('\n  ')}`)
}

const bytes = files.reduce((sum, f) => sum + meta.outputs[f].bytes, 0)
// The structural check above is the real boundary guard (no writer/ingestion
// code in the parser closure). This byte cap is a secondary creep detector;
// legitimate parser features (ruby suppression, ReDoS-safe helpers,
// canonical serialization) grow it, so it's bumped deliberately with headroom
// rather than tracking every KB. Baseline at the 1.0-hardening work: ~88KB.
const maxBytes = 205_000
if (bytes > maxBytes) {
  throw new Error(
    `parser entry closure is ${bytes} bytes (${files.join(', ')}); limit is ${maxBytes}`,
  )
}
console.log(`parser bundle boundary OK: ${bytes} bytes <= ${maxBytes} (${files.join(', ')})`)

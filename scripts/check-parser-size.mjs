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
//  2. Size: the closure stays within a byte budget, so that growth is noticed. Unminified, in bytes:
//     85,000 in 0.8.0; 189,000 in 0.27.0, with an unzipper of its own, chapters in fifty languages, and
//     chapters found where the contents list is of no use; 301,000 with the API of 1.0, which has HTML,
//     search, passages, bookmarks, and the tree of blocks in it (61 KB minified and gzipped, was 41); 349,000
//     with chapters found inside long entries of the contents list (71 KB).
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
const maxBytes = 355_000
if (bytes > maxBytes) {
  throw new Error(
    `parser entry closure is ${bytes} bytes (${files.join(', ')}); limit is ${maxBytes}`,
  )
}
console.log(`parser bundle boundary OK: ${bytes} bytes <= ${maxBytes} (${files.join(', ')})`)

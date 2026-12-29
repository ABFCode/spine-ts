// Generate the canonical scale workload and a machine-readable identity
// manifest. Requires `pnpm build` because it deliberately exercises dist.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeEpub } from '../.inner/write.js'
import {
  makeWebNovelSpec,
  webNovelTextChars,
  WEBNOVEL_DEFAULT_CHAPTERS,
  WEBNOVEL_DEFAULT_PARAGRAPHS,
  WEBNOVEL_GENERATOR_VERSION,
} from './webnovel-fixture.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

export function generateScaleFixture(outDir = join(root, '.bench-fixtures')) {
  mkdirSync(outDir, { recursive: true })
  const spec = makeWebNovelSpec()
  const bytes = writeEpub(spec)
  const textChars = webNovelTextChars(spec)
  const manifest = {
    generatorVersion: WEBNOVEL_GENERATOR_VERSION,
    chapters: WEBNOVEL_DEFAULT_CHAPTERS,
    paragraphsPerChapter: WEBNOVEL_DEFAULT_PARAGRAPHS,
    textChars,
    textUtf8Bytes: textChars, // canonical content is ASCII by construction
    epubBytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  const epubPath = join(outDir, 'webnovel-3000.epub')
  const manifestPath = join(outDir, 'webnovel-3000.json')
  writeFileSync(epubPath, bytes)
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  return { epubPath, manifestPath, bytes, manifest }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { epubPath, manifestPath, manifest } = generateScaleFixture()
  console.log(
    `scale fixture: ${manifest.chapters} chapters, ${manifest.textChars} text chars, ` +
    `${manifest.epubBytes} EPUB bytes, sha256 ${manifest.sha256}`,
  )
  console.log(`  ${epubPath}\n  ${manifestPath}`)
}

// Structural summary of a parsed Book for golden snapshots. Shared by the
// EPUB golden corpus (test/golden.test.ts) and the text-ingestion golden
// corpus (test/text-golden.test.ts) so a regression in either input spoke
// surfaces as the same kind of golden diff.
import { createHash } from 'node:crypto'
import { flattenToc, blockToText, type Book } from '../src/index'

export const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex')

export function summarize(book: Book) {
  const sectionTexts: string[] = []
  const sections = book.spine.map((item, i) => {
    const blocks = book.blocks(i)
    const kinds: Record<string, number> = {}
    for (const b of blocks) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1
    const text = blocks.map((b) => blockToText(b)).filter(Boolean).join('\n\n')
    sectionTexts.push(text)
    return {
      href: item.href,
      blockCount: blocks.length,
      kinds,
      textSha1: sha1(text),
      sample: text.slice(0, 100),
    }
  })
  const chapters = book.chapters()
  return {
    metadata: {
      title: book.metadata.title,
      authors: book.metadata.authors,
      language: book.metadata.language,
    },
    chapters: {
      count: chapters.length,
      titles: chapters.slice(0, 10).map((c) => c.title),
      textSha1: sha1(chapters.map((c) => c.text).join('\n\n')),
    },
    warnings: book.warnings.map((w) => w.code),
    spineLength: book.spine.length,
    toc: flattenToc(book.toc).map((t) => ({ depth: t.depth, label: t.label, href: t.href })),
    chunkCount: book.chunks({ mode: 'paragraph', maxChars: 4000 }).length,
    fullTextSha1: sha1(sectionTexts.join('\n\n')),
    sections,
  }
}

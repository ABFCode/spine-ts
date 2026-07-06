// Deterministic synthetic web novel built through the public writer.
// This keeps the 3,000-chapter scale test honest for both writing and parsing.
import { writeEpub } from '../src/write'
import type { Block, Inline } from '../src/types'

const WORDS = [
  'sword', 'cultivation', 'meridian', 'sect', 'elder', 'disciple', 'aura',
  'formation', 'pill', 'spirit', 'realm', 'thunder', 'jade', 'crimson',
  'palace', 'demon', 'immortal', 'technique', 'breakthrough', 'battlefield',
]

function sentence(chapter: number, para: number, s: number): string {
  const pick = (k: number) => WORDS[(chapter * 31 + para * 7 + s * 3 + k) % WORDS.length]
  return (
    `In chapter ${chapter} the ${pick(0)} of the ${pick(1)} ${pick(2)} shook the ${pick(3)}, ` +
    `and paragraph ${para} recorded how the ${pick(4)} ${pick(5)} refined a ${pick(6)} ${pick(7)}.`
  )
}

function textInline(text: string): Inline[] {
  return [{ kind: 'text', text }]
}

function chapterBlocks(chapter: number, parasPerChapter: number): Block[] {
  const blocks: Block[] = [
    {
      kind: 'heading',
      level: 1,
      inlines: textInline(`Chapter ${chapter}: The ${WORDS[chapter % WORDS.length]} Rises`),
      anchors: [],
    },
  ]
  for (let p = 0; p < parasPerChapter; p++) {
    const sentences: string[] = []
    for (let s = 0; s < 4; s++) sentences.push(sentence(chapter, p, s))
    blocks.push({ kind: 'paragraph', inlines: textInline(sentences.join(' ')), anchors: [] })
  }
  return blocks
}

export interface WebNovelOptions {
  chapters?: number
  parasPerChapter?: number
}

/** Build the synthetic EPUB. Defaults produce about 3,000 chapters / 14 MB of text. */
export function makeWebNovel(opts?: WebNovelOptions): Uint8Array {
  const count = opts?.chapters ?? 3000
  const parasPerChapter = opts?.parasPerChapter ?? 12
  return writeEpub({
    metadata: {
      title: `Synthetic Web Novel (${count} chapters)`,
      authors: ['Generator'],
      identifier: { value: `synthetic-webnovel-${count}` },
    },
    chapters: Array.from({ length: count }, (_, index) => {
      const chapter = index + 1
      return {
        title: `Chapter ${chapter}: The ${WORDS[chapter % WORDS.length]} Rises`,
        content: chapterBlocks(chapter, parasPerChapter),
        href: `OEBPS/ch${String(chapter).padStart(5, '0')}.xhtml`,
      }
    }),
  })
}

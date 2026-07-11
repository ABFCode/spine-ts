// One canonical synthetic webnovel definition shared by correctness tests,
// scale checks, epubcheck, Node benchmarks, and the real browser Worker.
// Keep this module runtime-neutral: it returns an EpubSpec-shaped plain object
// and does not import the writer or Node APIs.
export const WEBNOVEL_GENERATOR_VERSION = 1
export const WEBNOVEL_DEFAULT_CHAPTERS = 3000
export const WEBNOVEL_DEFAULT_PARAGRAPHS = 8

const WORDS = [
  'sword', 'cultivation', 'meridian', 'sect', 'elder', 'disciple', 'aura',
  'formation', 'pill', 'spirit', 'realm', 'thunder', 'jade', 'crimson',
  'palace', 'demon', 'immortal', 'technique', 'breakthrough', 'battlefield',
]

function sentence(chapter, para, index) {
  const pick = (offset) => WORDS[(chapter * 31 + para * 7 + index * 3 + offset) % WORDS.length]
  return (
    `In chapter ${chapter} the ${pick(0)} of the ${pick(1)} ${pick(2)} shook the ${pick(3)}, ` +
    `and paragraph ${para} recorded how the ${pick(4)} ${pick(5)} refined a ${pick(6)} ${pick(7)}.`
  )
}

const textInline = (text) => [{ kind: 'text', text }]

function chapterBlocks(chapter, paragraphs) {
  const blocks = [{
    kind: 'heading',
    level: 1,
    inlines: textInline(`Chapter ${chapter}: The ${WORDS[chapter % WORDS.length]} Rises`),
    anchors: [],
  }]
  for (let paragraph = 0; paragraph < paragraphs; paragraph++) {
    const sentences = []
    for (let index = 0; index < 4; index++) sentences.push(sentence(chapter, paragraph, index))
    blocks.push({ kind: 'paragraph', inlines: textInline(sentences.join(' ')), anchors: [] })
  }
  return blocks
}

export function makeWebNovelSpec(opts = {}) {
  const count = opts.chapters ?? WEBNOVEL_DEFAULT_CHAPTERS
  const paragraphs = opts.parasPerChapter ?? WEBNOVEL_DEFAULT_PARAGRAPHS
  return {
    metadata: {
      title: `Synthetic Web Novel (${count} chapters)`,
      authors: ['Generator'],
      identifier: { value: `synthetic-webnovel-v${WEBNOVEL_GENERATOR_VERSION}-${count}-${paragraphs}` },
    },
    chapters: Array.from({ length: count }, (_, index) => {
      const chapter = index + 1
      return {
        title: `Chapter ${chapter}: The ${WORDS[chapter % WORDS.length]} Rises`,
        content: chapterBlocks(chapter, paragraphs),
        href: `OEBPS/ch${String(chapter).padStart(5, '0')}.xhtml`,
      }
    }),
  }
}

/** Count authored text characters (markup and generated EPUB navigation are excluded). */
export function webNovelTextChars(spec) {
  let total = 0
  for (const chapter of spec.chapters) {
    if (!Array.isArray(chapter.content)) continue
    for (const block of chapter.content) {
      for (const inline of block.inlines ?? []) total += inline.text?.length ?? inline.alt?.length ?? 0
    }
  }
  return total
}

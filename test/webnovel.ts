// Deterministic synthetic web-novel EPUB: one XHTML file per chapter, an
// EPUB3 nav with an entry per chapter. Models the shape real translation
// sites export — thousands of chapters, 10MB+ of pure text, zero images.
import { zipSync, strToU8 } from 'fflate'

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

function chapterXhtml(chapter: number, parasPerChapter: number): string {
  const paras: string[] = []
  for (let p = 0; p < parasPerChapter; p++) {
    const sentences: string[] = []
    for (let s = 0; s < 4; s++) sentences.push(sentence(chapter, p, s))
    paras.push(`<p>${sentences.join(' ')}</p>`)
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter ${chapter}</title></head>
<body>
<h1>Chapter ${chapter}: The ${WORDS[chapter % WORDS.length]} Rises</h1>
${paras.join('\n')}
</body>
</html>`
}

export interface WebNovelOptions {
  chapters?: number
  parasPerChapter?: number
}

/** Build the synthetic epub. Defaults produce ~3,000 chapters / ~14 MB of text. */
export function makeWebNovel(opts?: WebNovelOptions): Uint8Array {
  const chapters = opts?.chapters ?? 3000
  const parasPerChapter = opts?.parasPerChapter ?? 12

  const files: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`),
  }

  const items: string[] = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
  const refs: string[] = []
  const navEntries: string[] = []
  for (let c = 1; c <= chapters; c++) {
    const name = `ch${String(c).padStart(5, '0')}.xhtml`
    files[`OEBPS/${name}`] = strToU8(chapterXhtml(c, parasPerChapter))
    items.push(`<item id="c${c}" href="${name}" media-type="application/xhtml+xml"/>`)
    refs.push(`<itemref idref="c${c}"/>`)
    navEntries.push(`<li><a href="${name}">Chapter ${c}: The ${WORDS[c % WORDS.length]} Rises</a></li>`)
  }

  files['OEBPS/nav.xhtml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
${navEntries.join('\n')}
</ol></nav></body>
</html>`)

  files['OEBPS/content.opf'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
  <metadata>
    <dc:title>Synthetic Web Novel (${chapters} chapters)</dc:title>
    <dc:creator>Generator</dc:creator>
    <dc:identifier id="uid">synthetic-webnovel-${chapters}</dc:identifier>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
${items.join('\n')}
  </manifest>
  <spine>
${refs.join('\n')}
  </spine>
</package>`)

  return zipSync(files)
}

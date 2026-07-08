// Orchestration: TextInput → EpubSpec. Chapter cutting is delegated to the
// splitting engine (split.ts + rules.ts, docs/PLAN §3); this file owns mode
// dispatch, title derivation, and assembling the writer spec.
import { SpineError, ErrEmptyInput } from '../../errors'
import { titleFromFilename } from '../../chapters'
import type { Warning, Block } from '../../types'
import type { ChapterContent, ChapterSpec, EpubSpec, WriteMetadata, WriteOptions } from '../../write/model'
import { normalizeInput, type NormalizedPart, type TextInput, type Warn } from './input'
import { splitByRules, splitByBlankRuns, type Segment } from './split'
import { BUILTIN_RULES, MD_HEADING_RULE, type HeadingRule } from './rules'
import { textToBlocks, type LineBreaks } from './paragraphs'
import { stripGutenberg } from './boilerplate'

export type ChapterMode =
  | 'heuristic'
  | 'headings'
  | 'blank-runs'
  | 'per-part'
  | 'none'
  | { match: RegExp }

export interface TextIngestOptions {
  /** Merged into the resulting EpubSpec.metadata; title defaults to a
   *  derived value (sole part name, else 'Untitled', with a warning). */
  metadata?: Partial<WriteMetadata>
  /** How to cut chapters. Default: 'heuristic'. */
  chapters?: ChapterMode
  /** For 'blank-runs'. Default 4. */
  blankRunSize?: number
  /** Extra heading rules. In 'heuristic' mode they run BEFORE the built-ins
   *  (see BUILTIN_RULES); in 'headings' mode they run after md-heading and
   *  are the only other rules. */
  rules?: HeadingRule[]
  /** Strip Project Gutenberg / common boilerplate. Default false. */
  stripBoilerplate?: boolean
  /** Within a paragraph, single newlines become spaces (default) or stay. */
  lineBreaks?: 'space' | 'preserve'
  /** Decode label for Uint8Array input (see input.ts). */
  encoding?: string
  /** Caller-supplied byte decoder (see input.ts). */
  decode?: (bytes: Uint8Array, encoding?: string) => string
  /** Observe every ingestion decision (chapter cut, fallback, defaulting).
   *  Writer warnings arrive here too unless write.onWarning overrides. */
  onWarning?: (warning: Warning) => void
  /** Forwarded to writeEpub. */
  write?: WriteOptions
}

const KNOWN_MODES = new Set<string>(['heuristic', 'headings', 'blank-runs', 'per-part', 'none'])

/** Validate the mode at the options boundary: unknown modes are caller
 *  errors, never a silent fallback. */
function resolveMode(mode: ChapterMode | undefined): ChapterMode {
  if (mode === undefined) return 'heuristic'
  if (typeof mode === 'string') {
    if (!KNOWN_MODES.has(mode)) {
      throw new SpineError('invalid_input', `unknown chapters mode '${mode}'`)
    }
    return mode
  }
  if (typeof mode === 'object' && mode !== null && mode.match instanceof RegExp) return mode
  throw new SpineError('invalid_input', 'chapters mode must be a known string or { match: RegExp }')
}

/** Split one normalized part into chapter segments per the resolved mode. */
function splitPart(part: NormalizedPart, mode: ChapterMode, opts: TextIngestOptions, warn: Warn): Segment[] {
  if (typeof mode === 'object') {
    return splitByRules(part.text, [{ name: 'custom', match: mode.match }], warn, part.name)
  }
  switch (mode) {
    case 'heuristic':
      return splitByRules(part.text, opts.rules ? [...opts.rules, ...BUILTIN_RULES] : BUILTIN_RULES, warn, part.name)
    case 'headings':
      // caller rules run first in every mode — one contract, no per-mode quirk
      return splitByRules(part.text, [...(opts.rules ?? []), MD_HEADING_RULE], warn, part.name)
    case 'blank-runs':
      return splitByBlankRuns(part.text, opts.blankRunSize ?? 4, warn, part.name)
    default: // 'per-part' and 'none': one segment, whole part
      return [{ title: '', text: part.text }]
  }
}

/** Titled segments carry their break line as a real heading block (the
 *  splitter removed it from the body). Untitled segments stay `{ text }` —
 *  the writer's canonical form — unless lineBreaks: 'preserve' requires the
 *  block representation. */
function segmentContent(seg: Segment, lineBreaks: LineBreaks): ChapterContent {
  if (!seg.title) {
    return lineBreaks === 'preserve' ? textToBlocks(seg.text, lineBreaks) : { text: seg.text }
  }
  const level = Math.min(6, Math.max(1, seg.level ?? 1))
  const heading: Block = { kind: 'heading', level, inlines: [{ kind: 'text', text: seg.title }], anchors: [] }
  return [heading, ...textToBlocks(seg.text, lineBreaks)]
}

/** Fallback title for an untitled segment. Numbering counts emitted
 *  chapters, never source indexes, so skips leave no gaps. */
function fallbackTitle(
  seg: Segment,
  segmentCount: number,
  partTitle: string,
  bookTitle: string,
  emitted: number,
  soleParts: boolean,
): string {
  // Leading front matter never takes 'Chapter N' — that number may collide
  // with a real 'Chapter N' break later in the book. Opening the whole book
  // it reads as a title page; mid-book it takes its part filename.
  if (seg.leading) return emitted === 0 ? bookTitle : partTitle || `Part ${emitted + 1}`
  if (segmentCount > 1) return `Chapter ${emitted + 1}`
  // The part stayed whole: its filename, else the book title / Part N.
  return partTitle || (soleParts ? bookTitle : `Part ${emitted + 1}`)
}

export function textToSpec(input: TextInput, opts: TextIngestOptions = {}): EpubSpec {
  const warn: Warn = (code, message, path = '') => {
    opts.onWarning?.({ code, message, path })
  }
  const mode = resolveMode(opts.chapters)
  const parts = normalizeInput(input, opts, warn)

  // Book title: explicit > sole part name > 'Untitled' (warned). Trim-based
  // emptiness so a whitespace title defaults here instead of surfacing the
  // writer's invalid_spec later.
  const lineBreaks: LineBreaks = opts.lineBreaks ?? 'space'

  // Boilerplate stripping happens before splitting so PG headers can't
  // contribute chapter breaks or front matter.
  const cleaned: NormalizedPart[] = []
  for (const part of parts) {
    const text = opts.stripBoilerplate ? stripGutenberg(part.text, warn, part.name) : part.text
    if (!/\S/.test(text)) {
      warn('empty_part', 'part has no content; skipped', part.name)
      continue
    }
    cleaned.push({ name: part.name, text })
  }
  if (cleaned.length === 0) throw ErrEmptyInput

  // Split first so the book title can fall back to an authored heading.
  const partSegments =
    mode === 'none'
      ? []
      : cleaned.map((part) => ({
          part,
          partTitle: part.name ? titleFromFilename(part.name) : '',
          segments: splitPart(part, mode, opts, warn),
        }))

  // Title precedence: explicit > authored md '#' H1 (the author's own title
  // outranks a filename) > sole part filename > 'Untitled'.
  let title = opts.metadata?.title?.trim() ?? ''
  let consumed: Segment | undefined
  if (!title) {
    // Only the book's FIRST titled segment is a title candidate, and only
    // when it's an authored markdown H1 — a detected 'Chapter 1' line is a
    // chapter, not a title.
    for (const ps of partSegments) {
      const first = ps.segments.find((s) => s.title)
      if (!first) continue
      if (first.rule === 'md-heading' && (first.level ?? 1) === 1) {
        title = first.title
        consumed = first
        warn('title_derived', `book title taken from the opening heading: "${title}"`)
      }
      break
    }
  }
  if (!title) {
    title = cleaned.length === 1 && cleaned[0].name ? titleFromFilename(cleaned[0].name) : ''
    // every title decision is observable, the filename path included
    if (title) warn('title_derived', `book title taken from the filename: "${title}"`, cleaned[0].name)
  }
  if (!title) {
    title = 'Untitled'
    warn('title_defaulted', "no title supplied or derivable; defaulting to 'Untitled'")
  }

  // The heading that became the book title must not also surface as a
  // duplicate chapter heading: a bodiless title line disappears entirely, a
  // title line with following prose demotes to an untitled title page.
  if (consumed) {
    for (const ps of partSegments) {
      const idx = ps.segments.indexOf(consumed)
      if (idx === -1) continue
      if (!/\S/.test(consumed.text)) {
        ps.segments.splice(idx, 1)
      } else {
        consumed.title = ''
        consumed.leading = true
        consumed.rule = undefined
        consumed.level = undefined
        consumed.text = consumed.text.trim()
      }
      break
    }
  }

  const chapters: ChapterSpec[] = []
  if (mode === 'none') {
    // Documented contract: a single chapter spanning the whole input, however
    // many parts it arrived in.
    const text = cleaned.map((p) => p.text).join('\n\n')
    chapters.push({ title, content: segmentContent({ title: '', text }, lineBreaks) })
  } else {
    for (const { partTitle, segments } of partSegments) {
      for (const seg of segments) {
        const chapterTitle =
          seg.title || fallbackTitle(seg, segments.length, partTitle, title, chapters.length, cleaned.length === 1)
        chapters.push({ title: chapterTitle, content: segmentContent(seg, lineBreaks) })
      }
    }
  }

  // One warning sink: an explicit write.onWarning overrides; otherwise writer
  // warnings surface through the ingestion channel.
  const onWarning = opts.write?.onWarning ?? opts.onWarning

  return {
    metadata: { ...opts.metadata, title },
    chapters,
    options: { ...opts.write, ...(onWarning ? { onWarning } : {}) },
  }
}

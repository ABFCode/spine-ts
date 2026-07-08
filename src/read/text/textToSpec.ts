// Orchestration: TextInput → EpubSpec. Chapter cutting is delegated to the
// splitting engine (split.ts + rules.ts, docs/PLAN §3); this file owns mode
// dispatch, title derivation, and assembling the writer spec.
import { SpineError } from '../../errors'
import { titleFromFilename } from '../../chapters'
import { textToParagraphBlocks } from '../../write/xhtmlWriter'
import type { Warning, Block } from '../../types'
import type { ChapterContent, ChapterSpec, EpubSpec, WriteMetadata, WriteOptions } from '../../write/model'
import { normalizeInput, type NormalizedPart, type TextInput, type Warn } from './input'
import { splitByRules, splitByBlankRuns, type Segment } from './split'
import { BUILTIN_RULES, MD_HEADING_RULE, type HeadingRule } from './rules'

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
      return splitByRules(part.text, [MD_HEADING_RULE, ...(opts.rules ?? [])], warn, part.name)
    case 'blank-runs':
      return splitByBlankRuns(part.text, opts.blankRunSize ?? 4, warn, part.name)
    default: // 'per-part' and 'none': one segment, whole part
      return [{ title: '', text: part.text }]
  }
}

/** Titled segments carry their break line as a real heading block (the
 *  splitter removed it from the body); untitled segments stay `{ text }`. */
function segmentContent(seg: Segment): ChapterContent {
  if (!seg.title) return { text: seg.text }
  const level = Math.min(6, Math.max(1, seg.level ?? 1))
  const heading: Block = { kind: 'heading', level, inlines: [{ kind: 'text', text: seg.title }], anchors: [] }
  return [heading, ...textToParagraphBlocks(seg.text)]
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
  if (segmentCount > 1) {
    // Leading front matter never takes 'Chapter N' — that number may collide
    // with a real 'Chapter N' break later in the book. Its part filename is
    // the natural label; the book title reads as a title page when it opens
    // the whole book.
    if (seg.leading) return partTitle || (emitted === 0 ? bookTitle : `Part ${emitted + 1}`)
    return `Chapter ${emitted + 1}`
  }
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
  let title = opts.metadata?.title?.trim() ?? ''
  if (!title) {
    title = parts.length === 1 && parts[0].name ? titleFromFilename(parts[0].name) : ''
    if (!title) {
      title = 'Untitled'
      warn('title_defaulted', "no title supplied or derivable; defaulting to 'Untitled'")
    }
  }

  const chapters: ChapterSpec[] = []
  if (mode === 'none') {
    // Documented contract: a single chapter spanning the whole input, however
    // many parts it arrived in.
    const text = parts
      .map((p) => p.text)
      .filter((t) => /\S/.test(t))
      .join('\n\n')
    chapters.push({ title, content: { text } })
  } else {
    for (const part of parts) {
      if (!/\S/.test(part.text)) {
        warn('empty_part', 'part has no content; skipped', part.name)
        continue
      }
      const partTitle = part.name ? titleFromFilename(part.name) : ''
      const segments = splitPart(part, mode, opts, warn)
      for (const seg of segments) {
        const chapterTitle =
          seg.title || fallbackTitle(seg, segments.length, partTitle, title, chapters.length, parts.length === 1)
        chapters.push({ title: chapterTitle, content: segmentContent(seg) })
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

// Orchestration: TextInput → EpubSpec. The splitting engine (docs/PLAN §3)
// plugs in via splitPart; Phase 1 ships the trivial modes ('none',
// 'per-part') and the documented zero-breaks fallback for 'heuristic'.
import { SpineError } from '../../errors'
import { titleFromFilename } from '../../chapters'
import type { Warning } from '../../types'
import type { ChapterSpec, EpubSpec, WriteMetadata, WriteOptions } from '../../write/model'
import { normalizeInput, type NormalizedPart, type TextInput, type Warn } from './input'

export interface HeadingRule {
  /** Appears in warnings (e.g. 'chapter-word', 'cjk-chapter'). */
  name: string
  /** Tested against a trimmed single line. */
  match: RegExp
  /** Extract the chapter title from the matched line. Default: the whole line. */
  title?: (line: string, m: RegExpMatchArray) => string
}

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
  /** Override/extend the built-in heading ruleset. */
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

/** A chapter segment produced by splitting one part. */
export interface Segment {
  title: string
  text: string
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

/**
 * Split one normalized part into chapter segments.
 * Phase 1: 'heuristic' has no ruleset yet, so it always takes the documented
 * zero-breaks fallback (whole part = one segment). Phase 2 replaces the body
 * with the ordered-ruleset engine; the signature is the stable seam.
 */
function splitPart(part: NormalizedPart, mode: ChapterMode, opts: TextIngestOptions, warn: Warn): Segment[] {
  if (typeof mode === 'object' || mode === 'headings' || mode === 'blank-runs') {
    throw new SpineError(
      'invalid_input',
      `chapters mode ${typeof mode === 'object' ? '{ match }' : `'${mode}'`} is not implemented yet`,
    )
  }
  // 'heuristic' (stub) and 'per-part': one segment per part.
  if (mode === 'heuristic') {
    warn('no_chapter_breaks', 'no chapter breaks found; whole input is one chapter', part.name)
  }
  return [{ title: '', text: part.text }]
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
      for (const seg of splitPart(part, mode, opts, warn)) {
        chapters.push({
          // Fallback numbering counts emitted chapters, not source parts, so
          // skipped parts never leave gaps.
          title: seg.title || partTitle || (parts.length === 1 ? title : `Part ${chapters.length + 1}`),
          content: { text: seg.text },
        })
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

import { SpineError } from '../../errors'
import { toFoundChapters, type FoundChapter } from './chapters'
import type { TextInput, Warn } from './input'
import { checkOptions, headingsFor, readParts, type TextIngestOptions } from './textToSpec'

/** List the chapters `textToSpec` would cut, plus the lines that look like
 *  headings but were passed over (`include: false`). Edit the list and pass it
 *  as `chapters` with the same input and options. */
export function findChapters(input: TextInput, opts: TextIngestOptions = {}): FoundChapter[] {
  checkOptions(opts)
  const warn: Warn = (code, message, path = '') => {
    opts.onWarning?.({ code, message, path })
  }
  const parts = readParts(input, opts, warn)
  const headings = headingsFor(parts, opts, warn)
  if (!headings) {
    throw new SpineError('invalid_input', `chapters mode '${String(opts.chapters)}' does not look for headings`)
  }
  return toFoundChapters(parts, headings)
}

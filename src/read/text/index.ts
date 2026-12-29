// Plain text into the plan of a book: `textToSpec`. For apps: src/api/text.
export { textToSpec } from './textToSpec'
export { findChapters } from './findChapters'
export type { ChapterChoice, FoundChapter } from './chapters'
export type { TextIngestOptions, ChapterMode } from './textToSpec'
export { BUILTIN_RULES, MD_HEADING_RULE } from './rules'
export type { HeadingRule } from './rules'
export type { TextInput, TextPart } from './input'

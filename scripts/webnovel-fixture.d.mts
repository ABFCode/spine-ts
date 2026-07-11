import type { EpubSpec } from '../src/write/model'

export interface WebNovelOptions {
  chapters?: number
  parasPerChapter?: number
}

export const WEBNOVEL_GENERATOR_VERSION: number
export const WEBNOVEL_DEFAULT_CHAPTERS: number
export const WEBNOVEL_DEFAULT_PARAGRAPHS: number
export function makeWebNovelSpec(opts?: WebNovelOptions): EpubSpec
export function webNovelTextChars(spec: EpubSpec): number

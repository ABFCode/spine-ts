export interface ScalePoint {
  chapters: number
  totalMs: number
  parseMs?: number
  chaptersMs?: number
}

export const SCALE_CHAPTER_COUNTS: number[]
export const MAX_DOUBLING_RATIO: number
export function scalingViolations(points: ScalePoint[], maxRatio?: number): string[]
export function runScaleCheck(): boolean

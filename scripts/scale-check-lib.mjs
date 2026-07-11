// Pure scale-curve policy. Kept separate from the executable harness so the
// fast test suite does not need a pre-existing dist/ directory.
export const SCALE_CHAPTER_COUNTS = [750, 1500, 3000, 6000]
export const MAX_DOUBLING_RATIO = 3.25

export function scalingViolations(points, maxRatio = MAX_DOUBLING_RATIO) {
  const violations = []
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]
    const current = points[index]
    if (current.chapters !== previous.chapters * 2) {
      violations.push(`chapter counts must double (${previous.chapters} -> ${current.chapters})`)
      continue
    }
    const ratio = current.totalMs / previous.totalMs
    if (!Number.isFinite(ratio) || ratio > maxRatio) {
      violations.push(
        `${previous.chapters} -> ${current.chapters} chapters scaled ${ratio.toFixed(2)}x (limit ${maxRatio.toFixed(2)}x)`,
      )
    }
  }
  return violations
}

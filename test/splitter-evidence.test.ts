import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

interface EvidenceManifest {
  schemaVersion: number
  fixtures: Array<{
    id: string
    file: string
    sourceUrl: string
    license: string
    preserves: string[]
    expectedUse: 'automatic' | 'preview-only'
    note: string
  }>
}

const fixtureDir = resolve('test/fixtures-text/evidence')
const manifest = JSON.parse(
  readFileSync(resolve(fixtureDir, 'manifest.json'), 'utf8'),
) as EvidenceManifest

describe('real-book splitter evidence', () => {
  it('keeps a versioned, uniquely identified public-domain fixture set', () => {
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.fixtures).toHaveLength(6)
    expect(new Set(manifest.fixtures.map((fixture) => fixture.id)).size).toBe(6)
    expect(manifest.fixtures.some((fixture) => fixture.expectedUse === 'preview-only')).toBe(true)
    expect(existsSync(resolve('test/golden-text/evidence.json'))).toBe(false)
  })

  for (const fixture of manifest.fixtures) {
    it(`preserves the declared context for ${fixture.id}`, () => {
      const text = readFileSync(resolve(fixtureDir, fixture.file), 'utf8')
      expect(fixture.sourceUrl).toMatch(/^https:\/\/www\.gutenberg\.org\/ebooks\/\d+$/)
      expect(fixture.license).toBe('public-domain')
      expect(fixture.note.length).toBeGreaterThan(20)
      expect(text.split('\n').length).toBeGreaterThan(100)
      for (const marker of fixture.preserves) expect(text).toContain(marker)
    })
  }
})

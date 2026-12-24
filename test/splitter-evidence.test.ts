import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findChapters } from '../src/read/text/index'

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

  const cut = (file: string) =>
    findChapters(readFileSync(resolve(fixtureDir, file), 'utf8')).filter((c) => c.include).map((c) => c.title.slice(0, 40))

  it('finds the chapters of real books', () => {
    expect(cut('pg13951-french-chapitre.txt')).toEqual(['CHAPITRE PREMIER', 'CHAPITRE II.'])
    expect(cut('pg2000-spanish-capitulo.txt')).toEqual([
      'Primera parte del ingenioso hidalgo don ', 'Capítulo primero. Que trata de la condic',
      'Capítulo II. Que trata de la primera sal', 'Capítulo III. Donde se cuenta la gracios',
    ])
    expect(cut('pg2542-drama.txt')).toEqual(['ACT I', 'ACT II', 'ACT III']) // no speaker names
    expect(cut('pg4363-duplicate-toc-body.txt')).toEqual([ // not the contents list as well
      'PREFACE', 'CHAPTER I. PREJUDICES OF PHILOSOPHERS', 'CHAPTER II. THE FREE SPIRIT',
    ])
  })
})

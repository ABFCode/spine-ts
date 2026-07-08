// Golden corpus: parse each fixture book and compare a structural summary
// against a checked-in snapshot. Any parser behavior change shows up as a
// golden diff. To regenerate after an intentional change:
//
//   UPDATE_GOLDEN=1 pnpm test
//
// then review the diff and commit the updated JSON.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve, basename } from 'node:path'
import { parse } from '../src/index'
import { summarize } from './golden-summary'

const FIXTURE_DIR = resolve('test/fixtures')
const GOLDEN_DIR = resolve('test/golden')
const UPDATE = process.env.UPDATE_GOLDEN === '1'

const fixtures = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.epub'))

describe('golden corpus', () => {
  it('has fixtures', () => {
    expect(fixtures.length).toBeGreaterThan(0)
  })

  for (const fixture of fixtures) {
    it(`matches golden: ${fixture}`, { timeout: 60000 }, () => {
      const bytes = new Uint8Array(readFileSync(resolve(FIXTURE_DIR, fixture)))
      const summary = summarize(parse(bytes))
      const goldenPath = resolve(GOLDEN_DIR, basename(fixture, '.epub') + '.json')
      if (UPDATE || !existsSync(goldenPath)) {
        mkdirSync(GOLDEN_DIR, { recursive: true })
        writeFileSync(goldenPath, JSON.stringify(summary, null, 2) + '\n')
        return
      }
      const golden = JSON.parse(readFileSync(goldenPath, 'utf8'))
      expect(summary).toEqual(golden)
    })
  }
})

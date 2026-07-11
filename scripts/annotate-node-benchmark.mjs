// Wrap Vitest's benchmark JSON with the runtime and canonical workload
// identity needed to reproduce and compare a published result.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const resultPath = resolve('.bench-fixtures/node-bench.json')
const manifestPath = resolve('.bench-fixtures/webnovel-3000.json')
const results = JSON.parse(readFileSync(resultPath, 'utf8'))
const fixture = JSON.parse(readFileSync(manifestPath, 'utf8'))
const vitest = JSON.parse(readFileSync(resolve('node_modules/vitest/package.json'), 'utf8'))
writeFileSync(resultPath, JSON.stringify({
  schemaVersion: 1,
  runtime: { name: 'node', version: process.version, platform: process.platform, arch: process.arch },
  fixture,
  protocol: {
    runner: `vitest bench ${vitest.version}`,
    warmup: 'at least 2 iterations per case',
    sampling: 'at least 15 timed iterations per case; see per-case samples in results',
    tasks: ['metadata', 'parse + all blocks + fixed-size chunks', 'parse + chapters'],
  },
  results,
}, null, 2) + '\n')
console.log(`annotated ${resultPath} with Node ${process.version} and fixture ${fixture.sha256}`)

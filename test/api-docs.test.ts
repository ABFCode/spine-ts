// The freeze-audit gate (docs/PLAN-pre-1.0.md R5): every public export must
// be named in docs/API.md. The api-surface goldens are the inventory (built
// artifacts, committed), so this needs no dist and never goes vacuous —
// export something new without documenting it and this fails.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const golden = (name: string) => readFileSync(resolve(`test/api-surface/${name}.d.ts.golden`), 'utf8')

function publicNames(src: string): string[] {
  const names = new Set<string>()
  for (const m of src.matchAll(/^export \{([^}]+)\}/gm)) {
    for (const raw of m[1].split(',')) {
      const part = raw.trim().replace(/^type /, '')
      const name = (part.split(' as ')[1] ?? part).trim()
      // single lowercase letters are tsup's internal re-export aliases
      if (name && !/^[a-z]$/.test(name)) names.add(name)
    }
  }
  return [...names]
}

describe('API docs cover the public surface', () => {
  const api = readFileSync(resolve('docs/API.md'), 'utf8')
  it.each(['index', 'write', 'text'])('every %s export is named in docs/API.md', (entry) => {
    const missing = publicNames(golden(entry)).filter((n) => !api.includes(n))
    expect(missing, 'undocumented exports — add to docs/API.md (export index at minimum)').toEqual([])
  })
})

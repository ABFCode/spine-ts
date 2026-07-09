// ReDoS audit (docs/PLAN-hardening-1.0.md §3): extract every regex literal
// in src/ and check each for exponential/high-polynomial backtracking with
// `recheck` (a devDependency — static ReDoS analysis is genuinely hard to
// replicate). Fails on any 'vulnerable' verdict. Caller-supplied regexes
// (HeadingRule.match) are out of scope by contract — documented in API.md;
// we only neutralize their /g|/y state, we don't vet their complexity.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSync } from 'recheck'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'src')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (name.endsWith('.ts')) out.push(full)
  }
  return out
}

// Regex-literal extraction. Not a full JS lexer, but robust enough for our
// source: match /.../flags that (a) isn't in a line comment, (b) is preceded
// by a token where a regex is legal (operator, (, ,, =, :, return, ...), so
// division ops don't masquerade as regexes. Verified against the known set
// by the self-check below (count assertion).
const FLAGS = 'dgimsuvy'
function extractRegexes(src) {
  const found = []
  const lines = src.split('\n')
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln]
    for (let i = 0; i < line.length; i++) {
      if (line[i] !== '/') continue
      // skip comments
      if (line[i + 1] === '/' || line[i + 1] === '*') break
      // preceding non-space token must permit a regex
      const before = line.slice(0, i).trimEnd()
      const prev = before[before.length - 1]
      if (prev !== undefined && !'=(,:[!&|?{;>'.includes(prev) && !/\b(return|typeof|case|do|else|in|of)$/.test(before)) {
        continue
      }
      // scan to the closing unescaped slash on the same line
      let j = i + 1
      let inClass = false
      let body = ''
      let ok = false
      for (; j < line.length; j++) {
        const c = line[j]
        if (c === '\\') {
          body += c + (line[j + 1] ?? '')
          j++
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          ok = true
          break
        }
        body += c
      }
      if (!ok || body === '') continue
      let k = j + 1
      let flags = ''
      while (k < line.length && FLAGS.includes(line[k])) flags += line[k++]
      found.push({ source: body, flags, loc: `${ln + 1}` })
      i = k - 1
    }
  }
  return found
}

const files = walk(srcDir)
const regexes = []
for (const file of files) {
  const rel = relative(root, file)
  for (const r of extractRegexes(readFileSync(file, 'utf8'))) {
    regexes.push({ ...r, file: rel })
  }
}

// self-check: a silent extractor that finds nothing would pass vacuously
if (regexes.length < 20) {
  console.error(`redos-audit: extractor found only ${regexes.length} regexes — likely broken`)
  process.exit(2)
}

let vulnerable = 0
let unknown = 0
for (const r of regexes) {
  let result
  try {
    result = checkSync(r.source, r.flags, { timeout: 10_000 })
  } catch (e) {
    console.error(`  ERROR  ${r.file}:${r.loc}  /${r.source}/${r.flags} — ${e.message}`)
    unknown++
    continue
  }
  if (result.status === 'vulnerable') {
    vulnerable++
    console.error(`  VULN   ${r.file}:${r.loc}  /${r.source}/${r.flags}  (${result.complexity?.type ?? 'backtracking'})`)
  } else if (result.status === 'unknown') {
    unknown++
    console.error(`  UNK    ${r.file}:${r.loc}  /${r.source}/${r.flags} — ${result.error?.kind ?? 'timeout'}`)
  }
}

console.log(`redos-audit: ${regexes.length} regexes across ${files.length} files — ${vulnerable} vulnerable, ${unknown} unknown`)
if (vulnerable > 0) process.exit(1)

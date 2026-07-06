// Failure analysis for the html5lib conformance run: groups failures by
// rough category and prints a few samples of each.
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { tokenize } from '../src/tokenizer.ts'
import { NAMED_ENTITIES } from '../src/entities.ts'

const DIR = resolve('test/html5lib')

const unescapeDouble = (s) =>
  s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))

function ourTokens(input) {
  const out = []
  const pushChar = (data) => {
    if (data === '') return
    const last = out[out.length - 1]
    if (last && last[0] === 'Character') last[1] += data
    else out.push(['Character', data])
  }
  tokenize(input, {
    startTag(name, attrs, selfClosing) {
      out.push(selfClosing ? ['StartTag', name, attrs, true] : ['StartTag', name, attrs])
    },
    endTag(name) { out.push(['EndTag', name]) },
    text(data) { pushChar(data) },
    comment(data) { out.push(['Comment', data]) },
    doctype(name, publicId, systemId) {
      out.push(['DOCTYPE', name === '' ? null : name, publicId, systemId, true])
    },
  })
  return out
}

function normalizeExpected(tokens) {
  const out = []
  for (const t of tokens) {
    if (t === 'ParseError') continue
    if (t[0] === 'Character') {
      const last = out[out.length - 1]
      if (last && last[0] === 'Character') { last[1] += t[1]; continue }
    }
    out.push(t)
  }
  return out
}

function needsUnsupportedEntity(input) {
  const re = /&([a-zA-Z][a-zA-Z0-9]*);/g
  let m
  while ((m = re.exec(input)) !== null) if (NAMED_ENTITIES[m[1]] === undefined) return true
  return false
}

function equal(got, want) {
  if (got.length !== want.length) return false
  for (let i = 0; i < got.length; i++) {
    const g = got[i], w = want[i]
    if (g[0] !== w[0]) return false
    if (g[0] === 'DOCTYPE') {
      if (g[1] !== w[1] || g[2] !== w[2] || g[3] !== w[3]) return false
      continue
    }
    if (JSON.stringify(g) !== JSON.stringify(w)) return false
  }
  return true
}

const cats = new Map()
function addFail(file, test, got, want) {
  const gs = JSON.stringify(got)
  const ws = JSON.stringify(want)
  let cat = 'other'
  if (test.input.includes(String.fromCharCode(0))) cat = 'NUL handling'
  else if (ws.includes('DOCTYPE') || gs.includes('DOCTYPE')) cat = 'doctype'
  else if (test.input.includes('<!')) cat = 'comment/markup-decl'
  else if (test.input.includes('&')) cat = 'entity'
  else if (/<\/?[^a-zA-Z]/.test(test.input) || !test.input.includes('>')) cat = 'eof/malformed-tag'
  else if (ws.includes('"StartTag"') || ws.includes('"EndTag"')) cat = 'tag/attr'
  const list = cats.get(cat) ?? []
  list.push({ file, desc: test.description, input: test.input, got: gs, want: ws })
  cats.set(cat, list)
}

let run = 0, pass = 0
for (const file of readdirSync(DIR).filter((f) => f.endsWith('.test'))) {
  const suite = JSON.parse(readFileSync(resolve(DIR, file), 'utf8'))
  for (const test of suite.tests ?? []) {
    const states = test.initialStates ?? ['Data state']
    if (!states.includes('Data state')) continue
    let input = test.input
    let output = test.output
    if (test.doubleEscaped) {
      input = unescapeDouble(input)
      output = JSON.parse(unescapeDouble(JSON.stringify(output)))
    }
    if (needsUnsupportedEntity(input)) continue
    run++
    const got = ourTokens(input)
    const want = normalizeExpected(output)
    if (equal(got, want)) pass++
    else addFail(file, { ...test, input }, got, want)
  }
}

console.log(`${pass}/${run} pass`)
const sorted = [...cats.entries()].sort((a, b) => b[1].length - a[1].length)
for (const [cat, list] of sorted) {
  console.log(`\n=== ${cat}: ${list.length}`)
  for (const f of list.slice(0, 4)) {
    console.log(`  [${f.file}] ${f.desc}`)
    console.log(`    in:   ${JSON.stringify(f.input)}`)
    console.log(`    want: ${f.want}`)
    console.log(`    got:  ${f.got}`)
  }
}

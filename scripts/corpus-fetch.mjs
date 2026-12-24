// Wild-corpus fetcher (docs/PLAN-hardening-1.0.md §4). Downloads the manifest
// book IDs into a gitignored cache: idempotent (skips what exists), resumable,
// and checksum-recorded. Never runs in CI PR lanes. Books are public domain;
// the cache is git-ignored.
//
// It copies from an official Project Gutenberg mirror over rsync, in one
// connection. Their website is for people only and blocks programs:
// https://www.gutenberg.org/policy/robot_access.html
//
// Usage:
//   node scripts/corpus-fetch.mjs [--text] [--limit N] [--source gutenberg] [--force]
//   SPINE_CORPUS_DIR=/path node scripts/corpus-fetch.mjs
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cacheDir = process.env.SPINE_CORPUS_DIR || join(root, 'corpus', 'cache')
const manifest = JSON.parse(readFileSync(join(root, 'corpus', 'manifest.json'), 'utf8'))

const args = process.argv.slice(2)
const flag = (name, def) => {
  const i = args.indexOf(name)
  return i === -1 ? def : args[i + 1]
}
const limit = Number(flag('--limit', Infinity))
const only = flag('--source', null)
const force = args.includes('--force')
// also fetch the plain-text edition (for the splitter oracle, §5)
const formats = args.includes('--text') ? ['epub', 'txt'] : ['epub']

const lockPath = join(cacheDir, 'lock.json')
const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : {}

let fetched = 0
let skipped = 0
let failed = 0

for (const [source, cfg] of Object.entries(manifest.sources)) {
  if (only && source !== only) continue
  const dir = join(cacheDir, source)
  mkdirSync(dir, { recursive: true })
  const all = cfg.ids.flatMap((id) =>
    formats.map((ext) => ({
      remote: cfg.path.replaceAll('{id}', String(id)).replace('{ext}', ext),
      file: join(dir, `${id}.${ext}`),
      key: ext === 'epub' ? `${source}/${id}` : `${source}/${id}.${ext}`,
      ext,
    })),
  )
  const missing = all.filter(({ file }) => force || !existsSync(file))
  skipped += all.length - missing.length
  const wanted = missing.slice(0, Math.max(0, limit - fetched))
  if (wanted.length === 0) continue

  // download beside the cache, then move: a crash leaves no half file in it
  const incoming = mkdtempSync(join(cacheDir, '.incoming-'))
  try {
    const { status, error } = spawnSync(
      'rsync',
      ['-t', '--relative', '--ignore-missing-args', '--timeout=60', '--files-from=-', cfg.rsync, incoming],
      { input: wanted.map(({ remote }) => remote).join('\n') + '\n', stdio: ['pipe', 'inherit', 'inherit'] },
    )
    if (error) throw new Error(`corpus-fetch needs rsync: ${error.message}`)
    if (status !== 0) console.warn(`  rsync exited with ${status}; keeping what arrived`)
    for (const { remote, file, key, ext } of wanted) {
      const path = join(incoming, remote)
      const bytes = existsSync(path) ? readFileSync(path) : undefined
      if (!bytes || (ext === 'epub' && !(bytes[0] === 0x50 && bytes[1] === 0x4b))) {
        console.warn(`  ${bytes ? 'not-a-zip' : 'missing'}  ${key}`)
        failed++
        continue
      }
      renameSync(path, file)
      lock[key] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
      fetched++
    }
  } finally {
    rmSync(incoming, { recursive: true, force: true })
  }
}

mkdirSync(cacheDir, { recursive: true })
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
console.log(`corpus-fetch: ${fetched} fetched, ${skipped} already cached, ${failed} failed → ${cacheDir}`)

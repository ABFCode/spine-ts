// Wild-corpus fetcher (docs/PLAN-hardening-1.0.md §4). Downloads the manifest
// book IDs into a gitignored cache: idempotent (skips what exists), resumable,
// and checksum-recorded. Never runs in CI PR lanes.
//
// Only sources that allow programs to download are used:
// - `rsync`: an official Project Gutenberg mirror, in one connection. Their
//   website is for people only: https://www.gutenberg.org/policy/robot_access.html
// - `git`: books published as a repository of unpacked files, packed here.
// - `url`: a file per book.
//
// Usage:
//   node scripts/corpus-fetch.mjs [--text] [--limit N] [--source NAME] [--force]
//   SPINE_CORPUS_DIR=/path node scripts/corpus-fetch.mjs
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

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

/** An unpacked book as an EPUB file, the same bytes every time. */
function pack(dir) {
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/'))
    .sort((a, b) => Number(b === 'mimetype') - Number(a === 'mimetype') || (a < b ? -1 : 1))
  if (names[0] !== 'mimetype') throw new Error('no mimetype file')
  const mtime = new Date(2000, 0, 1)
  return zipSync(Object.fromEntries(names.map((name) => [name, [readFileSync(join(dir, name)), { level: name === 'mimetype' ? 0 : 6, mtime }]])))
}

function git(...args) {
  const { status, error, stderr } = spawnSync('git', args, { encoding: 'utf8' })
  if (error || status !== 0) throw new Error(`git ${args[2] ?? args[0]}: ${error?.message ?? stderr.trim()}`)
}

/** Check out one commit, only the folder that is needed. */
function checkout(url, commit, folder, into) {
  git('init', '-q', into)
  git('-C', into, 'remote', 'add', 'origin', url)
  git('-C', into, 'sparse-checkout', 'set', folder)
  git('-C', into, 'fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', commit)
  git('-C', into, 'checkout', '-q', 'FETCH_HEAD')
}

/** Fetch one book of a `git` or `url` source. `version` is its pinned commit or release. */
async function fetchBook(cfg, id, version, work) {
  const fill = (template) => template.replaceAll('{id}', id).replaceAll('{version}', version)
  if (cfg.git) {
    const repo = fill(cfg.git)
    const into = join(work, repo.replace(/\W+/g, '_'))
    const folder = cfg.dir.split('/')[0]
    if (!existsSync(into)) checkout(repo, cfg.commit ?? version, folder, into)
    return pack(join(into, fill(cfg.dir)))
  }
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(fill(cfg.url))
    if (response.ok) return new Uint8Array(await response.arrayBuffer())
    if (response.status < 500 || attempt === 3) throw new Error(`HTTP ${response.status}`)
    await new Promise((resume) => setTimeout(resume, 2000 * attempt))
  }
}

let fetched = 0
let skipped = 0
let failed = 0

for (const [source, cfg] of Object.entries(manifest.sources)) {
  if (only && source !== only) continue
  const dir = join(cacheDir, source)
  mkdirSync(dir, { recursive: true })
  if (!cfg.rsync) {
    // `ids` is a list, or an object of id → pinned version
    const books = Array.isArray(cfg.ids) ? cfg.ids.map((id) => [id, '']) : Object.entries(cfg.ids)
    const work = mkdtempSync(join(cacheDir, '.incoming-'))
    try {
      for (const [id, version] of books) {
        const file = join(dir, `${id}.epub`)
        if (!force && existsSync(file)) {
          skipped++
          continue
        }
        if (fetched >= limit) break
        try {
          const bytes = await fetchBook(cfg, id, version, work)
          if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error('not a zip')
          writeFileSync(join(work, 'book.epub'), bytes)
          renameSync(join(work, 'book.epub'), file)
          lock[`${source}/${id}`] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
          fetched++
        } catch (error) {
          console.warn(`  failed  ${source}/${id}: ${error.message}`)
          failed++
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    continue
  }
  const all = cfg.ids.flatMap((id) =>
    formats.filter((ext) => ext === 'epub' || cfg.path.includes('{ext}')).map((ext) => ({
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

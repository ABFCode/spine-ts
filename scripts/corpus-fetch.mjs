// Wild-corpus fetcher (docs/PLAN-hardening-1.0.md §4). Downloads the manifest
// book IDs into a gitignored cache: idempotent (skips what exists), resumable,
// rate-limited (polite to the source), and checksum-recorded. Never runs in
// CI PR lanes. Books are public domain; the cache is git-ignored.
//
// Usage:
//   node scripts/corpus-fetch.mjs [--limit N] [--source gutenberg] [--force]
//   SPINE_CORPUS_DIR=/path node scripts/corpus-fetch.mjs
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, dirname, join } from 'node:path'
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
const withText = args.includes('--text')
// download a pinned snapshot tarball instead of hitting Project Gutenberg.
// PG blocks datacenter IPs, so CI must use this; it's also deterministic
// (no upstream re-render drift) and polite. URL via flag or SPINE_CORPUS_SNAPSHOT.
const snapshotUrl = flag('--snapshot', process.env.SPINE_CORPUS_SNAPSHOT ?? null)
const DELAY_MS = Number(process.env.SPINE_CORPUS_DELAY_MS ?? 800) // politeness

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const lockPath = join(cacheDir, 'lock.json')

// ── snapshot mode: download (or use a local tarball) + extract, then stop ────
// Accepts a URL or a LOCAL FILE PATH — the repo is private, so CI downloads
// the release asset with `gh release download` (authenticated) and hands the
// file here; anonymous URL fetch would 404.
if (snapshotUrl) {
  const { execFileSync } = await import('node:child_process')
  mkdirSync(cacheDir, { recursive: true })
  let tarPath
  if (/^https?:\/\//.test(snapshotUrl)) {
    tarPath = join(cacheDir, 'snapshot.tar.gz')
    console.log(`corpus-fetch: downloading snapshot ${snapshotUrl}`)
    const res = await fetch(snapshotUrl, { signal: AbortSignal.timeout(180_000) })
    if (res.status !== 200) {
      console.error(`corpus-fetch: snapshot download failed with ${res.status}`)
      process.exit(1)
    }
    writeFileSync(tarPath, new Uint8Array(await res.arrayBuffer()))
  } else {
    if (!existsSync(snapshotUrl)) {
      console.error(`corpus-fetch: snapshot file not found: ${snapshotUrl}`)
      process.exit(1)
    }
    tarPath = snapshotUrl
  }
  // tarball is rooted at gutenberg/ etc. under cache; extract in place
  execFileSync('tar', ['xzf', tarPath, '-C', cacheDir], { stdio: 'inherit' })
  const count = existsSync(join(cacheDir, 'gutenberg'))
    ? readdirSync(join(cacheDir, 'gutenberg')).filter((n) => n.endsWith('.epub')).length
    : 0
  console.log(`corpus-fetch: extracted snapshot (${count} epub(s)) → ${cacheDir}`)
  if (count === 0) process.exit(1)
  process.exit(0)
}

const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : {}

let fetched = 0
let skipped = 0
let failed = 0
let done = 0

for (const [source, cfg] of Object.entries(manifest.sources)) {
  if (only && source !== only) continue
  const dir = join(cacheDir, source)
  mkdirSync(dir, { recursive: true })
  for (const id of cfg.ids) {
    if (done >= limit) break
    const file = join(dir, `${id}.epub`)
    const key = `${source}/${id}`
    if (force || !existsSync(file)) {
      const url = cfg.urlTemplate.replace(/\{id\}/g, String(id))
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
        if (res.status !== 200) {
          console.warn(`  ${res.status}  ${key}`)
          failed++
        } else {
          const bytes = new Uint8Array(await res.arrayBuffer())
          if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
            console.warn(`  not-a-zip  ${key} (${bytes.length}b)`)
            failed++
          } else {
            // atomic write: a crash mid-download leaves no half file for the
            // runner to parse (the .tmp is discarded, the entry re-fetches)
            const tmp = file + '.tmp'
            writeFileSync(tmp, bytes)
            renameSync(tmp, file)
            lock[key] = { sha256: sha256(bytes), bytes: bytes.length }
            fetched++
            done++
          }
        }
      } catch (e) {
        console.warn(`  ERROR  ${key} — ${e.name}`)
        failed++
      }
      await sleep(DELAY_MS)
    } else {
      skipped++
    }

    // optional plain-text edition (splitter oracle, §5) — fetched
    // independently, so it still runs when the epub was already cached
    if (withText && cfg.textUrlTemplate) {
      const txtFile = join(dir, `${id}.txt`)
      if (force || !existsSync(txtFile)) {
        const txtUrl = cfg.textUrlTemplate.replace(/\{id\}/g, String(id))
        try {
          const res = await fetch(txtUrl, { signal: AbortSignal.timeout(60_000) })
          if (res.status === 200) {
            const bytes = new Uint8Array(await res.arrayBuffer())
            const tmp = txtFile + '.tmp'
            writeFileSync(tmp, bytes)
            renameSync(tmp, txtFile)
            lock[`${key}.txt`] = { sha256: sha256(bytes), bytes: bytes.length }
            fetched++
            done++ // count text downloads toward --limit too
          } else {
            console.warn(`  ${res.status}  ${key}.txt`)
          }
        } catch (e) {
          console.warn(`  ERROR  ${key}.txt — ${e.name}`)
        }
        await sleep(DELAY_MS)
      } else {
        skipped++
      }
    }
  }
}

mkdirSync(cacheDir, { recursive: true })
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
console.log(`corpus-fetch: ${fetched} fetched, ${skipped} already cached, ${failed} failed → ${cacheDir}`)

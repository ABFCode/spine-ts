// Read-only development-environment preflight. It distinguishes required
// prerequisites from optional conformance/runtime tools and never installs
// anything. Run with `pnpm run doctor` (`pnpm doctor` is a pnpm built-in).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { findChromium, findOnPath, findRuntime } from './runtime-discovery.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const expectedPnpm = String(pkg.packageManager ?? '').replace(/^pnpm@/, '')
let failures = 0

function result(required, ok, label, detail) {
  const state = ok ? 'OK' : required ? 'FAIL' : 'optional'
  console.log(`${state.padEnd(8)} ${label}: ${detail}`)
  if (required && !ok) failures++
}

function version(command, args = ['--version']) {
  if (!command) return null
  // Native Windows package-manager shims are .cmd files and require cmd.exe;
  // ordinary binaries stay shell-free.
  const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
  const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 10_000, shell })
  if (r.status !== 0) return null
  return (r.stdout || r.stderr).trim().split('\n')[0] || null
}

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
const nodeOk = nodeMajor > 24 || (nodeMajor === 24 && nodeMinor >= 15)
result(true, nodeOk, 'Node', `${process.version} at ${process.execPath} (development requires >=24.15; package runtime ${pkg.engines?.node ?? 'unspecified'})`)

const pnpm = findOnPath('pnpm')
const pnpmVersion = version(pnpm)
result(
  true,
  Boolean(pnpmVersion && expectedPnpm && pnpmVersion === expectedPnpm),
  'pnpm',
  pnpmVersion ? `${pnpmVersion} at ${pnpm} (expected ${expectedPnpm || 'packageManager pin'})` : 'not runnable from PATH',
)

const temp = tmpdir()
let tempOk = false
try {
  const probe = mkdtempSync(join(temp, 'spine-doctor-'))
  rmSync(probe, { recursive: true, force: true })
  tempOk = true
} catch {
  // detail below includes the selected temp path and the supported WSL fix
}
result(true, tempOk, 'temporary directory', `${temp}${tempOk ? '' : ' is not writable; in WSL run with TMPDIR=/tmp'}`)

const java = findOnPath('java')
result(false, Boolean(java), 'Java', java ? `${version(java, ['-version']) ?? 'available'} at ${java}` : 'absent; pnpm conformance will skip locally')

const epubcheckCache = process.env.EPUBCHECK_CACHE || join(root, '.epubcheck')
const epubcheckJar = join(epubcheckCache, 'epubcheck-5.4.0', 'epubcheck.jar')
result(false, existsSync(epubcheckJar), 'epubcheck', existsSync(epubcheckJar) ? `cached at ${epubcheckJar}` : `not cached; pnpm conformance downloads 5.4.0 into ${epubcheckCache}`)

const chromium = findChromium()
result(false, Boolean(chromium), 'Chromium', chromium ?? 'not found; set SPINE_CHROME=/path/to/chrome for pnpm bench:browser')

for (const name of ['bun', 'deno']) {
  const runtime = findRuntime(name)
  result(false, Boolean(runtime), name[0].toUpperCase() + name.slice(1), runtime ? `${version(runtime) ?? 'available'} at ${runtime}` : `not found; CI still runs the ${name} smoke`)
}

if (failures > 0) {
  console.error(`doctor: ${failures} required prerequisite failure(s)`)
  process.exit(1)
}
console.log('doctor: required prerequisites ready')

// Canonical exact-worktree release gate. Heavy mutation testing remains an
// explicitly reviewed on-demand lane (~30 minutes); every deterministic
// correctness, fidelity, conformance, package, runtime, and performance gate
// runs here in a fixed order and stops on the first failure.
import { spawnSync } from 'node:child_process'

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const steps = [
  ['build'],
  ['typecheck'],
  ['exec', 'node', 'scripts/check-parser-size.mjs'],
  ['test'],
  ['verify:redos'],
  ['verify:fidelity'],
  ['verify:corpus'],
  ['verify:fidelity:corpus', '--', '--epubcheck'],
  ['verify:splitter'],
  ['verify:chapters'],
  ['verify:perf'],
  ['verify:memory'],
  ['verify:scale'],
  ['conformance'],
  ['verify:fidelity:render'],
  ['verify:package'],
  ['exec', 'node', 'scripts/smoke.mjs'],
]

for (const args of steps) {
  console.log(`\n=== pnpm ${args.join(' ')} ===`)
  const result = spawnSync(pnpm, args, { stdio: 'inherit', env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

console.log('\nrelease verification OK')

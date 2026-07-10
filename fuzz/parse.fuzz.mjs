// Coverage-guided fuzz target for @jazzer.js (docs/PLAN-hardening-1.0.md §7b).
//
// DECISION RECORD: the Jazzer spike SUCCEEDED — it installs and runs
// coverage-guided (libFuzzer) fuzzing cleanly on Node 24. It is deliberately
// NOT a default devDependency and NOT in CI, because the cost/benefit doesn't
// justify a standing 105-package native addon: coverage-guided fuzzing earns
// its keep on memory-unsafety in native code, which a pure-JS library cannot
// have. spine's only failure modes are exceptions and hangs, already driven
// hard by the mutational fuzzer (scripts/fuzz-mutate.ts), the generative fuzz
// (test/fuzz.test.ts), and the wild corpus (scripts/corpus-run.ts). This
// target is kept ready so a maintainer can spin up the lane in one command:
//
//   npm i -D @jazzer.js/core
//   npx jazzer fuzz/parse.fuzz.mjs --sync -- -runs=1000000 -max_len=1000000
//
// The property is identical to the mutational fuzzer's: no input may throw
// anything but a typed SpineError, and the whole pipeline is exercised.
import { parse, isSpineError } from '../dist/index.js'

export function fuzz(data) {
  try {
    const book = parse(new Uint8Array(data))
    book.chapters()
    for (let i = 0; i < book.spine.length && i < 50; i++) book.blocks(i)
    book.chunks({ mode: 'size', maxChars: 2000 })
  } catch (e) {
    if (!isSpineError(e)) throw e // only typed errors are acceptable
  }
}

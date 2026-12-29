import { defineConfig } from 'tsup'

const shared = { format: ['esm' as const], dts: false, sourcemap: false, treeshake: true, target: 'es2022' as const, clean: true }

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts', write: 'src/api/write/index.ts', text: 'src/api/text/index.ts', kindle: 'src/api/kindle.ts', dom: 'src/api/dom.ts' },
    // Runtime JS stays on the proven esbuild path. TypeScript 7 declarations
    // are bundled separately by tsdown; see scripts/copy-dts.mjs.
    // Authoritative output→inputs map consumed by scripts/check-parser-size.mjs
    // (the parser/writer/text boundary guard). Do not remove without updating it.
    metafile: true,
  },
  // The engine alone, for our own scripts. It never ships.
  {
    ...shared,
    entry: { index: 'test/engine.ts', write: 'src/write/index.ts' },
    outDir: '.inner',
  },
])

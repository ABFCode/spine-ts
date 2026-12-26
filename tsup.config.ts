import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'src/index.ts', write: 'src/write/index.ts', text: 'src/read/text/index.ts', kindle: 'src/read/kindle/index.ts' },
  format: ['esm'],
  // Runtime JS stays on the proven esbuild path. TypeScript 7 declarations
  // are bundled separately by tsdown; see scripts/copy-dts.mjs.
  dts: false,
  // Authoritative output→inputs map consumed by scripts/check-parser-size.mjs
  // (the parser/writer/text boundary guard). Do not remove without updating it.
  metafile: true,
  clean: true,
  sourcemap: false,
  treeshake: true,
  target: 'es2022',
})

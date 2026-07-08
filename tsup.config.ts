import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'src/index.ts', write: 'src/write/index.ts', text: 'src/read/text/index.ts' },
  format: ['esm'],
  dts: true,
  // Authoritative output→inputs map consumed by scripts/check-parser-size.mjs
  // (the parser/writer/text boundary guard). Do not remove without updating it.
  metafile: true,
  clean: true,
  sourcemap: false,
  treeshake: true,
  target: 'es2022',
})

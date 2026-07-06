import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'src/index.ts', write: 'src/write/index.ts' },
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: false,
  treeshake: true,
  target: 'es2022',
})

import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', write: 'src/write/index.ts', text: 'src/read/text/index.ts', kindle: 'src/read/kindle/index.ts' },
  format: ['esm'],
  // Do not spend work producing a second runtime bundle: tsup/esbuild owns
  // shipped JS and tsdown exists only for TypeScript 7 declarations.
  dts: { dtsOnly: true },
  platform: 'neutral',
  target: 'es2022',
  outDir: '.dts-build',
  clean: true,
  sourcemap: false,
  treeshake: true,
  report: false,
  deps: { neverBundle: ['fflate'] },
})

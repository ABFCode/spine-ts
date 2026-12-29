import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', write: 'src/api/write/index.ts', text: 'src/api/text/index.ts', kindle: 'src/api/kindle.ts', dom: 'src/api/dom.ts' },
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
})

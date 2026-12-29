// tsup remains the runtime-JS bundler because its esbuild metafile powers the
// parser boundary guard. tsdown owns TypeScript 7 declaration bundling. Copy
// only its declaration outputs into dist so no second set of JS artifacts can
// accidentally ship.
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = resolve(root, '.dts-build')
const destination = resolve(root, 'dist')
const files = readdirSync(source).filter((file) => file.endsWith('.d.ts')).sort()
const required = ['dom.d.ts', 'index.d.ts', 'kindle.d.ts', 'text.d.ts', 'write.d.ts']

for (const entry of required) {
  if (!files.includes(entry)) throw new Error(`declaration build did not emit ${entry}`)
}
if (files.length !== 9) {
  throw new Error(`declaration build emitted ${files.length} files, expected 9: ${files.join(', ')}`)
}

for (const file of files) copyFileSync(resolve(source, file), resolve(destination, file))

// A declaration bundle may legally refer to another emitted chunk using its
// runtime `.js` specifier. TypeScript resolves that to the sibling `.d.ts`;
// fail the build if tsdown ever emits a dangling chunk reference.
for (const file of files) {
  const declaration = readFileSync(resolve(destination, file), 'utf8')
  for (const match of declaration.matchAll(/["'](\.\.?\/[^"']+\.js)["']/g)) {
    const target = resolve(dirname(resolve(destination, file)), match[1].replace(/\.js$/, '.d.ts'))
    if (!existsSync(target)) throw new Error(`${file} refers to missing declaration ${match[1]}`)
  }
}

rmSync(source, { recursive: true, force: true })
console.log(`copied and resolved ${files.length} TypeScript 7 declaration bundles into dist`)

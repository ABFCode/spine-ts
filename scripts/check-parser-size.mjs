// Guard the parser/write subpath boundary: adding writer features must not
// pull writer code into the parser entry bundle. The pre-writer baseline was
// 49,825 bytes with the pinned toolchain; 175 bytes allows harmless banners.
import { statSync } from 'node:fs'

const bytes = statSync(new URL('../dist/index.js', import.meta.url)).size
const maxBytes = 50_000
if (bytes > maxBytes) {
  throw new Error(`dist/index.js is ${bytes} bytes; parser-only limit is ${maxBytes}`)
}
console.log(`parser bundle boundary OK: ${bytes} bytes <= ${maxBytes}`)

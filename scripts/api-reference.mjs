// docs/API.md is made from the types of the build: `pnpm build && node scripts/api-reference.mjs`.
// What is said there about a call is what an editor shows for it. test/api-docs.test.ts fails when the two differ.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(import.meta.dirname, '..')

/** Every declaration of the build, by its name. */
export function declarations(dist = join(root, 'dist')) {
  const found = new Map()
  for (const file of readdirSync(dist).filter((name) => name.endsWith('.d.ts')).sort()) {
    const lines = readFileSync(join(dist, file), 'utf8').split('\n')
    let comment = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('/**')) {
        comment = []
        while (!lines[i].includes('*/')) comment.push(lines[i++])
        comment.push(lines[i])
        continue
      }
      const [, name] = /^(?:export )?(?:declare )?(?:interface|type|function|const|class) (\w+)/.exec(lines[i]) ?? []
      if (!name) {
        comment = []
        continue
      }
      const text = [lines[i]]
      // to the end: braces and brackets closed, and a `;` or `}`
      const depth = () => [...text.join('\n').replace(/\/\*[\s\S]*?\*\/|'[^'\n]*'|=>/g, '')].reduce((sum, c) => sum + ('{([<'.includes(c) ? 1 : '})]>'.includes(c) ? -1 : 0), 0)
      while (i + 1 < lines.length && (depth() > 0 || !/[;}]\s*$/.test(text[text.length - 1]))) text.push(lines[++i])
      const all = [...comment, text.join('\n').replace(/^(?:export )?(?:declare )?/, '')].join('\n').replace(/;$/gm, '')
      // overloads belong together
      found.set(name, found.has(name) && all.includes(`function ${name}`) ? `${found.get(name)}\n${all}` : all)
      comment = []
    }
  }
  return found
}

/** The template with a declaration, or several, where it names them: `<!-- openBook OpenOptions -->`. */
export function reference(template, all = declarations()) {
  return template.replace(/<!-- ([\w ]+) -->/g, (_, names) => {
    const texts = names.split(' ').map((name) => {
      if (!all.has(name)) throw new Error(`docs/API.template.md names ${name}, which the build does not have`)
      return all.get(name)
    })
    return '```ts\n' + texts.join('\n\n') + '\n```'
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(join(root, 'docs/API.md'), reference(readFileSync(join(root, 'docs/API.template.md'), 'utf8')))
  console.log('docs/API.md is made anew')
}

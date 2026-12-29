// All that is wrong with a book, as data: what the reader noticed, and what a look at every file finds.
import type { Warning } from '../types'
import type { Problem, ProblemCode } from './types'

type Kind = [code: ProblemCode, severity: Problem['severity']]

/** What the reader says in words, as a problem. Undefined: said better elsewhere. */
export function problemOf({ code, message, path }: Warning): Problem | undefined {
  const [kind, severity] = kindOf(code, message)
  if (kind === '') return undefined
  return { code: kind, severity, message, ...(path && message !== 'missing title' && { href: path }) }
}

function kindOf(code: string, message: string): Kind {
  switch (code) {
    case 'content':
      if (message.includes('could not be decoded')) return ['decoding', message.startsWith('a few') ? 'info' : 'lost']
      if (message.includes('not a document')) return ['cannot_show', 'lost']
      return ['', 'lost'] // the page is looked at by itself
    case 'entity':
      return ['markup', 'info']
    case 'toc':
      return ['contents', message.includes('nothing in the text') ? 'info' : 'repaired']
    case 'metadata':
      return ['metadata', message === 'missing title' ? 'info' : 'repaired']
    case 'spine':
      if (message.includes('are not in the file')) return ['', 'lost'] // so is each of them
      if (message.includes('the manifest does not have')) return ['package', 'lost']
      return ['package', message.includes('repeats') ? 'info' : 'repaired']
    case 'drm':
      return ['protected', 'lost']
    case 'container':
      if (message.includes('the end of the file is missing')) return ['file_lost', 'lost']
      return ['package', message.includes('several versions') ? 'info' : 'repaired']
    default:
      return ['package', 'repaired']
  }
}

const WHY: Record<'missing' | 'too_large' | 'damaged', string> = {
  missing: 'is not in the file',
  too_large: 'is over the size limit',
  damaged: 'is damaged and cannot be read',
}

/** `kind`: whether a reader misses it. A font or style only changes the look. */
export function lostFile(href: string, why: 'missing' | 'too_large' | 'damaged', kind: 'page' | 'picture' | 'other'): Problem {
  const code = why === 'too_large' ? 'too_large' : kind === 'page' ? 'text_lost' : 'file_lost'
  return { code, severity: kind === 'other' ? 'info' : 'lost', message: `the ${kind === 'other' ? 'file' : kind} ${href} ${WHY[why]}`, href }
}

/** What a page has that blocks cannot hold. */
const NOT_SHOWN = /<(?:[\w-]+:)?(video|audio|object|embed|iframe|canvas|math|form)\b/gi

export function notShown(source: string, href: string): Problem[] {
  const names = [...new Set([...source.matchAll(NOT_SHOWN)].map((match) => match[1].toLowerCase()))]
  return names.length === 0 ? [] : [{ code: 'cannot_show', severity: 'info', message: `the page has what Spine does not show: ${names.map((name) => `<${name}>`).join(', ')}`, href }]
}

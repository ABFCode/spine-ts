// Typed errors. `code` is the stable contract for programmatic handling;
// messages may change between releases. Test with `isSpineError(e, code)`.

export type SpineErrorCode =
  | 'empty_input'
  | 'invalid_zip'
  | 'missing_container'
  | 'malformed_container'
  | 'no_rootfile'
  | 'no_spine'
  | 'drm_encrypted'
  // writer (@abfcode/spine/write)
  | 'invalid_spec'
  | 'duplicate_href'
  | 'unresolved_reference'
  // the arguments and options of any function but `writeEpub`'s spec
  | 'invalid_input'
  | 'unsupported_encoding'
  // a file of another kind, such as KFX, or a Kindle file given to `parse`
  | 'unsupported_format'

export class SpineError extends Error {
  readonly code: SpineErrorCode

  constructor(code: SpineErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'SpineError'
    this.code = code
  }
}

export function isSpineError(e: unknown, code?: SpineErrorCode): e is SpineError {
  return e instanceof SpineError && (code === undefined || e.code === code)
}

// ── checks of options, for callers without types ──

export const invalidInput = (message: string): never => {
  throw new SpineError('invalid_input', message)
}

/** A value in a message: '1' is not 1. */
export const shown = (value: unknown): string => (typeof value === 'string' ? `'${value}'` : String(value))

export function oneOf(name: string, value: unknown, allowed: readonly string[]): void {
  if (!allowed.includes(value as string)) invalidInput(`${name} must be ${allowed.map((a) => `'${a}'`).join(' or ')}, got ${shown(value)}`)
}

/** Names of options up to 0.19 whose silent loss would change the result. */
export function renamed(options: object | undefined | null, name: string, now: string): void {
  if ((options as Record<string, unknown> | null | undefined)?.[name] != null) invalidInput(`${name} is now ${now}`)
}

/** A whole number from 1, or no limit. */
export function atLeastOne(name: string, value: unknown): void {
  if (value !== Infinity && !(Number.isInteger(value) && (value as number) >= 1)) invalidInput(`${name} must be a whole number from 1, got ${shown(value)}`)
}

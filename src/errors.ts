// Typed errors. `code` is the stable contract for programmatic handling;
// messages may change between releases. The legacy sentinel instances remain
// exported for equality checks, but prefer `isSpineError(e, code)`.

export type SpineErrorCode =
  | 'empty_input'
  | 'invalid_zip'
  | 'missing_container'
  | 'malformed_container'
  | 'no_rootfile'
  | 'malformed_opf'
  | 'missing_manifest'
  | 'no_spine'
  | 'no_cover'
  | 'malformed_toc'
  | 'drm_encrypted'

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

export const ErrEmptyInput = new SpineError('empty_input', 'empty input')
export const ErrInvalidZip = new SpineError('invalid_zip', 'invalid zip')
export const ErrMissingContainer = new SpineError('missing_container', 'missing container')
export const ErrNoRootfile = new SpineError('no_rootfile', 'no rootfile found')
export const ErrMalformedOPF = new SpineError('malformed_opf', 'malformed opf')
export const ErrMissingManifest = new SpineError('missing_manifest', 'missing manifest')
export const ErrNoSpine = new SpineError('no_spine', 'no spine content found')
export const ErrNoCover = new SpineError('no_cover', 'no cover found')

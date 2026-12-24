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
  // chunking options, and text ingestion (@abfcode/spine/text)
  | 'invalid_input'
  | 'unsupported_encoding'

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

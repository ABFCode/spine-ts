// The errors of the new API: few codes, each with something that an app can do about it.
import { isSpineError as isError, SpineError as OldError, type SpineErrorCode } from '../errors'

/** empty: no bytes. not_a_book: neither format. wrong_format: a Kindle file for `openBook`, an EPUB for `openKindle`, or a kind of either that
 *  Spine cannot read. damaged: a book that ends too early or is broken, so that no page can be read. no_text: a book without a page. protected: by DRM. unsupported_encoding: from `decodeText`.
 *  Limits never throw: what is above them is missing, with the problem `too_large`. */
export type ErrorCode = 'empty' | 'not_a_book' | 'wrong_format' | 'damaged' | 'no_text' | 'protected' | 'invalid_argument' | 'unsupported_encoding'

/** A worker's `postMessage` loses `code`: send that by itself. */
export interface SpineError extends Error {
  readonly code: ErrorCode | (string & {})
}

const make = (code: ErrorCode, message: string, cause?: unknown): Error => new OldError(code as SpineErrorCode, message, cause === undefined ? undefined : { cause })

export function isSpineError(error: unknown): error is SpineError
export function isSpineError<C extends ErrorCode>(error: unknown, code: C): error is SpineError & { readonly code: C }
export function isSpineError(error: unknown, code?: ErrorCode): boolean {
  // by name: a package may be in an app twice
  const is = isError(error) || (error instanceof Error && error.name === 'SpineError' && typeof (error as Partial<SpineError>).code === 'string')
  return is && (code === undefined || (error as unknown as SpineError).code === code)
}

/** A call that can never be right. */
export function invalidArgument(message: string): never {
  throw make('invalid_argument', message)
}

const CODES: Record<SpineErrorCode, ErrorCode> = {
  empty_input: 'empty', invalid_zip: 'not_a_book', missing_container: 'not_a_book', malformed_container: 'damaged', no_rootfile: 'not_a_book', no_spine: 'no_text',
  drm_encrypted: 'protected', invalid_spec: 'invalid_argument', duplicate_href: 'invalid_argument', unresolved_reference: 'invalid_argument', invalid_input: 'invalid_argument',
  unsupported_encoding: 'unsupported_encoding', unsupported_format: 'wrong_format',
}

/** Runs what is inside, whose errors get the codes of this API. */
export function asNewErrors<T>(run: () => T, more?: (code: SpineErrorCode) => ErrorCode | undefined): T {
  try {
    return run()
  } catch (error) {
    if (!isError(error) || !Object.hasOwn(CODES, error.code)) throw error
    throw make(more?.(error.code) ?? CODES[error.code], error.message.replace(/^(?:invalid epub spec|invalid zip): /, ''), error)
  }
}
asNewErrors.wrongFormat = (message: string): never => {
  throw make('wrong_format', message)
}

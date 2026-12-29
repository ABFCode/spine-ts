import { SpineError, type SpineErrorCode } from '../errors'

/** A call that can never be right. */
export function invalidArgument(message: string): never {
  // the name it has in the new API; the old one goes with the old API
  throw new SpineError('invalid_argument' as SpineErrorCode, message)
}

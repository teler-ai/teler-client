import { ApiError } from './errors'

/** What a refusal code means for the person, and what they can do next. */
export type RefusalWords = Readonly<Record<string, readonly [message: string, hint?: string]>>

/**
 * Awaits a request and, when Teler refuses it with a code this command knows, says why in the
 * CLI's own words. The status, the code and the request ID are kept; other errors pass through.
 */
export async function inOwnWords<T>(request: Promise<T>, words: RefusalWords): Promise<T> {
  try {
    return await request
  } catch (error) {
    const known = error instanceof ApiError && error.code ? words[error.code] : undefined
    if (!(error instanceof ApiError) || !known) throw error
    throw new ApiError(
      known[0],
      error.status,
      error.code,
      error.retryAfterMs,
      error.capabilities,
      known[1] ?? error.hint,
      error.reason,
      error.reasons,
      error.requestId,
      error.tables,
      error.issues
    )
  }
}

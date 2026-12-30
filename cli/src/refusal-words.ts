import { ApiError } from './errors'

/**
 * What a refusal code means for the person, and what they can do next. A `CODE:reason` key words
 * one reason of a code; the code alone words the others.
 */
export type RefusalWords = Readonly<Record<string, readonly [message: string, hint?: string]>>

/** The same refusal in the CLI's own words: its status, code, request ID and issues are kept. */
export function reworded(error: ApiError, message: string, hint = error.hint): ApiError {
  return new ApiError(
    message,
    error.status,
    error.code,
    error.retryAfterMs,
    error.capabilities,
    hint,
    error.reason,
    error.reasons,
    error.requestId,
    error.tables,
    error.issues,
    error.details
  )
}

/**
 * Awaits a request and, when Teler refuses it with a code this command knows, says why in the
 * CLI's own words. The status, the code and the request ID are kept; other errors pass through.
 */
export async function inOwnWords<T>(request: Promise<T>, words: RefusalWords): Promise<T> {
  try {
    return await request
  } catch (error) {
    const known =
      error instanceof ApiError && error.code
        ? (words[`${error.code}:${error.reason}`] ?? words[error.code])
        : undefined
    if (!(error instanceof ApiError) || !known) throw error
    throw reworded(error, known[0], known[1])
  }
}

/** What an organization that manages who works in each project answers any request with. */
export const MANAGED_REFUSALS: RefusalWords = {
  FORBIDDEN: [
    "Your organization's access rules do not let you do this.",
    'Ask an owner or admin of the organization.',
  ],
  NOT_FOUND: [
    'Teler did not find this in an organization this sign-in may use.',
    'Where your organization manages who works in each project, name the project with --project.',
  ],
}

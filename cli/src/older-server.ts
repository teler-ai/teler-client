import { ApiError } from './errors'

/**
 * Awaits a request to a route that older Teler servers do not open to the CLI. They refuse it with
 * a 403 that has no code, or only FORBIDDEN; a route's own refusal has another code or a reason
 * and passes through.
 */
export async function openedToCli<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status !== 403 ||
      error.reason ||
      (error.code !== undefined && error.code !== 'FORBIDDEN')
    )
      throw error
    throw new ApiError(
      'This Teler server does not let the CLI do this yet.',
      403,
      'CLI_NOT_ALLOWED',
      undefined,
      undefined,
      'Use the Teler app.',
      undefined,
      undefined,
      error.requestId
    )
  }
}

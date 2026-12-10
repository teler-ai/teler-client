import type { TelerApiClient } from './api'
import { PROJECT_ID, PROJECT_SLUG, resolveProject } from './skill-project'
import { UsageError } from './errors'

/** Runs `load` on the first call only, so a command asks for its organization once. */
export function lazy<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => (pending ??= load())
}

/** Fails, without a request, for a `--project` value that is neither a project ID nor a slug. */
export function assertProjectReference(reference: string | undefined): void {
  if (reference !== undefined && !PROJECT_ID.test(reference) && !PROJECT_SLUG.test(reference))
    throw new UsageError('--project must be a project ID (prj_…) or slug')
}

/**
 * The project ID a `--project` value names: an ID passes through without a request, a slug is
 * looked up among the organization's projects. Nothing is requested for a value that is neither,
 * or when no project is named.
 */
export async function resolveProjectReference(
  client: TelerApiClient,
  reference: string | undefined,
  organization: string | (() => Promise<string>)
): Promise<string | undefined> {
  assertProjectReference(reference)
  if (reference === undefined || PROJECT_ID.test(reference)) return reference
  const organizationId = typeof organization === 'string' ? organization : await organization()
  return (await resolveProject(client, organizationId, reference)).id
}

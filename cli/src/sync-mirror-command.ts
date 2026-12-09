import { z } from 'zod'
import { TelerApiClient, type FetchLike } from './api'
import { UsageError } from './errors'
import { MIRROR_CONFIRM_MS, missingFile, planTrash, scanAccounts } from './sync-mirror'
import type { SyncStore } from './sync-store'
import type { SyncFile, SyncSkipped, SyncSnapshot } from './sync-types'

const configSchema = z.object({ syncTrash: z.boolean().optional() })

/** `--mirror` needs a server that trashes synced Files; older servers are refused up front. */
export async function assertSyncTrash(baseUrl: URL, fetch?: FetchLike) {
  const config = await new TelerApiClient(baseUrl, undefined, fetch).json(
    '/api/teler-cli/config',
    configSchema
  )
  if (config.syncTrash !== true)
    throw new UsageError(
      '--mirror needs a Teler server that can trash synced files; this one cannot. Sync without --mirror.'
    )
}

/** The paths of the deletes `sync --mirror` holds for `sync confirm-deletes`. */
export function heldDeletes(files: SyncFile[]) {
  return files.filter((file) => file.status === 'trash-held').map((file) => file.relativePath)
}

/** `--count`: how many held deletes the person reviewed; confirm refuses any other number. */
export function deleteCount(raw: string | undefined) {
  if (raw === undefined) return undefined
  if (!/^[1-9][0-9]{0,6}$/.test(raw)) throw new UsageError('--count must be a positive number')
  return Number(raw)
}

/** Approves the deletes held now and returns their paths; refuses when none or a different count is held. */
export function confirmHeldDeletes(store: SyncStore, id: string, expected?: number) {
  const { held, approved } = store.confirmDeletes(id, expected)
  if (!held.length) throw new UsageError('No deletes are held for this folder')
  if (!approved)
    throw new UsageError(
      `${held.length} deletes are held, not ${expected}; review them with teler sync status, then confirm again`
    )
  return held
}

/**
 * What mirror would do about files missing from this scan in the folder's registrations,
 * as if a later scan had confirmed them: trash them, or hold them for confirmation.
 */
export function previewTrash(
  store: SyncStore,
  scan: { files: SyncSnapshot[]; skipped: SyncSkipped[] },
  match: SyncMatch
) {
  const now = Date.now()
  const accounted = scanAccounts(
    scan.files.map((file) => file.relativePath),
    scan.skipped
  )
  const trash: string[] = []
  const held: string[] = []
  for (const registration of matchingRegistrations(store, match)) {
    const files = store.files(registration.id).map((file) => {
      if (accounted(file.relativePath).seen) return file
      const missing = missingFile(registration, file, now)
      return missing.status === 'trash-pending'
        ? { ...missing, missingSince: now - MIRROR_CONFIRM_MS }
        : missing
    })
    const plan = planTrash(registration, files, now)
    const path = (file: SyncFile) => file.relativePath
    trash.push(...plan.trash.map(path))
    held.push(...plan.hold.map(path), ...files.filter((f) => f.status === 'trash-held').map(path))
  }
  return { trash: trash.sort(), held: held.sort() }
}

/** Which folder registrations a dry-run of `sync <folder> --to <destination>` describes. */
export interface SyncMatch {
  localPath: string
  destination: string
  origin: string
  organizationId?: string
  projectId?: string
}

function matchingRegistrations(store: SyncStore, match: SyncMatch) {
  return store
    .list()
    .filter(
      (registration) =>
        registration.localPath === match.localPath &&
        registration.destination === match.destination &&
        registration.origin === match.origin &&
        (!match.organizationId || registration.organizationId === match.organizationId) &&
        (!match.projectId || registration.projectId === match.projectId)
    )
}

/** Scanned files a sync would skip: the content Teler already has, with no upload pending. */
export function unchangedFiles(store: SyncStore, files: SyncSnapshot[], match: SyncMatch) {
  const registrations = matchingRegistrations(store, match)
  return files
    .filter((snapshot) =>
      registrations.some((registration) =>
        store
          .files(registration.id)
          .some(
            (file) =>
              file.relativePath === snapshot.relativePath &&
              file.hash === snapshot.hash &&
              !file.pendingHash
          )
      )
    )
    .map((snapshot) => snapshot.relativePath)
    .sort()
}

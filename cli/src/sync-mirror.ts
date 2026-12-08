import { unlink } from 'node:fs/promises'
import { ApiError } from './errors'
import type { SyncStore } from './sync-store'
import type { SyncFile, SyncRegistration, SyncRemote, SyncSkipped } from './sync-types'

/** A deleted file is trashed only when a scan this long after the first still misses it. */
export const MIRROR_CONFIRM_MS = 120_000
const HOUR_MS = 3_600_000
/** Without Retry-After, wait a minute before trashing again. */
const DEFAULT_THROTTLE_MS = 60_000
/** States of a deleted file that mirror tracks until its File is trashed or kept. */
export const TRASH_STATES = new Set([
  'trash-pending',
  'trash-held',
  'trash-approved',
  'trash-retrying',
  'trash-held-in-use',
  'trash-refused',
  'local-missing-remote-changed',
])
/** Deletes that already passed the mass-delete check, or a person approved. */
const CLEARED = new Set(['trash-approved', 'trash-retrying', 'trash-held-in-use'])

/**
 * Whether a scan accounts for a path: it found it, or skipped it or a folder above it
 * (excluded, ignored, a symlink). Skipped files are never trashed.
 */
export function scanAccounts(files: Iterable<string>, skipped: SyncSkipped[]) {
  const seen = new Set(files)
  const reasons = new Map(skipped.map((entry) => [entry.relativePath, entry.reason]))
  return (path: string): { seen: boolean; reason?: string } => {
    if (seen.has(path)) return { seen: true }
    if (reasons.has('.')) return { seen: true, reason: reasons.get('.') }
    const parts = path.split('/')
    for (let length = parts.length; length > 0; length--) {
      const reason = reasons.get(parts.slice(0, length).join('/'))
      if (reason) return { seen: true, reason }
    }
    return { seen: false }
  }
}

/** Mirror may trash this file's File: it was synced and seen present since mirror was on. */
function eligible(registration: SyncRegistration, file: SyncFile) {
  return Boolean(
    registration.mirror &&
    registration.mirrorSince != null &&
    file.revision &&
    file.seenAt !== undefined &&
    file.seenAt >= registration.mirrorSince
  )
}

/** A file found present: note it for mirror, and forget any delete it was waiting on. */
export function presentFile(registration: SyncRegistration, file: SyncFile, now: number): SyncFile {
  let next = file
  const since = registration.mirror ? registration.mirrorSince : null
  if (since != null && (file.seenAt === undefined || file.seenAt < since))
    next = { ...next, seenAt: now }
  if (next.missingSince != null || TRASH_STATES.has(next.status)) {
    const { trashReasons: _reasons, ...rest } = next
    next = { ...rest, missingSince: null }
    if (TRASH_STATES.has(file.status))
      next = { ...next, status: 'pending', retryAt: 0, error: null }
  }
  return next
}

/** A file a scan did not find: kept in Teler, or waiting for mirror to trash its File. */
export function missingFile(registration: SyncRegistration, file: SyncFile, now: number): SyncFile {
  if (!eligible(registration, file)) return { ...file, status: 'local-missing-remote-retained' }
  if (TRASH_STATES.has(file.status)) return file
  return { ...file, status: 'trash-pending', missingSince: file.missingSince ?? now }
}

/** More deletes than this in an hour are held: 25% of the folder's synced files, 2 to 10. */
export function trashLimit(tracked: number) {
  return Math.min(10, Math.max(2, Math.floor(tracked / 4)))
}

/**
 * Which deleted files to trash now and which to hold for `sync confirm-deletes`. New deletes
 * are held when, with the hour's earlier ones, they pass the limit, when they would take
 * every synced file, or while other deletes are held.
 */
export function planTrash(registration: SyncRegistration, files: SyncFile[], now: number) {
  const recent = (registration.trashedAt ?? []).filter((time) => now - time < HOUR_MS).length
  const synced = files.filter((file) => file.revision).length
  const fresh = files.filter(
    (file) =>
      file.status === 'trash-pending' &&
      file.missingSince != null &&
      now - file.missingSince >= MIRROR_CONFIRM_MS
  )
  const cleared = files.filter((file) => CLEARED.has(file.status))
  const held =
    fresh.length > 0 &&
    (files.some((file) => file.status === 'trash-held') ||
      recent + cleared.length + fresh.length > trashLimit(synced + recent) ||
      fresh.length + cleared.length >= synced)
  const due = cleared.filter((file) => file.retryAt <= now)
  const byPath = (a: SyncFile, b: SyncFile) => a.relativePath.localeCompare(b.relativePath)
  return { trash: [...due, ...(held ? [] : fresh)].sort(byPath), hold: held ? fresh : [] }
}

function failed(file: SyncFile, error: unknown, now: number): SyncFile {
  const code = error instanceof ApiError ? error.code : undefined
  const safeCode =
    error instanceof ApiError
      ? code && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)
        ? code
        : `HTTP_${error.status}`
      : 'NETWORK'
  if (code === 'SYNC_REVISION_MISMATCH')
    return { ...file, status: 'local-missing-remote-changed', error: safeCode }
  if (code === 'SYNC_HELD_IN_USE' && error instanceof ApiError)
    return {
      ...file,
      status: 'trash-held-in-use',
      trashReasons: [...(error.reasons ?? [])],
      retryAt: now + HOUR_MS,
      error: safeCode,
    }
  const status = error instanceof ApiError ? error.status : 0
  // A refusal Teler means: the File is not this sync's to trash, or not this member's.
  const refused =
    code !== 'SYNC_NOT_READY' &&
    status >= 400 &&
    status < 500 &&
    ![401, 404, 408, 429].includes(status)
  if (refused) return { ...file, status: 'trash-refused', error: safeCode }
  // Anything else, including 404 and unknown answers, is never read as gone: retry later.
  return {
    ...file,
    status: status === 401 ? 'authentication-required' : 'trash-retrying',
    attempts: file.attempts + 1,
    retryAt: now + Math.min(300_000, 1_000 * 2 ** Math.min(file.attempts, 8)),
    error: safeCode,
  }
}

/** Trashes the Files of deleted local files, after the pass's uploads. */
export async function trashDeleted(
  store: SyncStore,
  id: string,
  remote: SyncRemote,
  now: number,
  signal?: AbortSignal
) {
  const registration = store.get(id)
  if (!registration?.mirror || registration.paused || !remote.trash) return
  const { trash, hold } = planTrash(registration, store.files(id), now)
  for (const file of hold) store.saveFile({ ...file, status: 'trash-held' })
  for (const [index, file] of trash.entries()) {
    signal?.throwIfAborted()
    const current = store.get(id)
    if (!current?.mirror || current.paused) return
    try {
      await remote.trash(current, file)
      store.removeFile(id, file.relativePath)
      store.recordTrash(id, now)
      if (file.snapshotPath) await unlink(file.snapshotPath).catch(() => undefined)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof ApiError && error.status === 429) {
        // Rate limited: the rest of this pass waits for Retry-After too.
        const retryAt = now + (error.retryAfterMs ?? DEFAULT_THROTTLE_MS)
        for (const waiting of trash.slice(index))
          store.saveFile({ ...waiting, status: 'trash-retrying', retryAt, error: 'RATE_LIMITED' })
        return
      }
      const next = failed(file, error, now)
      store.saveFile(next)
      if (next.status === 'authentication-required') return
    }
  }
}

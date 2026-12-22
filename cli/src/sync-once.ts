import { MIRROR_CONFIRM_MS } from './sync-mirror'
import type { SyncStore } from './sync-store'

const IN_PROGRESS = new Set([
  'pending',
  'processing',
  'unstable',
  'trash-pending',
  'trash-approved',
])
const WAITING = new Set(['retrying', 'trash-retrying'])

/**
 * Whether `sync --once` should keep going: some file can still finish, because it is in
 * progress or waits on the server's rate limit or a retry backoff that ends before the
 * deadline. Files that failed, conflicted or could not be read don't hold back the rest;
 * the run reports them once nothing else can finish.
 */
export function onceCanWait(store: SyncStore, id: string, deadline: number) {
  const registration = store.get(id)
  if (!registration || !['pending', 'attention-required'].includes(registration.status))
    return false
  // A trash's rate limit holds every trash in the folder, whatever its own backoff says.
  const trashWait = registration.trashWaitUntil ?? 0
  const unfinished = store
    .files(id)
    .filter((file) => WAITING.has(file.status) || IN_PROGRESS.has(file.status))
  if (registration.status === 'pending' && unfinished.length === 0) return true
  return unfinished.some((file) => {
    if (file.status.startsWith('trash-') && trashWait >= deadline) return false
    return WAITING.has(file.status) ? file.retryAt < deadline : true
  })
}

/** When `sync --once` can next make progress, so a long wait does not rescan every second. */
export function nextProgressAt(store: SyncStore, id: string) {
  // The rate limit holds every upload, including the commit of one that already started.
  const throttle = store.throttledUntil()
  // A trash's rate limit holds every trash in the folder.
  const trashWait = store.get(id)?.trashWaitUntil ?? 0
  let next = Number.POSITIVE_INFINITY
  for (const file of store.files(id)) {
    if (file.status === 'retrying') next = Math.min(next, Math.max(file.retryAt, throttle))
    else if (file.status === 'trash-retrying')
      next = Math.min(next, Math.max(file.retryAt, trashWait))
    // Mirror trashes a deleted file once a later scan confirms it is still gone.
    else if (file.status === 'trash-pending')
      next = Math.min(next, Math.max((file.missingSince ?? 0) + MIRROR_CONFIRM_MS, trashWait))
    else if (file.status === 'trash-approved')
      next = Math.min(next, Math.max(Date.now(), trashWait))
    else if (IN_PROGRESS.has(file.status)) next = Math.min(next, throttle)
  }
  return Number.isFinite(next) ? next : Date.now()
}

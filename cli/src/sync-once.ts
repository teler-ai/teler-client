import type { SyncStore } from './sync-store'

const STOPPED = new Set(['failed', 'conflict', 'unreadable'])

/**
 * Whether `sync --once` should keep going: unfinished files are only waiting, on the
 * server's rate limit or a retry backoff that ends before the deadline. A file that
 * failed, conflicted or could not be read still ends the run at once.
 */
export function onceCanWait(store: SyncStore, id: string, deadline: number) {
  const status = store.get(id)?.status
  if (status === 'pending') return true
  if (status !== 'attention-required') return false
  return store
    .files(id)
    .every((file) =>
      file.status === 'retrying' ? file.retryAt < deadline : !STOPPED.has(file.status)
    )
}

/** When `sync --once` can next make progress, so a long wait does not rescan every second. */
export function nextProgressAt(store: SyncStore, id: string) {
  const throttle = store.throttledUntil()
  let next = Number.POSITIVE_INFINITY
  for (const file of store.files(id)) {
    // An upload that already started is never held back by the rate limit.
    const held = file.jobId ? 0 : throttle
    if (file.status === 'retrying') next = Math.min(next, Math.max(file.retryAt, held))
    else if (file.status === 'pending') next = Math.min(next, held)
    else if (file.status === 'processing' || file.status === 'unstable') return Date.now()
  }
  return Number.isFinite(next) ? next : Date.now()
}

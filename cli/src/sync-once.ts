import type { SyncStore } from './sync-store'

const IN_PROGRESS = new Set(['pending', 'processing', 'unstable'])

/**
 * Whether `sync --once` should keep going: some file can still finish, because it is in
 * progress or waits on the server's rate limit or a retry backoff that ends before the
 * deadline. Files that failed, conflicted or could not be read don't hold back the rest;
 * the run reports them once nothing else can finish.
 */
export function onceCanWait(store: SyncStore, id: string, deadline: number) {
  const status = store.get(id)?.status
  if (status === 'pending') return true
  if (status !== 'attention-required') return false
  return store
    .files(id)
    .some((file) =>
      file.status === 'retrying' ? file.retryAt < deadline : IN_PROGRESS.has(file.status)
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

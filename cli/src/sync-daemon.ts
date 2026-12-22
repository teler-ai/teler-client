import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reconcile } from './sync-engine'
import { nextProgressAt, onceCanWait } from './sync-once'
import { protectedSyncPaths, syncDirectory } from './sync-paths'
export { syncDirectory } from './sync-paths'
import { createSyncRemote, type SyncRemoteDeps } from './sync-remote'
import { CommandError, UsageError } from './errors'
import { isCompiledModule } from './runtime'
import { SyncLeaseLost, SyncStore } from './sync-store'

export function syncDaemonCommand(execPath = process.execPath, moduleUrl = import.meta.url) {
  if (isCompiledModule(moduleUrl)) return [execPath, 'sync', 'daemon']
  return [execPath, fileURLToPath(new URL('./index.ts', moduleUrl)), 'sync', 'daemon']
}
export function startSyncDaemon(env: NodeJS.ProcessEnv) {
  // A supervising application (Teler Desktop) runs `teler sync daemon` itself.
  if (env.TELER_SYNC_DAEMON?.trim() === 'managed') return
  const [command = process.execPath, ...args] = syncDaemonCommand()
  const child = spawn(command, args, { detached: true, stdio: 'ignore', env, windowsHide: true })
  child.unref()
}
function tookOver() {
  return new CommandError(
    'SYNC_WORKER_TOOK_OVER',
    'This sync run lost its lease before it finished; another worker may have taken over.',
    'Pending work is kept; run this again to finish it. `teler sync status` shows what is left.'
  )
}
export async function runSyncWorker(deps: SyncRemoteDeps, onceId?: string, timeoutMs = 120_000) {
  const directory = syncDirectory(deps.env)
  const store = new SyncStore(join(directory, 'sync.db'))
  const deadline = Date.now() + timeoutMs
  const controller = new AbortController()
  const signal = onceId
    ? AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
    : controller.signal
  const owner = `${process.pid}:${randomUUID()}`
  if (!store.acquire(owner)) {
    store.close()
    return false
  }
  const renew = setInterval(() => store.renew(owner), 10_000)
  const watchers = new Map<string, FSWatcher>()
  let stopped = false
  let wake: (() => void) | undefined
  const stop = () => {
    stopped = true
    controller.abort()
    wake?.()
  }
  const control = setInterval(() => {
    if (store.stopRequested(owner) || !store.owns(owner)) stop()
    if (signal.aborted) wake?.()
  }, 250)
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  try {
    store.clearAuthenticationBackoff()
    do {
      signal.throwIfAborted()
      const registrations = store
        .list()
        .filter((registration) => !registration.paused && (!onceId || registration.id === onceId))
      const active = new Set(registrations.map((registration) => registration.id))
      for (const [id, watcher] of watchers)
        if (!active.has(id)) {
          watcher.close()
          watchers.delete(id)
        }
      for (const registration of registrations) {
        if (stopped || !store.owns(owner)) break
        if (!onceId && !watchers.has(registration.id)) {
          try {
            const watcher = watch(registration.localPath, { recursive: true }, () => wake?.())
            watcher.on('error', () => {
              watcher.close()
              watchers.delete(registration.id)
            })
            watchers.set(registration.id, watcher)
          } catch {
            /* Periodic scans recover unavailable roots and unsupported watchers. */
          }
        }
        await reconcile(
          store,
          registration.id,
          createSyncRemote(registration.origin, {
            ...deps,
            signal,
            fetch: async (input, init) => {
              if (
                !store.owns(owner) ||
                store.get(registration.id)?.paused ||
                !store.get(registration.id)
              )
                throw new Error('Sync ownership changed')
              return (deps.fetch ?? fetch)(input, init)
            },
          }),
          join(directory, 'snapshots'),
          1_000,
          protectedSyncPaths(deps.env),
          signal
        )
      }
      if (stopped || !store.owns(owner)) break
      signal.throwIfAborted()
      let pause = 5_000
      if (onceId) {
        const status = store.get(onceId)?.status
        if (status === 'ready') break
        if (!onceCanWait(store, onceId, deadline) || Date.now() >= deadline)
          throw new UsageError(`Sync ${status ?? 'removed'}; inspect teler sync status`)
        pause = Math.max(1_000, nextProgressAt(store, onceId) - Date.now() + 50)
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, pause)
        function done() {
          clearTimeout(timer)
          wake = undefined
          resolve()
        }
        wake = done
      })
    } while (!stopped)
    if (onceId && !store.owns(owner)) throw tookOver()
    return true
  } catch (error) {
    // Another worker or `sync retry --conflicts` took the lease. The daemon stops, as when its
    // check sees that; a `sync --once` run did not finish, so it must not report success.
    const lost = error instanceof SyncLeaseLost || !store.owns(owner)
    if (onceId && lost) throw tookOver()
    if (stopped || lost) return true
    if (signal.aborted)
      throw new UsageError('Sync timed out; pending work is retained. Inspect teler sync status.')
    throw error
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    for (const watcher of watchers.values()) watcher.close()
    clearInterval(control)
    clearInterval(renew)
    store.release(owner)
    store.close()
  }
}

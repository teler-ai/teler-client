import { existsSync } from 'node:fs'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { TelerApiClient, type FetchLike } from './api'
import { authStatus } from './auth'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import type { Output } from './chats'
import {
  createConfiguredCredentialStore,
  resolveCredential,
  type CredentialStore,
} from './credentials'
import { CommandError, UsageError } from './errors'
import { assertProjectReference, resolveProjectReference } from './project-reference'
import { PROJECT_ID } from './skill-project'
import { runSyncWorker, startSyncDaemon, syncDirectory } from './sync-daemon'
import {
  assertSyncTrash,
  confirmHeldDeletes,
  deleteCount,
  heldDeletes,
  previewTrash,
  unchangedFiles,
} from './sync-mirror-command'
import { scanFolder } from './sync-scan'
import { protectedSyncPaths } from './sync-paths'
import { SyncStore } from './sync-store'
import { resolveTelerUrl } from './url'

interface SyncCommandDeps {
  env: NodeJS.ProcessEnv
  store?: CredentialStore
  fetch?: FetchLike
}
export async function runSyncCommand(
  output: Output,
  action: string | undefined,
  args: string[],
  deps: SyncCommandDeps
) {
  const directory = syncDirectory(deps.env)
  if (action === 'stop') {
    assertNoFlags(args)
    if (args.length) throw new UsageError('Usage: teler sync stop')
    const store = new SyncStore(join(directory, 'sync.db'))
    try {
      const owner = store.requestStop()
      const deadline = Date.now() + 10_000
      while (owner && store.owns(owner) && Date.now() < deadline) await Bun.sleep(100)
      if (owner && store.owns(owner))
        throw new UsageError(
          'Sync stop requested; worker has not acknowledged yet. Inspect teler sync status.'
        )
      output.write(
        output.json
          ? `${JSON.stringify({ stopped: true })}\n`
          : 'Sync daemon stopped; registrations retained.\n'
      )
    } finally {
      store.close()
    }
    return
  }
  if (action === 'daemon') {
    assertNoFlags(args)
    if (args.length) throw new UsageError('Usage: teler sync daemon')
    if (!(await runSyncWorker(deps))) output.write('Sync daemon is already running.\n')
    return
  }
  if (
    ['list', 'status', 'pause', 'resume', 'remove', 'retry', 'confirm-deletes'].includes(
      action ?? ''
    )
  ) {
    const failed = action === 'retry' && takeFlag(args, '--failed')
    const conflicts = action === 'retry' && takeFlag(args, '--conflicts')
    const count =
      action === 'confirm-deletes' ? deleteCount(takeOption(args, '--count')) : undefined
    assertNoFlags(args)
    const management = action !== 'list' && action !== 'status'
    if (args.length !== (management ? 1 : 0))
      throw new UsageError(
        `Usage: teler sync ${action}${management ? ' <id>' : ''}${action === 'retry' ? ' [--failed] [--conflicts]' : ''}${action === 'confirm-deletes' ? ' [--count <n>]' : ''}`
      )
    const store = new SyncStore(join(directory, 'sync.db'))
    let confirmed: string[] | undefined
    try {
      if (management) {
        const id = args[0] ?? ''
        if (!store.get(id)) throw new UsageError('Sync registration not found')
        if (action === 'retry') {
          if (conflicts) await resetConflicts(store, id, failed)
          else store.retryNow(id, { failed })
        } else if (action === 'confirm-deletes') confirmed = confirmHeldDeletes(store, id, count)
        else if (action === 'remove') {
          const files = store.files(id)
          store.remove(id)
          for (const file of files)
            if (file.snapshotPath) await unlink(file.snapshotPath).catch(() => undefined)
        } else
          store.update(id, {
            paused: action === 'pause',
            status: action === 'pause' ? 'paused' : 'pending',
          })
        if (action === 'resume' || action === 'confirm-deletes' || conflicts)
          startSyncDaemon(deps.env)
      }
      const registrations = store.list().map((registration) => {
        const held = heldDeletes(store.files(registration.id))
        return {
          ...registration,
          trashHeld: held.length,
          trashHeldPaths: held,
          ...(action === 'status' ? { files: store.files(registration.id) } : {}),
        }
      })
      if (output.json)
        output.write(
          `${JSON.stringify({
            daemonRunning: store.running(),
            throttledUntil: store.throttledUntil() || null,
            ...(confirmed ? { confirmed } : {}),
            registrations,
          })}\n`
        )
      else if (!registrations.length) output.write('No folders tracked.\n')
      else {
        if (confirmed)
          output.write(
            `Approved ${confirmed.length} deletes:\n${confirmed.map((path) => `  ${path}\n`).join('')}`
          )
        for (const registration of registrations) {
          output.write(
            `${registration.id}\t${registration.paused ? 'paused' : registration.status}\t${registration.localPath} → ${registration.origin}${registration.destination}${registration.mirror ? ' (mirror)' : ''}\n`
          )
          if (registration.trashHeld) {
            output.write(
              `  ${registration.trashHeld} deletes held: teler sync confirm-deletes ${registration.id} --count ${registration.trashHeld}\n`
            )
            // `status` lists them below with every other file.
            if (action !== 'status')
              output.write(registration.trashHeldPaths.map((path) => `    ${path}\n`).join(''))
          }
          if (action === 'status')
            for (const file of store.files(registration.id))
              output.write(
                `  ${file.status}\t${file.relativePath}${file.trashReasons?.length ? ` (${file.trashReasons.join(', ')})` : ''}\n`
              )
        }
      }
    } finally {
      store.close()
    }
    return
  }
  const destinationRaw = takeOption(args, '--to')
  const organizationOption = takeOption(args, '--org')
  const projectReference = takeOption(args, '--project')
  const timeoutRaw = takeOption(args, '--timeout')
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) * 1_000 : 120_000
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000)
    throw new UsageError('--timeout must be between 1 and 3600 seconds')
  const once = takeFlag(args, '--once')
  const dryRun = takeFlag(args, '--dry-run')
  const mirrorOn = takeFlag(args, '--mirror')
  const mirrorOff = takeFlag(args, '--no-mirror')
  assertNoFlags(args)
  if (!action || args.length || !destinationRaw || (mirrorOn && mirrorOff))
    throw new UsageError(
      'Usage: teler sync <folder> --to </personal/path|/organization/path> [--org <id>] [--project <id|slug>] [--mirror|--no-mirror] [--once] [--dry-run]'
    )
  // Absent: a rerun keeps the folder's stored setting.
  const mirror = mirrorOn ? true : mirrorOff ? false : undefined
  assertProjectReference(projectReference)
  const destination = posix.normalize(destinationRaw).replace(/\/$/, '')
  if (
    !/^\/(personal|organization)(\/|$)/.test(destination) ||
    destinationRaw.split('/').includes('..')
  )
    throw new UsageError('Sync destination must be inside /personal or /organization')
  const rootInfo = await lstat(action)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())
    throw new UsageError('Sync folder must be a local directory, not a symlink')
  const localPath = await realpath(action)
  if (dryRun) {
    // A preview signs in to nothing, so it cannot look a slug up.
    if (projectReference !== undefined && !PROJECT_ID.test(projectReference))
      throw new UsageError(
        '--dry-run needs the project ID (prj_…); a slug is looked up when signed in'
      )
    const projectId = projectReference
    const scan = await scanFolder(localPath, 0, protectedSyncPaths(deps.env))
    // Reads the folder's existing registrations, without signing in or writing.
    const match = {
      localPath,
      destination,
      origin: resolveTelerUrl(deps.env).origin,
      ...(organizationOption ? { organizationId: organizationOption } : {}),
      ...(projectId ? { projectId } : {}),
    }
    const state = join(directory, 'sync.db')
    let deletes: ReturnType<typeof previewTrash> | undefined
    let unchanged: string[] = []
    try {
      const store = existsSync(state) ? new SyncStore(state, { readonly: true }) : undefined
      try {
        if (store) unchanged = unchangedFiles(store, scan.files, match)
        if (mirror) deletes = store ? previewTrash(store, scan, match) : { trash: [], held: [] }
      } finally {
        store?.close()
      }
    } catch (error) {
      // Without readable state a plain preview lists every file; mirror's preview needs it.
      if (mirror) throw error
    }
    const preview = {
      localPath,
      destination,
      files: scan.files.map((file) => ({
        relativePath: file.relativePath,
        hash: file.hash,
        bytes: file.size,
      })),
      unchanged,
      skipped: scan.skipped,
      ...deletes,
    }
    const skip = new Set(unchanged)
    const remotePath = (relativePath: string) => posix.join(destination, relativePath)
    output.write(
      output.json
        ? `${JSON.stringify(preview)}\n`
        : `${preview.files
            .filter((file) => !skip.has(file.relativePath))
            .map((file) => `upload\t${remotePath(file.relativePath)}`)
            .concat((deletes?.trash ?? []).map((path) => `trash\t${remotePath(path)}`))
            .concat((deletes?.held ?? []).map((path) => `held\t${remotePath(path)}`))
            .concat(preview.skipped.map((file) => `${file.reason}\t${file.relativePath}`))
            .join('\n')}\n`
    )
    return
  }
  const deadline = Date.now() + timeoutMs
  const requestSignal = AbortSignal.timeout(once ? timeoutMs : 60_000)
  const baseUrl = resolveTelerUrl(deps.env)
  let credentialStore = deps.store
  const credential = await resolveCredential(
    () => (credentialStore ??= createConfiguredCredentialStore(deps.env)),
    baseUrl.origin,
    deps.env
  )
  if (!credential) throw new UsageError('Not authenticated. Run `teler auth login`.')
  const timedFetch: FetchLike = (input, init) =>
    (deps.fetch ?? fetch)(input, {
      ...init,
      signal: AbortSignal.any([requestSignal, ...(init?.signal ? [init.signal] : [])]),
    })
  const identity = await authStatus(baseUrl, credential.token, timedFetch)
  const organizationId = organizationOption ?? identity.activeOrganizationId
  if (!organizationId) throw new UsageError('No active organization; pass --org <id>')
  // The registration stores the project's ID; only the reference is resolved here.
  const projectId = await resolveProjectReference(
    new TelerApiClient(baseUrl, credential.token, timedFetch),
    projectReference,
    organizationId
  )
  if (mirror) await assertSyncTrash(baseUrl, timedFetch)
  const store = new SyncStore(join(directory, 'sync.db'))
  const registration = store.register({
    localPath,
    origin: baseUrl.origin,
    accountId: identity.user.id,
    organizationId,
    destination,
    ...(projectId ? { projectId } : {}),
  })
  if (mirror !== undefined) store.setMirror(registration.id, mirror)
  store.close()
  if (once) {
    // --once shares the daemon lease: two processes must never promote the same source concurrently.
    if (
      !(await runSyncWorker(
        { ...deps, store: credentialStore },
        registration.id,
        Math.max(1, deadline - Date.now())
      ))
    )
      throw new UsageError(
        'Sync daemon is running; it will reconcile this registration. Stop it before using --once.'
      )
  } else startSyncDaemon(deps.env)
  const latestStore = new SyncStore(join(directory, 'sync.db'))
  const latest = latestStore.get(registration.id) ?? registration
  latestStore.close()
  output.write(
    output.json
      ? `${JSON.stringify(latest)}\n`
      : `Tracking ${localPath} (${registration.id}). Use teler sync status to inspect processing.\n`
  )
}

/**
 * `sync retry --conflicts`, for folders the CLI syncs: resets conflicts and the rest of the retry
 * in one transaction under the worker's lease (`resetConflicts`), so it is refused while a worker
 * runs rather than racing a pass. The worker is started again afterwards, like `sync resume`.
 */
async function resetConflicts(store: SyncStore, id: string, failed: boolean) {
  const released = store.resetConflicts(id, { failed })
  if (!released)
    throw new CommandError(
      'SYNC_WORKER_RUNNING',
      'A sync worker is running; conflicts were not reset.',
      `Stop it with \`teler sync stop\`, then run \`teler sync retry ${id} --conflicts${failed ? ' --failed' : ''}\` again.`
    )
  // Only after the commit: the reset rows no longer name these snapshots.
  for (const snapshot of released) await unlink(snapshot).catch(() => undefined)
}

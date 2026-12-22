import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'
import { syncDirectory } from '../src/sync-paths'
import { ApiError } from '../src/errors'
import { emptySyncFile, reconcile } from '../src/sync-engine'
import { planTrash, trashDeleted } from '../src/sync-mirror'
import { nextProgressAt, onceCanWait } from '../src/sync-once'
import { SyncStore } from '../src/sync-store'
import type { SyncFile, SyncRemote } from '../src/sync-types'

const ORIGIN = 'https://app.teler.example'
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A canonical temp folder (macOS's /var is a symlink, and sync registers real paths). */
async function tempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sync-retry-conflicts-')))
  roots.push(root)
  return root
}

function register(store: SyncStore, localPath: string) {
  return store.register({
    localPath,
    origin: ORIGIN,
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  }).id
}

/** The CLI's environment; a managed daemon keeps a successful retry from starting one. */
function environment(root: string) {
  return {
    XDG_STATE_HOME: root,
    TELER_TOKEN: 'test-token',
    TELER_URL: ORIGIN,
    TELER_SYNC_DAEMON: 'managed',
  }
}

/**
 * A Teler where a File at the path rejects the old revision (its table schema changed) until it
 * is trashed; with no File there, an upload expecting none is accepted. `onStart` runs at each
 * upload start, before the answer.
 */
function server(onStart: (relativePath: string) => void = () => undefined) {
  const state = { trashed: false, sent: [] as Array<[string, string | null]> }
  let starts = 0
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    if (url.pathname === '/api/uploads/sync') {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        relativePath?: string
        expectedRevision?: string | null
      }
      if (!body.relativePath || body.expectedRevision === undefined)
        throw new Error('The sync start did not say which file and revision it expects')
      state.sent.push([body.relativePath, body.expectedRevision])
      onStart(body.relativePath)
      const fits = body.expectedRevision === null ? state.trashed : !state.trashed
      if (!fits || body.expectedRevision === 'old-revision')
        return Response.json({ error: 'conflict', code: 'SYNC_TARGET_CONFLICT' }, { status: 409 })
      return Response.json({ jobId: `job-${++starts}`, status: 'processing' })
    }
    if (/^\/api\/uploads\/job-\d+$/.test(url.pathname))
      return Response.json({ status: 'completed' })
    if (/^\/api\/uploads\/sync\/job-\d+\/commit$/.test(url.pathname))
      return Response.json({ revision: 'new-revision', documentIds: ['document'] })
    throw new Error(`Unexpected request ${url.pathname}`)
  }
  return { fetch, state }
}

async function writeSynced(folder: string, name: string, content: string) {
  await writeFile(join(folder, name), content)
  await utimes(join(folder, name), new Date(0), new Date(0))
}

function exists(path: string) {
  return access(path).then(
    () => true,
    () => false
  )
}

/** A file synced before whose File in Teler no longer fits it. */
function conflict(id: string, relativePath: string, patch: Partial<SyncFile> = {}): SyncFile {
  return {
    ...emptySyncFile(id, relativePath),
    hash: 'old-hash',
    revision: 'old-revision',
    pendingHash: 'new-hash',
    status: 'conflict',
    error: 'SYNC_INCOMPATIBLE_SCHEMA',
    ...patch,
  }
}

test('sync retry --conflicts uploads as a new File: a conflict again while a File is there, ready once it is trashed', async () => {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  const content = 'a,b\n1,2\n'
  await writeSynced(source, 'data.csv', content)
  const env = environment(root)
  const { fetch, state } = server()
  const deps = { env, fetch, writeOut: () => undefined, writeErr: () => undefined }

  // The file was synced before; its new columns no longer fit the File in Teler.
  const store = new SyncStore(join(syncDirectory(env), 'sync.db'))
  const id = register(store, source)
  store.saveFile(
    conflict(id, 'data.csv', { pendingHash: createHash('sha256').update(content).digest('hex') })
  )
  store.close()
  const sync = ['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json']

  // A conflict is never uploaded again by itself, nor by --failed.
  expect(await main(['sync', 'retry', id, '--failed', '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).not.toBe(0)
  expect(state.sent).toEqual([])

  // While the File is still there, --conflicts never replaces it: the file stays a conflict.
  expect(await main(['sync', 'retry', id, '--conflicts', '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).not.toBe(0)
  expect(state.sent).toEqual([['data.csv', null]])
  const between = new SyncStore(join(syncDirectory(env), 'sync.db'))
  expect(between.files(id)).toMatchObject([
    { relativePath: 'data.csv', status: 'conflict', revision: null },
  ])
  between.close()

  state.trashed = true
  expect(await main(['sync', 'retry', id, '--conflicts', '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).toBe(0)
  expect(state.sent).toEqual([
    ['data.csv', null],
    ['data.csv', null],
  ])
  const after = new SyncStore(join(syncDirectory(env), 'sync.db'))
  expect(after.files(id)).toMatchObject([
    { relativePath: 'data.csv', status: 'ready', revision: 'new-revision', error: null },
  ])
  after.close()
})

test('sync retry --conflicts is refused while a sync worker holds the lease, and changes nothing', async () => {
  const root = await tempRoot()
  const env = environment(root)
  const database = join(syncDirectory(env), 'sync.db')
  const snapshot = join(root, 'old-snapshot')
  await writeFile(snapshot, 'a,b\n1,2\n')
  const store = new SyncStore(database)
  const id = register(store, join(root, 'source'))
  const conflicted = conflict(id, 'data.csv', { snapshotPath: snapshot })
  const waiting = { ...emptySyncFile(id, 'later.csv'), status: 'retrying', retryAt: 1e15 }
  store.saveFile(conflicted)
  store.saveFile(waiting)
  // The daemon or `sync --once`.
  expect(store.acquire('worker')).toBe(true)
  let out = ''
  let err = ''
  const deps = {
    env,
    fetch: async () => Response.json({}),
    writeOut: (text: string) => void (out += text),
    writeErr: (text: string) => void (err += text),
  }

  expect(await main(['sync', 'retry', id, '--conflicts', '--json'], deps)).not.toBe(0)
  expect(JSON.parse(out || err)).toMatchObject({
    error: { code: 'SYNC_WORKER_RUNNING', hint: expect.stringContaining('teler sync stop') },
  })
  // Teler Desktop keeps its own sync state, which this command does not see.
  expect(out + err).not.toContain('Desktop')
  out = ''
  err = ''
  expect(await main(['sync', 'retry', id, '--conflicts'], deps)).not.toBe(0)
  expect(err).toContain('A sync worker is running')
  expect(store.files(id)).toEqual([conflicted, waiting])
  expect(await exists(snapshot)).toBe(true)
  expect(store.owns('worker')).toBe(true)

  // Followed as written, the hint repeats the whole command.
  err = ''
  expect(await main(['sync', 'retry', id, '--conflicts', '--failed'], deps)).not.toBe(0)
  expect(err).toContain(`teler sync retry ${id} --conflicts --failed`)

  // Once the worker stops, the reset applies and frees the old snapshot.
  store.release('worker')
  expect(await main(['sync', 'retry', id, '--conflicts', '--json'], deps)).toBe(0)
  expect(store.files(id)).toMatchObject([
    { relativePath: 'data.csv', status: 'pending', revision: null, snapshotPath: null },
    { relativePath: 'later.csv', status: 'retrying', retryAt: 0 },
  ])
  expect(await exists(snapshot)).toBe(false)
  expect(store.running()).toBe(false)
  store.close()
})

test('a pass in flight refuses the reset, so it never resets under a running pass', async () => {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  // Changed locally since it conflicted, so the pass uploads it again with its old revision.
  await writeSynced(source, 'data.csv', 'a,b\n1,2\n')
  const env = environment(root)
  const database = join(syncDirectory(env), 'sync.db')
  const store = new SyncStore(database)
  const id = register(store, source)
  store.saveFile(conflict(id, 'data.csv', { pendingHash: 'an-older-local-hash' }))
  store.close()
  const refusals: Array<string[] | null> = []
  const { fetch, state } = server(() => {
    // `teler sync retry --conflicts` from another terminal while the pass uploads.
    const other = new SyncStore(database)
    refusals.push(other.resetConflicts(id))
    other.close()
  })
  const deps = { env, fetch, writeOut: () => undefined, writeErr: () => undefined }
  const sync = ['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json']

  await main(sync, deps)

  expect(refusals).toEqual([null])
  expect(state.sent).toEqual([['data.csv', 'old-revision']])
  const after = new SyncStore(database)
  // The pass's own outcome stands; nothing was reset underneath it.
  expect(after.files(id)).toMatchObject([
    { relativePath: 'data.csv', status: 'conflict', revision: 'old-revision', hash: 'old-hash' },
  ])
  expect(after.running()).toBe(false)
  after.close()

  // After the pass, the same request resets it and the next pass uploads it as new.
  state.trashed = true
  expect(await main(['sync', 'retry', id, '--conflicts', '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).toBe(0)
  expect(state.sent.at(-1)).toEqual(['data.csv', null])
})

test('the reset is one immediate write transaction: no other connection sees or writes half of it', async () => {
  const root = await tempRoot()
  const database = join(root, 'sync.db')
  const store = new SyncStore(database)
  const id = register(store, join(root, 'source'))
  store.saveFile(conflict(id, 'a.csv'))
  store.saveFile(conflict(id, 'b.csv'))
  // A worker's connection, which gives up at once instead of waiting for the lock.
  const worker = new Database(database)
  worker.exec('PRAGMA busy_timeout=0')
  const statuses = () =>
    worker
      .query<{ value: string }, []>('SELECT value FROM files ORDER BY path')
      .all()
      .map((row) => (JSON.parse(row.value) as SyncFile).status)
  const seen: Array<{ statuses: string[]; lease: unknown; write: boolean }> = []
  const save = store.saveFile.bind(store)
  store.saveFile = (file) => {
    save(file)
    let write = true
    try {
      worker.exec('BEGIN IMMEDIATE')
      worker.exec('ROLLBACK')
    } catch {
      write = false
    }
    seen.push({
      statuses: statuses(),
      lease: worker.query('SELECT owner FROM lease').get(),
      write,
    })
  }

  expect(store.resetConflicts(id)).toEqual([])

  // Midway, the other connection still reads both conflicts and cannot start a write.
  expect(seen).toEqual([
    { statuses: ['conflict', 'conflict'], lease: null, write: false },
    { statuses: ['conflict', 'conflict'], lease: null, write: false },
  ])
  expect(statuses()).toEqual(['pending', 'pending'])
  expect(worker.query('SELECT owner FROM lease').get()).toBeNull()
  worker.close()
  store.close()
})

test('a reset that fails partway changes nothing and leaves the lease free', async () => {
  const root = await tempRoot()
  const database = join(root, 'sync.db')
  const store = new SyncStore(database)
  const id = register(store, join(root, 'source'))
  const first = conflict(id, 'a.csv')
  const second = conflict(id, 'b.csv')
  store.saveFile(first)
  store.saveFile(second)
  const raw = new Database(database)
  raw.exec(`CREATE TRIGGER refuse_b BEFORE INSERT ON files WHEN NEW.path='b.csv'
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  raw.close()

  expect(() => store.resetConflicts(id)).toThrow('disk full')

  expect(store.files(id)).toEqual([first, second])
  expect(store.running()).toBe(false)
  expect(store.acquire('worker')).toBe(true)
  store.close()
})

test('the reset forgets only conflicts and their old revision, and returns their snapshots', async () => {
  const root = await tempRoot()
  const store = new SyncStore(join(root, 'sync.db'))
  const id = register(store, join(root, 'source'))
  const conflicted = conflict(id, 'edited.csv', {
    requestId: 'request',
    jobId: 'job',
    snapshotPath: join(root, 'old-snapshot'),
    attempts: 3,
  })
  const failed = { ...emptySyncFile(id, 'report.csv'), pendingHash: 'hash', status: 'failed' }
  const ready = {
    ...emptySyncFile(id, 'kept.csv'),
    hash: 'hash',
    revision: 'revision',
    status: 'ready',
  }
  store.saveFile(conflicted)
  store.saveFile(failed)
  store.saveFile(ready)

  expect(store.resetConflicts(id)).toEqual([join(root, 'old-snapshot')])

  const files = new Map(store.files(id).map((file) => [file.relativePath, file]))
  expect(files.get('edited.csv')).toEqual({
    ...conflicted,
    hash: null,
    revision: null,
    pendingHash: null,
    requestId: null,
    jobId: null,
    snapshotPath: null,
    status: 'pending',
    attempts: 0,
    retryAt: 0,
    error: null,
  })
  expect(files.get('report.csv')).toEqual(failed)
  expect(files.get('kept.csv')).toEqual(ready)
  // Nothing is left over for a later pass to apply.
  expect(store.get(id)).not.toHaveProperty('resetConflicts')
  store.close()
})

/** Lets the worker's lease run out, as when its process stalls for longer than the lease. */
function expireLease(database: string) {
  const raw = new Database(database)
  raw.exec('PRAGMA busy_timeout=5000')
  raw.query('UPDATE lease SET expires=0').run()
  raw.close()
}

test('a worker whose lease ran out never writes over a reset, so mirror trashes nothing', async () => {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  const kept = 'k\n1\n'
  await writeSynced(source, 'keep.csv', kept)
  const database = join(root, 'sync.db')
  const setup = new SyncStore(database)
  const id = register(setup, source)
  setup.setMirror(id, true, 0)
  setup.saveFile({
    ...emptySyncFile(id, 'keep.csv'),
    hash: createHash('sha256').update(kept).digest('hex'),
    revision: 'kept-revision',
    status: 'ready',
    seenAt: 1,
  })
  // Deleted locally while it was a conflict, long enough ago for mirror to trash its File.
  setup.saveFile(conflict(id, 'data.csv', { seenAt: 1, missingSince: 0 }))
  setup.close()
  const worker = new SyncStore(database)
  expect(worker.acquire('worker')).toBe(true)
  const read = worker.files.bind(worker)
  let reset: string[] | null | undefined
  // The pass reads its rows, then stalls past its lease while `sync retry --conflicts` runs.
  worker.files = (registration) => {
    const rows = read(registration)
    if (reset !== undefined) return rows
    expireLease(database)
    const other = new SyncStore(database)
    reset = other.resetConflicts(id)
    other.close()
    return rows
  }
  const trashed: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => {
      throw new Error('Nothing should upload')
    },
    trash: async (_registration, file) => {
      trashed.push(file.relativePath)
      return { result: 'trashed' }
    },
  }

  await expect(reconcile(worker, id, remote, join(root, 'snapshots'))).rejects.toThrow(
    'Sync lease lost'
  )

  expect(reset).toEqual([])
  expect(trashed).toEqual([])
  worker.close()
  const after = new SyncStore(database)
  expect(after.files(id).find((file) => file.relativePath === 'data.csv')).toMatchObject({
    status: 'pending',
    hash: null,
    revision: null,
  })
  after.close()
})

test('a sync worker that loses its lease mid-pass writes nothing more', async () => {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  // Changed locally since it conflicted, so the pass uploads it again with its old revision.
  await writeSynced(source, 'data.csv', 'a,b\n1,2\n')
  const env = environment(root)
  const database = join(syncDirectory(env), 'sync.db')
  const store = new SyncStore(database)
  const id = register(store, source)
  store.saveFile(conflict(id, 'data.csv', { pendingHash: 'an-older-local-hash' }))
  store.close()
  let before: SyncFile | undefined
  const { fetch, state } = server(() => {
    // The worker stalls past its lease at its upload start, and another worker takes over.
    if (before) return
    expireLease(database)
    const other = new SyncStore(database)
    expect(other.acquire('other')).toBe(true)
    before = other.files(id)[0]
    other.close()
  })
  let out = ''
  const deps = {
    env,
    fetch,
    writeOut: (text: string) => void (out += text),
    writeErr: (text: string) => void (out += text),
  }
  const sync = ['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json']

  // The run did not finish: it fails instead of reporting the folder's stale status.
  expect(await main(sync, deps)).not.toBe(0)
  expect(JSON.parse(out)).toMatchObject({
    error: { code: 'SYNC_WORKER_TOOK_OVER', hint: expect.stringContaining('run this again') },
  })
  expect(state.sent).toEqual([['data.csv', 'old-revision']])
  const after = new SyncStore(database)
  // The refused upload's outcome is not written: the row is as the lease ran out.
  expect(after.files(id)).toEqual([before as SyncFile])
  expect(after.owns('other')).toBe(true)
  after.close()
})

test('sync retry --conflicts --failed makes both changes in one transaction, or neither', async () => {
  const root = await tempRoot()
  const env = environment(root)
  const database = join(syncDirectory(env), 'sync.db')
  const snapshot = join(root, 'old-snapshot')
  await writeFile(snapshot, 'a,b\n1,2\n')
  const store = new SyncStore(database)
  const id = register(store, join(root, 'source'))
  const conflicted = conflict(id, 'data.csv', { snapshotPath: snapshot })
  const failed = { ...emptySyncFile(id, 'report.csv'), pendingHash: 'hash', status: 'failed' }
  store.saveFile(conflicted)
  store.saveFile(failed)
  const raw = new Database(database)
  raw.exec(`CREATE TRIGGER refuse_report BEFORE INSERT ON files WHEN NEW.path='report.csv'
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const deps = {
    env,
    fetch: async () => Response.json({}),
    writeOut: () => undefined,
    writeErr: () => undefined,
  }

  // The failed file's write fails: the conflict is not reset either, and keeps its snapshot.
  expect(await main(['sync', 'retry', id, '--conflicts', '--failed', '--json'], deps)).not.toBe(0)
  expect(store.files(id)).toEqual([conflicted, failed])
  expect(await exists(snapshot)).toBe(true)
  expect(store.running()).toBe(false)

  raw.exec('DROP TRIGGER refuse_report')
  raw.close()
  expect(await main(['sync', 'retry', id, '--conflicts', '--failed', '--json'], deps)).toBe(0)
  expect(store.files(id)).toMatchObject([
    { relativePath: 'data.csv', status: 'pending', revision: null, snapshotPath: null },
    { relativePath: 'report.csv', status: 'pending' },
  ])
  expect(await exists(snapshot)).toBe(false)
  store.close()
})

test('a rate limit that answers after the lease ran out still holds back every upload', async () => {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  await writeSynced(source, 'new.csv', 'n\n1\n')
  const env = environment(root)
  const database = join(syncDirectory(env), 'sync.db')
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    if (url.pathname === '/api/uploads/sync') {
      // The worker stalls past its lease while the start is answered; another takes over.
      expireLease(database)
      const other = new SyncStore(database)
      other.acquire('other')
      other.close()
      return Response.json(
        { error: 'rate limited', code: 'RATE_LIMITED' },
        { status: 429, headers: { 'Retry-After': '300' } }
      )
    }
    throw new Error(`Unexpected request ${url.pathname}`)
  }
  const deps = { env, fetch, writeOut: () => undefined, writeErr: () => undefined }

  await main(['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20'], deps)

  // The refusal counts against the server's window, so the next worker waits it out too.
  const after = new SyncStore(database)
  expect(after.throttledUntil()).toBeGreaterThan(Date.now() + 200_000)
  after.close()
})

/** A mirrored folder with two synced files kept and `a.csv`, `b.csv` deleted long enough ago. */
async function mirroredDeletes() {
  const root = await tempRoot()
  const source = join(root, 'source')
  await mkdir(source)
  const database = join(root, 'sync.db')
  const setup = new SyncStore(database)
  const id = register(setup, source)
  setup.setMirror(id, true, 0)
  for (const name of ['keep.csv', 'other.csv']) {
    const content = `${name}\n`
    await writeSynced(source, name, content)
    setup.saveFile({
      ...emptySyncFile(id, name),
      hash: createHash('sha256').update(content).digest('hex'),
      revision: `${name}-revision`,
      status: 'ready',
      seenAt: 1,
    })
  }
  for (const name of ['a.csv', 'b.csv'])
    setup.saveFile({
      ...emptySyncFile(id, name),
      hash: 'hash',
      revision: `${name}-revision`,
      status: 'trash-pending',
      seenAt: 1,
      missingSince: 0,
    })
  setup.close()
  return { root, database, id }
}

/** The worker stalls past its lease while Teler answers a trash; another worker takes over. */
function takeOver(database: string) {
  expireLease(database)
  const other = new SyncStore(database)
  other.acquire('other')
  other.close()
}

function noUploads(): never {
  throw new Error('Nothing should upload')
}

test('a File trashed just as the lease ran out is counted once and forgotten', async () => {
  const { root, database, id } = await mirroredDeletes()
  // A.csv still has the snapshot of an update staged before it was deleted.
  const snapshot = join(root, 'a.snapshot')
  await writeFile(snapshot, 'staged')
  const setup = new SyncStore(database)
  const tracked = setup.files(id).find((file) => file.relativePath === 'a.csv')
  if (!tracked) throw new Error('a.csv missing')
  setup.saveFile({ ...tracked, snapshotPath: snapshot })
  setup.close()
  const worker = new SyncStore(database)
  expect(worker.acquire('worker')).toBe(true)
  const trashed: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async (_registration, file) => {
      trashed.push(file.relativePath)
      takeOver(database)
      return { result: 'trashed' }
    },
  }

  await expect(
    reconcile(
      worker,
      id,
      remote,
      join(root, 'snapshots'),
      1_000,
      undefined,
      undefined,
      () => 200_000
    )
  ).rejects.toThrow('Sync lease lost')

  worker.close()
  expect(trashed).toEqual(['a.csv'])
  const after = new SyncStore(database)
  const registration = after.get(id)
  expect(registration?.trashedAt).toEqual([200_000])
  // Teler already trashed its File, so no worker keeps a row (or a hash) for it.
  expect(after.files(id).map((file) => file.relativePath)).toEqual([
    'b.csv',
    'keep.csv',
    'other.csv',
  ])
  // The next worker counts that trash once: b.csv stays within the hour's limit of two.
  if (!registration) throw new Error('Registration missing')
  const plan = planTrash(registration, after.files(id), 200_000)
  expect(plan.hold).toEqual([])
  expect(plan.trash.map((file) => file.relativePath)).toEqual(['b.csv'])
  after.close()
  // Its snapshot goes with the row, even though the lease was lost.
  await expect(access(snapshot)).rejects.toThrow()
})

test("a trash's Retry-After answered just as the lease ran out still binds the next worker", async () => {
  const { root, database, id } = await mirroredDeletes()
  const worker = new SyncStore(database)
  expect(worker.acquire('worker')).toBe(true)
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async () => {
      takeOver(database)
      throw new ApiError('rate limited', 429, 'RATE_LIMITED', 300_000)
    },
  }

  await expect(
    reconcile(
      worker,
      id,
      remote,
      join(root, 'snapshots'),
      1_000,
      undefined,
      undefined,
      () => 200_000
    )
  ).rejects.toThrow('Sync lease lost')

  worker.close()
  const after = new SyncStore(database)
  expect(after.get(id)?.trashWaitUntil).toBe(500_000)
  // Within the server's wait the next worker trashes nothing; after it, it trashes again.
  const calls: string[] = []
  const successor: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async (_registration, file) => {
      calls.push(file.relativePath)
      return { result: 'trashed' }
    },
  }
  await trashDeleted(after, id, successor, 400_000)
  expect(calls).toEqual([])
  expect(nextProgressAt(after, id)).toBe(500_000)
  await trashDeleted(after, id, successor, 500_000)
  expect(calls).toEqual(['a.csv', 'b.csv'])
  after.close()
})

test('a trash reported after a takeover never forgets the File the next worker uploaded since', async () => {
  const { root, database, id } = await mirroredDeletes()
  const worker = new SyncStore(database)
  expect(worker.acquire('worker')).toBe(true)
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async () => {
      takeOver(database)
      // Meanwhile the next worker found the File gone and uploaded the restored file again.
      const successor = new SyncStore(database)
      successor.saveFile({
        ...emptySyncFile(id, 'a.csv'),
        hash: 'restored',
        revision: 'a.csv-revision-2',
        status: 'ready',
        seenAt: 2,
      })
      successor.close()
      return { result: 'trashed' }
    },
  }

  await expect(
    reconcile(
      worker,
      id,
      remote,
      join(root, 'snapshots'),
      1_000,
      undefined,
      undefined,
      () => 200_000
    )
  ).rejects.toThrow('Sync lease lost')

  worker.close()
  const after = new SyncStore(database)
  expect(after.files(id).find((file) => file.relativePath === 'a.csv')?.revision).toBe(
    'a.csv-revision-2'
  )
  expect(after.get(id)?.trashedAt).toEqual([200_000])
  after.close()
})

test("a trash's Retry-After counts from the answer, and is kept even when the run is stopped", async () => {
  const { root, database, id } = await mirroredDeletes()
  const worker = new SyncStore(database)
  expect(worker.acquire('worker')).toBe(true)
  let time = 200_000
  const stop = new AbortController()
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async () => {
      // The answer comes 60 s into the pass, as the run is being stopped.
      time = 260_000
      stop.abort()
      throw new ApiError('rate limited', 429, 'RATE_LIMITED', 10_000)
    },
  }

  await expect(
    reconcile(
      worker,
      id,
      remote,
      join(root, 'snapshots'),
      1_000,
      undefined,
      stop.signal,
      () => time
    )
  ).rejects.toThrow()

  expect(worker.get(id)?.trashWaitUntil).toBe(270_000)
  worker.close()
})

test('a trash wait saved by another worker mid-pass stops the rest of the pass', async () => {
  const { database, id } = await mirroredDeletes()
  const store = new SyncStore(database)
  const calls: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async (_registration, file) => {
      calls.push(file.relativePath)
      // A worker that lost its lease saves the 429 it was answered meanwhile.
      const other = new SyncStore(database)
      other.waitToTrash(id, 900_000)
      other.close()
      return { result: 'trashed' }
    },
  }

  await trashDeleted(store, id, remote, 200_000)

  expect(calls).toEqual(['a.csv'])
  store.close()
})

test('sync --once does not wait for trashes a folder-wide wait holds past its deadline', async () => {
  const { database, id } = await mirroredDeletes()
  const store = new SyncStore(database)
  store.update(id, { status: 'attention-required' })
  const deadline = Date.now() + 20_000
  store.waitToTrash(id, deadline + 300_000)
  const pending = store.files(id).filter((file) => file.relativePath.endsWith('.csv'))
  for (const file of pending)
    if (file.status === 'trash-pending')
      store.saveFile({ ...file, missingSince: 0, status: 'trash-pending' })
  expect(onceCanWait(store, id, deadline)).toBe(false)
  // `sync retry` clears a waiting trash's own backoff, but the folder's wait still holds it.
  const [first] = store.files(id).filter((file) => file.status === 'trash-pending')
  if (!first) throw new Error('No pending trash')
  store.saveFile({ ...first, status: 'trash-retrying', retryAt: 0 })
  expect(onceCanWait(store, id, deadline)).toBe(false)
  store.close()
})

test.each([
  ['staged again with new bytes', { requestId: 'request-2', pendingHash: 'restored', jobId: null }],
  [
    'resuming the upload it had started',
    { requestId: 'request-1', pendingHash: 'staged', jobId: 'job-1' },
  ],
  ['with nothing staged', { requestId: null, pendingHash: null, jobId: null }],
])(
  'a trash reported after a takeover: a restored file %s uploads as a new File',
  async (_case, upload) => {
    const { root, database, id } = await mirroredDeletes()
    const snapshot = join(root, 'a.snapshot')
    await writeFile(snapshot, 'staged')
    const setup = new SyncStore(database)
    const deleted = setup.files(id).find((file) => file.relativePath === 'a.csv')
    if (!deleted) throw new Error('a.csv missing')
    const before = { requestId: 'request-1', pendingHash: 'staged', jobId: 'job-1' }
    setup.saveFile({ ...deleted, ...before, snapshotPath: snapshot })
    setup.close()
    const worker = new SyncStore(database)
    expect(worker.acquire('worker')).toBe(true)
    const remote: SyncRemote = {
      accountId: async () => 'user',
      transfer: async () => noUploads(),
      trash: async () => {
        takeOver(database)
        // The file came back: the next worker's upload is not committed, so its revision is still old.
        const successor = new SyncStore(database)
        successor.saveFile({
          ...deleted,
          ...upload,
          snapshotPath: upload.pendingHash ? snapshot : null,
          status: 'pending',
          missingSince: null,
        })
        successor.close()
        return { result: 'trashed' }
      },
    }

    await expect(trashDeleted(worker, id, remote, 200_000)).rejects.toThrow('Sync lease lost')
    worker.close()

    // The snapshot may be in use by the next worker's request: only its own pass removes it.
    const after = new SyncStore(database)
    expect(after.get(id)?.trashedAt).toEqual([200_000])
    if (upload.pendingHash) expect(await exists(snapshot)).toBe(true)

    // The old File is in the trash, so an upload that expects its revision could only conflict.
    await writeSynced(join(root, 'source'), 'a.csv', 'restored\n')
    const sent: Array<[string, string | null]> = []
    const next: SyncRemote = {
      accountId: async () => 'user',
      transfer: async (_registration, file) => {
        sent.push([file.relativePath, file.revision])
        return { status: 'ready', revision: 'new-revision' }
      },
    }
    await reconcile(after, id, next, join(root, 'snapshots'), 0)
    expect(sent).toEqual([['a.csv', null]])
    expect(after.files(id).find((file) => file.relativePath === 'a.csv')).toMatchObject({
      status: 'ready',
      revision: 'new-revision',
      snapshotPath: null,
    })
    if (upload.pendingHash) expect(await exists(snapshot)).toBe(false)
    after.close()
  }
)

test("an upload's Retry-After is kept even when the run is stopped", async () => {
  const { root, database, id } = await mirroredDeletes()
  const store = new SyncStore(database)
  await writeSynced(join(root, 'source'), 'new.csv', 'n\n')
  const stop = new AbortController()
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => {
      stop.abort()
      throw new ApiError('rate limited', 429, 'RATE_LIMITED', 300_000)
    },
  }

  await expect(
    reconcile(store, id, remote, join(root, 'snapshots'), 0, undefined, stop.signal)
  ).rejects.toThrow()

  expect(store.throttledUntil()).toBeGreaterThan(Date.now() + 200_000)
  store.close()
})

test('a trash wait saved while a deleted file is checked on disk holds its trash too', async () => {
  const { database, id } = await mirroredDeletes()
  const store = new SyncStore(database)
  const calls: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => noUploads(),
    trash: async (_registration, file) => {
      calls.push(file.relativePath)
      return { result: 'trashed' }
    },
  }

  // The pass is at its first disk check once this returns to the caller.
  const pass = trashDeleted(store, id, remote, 200_000)
  const other = new SyncStore(database)
  other.waitToTrash(id, 900_000)
  other.close()
  await pass

  expect(calls).toEqual([])
  store.close()
})

test('sync --once stops when held trashes are the only unfinished work of a pending folder', async () => {
  const { database, id } = await mirroredDeletes()
  const store = new SyncStore(database)
  const deadline = Date.now() + 20_000
  expect(store.get(id)?.status).toBe('pending')
  expect(onceCanWait(store, id, deadline)).toBe(true)
  store.waitToTrash(id, deadline + 300_000)
  expect(onceCanWait(store, id, deadline)).toBe(false)
  // An upload that can still finish keeps the run going.
  store.saveFile({ ...emptySyncFile(id, 'new.csv'), status: 'pending' })
  expect(onceCanWait(store, id, deadline)).toBe(true)
  store.close()
})

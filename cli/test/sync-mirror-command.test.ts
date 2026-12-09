import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiError } from '../src/errors'
import { main } from '../src/index'
import { emptySyncFile } from '../src/sync-engine'
import { syncDirectory } from '../src/sync-paths'
import { createSyncRemote } from '../src/sync-remote'
import { SyncStore } from '../src/sync-store'
import type { SyncRegistration } from '../src/sync-types'

const PROJECT = 'prj_01h455vb4pex5vsknk084sn02q'
const SOURCE_ID = '00000000-0000-4000-8000-000000000001'
const REVISION = 'c'.repeat(64)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function folder() {
  const root = await mkdtemp(join(tmpdir(), 'sync-mirror-command-'))
  roots.push(root)
  const source = join(root, 'source')
  await mkdir(source)
  await writeFile(join(source, 'data.csv'), 'a\n1\n')
  // A supervisor runs the daemon, so registering starts nothing in the background.
  const env = {
    XDG_STATE_HOME: root,
    TELER_URL: 'https://app.teler.example',
    TELER_TOKEN: 'test-token',
    TELER_SYNC_DAEMON: 'managed',
  }
  return { root, source, env }
}

function server(syncTrash: boolean | undefined, requests: string[] = []) {
  return async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    requests.push(url.pathname)
    if (url.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    if (url.pathname === '/api/teler-cli/config')
      return Response.json({
        version: 1,
        clientId: 'teler-cli',
        deviceAuthorizationEndpoint: '/device',
        deviceTokenEndpoint: '/token',
        sessionEndpoint: '/session',
        ...(syncTrash === undefined ? {} : { syncTrash }),
      })
    throw new Error(`Unexpected request ${url.pathname}`)
  }
}

async function run(args: string[], env: NodeJS.ProcessEnv, fetch = server(true)) {
  let out = ''
  let err = ''
  const code = await main(args, {
    env,
    fetch,
    writeOut: (text) => {
      out += text
    },
    writeErr: (text) => {
      err += text
    },
  })
  return { code, out, err }
}

test('--mirror is refused when the server cannot trash synced files', async () => {
  for (const syncTrash of [undefined, false]) {
    const f = await folder()
    const result = await run(
      ['sync', f.source, '--to', '/personal/reports', '--mirror'],
      f.env,
      server(syncTrash)
    )
    expect(result.code).toBe(2)
    expect(result.err).toContain('--mirror')
    const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
    expect(store.list()).toEqual([])
    store.close()
  }
})

test('the mirror setting is stored on the registration and kept by a plain rerun', async () => {
  const f = await folder()
  const sync = ['sync', f.source, '--to', '/personal/reports', '--json']
  const first = await run([...sync, '--mirror'], f.env)
  expect(first.code).toBe(0)
  const registration = JSON.parse(first.out) as SyncRegistration
  expect(registration.mirror).toBe(true)
  expect(registration.mirrorSince).toBeGreaterThan(0)

  // A plain rerun never asks the server and keeps the setting, and the same registration.
  const requests: string[] = []
  const again = await run(sync, f.env, server(undefined, requests))
  expect(JSON.parse(again.out)).toMatchObject({ id: registration.id, mirror: true })
  expect(requests).not.toContain('/api/teler-cli/config')

  const off = await run([...sync, '--no-mirror'], f.env)
  expect(JSON.parse(off.out)).toMatchObject({ id: registration.id, mirror: false })
  expect(JSON.parse(off.out).mirrorSince).toBeNull()
})

test('turning mirror on again keeps its first start; a registration from before mirror is off', async () => {
  const f = await folder()
  const path = join(f.root, 'sync.db')
  new SyncStore(path).close()
  const identity = {
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  }
  // A registration saved by a CLI version without mirror.
  const legacy = new Database(path)
  legacy
    .query('INSERT INTO registrations VALUES (?,?,?)')
    .run(
      'legacy-id',
      JSON.stringify(Object.values(identity)),
      JSON.stringify({ ...identity, id: 'legacy-id', paused: false, status: 'ready', checkedAt: 1 })
    )
  legacy.close()
  const store = new SyncStore(path)
  expect(store.register(identity).mirror ?? false).toBe(false)
  store.setMirror('legacy-id', true, 5)
  store.setMirror('legacy-id', true, 9)
  expect(store.get('legacy-id')).toMatchObject({ mirror: true, mirrorSince: 5 })
  expect(store.register(identity)).toMatchObject({ id: 'legacy-id', mirror: true })
  store.close()
})

test('status lists held deletes and confirm-deletes approves them', async () => {
  const f = await folder()
  const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  const { id } = store.register({
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  store.setMirror(id, true, 1)
  for (const name of ['a.csv', 'b.csv'])
    store.saveFile({ ...emptySyncFile(id, name), revision: REVISION, status: 'trash-held' })
  store.update(id, { status: 'trash-held' })
  store.close()

  const human = await run(['sync', 'status'], f.env)
  expect(human.out).toContain('trash-held')
  expect(human.out).toContain(`2 deletes held: teler sync confirm-deletes ${id}`)
  const json = await run(['sync', 'list', '--json'], f.env)
  expect(JSON.parse(json.out).registrations[0]).toMatchObject({ mirror: true, trashHeld: 2 })

  const confirmed = await run(['sync', 'confirm-deletes', id, '--json'], f.env)
  expect(confirmed.code).toBe(0)
  expect(JSON.parse(confirmed.out).registrations[0]).toMatchObject({
    status: 'pending',
    trashHeld: 0,
  })
  const reopened = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  expect(reopened.files(id).map((file) => file.status)).toEqual([
    'trash-approved',
    'trash-approved',
  ])
  reopened.close()

  const nothing = await run(['sync', 'confirm-deletes', id], f.env)
  expect(nothing.code).toBe(2)
  expect(nothing.err).toContain('No deletes are held')
})

test('--dry-run --mirror lists what would be trashed without calling Teler', async () => {
  const f = await folder()
  const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  const { id } = store.register({
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  store.setMirror(id, true, 1)
  const synced = { revision: REVISION, status: 'ready', seenAt: 2 }
  for (const name of ['data.csv', 'gone.csv', 'also-gone.csv', 'kept.csv'])
    store.saveFile({ ...emptySyncFile(id, name), ...synced })
  // Synced before mirror was turned on: never trashed.
  store.saveFile({ ...emptySyncFile(id, 'old.csv'), revision: REVISION, status: 'ready' })
  store.close()
  await writeFile(join(f.source, 'kept.csv'), 'a\n2\n')

  const offline = async () => {
    throw new Error('Must stay offline')
  }
  const result = await run(
    ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--mirror', '--json'],
    f.env,
    offline
  )
  expect(result.code).toBe(0)
  const preview = JSON.parse(result.out)
  expect(preview.trash).toEqual(['also-gone.csv', 'gone.csv'])
  expect(preview.held).toEqual([])

  const human = await run(
    ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--mirror'],
    f.env,
    offline
  )
  expect(human.out).toContain('trash\t/personal/reports/gone.csv')
  expect(human.out).not.toContain('old.csv')
})

test('the trash request names the File the sync wrote, with its project and revision', async () => {
  const bodies: unknown[] = []
  let answer: () => Response = () =>
    Response.json({ result: 'trashed', recoverableUntil: '2030-01-01T00:00:00Z' })
  const remote = createSyncRemote('https://app.teler.example', {
    env: { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'test-token' },
    fetch: async (input, init) => {
      const url = new URL(input)
      if (url.pathname === '/api/teler-cli/me')
        return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
      if (url.pathname === '/api/uploads/sync/trash') {
        expect(init?.method).toBe('POST')
        bodies.push(JSON.parse(String(init?.body)))
        return answer()
      }
      throw new Error(`Unexpected request ${url.pathname}`)
    },
  })
  await remote.accountId()
  const registration: SyncRegistration = {
    localPath: '/reports',
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/organization/reports',
    projectId: PROJECT,
    id: SOURCE_ID,
    paused: false,
    status: 'ready',
    checkedAt: null,
  }
  const file = { ...emptySyncFile(SOURCE_ID, 'q3/sales.csv'), revision: REVISION }
  expect(await remote.trash!(registration, file)).toEqual({
    result: 'trashed',
    recoverableUntil: '2030-01-01T00:00:00Z',
  })
  expect(bodies[0]).toEqual({
    organizationId: 'org',
    projectId: PROJECT,
    scope: 'organization',
    destinationPath: '/organization/reports/q3',
    filename: 'sales.csv',
    sourceId: SOURCE_ID,
    relativePath: 'q3/sales.csv',
    expectedRevision: REVISION,
  })

  answer = () => Response.json({ result: 'absent' })
  expect(await remote.trash!(registration, file)).toEqual({ result: 'absent' })

  answer = () =>
    Response.json(
      { code: 'SYNC_HELD_IN_USE', reasons: ['shared', 'agent', 'Not A Reason'] },
      {
        status: 409,
      }
    )
  const held = await remote.trash!(registration, file).catch((error: unknown) => error)
  expect(held).toBeInstanceOf(ApiError)
  expect(held).toMatchObject({ code: 'SYNC_HELD_IN_USE', reasons: ['shared', 'agent'] })

  answer = () => Response.json({ result: 'gone' })
  const unknown = await remote.trash!(registration, file).catch((error: unknown) => error)
  expect(unknown).toMatchObject({ status: 502 })
})

test('a trashed answer without a recovery date is still a successful trash', async () => {
  let answer: unknown = { result: 'trashed', recoverableUntil: null }
  const remote = createSyncRemote('https://app.teler.example', {
    env: { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'test-token' },
    fetch: async (input) => {
      const url = new URL(input)
      if (url.pathname === '/api/teler-cli/me')
        return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
      return Response.json(answer)
    },
  })
  await remote.accountId()
  const registration: SyncRegistration = {
    localPath: '/reports',
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
    id: SOURCE_ID,
    paused: false,
    status: 'ready',
    checkedAt: null,
  }
  const file = { ...emptySyncFile(SOURCE_ID, 'sales.csv'), revision: REVISION }
  expect(await remote.trash!(registration, file)).toEqual({
    result: 'trashed',
    recoverableUntil: null,
  })
  answer = { result: 'trashed' }
  expect(await remote.trash!(registration, file)).toEqual({ result: 'trashed' })
})

async function heldFolder() {
  const f = await folder()
  const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  const { id } = store.register({
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  store.setMirror(id, true, 1)
  for (const name of ['a.csv', 'b.csv'])
    store.saveFile({ ...emptySyncFile(id, name), revision: REVISION, status: 'trash-held' })
  store.update(id, { status: 'trash-held' })
  store.close()
  const states = () => {
    const reopened = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
    const result = reopened.files(id).map((file) => file.status)
    reopened.close()
    return result
  }
  return { ...f, id, states }
}

test('held deletes are listed by path, and confirm-deletes prints what it approved', async () => {
  const f = await heldFolder()
  const list = await run(['sync', 'list'], f.env)
  expect(list.out).toContain(`2 deletes held: teler sync confirm-deletes ${f.id} --count 2`)
  expect(list.out).toContain('    a.csv\n    b.csv\n')
  const json = await run(['sync', 'list', '--json'], f.env)
  expect(JSON.parse(json.out).registrations[0].trashHeldPaths).toEqual(['a.csv', 'b.csv'])

  const confirmed = await run(['sync', 'confirm-deletes', f.id], f.env)
  expect(confirmed.code).toBe(0)
  expect(confirmed.out).toContain('Approved 2 deletes:\n  a.csv\n  b.csv\n')
  expect(f.states()).toEqual(['trash-approved', 'trash-approved'])
})

test('confirm-deletes --count must match the deletes held now', async () => {
  const f = await heldFolder()
  for (const count of ['3', '1']) {
    const refused = await run(['sync', 'confirm-deletes', f.id, '--count', count], f.env)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain(`2 deletes are held, not ${count}`)
    expect(f.states()).toEqual(['trash-held', 'trash-held'])
  }
  const invalid = await run(['sync', 'confirm-deletes', f.id, '--count', 'two'], f.env)
  expect(invalid.code).toBe(2)
  const confirmed = await run(['sync', 'confirm-deletes', f.id, '--count', '2', '--json'], f.env)
  expect(confirmed.code).toBe(0)
  expect(JSON.parse(confirmed.out).confirmed).toEqual(['a.csv', 'b.csv'])
  expect(f.states()).toEqual(['trash-approved', 'trash-approved'])
})

test('--dry-run --mirror writes no sync state', async () => {
  const f = await folder()
  const offline = async () => {
    throw new Error('Must stay offline')
  }
  const dryRun = ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--mirror', '--json']
  const fresh = await run(dryRun, f.env, offline)
  expect(fresh.code).toBe(0)
  expect(JSON.parse(fresh.out)).toMatchObject({ trash: [], held: [] })
  expect(existsSync(syncDirectory(f.env))).toBe(false)

  const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  const { id } = store.register({
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  store.setMirror(id, true, 1)
  store.saveFile({
    ...emptySyncFile(id, 'gone.csv'),
    revision: REVISION,
    status: 'ready',
    seenAt: 2,
  })
  store.close()
  const before = await snapshot(syncDirectory(f.env))
  const existing = await run(dryRun, f.env, offline)
  // Its only synced file is gone, so the delete would be held.
  expect(JSON.parse(existing.out)).toMatchObject({ trash: [], held: ['gone.csv'] })
  expect(await snapshot(syncDirectory(f.env))).toEqual(before)

  // While the daemon has the store open, the preview reads its log too.
  const daemon = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  daemon.saveFile({
    ...emptySyncFile(id, 'data.csv'),
    revision: REVISION,
    status: 'ready',
    seenAt: 2,
  })
  const busy = await run(dryRun, f.env, offline)
  daemon.close()
  expect(JSON.parse(busy.out)).toMatchObject({ trash: ['gone.csv'], held: [] })
})

async function snapshot(directory: string) {
  const entries = await readdir(directory)
  return Promise.all(
    entries.sort().map(async (name) => {
      const info = await stat(join(directory, name))
      return [name, info.size, info.mtimeMs]
    })
  )
}

test('--dry-run lists only new and changed files, not ones already synced unchanged', async () => {
  const f = await folder()
  const store = new SyncStore(join(syncDirectory(f.env), 'sync.db'))
  const { id } = store.register({
    localPath: f.source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')
  const synced = { revision: REVISION, status: 'ready' }
  store.saveFile({ ...emptySyncFile(id, 'data.csv'), ...synced, hash: sha('a\n1\n') })
  store.saveFile({ ...emptySyncFile(id, 'edited.csv'), ...synced, hash: sha('a\n1\n') })
  // Same content, but a newer upload is still pending: a sync would upload it.
  const pendingHash = sha('a\n4\n')
  store.saveFile({
    ...emptySyncFile(id, 'pending.csv'),
    ...synced,
    hash: sha('a\n4\n'),
    pendingHash,
  })
  store.close()
  await writeFile(join(f.source, 'pending.csv'), 'a\n4\n')
  await writeFile(join(f.source, 'edited.csv'), 'a\n2\n')
  await writeFile(join(f.source, 'new.csv'), 'a\n3\n')
  const offline = async () => {
    throw new Error('Must stay offline')
  }

  const human = await run(
    ['sync', f.source, '--to', '/personal/reports', '--dry-run'],
    f.env,
    offline
  )
  expect(human.code).toBe(0)
  expect(human.out.trim().split('\n').sort()).toEqual([
    'upload\t/personal/reports/edited.csv',
    'upload\t/personal/reports/new.csv',
    'upload\t/personal/reports/pending.csv',
  ])
  const json = await run(
    ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--json'],
    f.env,
    offline
  )
  const preview = JSON.parse(json.out)
  expect(preview.files.map((file: { relativePath: string }) => file.relativePath).sort()).toEqual([
    'data.csv',
    'edited.csv',
    'new.csv',
    'pending.csv',
  ])
  expect(preview.unchanged).toEqual(['data.csv'])

  // Another Teler server's registration of the same folder says nothing about this one.
  const other = await run(
    ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--json'],
    { ...f.env, TELER_URL: 'https://other.teler.example' },
    offline
  )
  expect(JSON.parse(other.out).unchanged).toEqual([])
})

test('--dry-run without sync state lists every file, and unreadable state only fails --mirror', async () => {
  const f = await folder()
  const offline = async () => {
    throw new Error('Must stay offline')
  }
  const dryRun = ['sync', f.source, '--to', '/personal/reports', '--dry-run', '--json']
  const fresh = await run(dryRun, f.env, offline)
  expect(JSON.parse(fresh.out).unchanged).toEqual([])

  await mkdir(syncDirectory(f.env), { recursive: true })
  await writeFile(join(syncDirectory(f.env), 'sync.db'), 'not a database')
  const plain = await run(dryRun, f.env, offline)
  expect(plain.code).toBe(0)
  expect(JSON.parse(plain.out).unchanged).toEqual([])
  const mirror = await run([...dryRun, '--mirror'], f.env, offline)
  expect(mirror.code).not.toBe(0)
})

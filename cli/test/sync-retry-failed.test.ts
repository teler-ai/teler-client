import { afterEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'
import { syncDirectory } from '../src/sync-paths'
import { emptySyncFile } from '../src/sync-engine'
import { SyncStore } from '../src/sync-store'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A server whose first upload fails during processing and whose later uploads succeed. */
function server() {
  let starts = 0
  return async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    if (url.pathname === '/api/uploads/sync')
      return Response.json({ jobId: `job-${++starts}`, status: 'processing' })
    if (url.pathname === '/api/uploads/job-1')
      return Response.json({ status: 'failed', errorCode: 'upload_interrupted' })
    if (/^\/api\/uploads\/job-\d+$/.test(url.pathname))
      return Response.json({ status: 'completed' })
    if (/^\/api\/uploads\/sync\/job-\d+\/commit$/.test(url.pathname))
      return Response.json({ revision: 'revision', documentIds: ['document'] })
    throw new Error(`Unexpected request ${url.pathname}`)
  }
}

test('sync retry --failed uploads a failed file again, unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sync-retry-failed-'))
  roots.push(root)
  const source = join(root, 'source')
  await mkdir(source)
  await writeFile(join(source, 'data.csv'), 'a\n1\n')
  await utimes(join(source, 'data.csv'), new Date(0), new Date(0))
  const env = { XDG_STATE_HOME: root, TELER_TOKEN: 'test-token' }
  const fetch = server()
  let output = ''
  const deps = {
    env,
    fetch,
    writeOut: (text: string) => {
      output += text
    },
    writeErr: () => undefined,
  }
  const sync = ['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json']

  expect(await main(sync, deps)).not.toBe(0)
  const store = new SyncStore(join(syncDirectory(env), 'sync.db'))
  const [registration] = store.list()
  expect(store.files(registration!.id).map((file) => file.status)).toEqual(['failed'])
  store.close()

  // Without --failed a failed file stays failed: same content, same outcome.
  expect(await main(['sync', 'retry', registration!.id, '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).not.toBe(0)

  output = ''
  expect(await main(['sync', 'retry', registration!.id, '--failed', '--json'], deps)).toBe(0)
  expect(await main(sync, deps)).toBe(0)
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toMatchObject({ status: 'ready' })
})

test("sync retry --failed keeps a synced file's last good revision and leaves conflicts alone", async () => {
  const root = await mkdtemp(join(tmpdir(), 'sync-retry-failed-'))
  roots.push(root)
  const store = new SyncStore(join(root, 'sync.db'))
  const { id } = store.register({
    localPath: join(root, 'source'),
    origin: 'https://app.teler.ai',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  const failed = {
    ...emptySyncFile(id, 'report.csv'),
    hash: 'old-hash',
    revision: 'old-revision',
    pendingHash: 'new-hash',
    requestId: 'request',
    jobId: 'job',
    status: 'failed',
    error: 'upload_interrupted',
  }
  const conflict = { ...emptySyncFile(id, 'edited.csv'), pendingHash: 'hash', status: 'conflict' }
  store.saveFile(failed)
  store.saveFile(conflict)

  store.retryNow(id, { failed: true })

  const files = new Map(store.files(id).map((file) => [file.relativePath, file]))
  // Uploaded again as a new request against the last good revision, never over a remote change.
  expect(files.get('report.csv')).toMatchObject({
    hash: 'old-hash',
    revision: 'old-revision',
    pendingHash: null,
    requestId: null,
    jobId: null,
    status: 'pending',
    error: null,
  })
  expect(files.get('edited.csv')).toEqual(conflict)
  store.close()
})

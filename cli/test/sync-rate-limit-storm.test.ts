import { afterEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'
import { reconcile } from '../src/sync-engine'
import { nextProgressAt } from '../src/sync-once'
import { syncDirectory } from '../src/sync-paths'
import { createSyncRemote } from '../src/sync-remote'
import { SyncStore } from '../src/sync-store'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function folder(fileCount: number) {
  const root = await mkdtemp(join(tmpdir(), 'sync-rate-limit-'))
  roots.push(root)
  const source = join(root, 'source')
  await mkdir(source)
  for (let index = 0; index < fileCount; index++) {
    const path = join(source, `data-${index}.csv`)
    await writeFile(path, `a\n${index}\n`)
    await utimes(path, new Date(0), new Date(0))
  }
  return { root, source }
}

const refused = (retryAfter: string) =>
  Response.json(
    { error: 'Too many requests', code: 'RATE_LIMITED' },
    { status: 429, headers: { 'Retry-After': retryAfter } }
  )

/**
 * A server that starts every upload as its own job. While `processing` is true, jobs
 * are still being processed; afterwards they are complete and `commit` answers commits.
 */
function server(commit: (count: number) => Response | null) {
  const counts = { me: 0, starts: 0, polls: 0, commits: 0 }
  const state = { processing: true }
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/teler-cli/me') {
      counts.me++
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    }
    if (url.pathname === '/api/uploads/sync')
      return Response.json({ jobId: `job-${++counts.starts}`, status: 'processing' })
    if (/^\/api\/uploads\/sync\/job-\d+\/commit$/.test(url.pathname))
      return commit(++counts.commits) ?? Response.json({ revision: 'r', documentIds: ['d'] })
    if (/^\/api\/uploads\/job-\d+$/.test(url.pathname)) {
      counts.polls++
      return Response.json({ status: state.processing ? 'processing' : 'completed' })
    }
    throw new Error(`Unexpected request ${url.pathname}`)
  }
  return { counts, state, fetch }
}

/** A registered folder whose files all have started uploads waiting on the server. */
async function startedFolder(fileCount: number, commit: (count: number) => Response | null) {
  const { root, source } = await folder(fileCount)
  const store = new SyncStore(join(syncDirectory({ XDG_STATE_HOME: root }), 'sync.db'))
  const registration = store.register({
    localPath: source,
    origin: 'https://app.teler.ai',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  const remote = server(commit)
  const sync = createSyncRemote('https://app.teler.ai', {
    env: { TELER_TOKEN: 'test-token' },
    fetch: remote.fetch,
  })
  const pass = () => reconcile(store, registration.id, sync, join(root, 'snapshots'), 0)
  await pass()
  const files = store.files(registration.id)
  expect(files).toHaveLength(fileCount)
  expect(files.every((file) => file.jobId !== null && file.status === 'pending')).toBe(true)
  remote.state.processing = false
  return { root, source, store, registration, remote, pass }
}

test('a rate-limited pass sends one refused commit, not one per started upload', async () => {
  const f = await startedFolder(6, () => refused('60'))
  await f.pass()
  // The server counts refused requests against its window: stop at the first refusal.
  expect(f.remote.counts.commits).toBe(1)
  expect(f.store.throttledUntil()).toBeGreaterThan(Date.now() + 50_000)
  // The other uploads keep their job and wait for a later pass.
  const files = f.store.files(f.registration.id)
  expect(files.every((file) => file.jobId !== null)).toBe(true)
  expect(files.filter((file) => file.status === 'retrying')).toHaveLength(1)
  expect(f.store.get(f.registration.id)?.status).not.toBe('ready')
  f.store.close()
})

test('while throttled, a started upload sends no commit', async () => {
  const f = await startedFolder(3, () => null)
  f.store.throttle(Date.now() + 60_000)
  const polls = f.remote.counts.polls
  await f.pass()
  expect(f.remote.counts.commits).toBe(0)
  expect(f.remote.counts.polls).toBe(polls)
  const files = f.store.files(f.registration.id)
  expect(files.every((file) => file.jobId !== null && file.status === 'pending')).toBe(true)
  f.store.close()
})

test('the wait of sync --once covers started uploads held by a throttle', async () => {
  const f = await startedFolder(2, () => null)
  const until = Date.now() + 60_000
  f.store.throttle(until)
  expect(nextProgressAt(f.store, f.registration.id)).toBeGreaterThanOrEqual(until)
  const [file] = f.store.files(f.registration.id)
  f.store.saveFile({ ...file!, status: 'processing' })
  expect(nextProgressAt(f.store, f.registration.id)).toBeGreaterThanOrEqual(until)
  f.store.close()
})

test('sync --once waits out a throttle over started uploads, then commits them', async () => {
  // The server refuses every commit for three seconds after the first one.
  let windowEnds = 0
  const f = await startedFolder(3, () => {
    if (!windowEnds) windowEnds = Date.now() + 3_000
    return Date.now() < windowEnds
      ? refused(String(Math.ceil((windowEnds - Date.now()) / 1_000)))
      : null
  })
  f.store.close()
  const me = f.remote.counts.me
  let output = ''
  let errors = ''
  const started = Date.now()
  const code = await main(
    ['sync', f.source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json'],
    {
      env: { XDG_STATE_HOME: f.root, TELER_TOKEN: 'test-token' },
      fetch: f.remote.fetch,
      writeOut: (text) => {
        output += text
      },
      writeErr: (text) => {
        errors += text
      },
    }
  )
  expect(errors).toBe('')
  expect(code).toBe(0)
  expect(JSON.parse(output)).toMatchObject({ status: 'ready' })
  expect(Date.now() - started).toBeGreaterThanOrEqual(2_900)
  // One refused commit, then one commit per file once the window has drained.
  expect(f.remote.counts.commits).toBe(4)
  // Sign-in check, the refused pass and the finishing pass: no pass every second meanwhile.
  expect(f.remote.counts.me - me).toBeLessThanOrEqual(3)
})

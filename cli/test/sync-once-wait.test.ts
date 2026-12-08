import { afterEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'
import { syncDirectory } from '../src/sync-paths'
import { SyncStore } from '../src/sync-store'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function folder(fileCount: number) {
  const root = await mkdtemp(join(tmpdir(), 'sync-once-wait-'))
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

/** A server that refuses the upload starts listed in `refuse` and accepts the others. */
function server(refuse: (start: number) => Response | null) {
  let starts = 0
  return async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user', name: null }, activeOrganizationId: 'org' })
    if (url.pathname === '/api/uploads/sync') {
      const refused = refuse(++starts)
      return refused ?? Response.json({ jobId: 'job', status: 'processing' })
    }
    if (url.pathname === '/api/uploads/job') return Response.json({ status: 'completed' })
    if (url.pathname === '/api/uploads/sync/job/commit')
      return Response.json({ revision: 'revision', documentIds: ['document'] })
    throw new Error(`Unexpected request ${url.pathname}`)
  }
}

async function once(source: string, root: string, fetch: ReturnType<typeof server>) {
  let output = ''
  let errors = ''
  const code = await main(
    ['sync', source, '--to', '/personal/reports', '--once', '--timeout', '20', '--json'],
    {
      env: { XDG_STATE_HOME: root, TELER_TOKEN: 'test-token' },
      fetch,
      writeOut: (text) => {
        output += text
      },
      writeErr: (text) => {
        errors += text
      },
    }
  )
  return { code, output, errors }
}

test('sync --once waits out a rate limit and finishes the folder', async () => {
  const { root, source } = await folder(2)
  const limited = server((start) =>
    start === 2
      ? Response.json(
          { error: 'Too many requests', code: 'RATE_LIMITED' },
          { status: 429, headers: { 'Retry-After': '1' } }
        )
      : null
  )
  const started = Date.now()
  const result = await once(source, root, limited)
  expect(result.errors).toBe('')
  expect(result.code).toBe(0)
  expect(JSON.parse(result.output)).toMatchObject({ status: 'ready' })
  // It waited for the server's Retry-After instead of giving up.
  expect(Date.now() - started).toBeGreaterThanOrEqual(1_000)
})

test('sync --once still stops at a file the server refuses for good', async () => {
  const { root, source } = await folder(1)
  const refused = server(() =>
    Response.json({ error: 'Not allowed', code: 'INVALID_INPUT' }, { status: 400 })
  )
  const started = Date.now()
  const result = await once(source, root, refused)
  expect(result.code).not.toBe(0)
  expect(result.errors).toContain('attention-required')
  expect(Date.now() - started).toBeLessThan(5_000)
})

test('sync --once finishes the other files before reporting one refused for good', async () => {
  const { root, source } = await folder(3)
  const mixed = server((start) =>
    start === 1
      ? Response.json({ error: 'Not allowed', code: 'INVALID_INPUT' }, { status: 400 })
      : start === 2
        ? Response.json(
            { error: 'Too many requests', code: 'RATE_LIMITED' },
            { status: 429, headers: { 'Retry-After': '1' } }
          )
        : null
  )
  const result = await once(source, root, mixed)
  expect(result.code).not.toBe(0)
  expect(result.errors).toContain('attention-required')
  // The refused file did not stop the run: the rate-limited and unstarted files uploaded.
  const store = new SyncStore(join(syncDirectory({ XDG_STATE_HOME: root }), 'sync.db'))
  const [registration] = store.list()
  const states = store.files(registration!.id).map((file) => file.status)
  store.close()
  expect(states.sort()).toEqual(['failed', 'ready', 'ready'])
})

test('sync --once waits out a rate limit set before any file of the folder was tracked', async () => {
  const { root, source } = await folder(2)
  const store = new SyncStore(join(syncDirectory({ XDG_STATE_HOME: root }), 'sync.db'))
  store.throttle(Date.now() + 1_000)
  store.close()
  const started = Date.now()
  const result = await once(
    source,
    root,
    server(() => null)
  )
  expect(result.errors).toBe('')
  expect(result.code).toBe(0)
  expect(JSON.parse(result.output)).toMatchObject({ status: 'ready' })
  expect(Date.now() - started).toBeGreaterThanOrEqual(900)
  const check = new SyncStore(join(syncDirectory({ XDG_STATE_HOME: root }), 'sync.db'))
  const [registration] = check.list()
  const states = check.files(registration!.id).map((file) => file.status)
  check.close()
  expect(states).toEqual(['ready', 'ready'])
})

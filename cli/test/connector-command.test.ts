import { describe, expect, it } from 'bun:test'
import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const orgId = `org_${suffix}`
const connectorId = `conn_${suffix}`
const userId = `user_${suffix}`
const one = `/api/connector/${connectorId}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }
const SECRET = 'correct-horse-battery'

interface Sent {
  method: string
  path: string
  body: unknown
}

function server(answer: (sent: Sent) => unknown) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const text = typeof init?.body === 'string' ? init.body : undefined
    const request = {
      method: init?.method ?? 'GET',
      path: parsed.pathname + parsed.search,
      body: text === undefined ? undefined : (JSON.parse(text) as unknown),
    }
    if (request.path === '/api/teler-cli/me') return Response.json({ activeOrganizationId: orgId })
    sent.push(request)
    const answered = answer(request)
    return answered instanceof Response ? answered : Response.json(answered)
  }
  return { fetch, sent }
}

async function cli(
  argv: string[],
  fetch: ReturnType<typeof server>['fetch'],
  readStdin?: () => Promise<string>
) {
  let stdout = ''
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    fetch,
    readStdin,
    writeOut: (text) => (stdout += text),
    writeErr: (text) => (stderr += text),
  })
  return { exitCode, stdout, stderr }
}

async function secretFile(mode: number, content = `${SECRET}\n`) {
  const path = join(await mkdtemp(join(tmpdir(), 'teler-connector-')), 'secret')
  await writeFile(path, content)
  await chmod(path, mode)
  return path
}

const connector = {
  id: connectorId,
  name: 'Warehouse',
  type: 'postgres',
  status: 'ready',
  syncFrequency: 'daily',
  syncPaused: false,
  sharingScope: 'private',
  lastSyncAt: null,
  lastSyncError: null,
}
const database = ['--host', 'db.acme.example', '--database', 'sales', '--username', 'reader']

describe('teler connector', () => {
  it('lists the connections of the active organization', async () => {
    const { fetch, sent } = server(() => ({ connectors: [connector], total: 3 }))
    const result = await cli(['connector', 'list'], fetch)
    expect(sent).toEqual([
      { method: 'GET', path: `/api/connector?organizationId=${orgId}`, body: undefined },
    ])
    expect(result.stdout).toBe(
      `${connectorId}\tpostgres\tready\tdaily\tprivate\tWarehouse\n` +
        'Showing 1 of 3; the Teler app lists all.\n'
    )
  })

  it('creates a private database connection from a password only its owner can read', async () => {
    const { fetch, sent } = server(() => connector)
    const path = await secretFile(0o600)
    const result = await cli(
      ['connector', 'create', '--type', 'postgres', '--name', 'Warehouse', ...database].concat([
        '--password-file',
        path,
        '--port',
        '5433',
      ]),
      fetch
    )
    expect(result.exitCode).toBe(0)
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/connector',
        body: {
          organizationId: orgId,
          type: 'postgres',
          name: 'Warehouse',
          credentials: {
            host: 'db.acme.example',
            port: 5433,
            database: 'sales',
            username: 'reader',
            password: SECRET,
            ssl: true,
          },
          sharingScope: 'private',
        },
      },
    ])
    expect(result.stdout).toContain(`Created Warehouse (${connectorId}), only yours.`)
    expect(result.stdout + result.stderr).not.toContain(SECRET)
  })

  it('refuses a secret file other users can read, and a secret on the command line', async () => {
    const { fetch, sent } = server(() => connector)
    const path = await secretFile(0o644)
    const open = await cli(
      ['connector', 'create', '--type', 'mysql', '--name', 'W', ...database].concat([
        '--password-file',
        path,
        '--json',
      ]),
      fetch
    )
    expect(open.exitCode).toBe(1)
    expect(JSON.parse(open.stderr).error.code).toBe('SECRET_FILE_NOT_PRIVATE')
    const typed = await cli(
      ['connector', 'create', '--type', 'mysql', '--name', 'W', ...database].concat([
        '--password',
        SECRET,
      ]),
      fetch
    )
    expect(typed.exitCode).toBe(2)
    expect(open.stderr + typed.stderr + typed.stdout).not.toContain(SECRET)
    expect(sent).toEqual([])
  })

  it('reads a secret from standard input, and shares with the organization when asked', async () => {
    const { fetch, sent } = server(() => ({ ...connector, type: 'holded' }))
    await cli(
      ['connector', 'create', '--type', 'holded', '--name', 'Books', '--api-key-file', '-'].concat([
        '--share-with-org',
        '--frequency',
        'weekly',
        '--org',
        orgId,
      ]),
      fetch,
      async () => `${SECRET}\r\n`
    )
    expect(sent[0]?.body).toEqual({
      organizationId: orgId,
      type: 'holded',
      name: 'Books',
      credentials: { apiKey: SECRET },
      sharingScope: 'org',
      syncFrequency: 'weekly',
    })
  })

  it('checks credentials without saving, and says why they fail', async () => {
    const { fetch, sent } = server(() => ({ success: false, message: 'Password rejected' }))
    const path = await secretFile(0o600, 'postgres://reader:pw@db.acme.example/sales')
    const result = await cli(
      ['connector', 'create', '--type', 'postgres', '--connection-string-file', path].concat([
        '--check-only',
      ]),
      fetch
    )
    expect(sent.map(({ method, path: sentPath }) => `${method} ${sentPath}`)).toEqual([
      'POST /api/connector/test-credentials',
    ])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('The connection test failed: Password rejected')
    expect(result.stderr).not.toContain('reader:pw')
  })

  it('names the sources that are set up in the app', async () => {
    const { fetch, sent } = server(() => connector)
    const result = await cli(['connector', 'create', '--type', 'notion', '--name', 'N'], fetch)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('other sources are set up in the Teler app')
    expect(sent).toEqual([])
  })

  it('chooses schemas and tables, syncs one table and pauses syncs', async () => {
    const { fetch, sent } = server(({ path }) => {
      if (path.endsWith('/schemas')) return { schemas: ['public', 'crm'] }
      if (path.endsWith('/streams')) return { success: true, selectedStreams: 2 }
      if (path.endsWith('/sync')) return { jobId: 'job-1' }
      return { ...connector, syncPaused: true }
    })
    await cli(['connector', 'schemas', connectorId, '--set', 'public, crm'], fetch)
    const selected = await cli(
      ['connector', 'select', connectorId, 'public.orders', 'My table'],
      fetch
    )
    await cli(['connector', 'sync', connectorId, '--table', 'My table'], fetch)
    const paused = await cli(['connector', 'update', connectorId, '--pause'], fetch)
    expect(sent).toEqual([
      { method: 'PUT', path: `${one}/schemas`, body: { schemas: ['public', 'crm'] } },
      { method: 'PUT', path: `${one}/streams`, body: { streams: ['public.orders', 'My table'] } },
      { method: 'POST', path: `${one}/streams/My%20table/sync`, body: {} },
      { method: 'PATCH', path: one, body: { syncPaused: true } },
    ])
    expect(selected.stdout).toBe('Selected 2 table(s).\n')
    expect(paused.stdout).toBe(`${connectorId}\tpostgres\tready\tpaused\tprivate\tWarehouse\n`)
  })

  it('shows a connection with its tables, and tests it', async () => {
    const { fetch } = server(({ path }) =>
      path.endsWith('/test')
        ? { success: true }
        : {
            ...connector,
            lastSyncError: 'Timed out',
            tables: [{ id: 't1', streamName: 'orders', rowCount: 12, lastSyncAt: null }],
          }
    )
    const shown = await cli(['connector', 'show', connectorId], fetch)
    expect(shown.stdout).toBe(
      `${connectorId}\tpostgres\tready\tdaily\tprivate\tWarehouse\n` +
        'Last sync failed: Timed out\norders\t12 rows\tnot synced yet\n'
    )
    expect((await cli(['connector', 'test', connectorId], fetch)).stdout).toBe(
      'The connection works.\n'
    )
  })

  it('asks before taking access from people, then names exactly whom it expects to lose it', async () => {
    const access = {
      scope: 'org',
      canEdit: true,
      members: [{ userId, name: 'Alex', role: 'viewer' }],
      affectedMembers: [{ userId, name: 'Alex' }],
    }
    const { fetch, sent } = server(({ method }) =>
      method === 'PATCH' ? { scope: 'private', removedMembers: [userId], addedMembers: [] } : access
    )
    const shown = await cli(['connector', 'access', connectorId], fetch)
    expect(shown.stdout).toBe(`Shared with the organization\n${userId}\tviewer\tAlex\n`)
    const refused = await cli(['connector', 'access', connectorId, '--scope', 'private'], fetch)
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('takes access from 1 member(s): Alex')
    expect(sent.some(({ method }) => method === 'PATCH')).toBe(false)
    const done = await cli(
      ['connector', 'access', connectorId, '--scope', 'private', '--yes'],
      fetch
    )
    expect(sent.at(-1)).toEqual({
      method: 'PATCH',
      path: `${one}/access`,
      body: { scope: 'private', expectedAffectedMemberIds: [userId] },
    })
    expect(done.stdout).toBe('Private now; 1 member(s) lost access.\n')
  })

  it('adds and removes one person', async () => {
    const { fetch, sent } = server(({ method }) =>
      method === 'DELETE' ? { removed: true } : { granted: true }
    )
    const added = await cli(['connector', 'access', connectorId, '--add', userId], fetch)
    const removed = await cli(['connector', 'access', connectorId, '--remove', userId], fetch)
    expect(sent).toEqual([
      { method: 'POST', path: `${one}/access/add`, body: { userId } },
      { method: 'DELETE', path: `${one}/access/${userId}`, body: undefined },
    ])
    expect(added.stdout + removed.stdout).toBe(
      `${userId} may now use this connection.\n${userId} no longer has access.\n`
    )
  })

  it('says a sync is already running instead of a bare conflict', async () => {
    const { fetch } = server(() =>
      Response.json({ error: 'Busy', code: 'SYNC_CONFLICT' }, { status: 409 })
    )
    const result = await cli(['connector', 'sync', connectorId, '--json'], fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'SYNC_IN_PROGRESS',
      message: 'A sync of this connection is already running.',
    })
  })

  it('refuses an ID that is not a connection before calling Teler', async () => {
    const { fetch, sent } = server(() => connector)
    expect((await cli(['connector', 'show', '../chat'], fetch)).exitCode).toBe(2)
    expect((await cli(['connector', 'purge', connectorId], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

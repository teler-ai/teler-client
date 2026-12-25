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

  it('takes a project slug and names the project in every check of a new connection', async () => {
    const projectId = `prj_${suffix}`
    const projects = {
      projects: [
        {
          id: projectId,
          slug: 'sales',
          name: 'Sales',
          description: null,
          scope: 'organization',
          isDefault: false,
          isArchived: false,
          createdAt: '2026-01-02T03:04:05.000Z',
          updatedAt: '2026-01-02T03:04:05.000Z',
        },
      ],
    }
    const { fetch, sent } = server(({ path }) => {
      if (path.startsWith('/api/projects')) return projects
      if (path.startsWith('/api/connector?')) return { connectors: [connector] }
      if (path.endsWith('/test-credentials')) return { success: true }
      return Response.json({ error: 'refused', code: 'NATIVE_SETUP_FAILED' }, { status: 422 })
    })
    const key = await secretFile(0o600)
    const create = ['connector', 'create', '--type', 'holded', '--name', 'Books']
      .concat(['--api-key-file', key])
      .concat(['--project', 'sales'])
    expect((await cli(['connector', 'list', '--project', 'sales'], fetch)).exitCode).toBe(0)
    expect((await cli([...create, '--check-only'], fetch)).exitCode).toBe(0)
    expect((await cli(create, fetch)).exitCode).toBe(1)
    const asked = sent.filter(({ path }) => !path.startsWith('/api/projects'))
    expect(asked[0]?.path).toBe(`/api/connector?organizationId=${orgId}&projectId=${projectId}`)
    expect(
      asked.slice(1).map(({ path, body }) => [path, (body as { projectId?: string }).projectId])
    ).toEqual([
      ['/api/connector/test-credentials', projectId],
      ['/api/connector', projectId],
      ['/api/connector/test-credentials', projectId],
    ])

    sent.length = 0
    const invalid = await cli(['connector', 'list', '--project', 'Not a slug'], fetch)
    expect([invalid.exitCode, sent]).toEqual([2, []])
  })

  it('names the sources that are set up in the app', async () => {
    const { fetch, sent } = server(() => connector)
    const result = await cli(['connector', 'create', '--type', 'notion', '--name', 'N'], fetch)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('other sources are set up in the Teler app')
    expect(sent).toEqual([])
  })

  it('chooses schemas, syncs one table and pauses syncs', async () => {
    const { fetch, sent } = server(({ path }) => {
      if (path.endsWith('/schemas')) return { schemas: ['public', 'crm'] }
      if (path.endsWith('/sync')) return { jobId: 'job-1' }
      return { ...connector, syncPaused: true }
    })
    await cli(['connector', 'schemas', connectorId, '--set', 'public, crm'], fetch)
    await cli(['connector', 'sync', connectorId, '--table', 'My table'], fetch)
    const paused = await cli(['connector', 'update', connectorId, '--pause'], fetch)
    expect(sent).toEqual([
      { method: 'PUT', path: `${one}/schemas`, body: { schemas: ['public', 'crm'] } },
      { method: 'POST', path: `${one}/streams/My%20table/sync`, body: {} },
      { method: 'GET', path: one, body: undefined },
      { method: 'PATCH', path: one, body: { syncPaused: true } },
    ])
    expect(paused.stdout).toBe(`${connectorId}\tpostgres\tready\tpaused\tprivate\tWarehouse\n`)
  })

  const orders = {
    id: 't1',
    streamName: 'public.orders',
    syncMode: 'incremental_deduped_history',
    cursorField: 'updated_at',
    primaryKey: ['id'],
    rowCount: 12,
    lastSyncAt: '2026-01-02T03:04:05.000Z',
  }
  const customers = { id: 't2', streamName: 'public.customers', syncMode: 'full_refresh_overwrite' }
  const selection = ({ method, path }: Sent) => {
    if (path.endsWith('/tables')) return { tables: [orders, customers] }
    if (path.endsWith('/discover'))
      return {
        streams: [
          { name: 'public.orders', autoDetected: { syncMode: 'full_refresh_overwrite' } },
          {
            name: 'My table',
            autoDetected: { syncMode: 'incremental_append', cursorField: 'created_at' },
          },
        ],
      }
    return method === 'PUT' ? { success: true, selectedStreams: 3 } : {}
  }
  const kept = [
    {
      name: 'public.orders',
      syncMode: 'incremental_deduped_history',
      cursorField: 'updated_at',
      primaryKey: ['id'],
    },
    { name: 'public.customers', syncMode: 'full_refresh_overwrite' },
  ]

  it('adds a table to the selection, keeping the others and their sync settings', async () => {
    const { fetch, sent } = server(selection)
    const added = await cli(
      ['connector', 'select', connectorId, 'My table', 'public.orders'],
      fetch
    )
    expect(sent.at(-1)).toEqual({
      method: 'PUT',
      path: `${one}/streams`,
      body: {
        streams: [
          ...kept,
          { name: 'My table', syncMode: 'incremental_append', cursorField: 'created_at' },
        ],
      },
    })
    expect(added.stdout).toBe('3 table(s) selected.\n')
  })

  it('saves nothing for tables already selected or that the source does not have', async () => {
    const { fetch, sent } = server(selection)
    const same = await cli(['connector', 'select', connectorId, 'public.orders'], fetch)
    expect(same.stdout).toBe('Those tables are already selected.\n')
    const missing = await cli(['connector', 'select', connectorId, 'public.nope', '--json'], fetch)
    expect(JSON.parse(missing.stderr).error.code).toBe('TABLE_NOT_FOUND')
    expect(sent.some(({ method }) => method === 'PUT')).toBe(false)
  })

  it('takes a table out only with --yes, and never the last one', async () => {
    const { fetch, sent } = server(selection)
    const asked = await cli(['connector', 'deselect', connectorId, 'public.customers'], fetch)
    expect(asked.exitCode).toBe(1)
    expect(asked.stderr).toContain('deletes the rows Teler synced')
    const last = await cli(
      [
        'connector',
        'deselect',
        connectorId,
        'public.customers',
        'public.orders',
        '--yes',
        '--json',
      ],
      fetch
    )
    expect(JSON.parse(last.stderr).error.code).toBe('LAST_TABLE')
    expect(sent.some(({ method }) => method === 'PUT')).toBe(false)
    await cli(['connector', 'deselect', connectorId, 'public.customers', '--yes'], fetch)
    expect(sent.at(-1)?.body).toEqual({ streams: [kept[0]] })
  })

  it('lists what a source offers, its chosen tables and what re-detecting changed', async () => {
    const { fetch } = server((sent) =>
      sent.path.endsWith('/refresh-streams')
        ? { success: true, updatedStreams: 1, missingStreams: ['public.gone'] }
        : selection(sent)
    )
    expect((await cli(['connector', 'discover', connectorId], fetch)).stdout).toBe(
      'public.orders\tfull_refresh_overwrite\nMy table\tincremental_append\n'
    )
    expect((await cli(['connector', 'tables', connectorId], fetch)).stdout).toBe(
      'public.orders\t12 rows\tsynced 2026-01-02T03:04:05.000Z\n' +
        'public.customers\t- rows\tnot synced yet\n'
    )
    expect((await cli(['connector', 'redetect', connectorId], fetch)).stdout).toBe(
      '1 table(s) updated; no longer found: public.gone.\n'
    )
  })

  it('names the tables that re-detecting could not read', async () => {
    const { fetch } = server(() => ({
      ...{ success: true, updatedStreams: 2, missingStreams: [] },
      uncheckedStreams: ['public.stage_totals', 'public.odd\u001b[2J'],
    }))
    const { stdout, exitCode } = await cli(['connector', 'redetect', connectorId], fetch)
    expect(exitCode).toBe(0)
    expect(stdout).toContain('2 table(s) updated.\n')
    expect(stdout).toContain('could not read them: public.stage_totals, public.odd\\x1b[2J.')
    expect(stdout).toContain('teler connector deselect')
  })

  it('says why Teler refused to save a connection', async () => {
    const refuse = (status: number, code: string) =>
      server(({ path }) =>
        path.endsWith('/test-credentials')
          ? { success: false, message: 'Password rejected' }
          : Response.json({ error: 'internal words', code }, { status })
      )
    const path = await secretFile(0o600)
    const create = ['connector', 'create', '--type', 'postgres', '--name', 'W', ...database].concat(
      ['--password-file', path, '--no-ssl']
    )
    const wrong = refuse(422, 'NATIVE_SETUP_FAILED')
    const failed = await cli(create, wrong.fetch)
    expect(failed.stderr).toContain('The connection test failed: Password rejected')
    expect(wrong.sent.map((sent) => sent.path)).toEqual([
      '/api/connector',
      '/api/connector/test-credentials',
    ])
    expect((wrong.sent[0]?.body as { credentials: unknown }).credentials).toMatchObject({
      ssl: false,
    })
    const policy = await cli(create, refuse(422, 'CONNECTOR_TRANSPORT_POLICY').fetch)
    expect(policy.stderr).toContain('requires verified TLS')
    const named = await cli([...create, '--json'], refuse(409, 'DUPLICATE_NAME').fetch)
    expect(JSON.parse(named.stderr).error).toMatchObject({
      code: 'DUPLICATE_NAME',
      message: 'A connection with that name already exists.',
    })
    expect(failed.stderr + policy.stderr + named.stderr).not.toContain('internal words')
    expect(failed.stderr + policy.stderr + named.stderr).not.toContain(SECRET)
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

  it('shares with the whole organization only with --yes, and lists who can be added', async () => {
    const { fetch, sent } = server(({ method, path }) => {
      if (path.endsWith('/eligible')) return { members: [{ userId, name: 'Alex' }] }
      if (path.endsWith('/refresh')) return { addedMembers: [userId] }
      return method === 'PATCH'
        ? { scope: 'org', removedMembers: [], addedMembers: [] }
        : { scope: 'private', canEdit: true, members: [], affectedMembers: [] }
    })
    const asked = await cli(['connector', 'access', connectorId, '--scope', 'org'], fetch)
    expect(asked.exitCode).toBe(1)
    expect(asked.stderr).toContain('lets every member of the organization use its data')
    expect(sent.some(({ method }) => method === 'PATCH')).toBe(false)
    const shared = await cli(['connector', 'access', connectorId, '--scope', 'org', '--yes'], fetch)
    expect(sent.at(-1)).toEqual({ method: 'PATCH', path: `${one}/access`, body: { scope: 'org' } })
    expect(shared.stdout).toContain(`teler connector access ${connectorId} --refresh`)
    expect((await cli(['connector', 'access', connectorId, '--eligible'], fetch)).stdout).toBe(
      `${userId}\tAlex\n`
    )
    expect((await cli(['connector', 'access', connectorId, '--refresh'], fetch)).stdout).toBe(
      'Gave access to 1 more member(s).\n'
    )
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

  it('says only the owner changes who may use a connection', async () => {
    const { fetch } = server(() =>
      Response.json({ error: 'Forbidden', code: 'NOT_CONNECTOR_OWNER' }, { status: 403 })
    )
    for (const flags of [['--eligible'], ['--add', userId], ['--scope', 'org', '--yes']]) {
      const result = await cli(['connector', 'access', connectorId, ...flags], fetch)
      expect([flags, result.exitCode]).toEqual([flags, 1])
      expect(result.stderr).toContain('Only the owner of this connection changes who may use it.')
      expect(result.stderr).toContain(`teler connector access ${connectorId}`)
    }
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

describe('teler connector live data', () => {
  const live = { ...connector, syncFrequency: 'every_10_minutes', liveReads: true }

  it('creates a PostgreSQL connection that syncs every 10 minutes and reads live data', async () => {
    const { fetch, sent } = server(() => live)
    const path = await secretFile(0o600)
    const result = await cli(
      ['connector', 'create', '--type', 'postgres', '--name', 'Warehouse', ...database].concat([
        '--password-file',
        path,
        '--frequency',
        'every_10_minutes',
        '--live-data',
      ]),
      fetch
    )
    expect(result.exitCode).toBe(0)
    expect(sent[0]?.body).toMatchObject({ syncFrequency: 'every_10_minutes', liveReads: true })
    expect(result.stdout).toContain(
      `Created Warehouse (${connectorId}), only yours, with live data.`
    )
  })

  it('refuses what a source cannot have before reading a secret or calling Teler', async () => {
    const { fetch, sent } = server(() => live)
    const path = await secretFile(0o600)
    const mysql = await cli(
      ['connector', 'create', '--type', 'mysql', '--name', 'Shop', ...database].concat([
        '--password-file',
        path,
        '--live-data',
      ]),
      fetch
    )
    expect(mysql.exitCode).toBe(2)
    expect(mysql.stderr).toContain('--live-data is only for PostgreSQL connections')
    const holded = await cli(
      ['connector', 'create', '--type', 'holded', '--name', 'Books', '--api-key-file', path].concat(
        ['--frequency', 'every_10_minutes']
      ),
      fetch
    )
    expect(holded.exitCode).toBe(2)
    expect(holded.stderr).toContain('every_10_minutes is only for database connections')
    expect(sent).toEqual([])
  })

  it('turns live data on and off, and syncs every 10 minutes', async () => {
    const { fetch, sent } = server(({ body }) => ({
      ...live,
      liveReads: (body as { liveReads?: boolean } | undefined)?.liveReads ?? true,
    }))
    const saves = () => sent.filter(({ method }) => method !== 'GET')
    const on = await cli(
      ['connector', 'update', connectorId, '--frequency', 'every_10_minutes', '--live-data'],
      fetch
    )
    const off = await cli(['connector', 'update', connectorId, '--no-live-data'], fetch)
    expect(saves()).toEqual([
      { method: 'PATCH', path: one, body: { syncFrequency: 'every_10_minutes', liveReads: true } },
      { method: 'PATCH', path: one, body: { liveReads: false } },
    ])
    expect(on.stdout).toBe(
      `${connectorId}\tpostgres\tready\tevery_10_minutes, live data\tprivate\tWarehouse\n`
    )
    expect(off.stdout).toBe(
      `${connectorId}\tpostgres\tready\tevery_10_minutes\tprivate\tWarehouse\n`
    )
    const both = await cli(
      ['connector', 'update', connectorId, '--live-data', '--no-live-data'],
      fetch
    )
    expect(both.exitCode).toBe(2)
    expect(saves()).toHaveLength(2)
  })

  it('warns when syncs are too far apart for live data, with the command that fixes it', async () => {
    const saved = { ...connector, syncFrequency: 'daily', liveReads: true }
    const { fetch } = server(({ body }) => ({ ...saved, ...(body as object) }))
    const update = async (...flags: string[]) =>
      (await cli(['connector', 'update', connectorId, ...flags], fetch)).stdout
    const fix = `teler connector update ${connectorId} --frequency every_10_minutes`

    const on = await update('--live-data')
    expect(on).toContain('Warning: it syncs daily.')
    expect(on).toContain('more than about 200,000 new rows')
    expect(on).toContain(fix)
    expect(on).toContain('use more credits')
    expect(await update('--frequency', 'manual')).toContain('only when someone starts it')

    const paused = await update('--frequency', 'every_10_minutes', '--pause')
    expect(paused).toContain('Warning: syncs are paused.')
    expect(paused).toContain(`teler connector update ${connectorId} --resume\``)
    expect(await update('--resume')).toContain('Warning: it syncs daily.')

    // Nothing to warn about: the fastest sync, no live data, or a change that is not about either.
    expect(await update('--frequency', 'every_10_minutes')).not.toContain('Warning')
    expect(await update('--no-live-data')).not.toContain('Warning')
    expect(await update('--name', 'Orders')).not.toContain('Warning')
  })

  it('warns on create too, and keeps --json output to the connection alone', async () => {
    const saved = { ...connector, syncFrequency: 'daily', liveReads: true }
    const { fetch } = server(() => saved)
    const create = async (...flags: string[]) =>
      cli(
        ['connector', 'create', '--type', 'postgres', '--name', 'Warehouse', ...database].concat([
          '--password-file',
          await secretFile(0o600),
          '--live-data',
          ...flags,
        ]),
        fetch
      )
    expect((await create()).stdout).toContain('Warning: it syncs daily.')
    expect(JSON.parse((await create('--json')).stdout)).toEqual(saved)
  })

  it('lists which connections read live data', async () => {
    const { fetch } = server(() => ({ connectors: [live] }))
    const result = await cli(['connector', 'list'], fetch)
    expect(result.stdout).toBe(
      `${connectorId}\tpostgres\tready\tevery_10_minutes, live data\tprivate\tWarehouse\n`
    )
  })

  it('says live data is only for PostgreSQL when Teler refuses it', async () => {
    const { fetch } = server(({ method }) =>
      method === 'GET'
        ? connector
        : Response.json(
            {
              error: 'Live reads are only for PostgreSQL connectors.',
              code: 'LIVE_READS_NOT_ALLOWED',
            },
            { status: 400 }
          )
    )
    const result = await cli(['connector', 'update', connectorId, '--live-data'], fetch)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('Live data is only for PostgreSQL connections.')
  })

  it('says every 10 minutes is only for databases when Teler refuses it', async () => {
    const { fetch } = server(({ method }) =>
      method === 'GET'
        ? connector
        : Response.json(
            { error: 'internal words', code: 'SYNC_FREQUENCY_NOT_ALLOWED' },
            { status: 400 }
          )
    )
    const result = await cli(
      ['connector', 'update', connectorId, '--frequency', 'every_10_minutes'],
      fetch
    )
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('every_10_minutes is only for database connections.')
    expect(result.stderr).not.toContain('internal words')
  })

  it('says so when the Teler server does not offer live data yet', async () => {
    const { fetch } = server(() => connector)
    const path = await secretFile(0o600)
    const created = await cli(
      ['connector', 'create', '--type', 'postgres', '--name', 'Warehouse', ...database].concat([
        '--password-file',
        path,
        '--live-data',
      ]),
      fetch
    )
    expect(created.exitCode).not.toBe(0)
    expect(created.stderr).toContain(
      `Created Warehouse (${connectorId}) without live data: this Teler server does not offer it yet.`
    )
    const updated = await cli(['connector', 'update', connectorId, '--live-data'], fetch)
    expect(updated.exitCode).not.toBe(0)
    expect(updated.stderr).toContain('This Teler server does not offer live data yet.')
  })
})

describe('teler connector read directly', () => {
  const direct = { ...connector, syncFrequency: 'manual', liveReads: false, dataMode: 'direct' }
  const create = (type: string, path: string, ...flags: string[]) => [
    'connector',
    'create',
    '--type',
    type,
    '--name',
    'Warehouse',
    ...database,
    '--password-file',
    path,
    '--data-mode',
    ...flags,
  ]

  it('creates a PostgreSQL connection that Teler reads directly', async () => {
    const { fetch, sent } = server(() => direct)
    const result = await cli(create('postgres', await secretFile(0o600), 'direct'), fetch)
    expect(result.exitCode).toBe(0)
    expect(sent.map(({ path }) => path)).toEqual(['/api/connector'])
    expect(sent[0]?.body).toMatchObject({ type: 'postgres', dataMode: 'direct' })
    expect(result.stdout).toBe(
      `Created Warehouse (${connectorId}), only yours, read directly.\n` +
        `Next: \`teler connector discover ${connectorId}\`, then \`teler connector select ${connectorId} <table>...\`.\n`
    )
  })

  it('sends nothing about it unless asked, so an older server still creates a synced copy', async () => {
    const { fetch, sent } = server(() => connector)
    const path = await secretFile(0o600)
    expect((await cli(create('postgres', path, 'direct').slice(0, -2), fetch)).exitCode).toBe(0)
    expect(sent[0]?.body).not.toHaveProperty('dataMode')
    expect((await cli(create('mysql', path, 'copy'), fetch)).exitCode).toBe(0)
    expect(sent[1]?.body).toMatchObject({ dataMode: 'copy' })
  })

  it('checks a direct login without saving, and says what is wrong with a refused one', async () => {
    const { fetch, sent } = server(({ path }) =>
      path.endsWith('/test-credentials')
        ? { success: false, message: 'This login can reach more than your tables.' }
        : Response.json({ error: 'x', code: 'NATIVE_SETUP_FAILED' }, { status: 422 })
    )
    const path = await secretFile(0o600)
    const checked = await cli(create('postgres', path, 'direct', '--check-only'), fetch)
    const refused = await cli(create('postgres', path, 'direct'), fetch)
    for (const result of [checked, refused]) {
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('This login can reach more than your tables.')
    }
    const checks = sent.filter((request) => request.path.endsWith('/test-credentials'))
    expect(checks).toHaveLength(2)
    for (const { body } of checks) expect(body).toMatchObject({ dataMode: 'direct' })
  })

  it('refuses what cannot be read directly before reading a secret or calling Teler', async () => {
    const { fetch, sent } = server(() => direct)
    const missing = join(tmpdir(), 'teler-no-such-secret')
    const refusals: [string[], string][] = [
      [create('mysql', missing, 'direct'), 'only for PostgreSQL connections'],
      [create('postgres', missing, 'direct', '--live-data'), 'keeps no synced copy'],
      [create('postgres', missing, 'direct', '--frequency', 'daily'), 'keeps no synced copy'],
      [create('postgres', missing, 'mirror'), '--data-mode must be copy or direct'],
    ]
    for (const [argv, words] of refusals) {
      const result = await cli(argv, fetch)
      expect([words, result.exitCode]).toEqual([words, 2])
      expect(result.stderr).toContain(words)
    }
    expect(sent).toEqual([])
  })

  it('fails loudly when an older server made a synced copy connection instead', async () => {
    const { fetch } = server(() => connector)
    const argv = create('postgres', await secretFile(0o600), 'direct', '--json')
    const result = await cli(argv, fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const { error } = JSON.parse(result.stderr) as {
      error: { code: string; message: string; hint: string }
    }
    expect(error.code).toBe('DIRECT_UNAVAILABLE')
    expect(error.message).toContain('Nothing was copied')
    expect(error.hint).toContain('Delete')
  })

  it('shows a direct connection and its tables without a schedule or a sync', async () => {
    const tables = [
      {
        ...{ id: 't1', streamName: 'public.orders', direct: true, readable: true },
        ...{ rowCount: null, lastSyncAt: null },
      },
      { id: 't2', streamName: 'public.people', direct: true, readable: false },
    ]
    const { fetch } = server(({ path }) =>
      path.endsWith('/tables') ? { tables } : { ...direct, tables }
    )
    const lines =
      'public.orders\tread directly\n' + 'public.people\tread directly, every column left out\n'
    expect((await cli(['connector', 'show', connectorId], fetch)).stdout).toBe(
      `${connectorId}\tpostgres\tready\tread directly\tprivate\tWarehouse\n${lines}`
    )
    expect((await cli(['connector', 'tables', connectorId], fetch)).stdout).toBe(lines)
  })

  it('lists what a direct source offers without a sync mode', async () => {
    const { fetch } = server(({ path }) =>
      path.endsWith('/discover')
        ? {
            streams: [
              { name: 'public.orders', autoDetected: { syncMode: 'full_refresh_overwrite' } },
            ],
          }
        : direct
    )
    const listed = await cli(['connector', 'discover', connectorId], fetch)
    expect(listed.stdout).toBe('public.orders\n')
  })

  it('says a direct connection has nothing to schedule', async () => {
    const { fetch } = server(({ method }) =>
      method === 'GET'
        ? { ...direct, tables: [] }
        : Response.json({ error: 'x', code: 'CONNECTOR_READS_DIRECTLY' }, { status: 409 })
    )
    for (const argv of [
      ['connector', 'update', connectorId, '--frequency', 'hourly'],
      ['connector', 'update', connectorId, '--pause'],
    ]) {
      const result = await cli(argv, fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('reads this connection directly, so it has nothing to sync')
    }
  })

  it('says why a table cannot be read directly, in its own words', async () => {
    const refusals = [
      { code: 'DIRECT_TABLE_UNREADABLE', words: 'could not read one of those tables' },
      { code: 'DIRECT_TABLE_TOO_SLOW', words: 'of one of those tables took too long' },
      {
        ...{ code: 'DIRECT_TABLE_UNREADABLE', tables: ['public.broken', 'public.odd\u001b[2J'] },
        words: 'could not read public.broken, public.odd\\x1b[2J.',
      },
      {
        ...{ code: 'DIRECT_TABLE_UNREADABLE', tables: [{ name: 'secret_plans' }] },
        words: 'could not read one of those tables',
      },
    ]
    for (const { words, ...refusal } of refusals) {
      const { fetch } = server((request) =>
        request.method === 'PUT'
          ? Response.json({ error: 'public.secret_plans', ...refusal }, { status: 422 })
          : request.path.endsWith('/tables')
            ? { tables: [] }
            : { streams: [{ name: 'public.orders' }] }
      )
      const result = await cli(['connector', 'select', connectorId, 'public.orders'], fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('secret_plans')
    }
  })

  it('takes a direct table out without speaking of synced rows', async () => {
    const tables = ['public.orders', 'public.people'].map((streamName) => ({
      ...{ streamName, syncMode: 'full_refresh_overwrite', direct: true },
    }))
    const { fetch, sent } = server(({ method }) =>
      method === 'PUT' ? { selectedStreams: 1 } : { tables }
    )
    const argv = ['connector', 'deselect', connectorId, 'public.people']
    const asked = await cli(argv, fetch)
    expect(asked.exitCode).toBe(1)
    expect(asked.stderr).toContain('--yes')
    expect(asked.stderr).not.toContain('synced')
    expect((await cli([...argv, '--yes'], fetch)).exitCode).toBe(0)
    expect(sent.at(-1)?.body).toEqual({
      streams: [{ name: 'public.orders', syncMode: 'full_refresh_overwrite' }],
    })
  })
})

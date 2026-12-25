import { describe, expect, it } from 'bun:test'
import { cli, refusal, server, suffix, type Sent } from './housekeeping.test-support'

const connectorId = `conn_${suffix}`
const one = `/api/connector/${connectorId}`
const connection = {
  id: connectorId,
  name: 'Warehouse',
  type: 'postgres',
  status: 'ready',
  syncFrequency: 'daily',
  syncPaused: false,
  sharingScope: 'private',
  liveReads: false,
  dataMode: 'copy',
}
/** A table as `connector show` gets it: `reading` is its own choice, null when it has none. */
const orders = {
  id: 't1',
  streamName: 'public.orders',
  rowCount: 30,
  lastSyncAt: '2026-01-02T03:04:05.000Z',
  syncMode: 'incremental_append',
  cursorField: 'updated_at',
  reading: null as string | null,
}
const events = { ...orders, id: 't2', streamName: 'public.events', reading: 'live' }
const people = {
  id: 't3',
  streamName: 'public.people',
  direct: true,
  readable: true,
  syncMode: 'full_refresh_overwrite',
  reading: 'direct',
}
const tables = [orders, events, people]

/** The connection as it is, and `answer` for the change. */
function teler(answer: unknown, shown: object = { ...connection, tables }) {
  return server(({ method }) => (method === 'PATCH' ? answer : shown))
}
const read = { method: 'GET', path: one, body: undefined }
const change = (table: string, reading: string): Sent => ({
  method: 'PATCH',
  path: `${one}/streams/${encodeURIComponent(table)}`,
  body: { reading },
})
const reading = (...args: string[]) => ['connector', 'reading', connectorId, ...args]

describe('teler connector reading', () => {
  it('asks before a copy is dropped, and says what moving to direct ends', async () => {
    const { fetch, sent } = teler({})
    const asked = await cli(reading('public.orders', 'direct', '--json'), fetch)
    expect(asked.exitCode).toBe(1)
    expect(sent).toEqual([read])
    const { error } = JSON.parse(asked.stderr) as {
      error: { code: string; message: string; hint: string }
    }
    expect(error.code).toBe('CONFIRMATION_REQUIRED')
    expect(error.hint).toBe('Run it again with --yes to confirm.')
    for (const words of [
      'Every question about public.orders will run on your database.',
      'stops using its copy at once and deletes it within a few days; backups keep it longer.',
      'Answers, charts and Files already made from it stay.',
      'Code Files that use it can no longer run, by hand or on a schedule',
      'Dashboards that refresh when data changes refresh its charts at most once an hour',
      'live widgets rerun it at most every 5 minutes, changed or not; each time is charged.',
      'Its sync settings are forgotten: a later copy starts with the ones Teler detects.',
      'codes in earlier answers can no longer be shown as values',
    ])
      expect(error.message).toContain(words)
  })

  it('asks before a first copy is made, since nobody can ask about the table meanwhile', async () => {
    const { fetch, sent } = teler({})
    for (const way of ['copy', 'live']) {
      const asked = await cli(reading('public.people', way), fetch)
      expect(asked.exitCode).toBe(1)
      expect(asked.stderr).toContain('Teler copies public.people and keeps it in sync.')
      expect(asked.stderr).toContain('Until its first sync ends, nobody can ask about it.')
      expect(asked.stderr).toContain('--yes')
    }
    expect(sent).toEqual([read, read])
  })

  it('moves a table to direct with --yes, sending only how it is read', async () => {
    const answer = { stream: { ...orders, direct: true, reading: 'direct' } }
    const { fetch, sent } = teler(answer)
    const moved = await cli(reading('public.orders', 'direct', '--yes'), fetch)
    expect(moved.stderr).toBe('')
    expect(sent).toEqual([read, change('public.orders', 'direct')])
    expect(moved.stdout).toBe('Teler now reads public.orders directly.\n')
    const json = await cli(reading('public.orders', 'direct', '--yes', '--json'), fetch)
    expect(JSON.parse(json.stdout)).toEqual(answer)
  })

  it('says whether the first sync of a new copy started', async () => {
    const stream = { ...people, streamName: 'public.people', direct: undefined, reading: 'copy' }
    const queued = await cli(
      reading('public.people', 'copy', '--yes'),
      teler({ stream, firstSync: 'queued' }).fetch
    )
    expect(queued.stdout).toBe(
      'Teler is copying public.people. You can ask about it when its first sync ends; ' +
        `\`teler connector tables ${connectorId}\` shows it.\n`
    )
    const waiting = await cli(
      reading('public.people', 'copy', '--yes'),
      teler({ stream, firstSync: 'not_queued' }).fetch
    )
    expect(waiting.exitCode).toBe(0)
    expect(waiting.stdout).toBe(
      'Teler will keep a copy of public.people, but its first sync has not started. ' +
        `Start it with \`teler connector sync ${connectorId} --table public.people\`.\n`
    )
  })

  it('turns live data on and off for one table without asking, and warns of slow syncs', async () => {
    const on = teler({ stream: { ...orders, reading: 'live' } })
    const turnedOn = await cli(reading('public.orders', 'live'), on.fetch)
    expect(on.sent).toEqual([read, change('public.orders', 'live')])
    expect(turnedOn.stdout).toStartWith(
      'Live data is on for public.orders.\nWarning: it syncs daily.'
    )
    expect(turnedOn.stdout).toContain(
      `teler connector update ${connectorId} --frequency every_10_minutes`
    )
    const off = teler({ stream: { ...events, reading: 'copy' } })
    const turnedOff = await cli(reading('public.events', 'copy'), off.fetch)
    expect(off.sent).toEqual([read, change('public.events', 'copy')])
    expect(turnedOff.stdout).toBe('Live data is off for public.events.\n')
  })

  it('says what Teler answers, not what was asked, when the table moved meanwhile', async () => {
    const { fetch } = teler({ stream: { ...orders, direct: true, reading: 'direct' } })
    const result = await cli(reading('public.orders', 'live'), fetch)
    expect(result.stdout).toBe('Teler now reads public.orders directly.\n')
  })

  it('sends nothing when the table is already read that way, by its own or its connection', async () => {
    const live = { ...connection, liveReads: true, tables: [orders, people] }
    const whole = { ...orders, syncMode: 'full_refresh_overwrite', cursorField: null }
    for (const [shown, table, way, words] of [
      [{ ...connection, tables }, 'public.people', 'direct', 'read directly'],
      [{ ...connection, tables }, 'public.events', 'live', 'read with live data'],
      [{ ...connection, tables }, 'public.orders', 'copy', 'read from its synced copy'],
      [live, 'public.orders', 'live', 'read with live data'],
      // Copied whole each time, so it is read from its copy whatever the connection says.
      [{ ...live, tables: [whole] }, 'public.orders', 'copy', 'read from its synced copy'],
    ] as const) {
      const { fetch, sent } = teler({}, shown)
      const same = await cli(reading(table, way), fetch)
      expect([table, way, same.stdout]).toEqual([table, way, `${table} is already ${words}.\n`])
      expect(sent).toEqual([read])
    }
    const json = await cli(reading('public.orders', 'copy', '--json'), teler({}).fetch)
    expect(JSON.parse(json.stdout)).toEqual({ stream: { ...orders, reading: 'copy' } })
  })

  it('refuses what the connection cannot do before asking to confirm it', async () => {
    const direct = { ...connection, dataMode: 'direct', tables: [people] }
    const mysql = { ...connection, type: 'mysql', tables: [orders] }
    for (const [shown, table, way, code, words] of [
      [direct, 'public.people', 'copy', 'DATA_MODE_FIXED', 'made to be read directly'],
      [mysql, 'public.orders', 'direct', 'DIRECT_NOT_ALLOWED', 'PostgreSQL'],
      [mysql, 'public.orders', 'live', 'LIVE_READS_NOT_ALLOWED', 'PostgreSQL'],
    ] as const) {
      const { fetch, sent } = teler({}, shown)
      const result = await cli(reading(table, way, '--json'), fetch)
      const { error } = JSON.parse(result.stderr) as { error: { code: string; message: string } }
      expect([result.exitCode, error.code]).toEqual([1, code])
      expect(error.message).toContain(words)
      expect(sent).toEqual([read])
    }
  })

  it('needs one known table and one known way', async () => {
    const { fetch, sent } = teler({})
    for (const args of [
      [],
      ['public.orders'],
      ['public.orders', 'mirror'],
      ['public.orders', 'public.people', 'direct'],
      ['public.orders', 'direct', '--force'],
    ])
      expect([args, (await cli(reading(...args), fetch)).exitCode]).toEqual([args, 2])
    expect(sent).toEqual([])
    const unknown = await cli(reading('public.odd\u001b[2J', 'direct', '--yes'), fetch)
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain("Not among this connection's tables: public.odd\\x1b[2J.")
    expect(unknown.stderr).toContain(`teler connector tables ${connectorId}`)
    expect(sent).toEqual([read])
  })

  it('fails before writing on a server that reads every table the same way', async () => {
    const old = { ...orders, reading: undefined }
    const { fetch, sent } = teler({}, { ...connection, tables: [old] })
    const result = await cli(reading('public.orders', 'direct', '--yes', '--json'), fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'TABLE_READING_UNAVAILABLE',
      message: 'This Teler server cannot choose how one table is read yet.',
    })
    expect(sent).toEqual([read])
  })

  it('points to the app when the server does not let the CLI change it', async () => {
    const closed = teler(refusal(403, 'FORBIDDEN'))
    const result = await cli(reading('public.orders', 'live', '--json'), closed.fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'CLI_NOT_ALLOWED',
      message: 'This Teler server does not let the CLI do this yet.',
      hint: 'Use the Teler app.',
    })
    const denied = await cli(
      reading('public.orders', 'live'),
      teler(refusal(403, 'ACCESS_DENIED')).fetch
    )
    expect(denied.stderr).toContain('Only the owner of this connection')
  })

  it('says why Teler refused, in its own words', async () => {
    const refusals: [status: number, body: Record<string, unknown>, words: string[]][] = [
      [400, { code: 'LIVE_NEEDS_INCREMENTAL' }, ['copied whole each time', 'copy']],
      [409, { code: 'TABLE_STARTS_AGENTS', agents: 3 }, ['3 Agents start when this table updates']],
      [409, { code: 'TABLE_STARTS_AGENTS', agents: 1 }, ['1 Agent starts when this table updates']],
      [409, { code: 'TABLE_STARTS_AGENTS', agents: 'many' }, ['An Agent starts when this table']],
      [409, { code: 'TABLE_CANNOT_SYNC' }, ['a view, or it is no longer in the database']],
      [409, { code: 'COLUMN_HIDE_UNAVAILABLE' }, ['left-out columns', 'in the Teler app']],
      [413, { code: 'STORAGE_QUOTA_EXCEEDED' }, ['storage is full', 'Nothing was changed']],
      [409, { code: 'SYNC_IN_PROGRESS' }, ['A sync of this connection is already running.']],
      [
        422,
        { code: 'DIRECT_TABLE_UNREADABLE', tables: ['public.orders'] },
        ['could not read public.orders. Nothing was changed.'],
      ],
    ]
    for (const [status, body, words] of refusals) {
      const { fetch } = teler(Response.json({ error: 'internal words', ...body }, { status }))
      const result = await cli(reading('public.orders', 'direct', '--yes'), fetch)
      expect([body, result.exitCode, result.stdout]).toEqual([body, 1, ''])
      for (const part of words) expect(result.stderr).toContain(part)
      expect(result.stderr).not.toContain('internal words')
    }
  })

  it('says why the source could not be read, and never prints a reason it does not know', async () => {
    const failed = async (status: number, errorCode: unknown, ...flags: string[]) => {
      const body = { error: 'internal words', code: 'STREAM_UPDATE_FAILED', errorCode }
      const { fetch } = teler(Response.json(body, { status }))
      return (await cli(reading('public.orders', 'direct', '--yes', ...flags), fetch)).stderr
    }
    for (const [errorCode, words] of [
      ['direct_login_too_powerful', 'can reach more than your tables'],
      ['direct_postgres_too_old', 'PostgreSQL 14 or later'],
      ['direct_private_route', 'over a private connection yet'],
      ['user_credentials_invalid', 'refused the login'],
    ] as const) {
      const stderr = await failed(422, errorCode)
      expect(stderr).toContain(words)
      expect(stderr).not.toContain('Teler API request failed')
    }
    const passing = JSON.parse(await failed(503, 'provider_unreachable', '--json')).error
    expect(passing).toMatchObject({
      code: 'STREAM_UPDATE_FAILED',
      message: 'Teler could not reach the source, or it did not answer in time.',
      retryable: true,
    })
    for (const unknown of ['made_up_reason', 'constructor', 'Bad\u001b[2J words', 987]) {
      for (const flags of [[], ['--json']]) {
        const stderr = await failed(422, unknown, ...flags)
        expect(stderr).toContain('Teler API request failed (422 STREAM_UPDATE_FAILED)')
        expect(stderr).not.toContain(String(unknown))
      }
    }
  })
})

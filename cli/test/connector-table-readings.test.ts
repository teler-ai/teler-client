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
const incremental = { syncMode: 'incremental_append', cursorField: 'updated_at' }
const whole = { syncMode: 'full_refresh_overwrite', cursorField: null, primaryKey: null }
const synced = { rowCount: 30, lastSyncAt: '2026-01-02T03:04:05.000Z' }
const orders = { id: 't1', streamName: 'public.orders', ...synced, ...incremental, reading: 'copy' }
const events = { id: 't2', streamName: 'public.events', ...synced, ...incremental, reading: 'live' }
const people = { id: 't3', streamName: 'public.people', ...whole, direct: true, reading: 'direct' }
const mixed = [orders, events, people]
/** What a selection sends for them when nothing says how they are read. */
const kept = [
  { name: 'public.orders', ...incremental },
  { name: 'public.events', ...incremental },
  { name: 'public.people', syncMode: 'full_refresh_overwrite' },
]
const offered = [
  { name: 'public.visits', autoDetected: { ...incremental, primaryKey: ['id'] } },
  { name: 'public.totals', autoDetected: whole },
]
const visits = { name: 'public.visits', ...incremental, primaryKey: ['id'] }
const readings = { copy: 1, live: 2, direct: 1 }

interface Fake {
  tables?: object[]
  saved?: unknown
  shown?: object
}

function teler({ tables = mixed, shown = connection, ...fake }: Fake = {}) {
  const saved = 'saved' in fake ? fake.saved : { success: true, selectedStreams: 4, readings }
  return server(({ method, path }: Sent) => {
    if (path.endsWith('/tables')) return { tables }
    if (path.endsWith('/discover')) return { streams: offered }
    return method === 'PUT' ? saved : shown
  })
}
const put = (sent: Sent[]) => sent.filter(({ method }) => method === 'PUT')
const select = (...args: string[]) => ['connector', 'select', connectorId, ...args]

describe('teler connector select --reading', () => {
  it('says how the added tables are read, and nothing about the ones it keeps', async () => {
    const { fetch, sent } = teler()
    const added = await cli(select('public.visits', '--reading', 'live'), fetch)
    expect(added.stderr).toBe('')
    expect(put(sent)).toEqual([
      {
        method: 'PUT',
        path: `${one}/streams`,
        body: { streams: [...kept, { ...visits, reading: 'live' }] },
      },
    ])
    expect(added.stdout).toStartWith(
      '4 table(s) selected: 1 synced copy, 2 live data, 1 read directly.\nWarning: it syncs daily.'
    )
    const json = await cli(select('public.visits', '--reading', 'direct', '--json'), fetch)
    expect(JSON.parse(json.stdout)).toEqual({ success: true, selectedStreams: 4, readings })
    expect(put(sent).at(-1)?.body).toEqual({ streams: [...kept, { ...visits, reading: 'direct' }] })
  })

  it('sends the same request as before without it', async () => {
    const { fetch, sent } = teler({
      saved: { success: true, selectedStreams: 4, readings: { copy: 4, live: 0, direct: 0 } },
    })
    const added = await cli(select('public.visits'), fetch)
    expect(sent).toEqual([
      { method: 'GET', path: `${one}/tables`, body: undefined },
      { method: 'POST', path: `${one}/discover`, body: {} },
      { method: 'PUT', path: `${one}/streams`, body: { streams: [...kept, visits] } },
    ])
    expect(added.stdout).toBe('4 table(s) selected.\n')
  })

  it('sends an empty key back as it is stored, so that nothing looks changed', async () => {
    const { fetch, sent } = teler({ tables: [{ ...orders, primaryKey: [] }, events] })
    await cli(select('public.visits'), fetch)
    expect(put(sent)[0]?.body).toEqual({
      streams: [{ ...kept[0], primaryKey: [] }, kept[1], visits],
    })
    await cli(['connector', 'deselect', connectorId, 'public.events', '--yes'], fetch)
    expect(put(sent)[1]?.body).toEqual({ streams: [{ ...kept[0], primaryKey: [] }] })
  })

  it('points to the command that changes a table already chosen', async () => {
    const { fetch, sent } = teler()
    const other = await cli(
      select('public.orders', 'public.visits', '--reading', 'direct', '--json'),
      fetch
    )
    expect(other.exitCode).toBe(1)
    expect(JSON.parse(other.stderr).error).toMatchObject({
      code: 'TABLE_ALREADY_SELECTED',
      message: 'Already selected, and read another way: public.orders (synced copy).',
      hint: expect.stringContaining(`teler connector reading ${connectorId} <table> direct`),
    })
    const same = await cli(select('public.people', '--reading', 'direct'), fetch)
    expect(same.stdout).toBe('Those tables are already selected.\n')
    expect(put(sent)).toEqual([])
  })

  it('names the tables that cannot be read live before it writes', async () => {
    const { fetch, sent } = teler()
    const result = await cli(
      select('public.visits', 'public.totals', '--reading', 'live', '--json'),
      fetch
    )
    const { error } = JSON.parse(result.stderr) as { error: { code: string; message: string } }
    expect([result.exitCode, error.code]).toEqual([1, 'LIVE_NEEDS_INCREMENTAL'])
    expect(error.message).toContain('public.totals')
    expect(error.message).not.toContain('public.visits')
    expect(put(sent)).toEqual([])
  })

  it('refuses a way it does not know, and one its connection cannot have', async () => {
    const direct = teler({ tables: [people], shown: { ...connection, dataMode: 'direct' } })
    const fixed = await cli(select('public.visits', '--reading', 'live'), direct.fetch)
    expect(fixed.exitCode).toBe(1)
    expect(fixed.stderr).toContain('made to be read directly')
    expect(put(direct.sent)).toEqual([])
    const refused = teler({ saved: refusal(400, 'DIRECT_NOT_ALLOWED') })
    const mysql = await cli(select('public.visits', '--reading', 'direct'), refused.fetch)
    expect(mysql.stderr).toContain('Only the tables of a PostgreSQL connection')

    const { fetch, sent } = teler()
    const unknown = await cli(select('public.visits', '--reading', 'mirror'), fetch)
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain('--reading must be copy, live or direct')
    const removing = ['connector', 'deselect', connectorId, 'public.orders', '--reading', 'copy']
    expect((await cli([...removing, '--yes'], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })

  it('writes nothing on an older server that has tables', async () => {
    const { fetch, sent } = teler({ tables: [{ ...orders, reading: undefined }] })
    const result = await cli(select('public.visits', '--reading', 'direct', '--json'), fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error.code).toBe('TABLE_READING_UNAVAILABLE')
    expect(put(sent)).toEqual([])
  })

  it('fails loudly when an older server ignored it on the first selection', async () => {
    const { fetch } = teler({ tables: [], saved: { success: true, selectedStreams: 1 } })
    const result = await cli(select('public.visits', '--reading', 'direct', '--json'), fetch)
    expect([result.exitCode, result.stdout]).toEqual([1, ''])
    const { error } = JSON.parse(result.stderr) as {
      error: { code: string; message: string; hint: string }
    }
    expect(error.code).toBe('TABLE_READING_UNAVAILABLE')
    expect(error.message).toContain('saved the tables to be copied')
    expect(error.message).toContain('This command copied nothing.')
    expect(error.hint).toContain(`teler connector update ${connectorId} --pause`)
  })

  it('trusts an older server only where the whole connection is read directly', async () => {
    const older = (shown: object = { ...connection, dataMode: 'direct' }) =>
      teler({ tables: [], shown, saved: { success: true, selectedStreams: 1 } }).fetch
    const asked = await cli(select('public.visits', '--reading', 'direct'), older())
    expect([asked.exitCode, asked.stdout]).toEqual([0, '1 table(s) selected.\n'])

    const other = await cli(select('public.visits', '--reading', 'copy', '--json'), older())
    expect([other.exitCode, other.stdout]).toEqual([1, ''])
    const { error } = JSON.parse(other.stderr) as {
      error: { code: string; message: string; hint?: string }
    }
    expect(error.code).toBe('TABLE_READING_UNAVAILABLE')
    expect(error.message).toContain('are read directly, as their whole connection is.')
    // Such a connection has no syncs to pause.
    expect(error.hint).toBeUndefined()

    // The tables are saved: not being able to look at the connection must not hide that.
    const failing = older(refusal(502, 'BAD_GATEWAY'))
    const unknown = await cli(select('public.visits', '--reading', 'direct'), failing)
    expect([unknown.exitCode, unknown.stdout]).toEqual([1, ''])
    expect(unknown.stderr).toContain(
      'to be copied, unless their whole connection is read directly.'
    )
    expect(unknown.stderr).toContain('--pause')
  })
})

describe('a connection whose tables are read in different ways', () => {
  it('shows which tables read live data', async () => {
    const { fetch } = teler()
    const lines =
      'public.orders\t30 rows\tsynced 2026-01-02T03:04:05.000Z\n' +
      'public.events\t30 rows\tsynced 2026-01-02T03:04:05.000Z, live data\n' +
      'public.people\tread directly\n'
    expect((await cli(['connector', 'tables', connectorId], fetch)).stdout).toBe(lines)
  })

  it('follows the connection for a table without a choice of its own', async () => {
    const show = async (
      liveReads: boolean,
      reading: string | null | undefined,
      table: object = orders
    ) => {
      const { fetch } = teler({
        shown: { ...connection, liveReads, tables: [{ ...table, reading }] },
      })
      return (await cli(['connector', 'show', connectorId], fetch)).stdout.split('\n')[1]
    }
    const copy = 'public.orders\t30 rows\tsynced 2026-01-02T03:04:05.000Z'
    expect(await show(true, null)).toBe(`${copy}, live data`)
    expect(await show(false, null)).toBe(copy)
    expect(await show(true, 'copy')).toBe(copy)
    // Copied whole each time: there are no newer rows to add to it.
    expect(await show(true, null, { ...orders, ...whole })).toBe(copy)
    // An older server says nothing about one table, so neither does the CLI.
    expect(await show(true, undefined)).toBe(copy)
  })

  it('asks to take tables out in the words of the named ones', async () => {
    const { fetch } = teler()
    const ask = async (...names: string[]) =>
      (await cli(['connector', 'deselect', connectorId, ...names], fetch)).stderr
    const copied = await ask('public.orders')
    expect(copied).toContain('Taking 1 table(s) out deletes the rows Teler synced for them.')
    const direct = await ask('public.people')
    expect(direct).toContain('forgets which columns were left out')
    expect(direct).not.toContain('synced')
    const both = await ask('public.people', 'public.orders')
    expect(both).toContain('deletes the rows Teler synced for public.orders')
    expect(both).toContain('forgets which columns were left out of public.people')
  })

  it('says which table has nothing to sync, or that none has', async () => {
    const { fetch } = server(() => refusal(409, 'CONNECTOR_READS_DIRECTLY'))
    const sync = ['connector', 'sync', connectorId]
    const table = await cli([...sync, '--table', 'public.people'], fetch)
    expect(table.exitCode).toBe(1)
    expect(table.stderr).toContain('Teler reads public.people directly, so it has nothing to sync.')
    const all = await cli([...sync, '--json'], fetch)
    expect(JSON.parse(all.stderr).error).toMatchObject({
      code: 'CONNECTOR_READS_DIRECTLY',
      message: 'Every table of this connection is read directly, so there is nothing to sync.',
    })
  })

  it('names the tables whose own choice ends with live data on the whole connection', async () => {
    const before = { ...connection, tables: [{ ...orders, reading: null }, events, people] }
    const { fetch, sent } = server(({ method }) =>
      method === 'PATCH' ? { ...connection, liveReads: true } : before
    )
    const update = ['connector', 'update', connectorId, '--live-data']
    const saved = await cli(update, fetch)
    expect(sent).toEqual([
      { method: 'GET', path: one, body: undefined },
      { method: 'PATCH', path: one, body: { liveReads: true } },
    ])
    expect(saved.stdout).toContain(
      'These tables had their own choice and follow the connection from now on: public.events (live data).\n'
    )
    const json = await cli([...update, '--json'], fetch)
    expect(JSON.parse(json.stdout)).toEqual({
      ...connection,
      liveReads: true,
      clearedReadings: [{ streamName: 'public.events', reading: 'live' }],
    })
  })

  it('names none when the setting was already so, or no table had a choice', async () => {
    for (const [liveReads, tables] of [
      [true, [{ ...orders, reading: 'copy' }]],
      [false, [{ ...orders, reading: null }, people]],
      [false, [{ ...orders, reading: undefined }]],
    ] as const) {
      const { fetch } = server(({ method }) =>
        method === 'PATCH'
          ? { ...connection, liveReads: true }
          : { ...connection, liveReads, tables }
      )
      const saved = await cli(['connector', 'update', connectorId, '--live-data'], fetch)
      expect(saved.stdout).not.toContain('own choice')
      const json = await cli(['connector', 'update', connectorId, '--live-data', '--json'], fetch)
      expect(JSON.parse(json.stdout)).toEqual({ ...connection, liveReads: true })
    }
  })

  it('warns that syncs are too far apart also when only one table reads live data', async () => {
    const update = async (tables: object[], ...flags: string[]) => {
      const { fetch } = server(({ method, body }) =>
        method === 'PATCH'
          ? { ...connection, ...(body as object) }
          : { ...connection, liveReads: flags.includes('--no-live-data'), tables }
      )
      return (await cli(['connector', 'update', connectorId, ...flags], fetch)).stdout
    }
    expect(await update(mixed, '--frequency', 'weekly')).toContain('Warning: it syncs weekly.')
    expect(await update(mixed, '--pause')).toContain('Warning: syncs are paused.')
    expect(await update(mixed, '--frequency', 'every_10_minutes')).not.toContain('Warning')
    expect(await update([orders, people], '--frequency', 'weekly')).not.toContain('Warning')
    // Turning live data off for the connection ends the table's own choice too.
    expect(await update(mixed, '--no-live-data', '--frequency', 'weekly')).not.toContain('Warning')
  })
})

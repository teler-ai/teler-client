import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { connectorSchema } from './connector-create'
import { readsDirectly } from './connector-data-mode'
import { slowSyncWarning } from './connector-live-data'
import {
  assertReadingOffered,
  assertWayPossible,
  canReadLive,
  currentReading,
  parseReading,
  READING_UNAVAILABLE,
  READING_WORDS,
  READINGS,
  type Reading,
} from './connector-table-reading'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

export const SELECT_USAGE = `Usage: teler connector select <connector-id> <table>... [--reading copy|live|direct] [--json]
       teler connector deselect <connector-id> <table>... --yes [--json]`

const settings = {
  syncMode: z.string(),
  cursorField: z.string().nullable().optional(),
  primaryKey: z.array(z.string()).nullable().optional(),
}
const storedSchema = z
  .object({
    tables: z.array(
      z
        .object({
          streamName: z.string(),
          ...settings,
          direct: z.boolean().optional(),
          /** How it is read now; absent from servers that read every table the same way. */
          reading: z.string().optional(),
        })
        .passthrough()
    ),
  })
  .passthrough()
export const discoveredSchema = z
  .object({
    streams: z.array(
      z
        .object({ name: z.string(), autoDetected: z.object(settings).passthrough().optional() })
        .passthrough()
    ),
  })
  .passthrough()

const savedSchema = z
  .object({
    selectedStreams: z.number(),
    /** How many tables are read each way; absent from servers that read every table the same way. */
    readings: z.object({ copy: z.number(), live: z.number(), direct: z.number() }).optional(),
  })
  .passthrough()

interface Selected {
  name: string
  syncMode: string
  cursorField?: string
  primaryKey?: string[]
  /** Only for a table that is added: without it, a stored one keeps its way. */
  reading?: Reading
}
type Stored = z.infer<typeof storedSchema>['tables'][number]

/** One table as the selection takes it: its name with the sync settings it has or would get. */
function selected(
  name: string,
  from: { syncMode: string; cursorField?: string | null; primaryKey?: string[] | null }
): Selected {
  return {
    name,
    syncMode: from.syncMode,
    ...(from.cursorField ? { cursorField: from.cursorField } : {}),
    ...(from.primaryKey?.length ? { primaryKey: from.primaryKey } : {}),
  }
}

/**
 * A table already chosen, as it is stored. Teler takes any difference for changed sync settings
 * and starts the table's sync over, and to it an empty key is not the same as none.
 */
function kept(table: Stored): Selected {
  const { primaryKey } = table
  return { ...selected(table.streamName, table), ...(primaryKey ? { primaryKey } : {}) }
}

const named = (names: readonly string[]) => names.map(escapeHumanCell).join(', ')

/** What taking these tables out does: a copy has rows to delete, a direct table has none. */
function removalWords(tables: readonly Stored[]): string {
  const namesOf = (some: readonly Stored[]) => some.map(({ streamName }) => streamName)
  const direct = namesOf(tables.filter((table) => table.direct))
  const copied = namesOf(tables.filter((table) => !table.direct))
  if (direct.length === 0)
    return `Taking ${copied.length} table(s) out deletes the rows Teler synced for them.`
  const out = `Taking ${tables.length} table(s) out stops questions from reading them`
  return copied.length === 0
    ? `${out}, and forgets which columns were left out.`
    : `${out}. It deletes the rows Teler synced for ${named(copied)}, and forgets which columns were left out of ${named(direct)}.`
}

/** What `--reading` cannot do for the named tables, before the source is asked. */
function assertAddable(
  connectorId: string,
  stored: readonly Stored[],
  names: readonly string[],
  reading: Reading
): void {
  assertReadingOffered(stored)
  const other = stored.filter(
    (table) => names.includes(table.streamName) && currentReading(table) !== reading
  )
  if (other.length === 0) return
  const ways = other.map(
    (table) => `${escapeHumanCell(table.streamName)} (${READING_WORDS[currentReading(table)]})`
  )
  throw new CommandError(
    'TABLE_ALREADY_SELECTED',
    `Already selected, and read another way: ${ways.join(', ')}.`,
    `\`teler connector reading ${connectorId} <table> ${reading}\` changes how one is read. Nothing was added.`
  )
}

/**
 * After a save by a server that ignored `--reading`: its tables are all read as their connection
 * is, so only a connection that is read directly gave what was asked.
 */
async function assertReadAsAsked(
  client: TelerApiClient,
  connectorId: string,
  reading: Reading
): Promise<void> {
  const unavailable = 'This Teler server cannot choose how one table is read yet, so it ignored'
  // The tables are saved by now: a failure to look at the connection must not hide that.
  const connection = await client
    .json(`/api/connector/${connectorId}`, connectorSchema)
    .catch(() => undefined)
  if (connection && readsDirectly(connection)) {
    if (reading === 'direct') return
    throw new CommandError(
      READING_UNAVAILABLE,
      `${unavailable} --reading. The tables were added and are read directly, as their whole connection is.`
    )
  }
  throw new CommandError(
    READING_UNAVAILABLE,
    `${unavailable} --reading and saved the tables to be copied${connection ? '' : ', unless their whole connection is read directly'}. This command copied nothing.`,
    `A scheduled sync could copy them: \`teler connector update ${connectorId} --pause\` stops that.`
  )
}

/** ': 2 synced copy, 1 read directly' when some table is not read from its copy alone. */
function readingsNote(readings: z.infer<typeof savedSchema>['readings']): string {
  if (!readings || readings.live + readings.direct === 0) return ''
  const counts = READINGS.filter((way) => readings[way] > 0)
  return `: ${counts.map((way) => `${readings[way]} ${READING_WORDS[way]}`).join(', ')}`
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }
}

/**
 * `teler connector select|deselect`: add tables to the ones a connection syncs, or take some out.
 * Teler saves a selection whole, so the tables already chosen are sent back with the sync settings
 * they have, and a new one gets the settings Teler detects for it and is read as its connection is,
 * or as --reading says. Taking a table out deletes the rows Teler synced for it (or, read directly,
 * its column choices), so that needs --yes.
 */
export async function changeSelection(
  client: TelerApiClient,
  output: Output,
  connectorId: string,
  args: string[],
  remove: boolean
): Promise<void> {
  const yes = takeFlag(args, '--yes')
  const asked = remove ? undefined : takeOption(args, '--reading')
  assertNoFlags(args)
  if (args.length === 0) throw new UsageError(SELECT_USAGE)
  const reading = asked === undefined ? undefined : parseReading(asked, '--reading')
  const base = `/api/connector/${connectorId}`
  const names = [...new Set(args)]
  const stored = await client.json(`${base}/tables`, storedSchema)
  const current = new Map(stored.tables.map((table) => [table.streamName, kept(table)]))
  let next: Selected[]
  let warning = ''
  if (remove) {
    const unknown = names.filter((name) => !current.has(name))
    if (unknown.length > 0) {
      throw new CommandError(
        'TABLE_NOT_SELECTED',
        `Not among this connection's tables: ${named(unknown)}.`,
        `\`teler connector tables ${connectorId}\` lists them.`
      )
    }
    next = [...current.values()].filter((table) => !names.includes(table.name))
    if (next.length === 0) {
      throw new CommandError(
        'LAST_TABLE',
        'A connection keeps at least one table.',
        'Select another table first, or delete the connection in the Teler app.'
      )
    }
    if (!yes) {
      throw new CommandError(
        'CONFIRMATION_REQUIRED',
        removalWords(stored.tables.filter((table) => names.includes(table.streamName))),
        'Run it again with --yes to confirm.'
      )
    }
  } else {
    if (reading) assertAddable(connectorId, stored.tables, names, reading)
    const adding = names.filter((name) => !current.has(name))
    if (adding.length === 0) {
      if (output.json) return emitJson(output, { selectedStreams: current.size, added: [] })
      return output.write('Those tables are already selected.\n')
    }
    if (reading === 'live') {
      const connection = await client.json(base, connectorSchema)
      assertWayPossible(connection, reading)
      warning = slowSyncWarning({ ...connection, liveReads: true })
    }
    const found = await client.json(`${base}/discover`, discoveredSchema, json('POST'))
    const detected = new Map(found.streams.map((stream) => [stream.name, stream.autoDetected]))
    const unknown = adding.filter((name) => !detected.has(name))
    if (unknown.length > 0) {
      throw new CommandError(
        'TABLE_NOT_FOUND',
        `The source has no table named ${named(unknown)}.`,
        `\`teler connector discover ${connectorId}\` lists the tables it has.`
      )
    }
    const settingsOf = (name: string) =>
      detected.get(name) ?? { syncMode: 'full_refresh_overwrite' }
    const whole = reading === 'live' ? adding.filter((name) => !canReadLive(settingsOf(name))) : []
    if (whole.length > 0) {
      throw new CommandError(
        'LIVE_NEEDS_INCREMENTAL',
        `Live data needs a table that syncs only its new rows, and Teler copies these whole each time: ${named(whole)}.`,
        'Add them with --reading copy or --reading direct. Nothing was added.'
      )
    }
    next = [
      ...current.values(),
      ...adding.map((name) => ({
        ...selected(name, settingsOf(name)),
        ...(reading ? { reading } : {}),
      })),
    ]
  }
  const saved = await client.json(`${base}/streams`, savedSchema, json('PUT', { streams: next }))
  // With no tables to look at before, an older server shows only now that it ignored --reading.
  if (reading && !saved.readings) await assertReadAsAsked(client, connectorId, reading)
  if (output.json) return emitJson(output, saved)
  output.write(
    remove
      ? `Took ${names.length} table(s) out; ${saved.selectedStreams} selected.\n`
      : `${saved.selectedStreams} table(s) selected${readingsNote(saved.readings)}.\n${warning}`
  )
}

import { z } from 'zod'
import { connectorSchema } from './connector-create'
import { readsDirectly } from './connector-data-mode'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { inOwnWords, type RefusalWords } from './refusal-words'

/**
 * The ways Teler reads one table: from its synced copy, from the copy and the rows added since, or
 * from the source itself, with no copy.
 */
export const READINGS = ['copy', 'live', 'direct'] as const
export type Reading = (typeof READINGS)[number]

export const READING_WORDS: Readonly<Record<Reading, string>> = {
  copy: 'synced copy',
  live: 'live data',
  direct: 'read directly',
}

/** `value` checked against the ways, naming the argument it came from. */
export function parseReading(value: string, name: string): Reading {
  const reading = READINGS.find((way) => way === value)
  if (!reading) throw new UsageError(`${name} must be copy, live or direct`)
  return reading
}

export const tableSchema = z
  .object({
    id: z.string(),
    streamName: z.string(),
    rowCount: z.number().nullable().optional(),
    lastSyncAt: z.string().nullable().optional(),
    syncMode: z.string().optional(),
    cursorField: z.string().nullable().optional(),
    sourceRef: z.string().nullable().optional(),
    /** Read from the source itself: there is no copy, row count or sync time. */
    direct: z.boolean().optional(),
    readable: z.boolean().optional(),
    /**
     * A connection's own list of tables gives each one's own choice, null when it has none and
     * follows the connection; `/tables` gives how it is read now. Servers that read every table of
     * a connection the same way leave it out.
     */
    reading: z.string().nullable().optional(),
  })
  .passthrough()
type Table = Partial<z.infer<typeof tableSchema>>

export const connectionSchema = connectorSchema.extend({ tables: z.array(tableSchema).optional() })

/** Live data starts where the copy ends, so a table copied whole each time cannot have it. */
export function canReadLive(sync: { syncMode?: string; cursorField?: string | null }): boolean {
  return Boolean(sync.syncMode?.startsWith('incremental_') && sync.cursorField)
}

/** How a table is read now: its own way, else its connection's. */
export function currentReading(
  table: Table,
  connection: { dataMode?: string; liveReads?: boolean } = {}
): Reading {
  if (table.direct || table.reading === 'direct' || readsDirectly(connection)) return 'direct'
  const live = table.reading ? table.reading === 'live' : connection.liveReads === true
  return live && canReadLive(table) ? 'live' : 'copy'
}

/** Whether a table is read with live data. An older server says nothing about one table. */
export function readsLive(table: Table, connection?: { liveReads?: boolean }): boolean {
  return table.reading !== undefined && currentReading(table, connection) === 'live'
}

type Connection = z.infer<typeof connectionSchema>
interface OwnReading {
  streamName: string
  reading: Reading
}

/**
 * The tables that lost their own choice between copy and live data in an update: a new live data
 * setting is for every synced table of the connection, and Teler's answer does not name them.
 */
export function clearedReadings(
  before: Connection | undefined,
  saved: { liveReads?: boolean }
): OwnReading[] {
  if (before?.liveReads === undefined || before.liveReads === saved.liveReads) return []
  return (before.tables ?? []).flatMap(({ streamName, reading }) =>
    reading === 'copy' || reading === 'live' ? [{ streamName, reading }] : []
  )
}

export function clearedLine(cleared: readonly OwnReading[]): string {
  if (cleared.length === 0) return ''
  const names = cleared.map(
    ({ streamName, reading }) => `${escapeHumanCell(streamName)} (${READING_WORDS[reading]})`
  )
  return `These tables had their own choice and follow the connection from now on: ${names.join(', ')}.\n`
}

/** Whether a table still reads live data by its own choice after an update. */
export function keepsLiveTable(
  before: Connection | undefined,
  saved: { liveReads?: boolean }
): boolean {
  if (clearedReadings(before, saved).length > 0) return false
  return before?.tables?.some((table) => readsLive(table, saved)) ?? false
}

export const READING_UNAVAILABLE = 'TABLE_READING_UNAVAILABLE'

/** Fails, before anything is written, on a server that reads every table of a connection the same way. */
export function assertReadingOffered(tables: readonly Table[]): void {
  if (tables.some(({ reading }) => reading === undefined))
    throw new CommandError(
      READING_UNAVAILABLE,
      'This Teler server cannot choose how one table is read yet.'
    )
}

const REFUSALS = {
  DATA_MODE_FIXED: [
    'This connection was made to be read directly, so all its tables are, and that cannot change.',
    'To read the database another way, create another connection.',
  ],
  DIRECT_NOT_ALLOWED: ['Only the tables of a PostgreSQL connection can be read directly.'],
  LIVE_READS_NOT_ALLOWED: ['Only the tables of a PostgreSQL connection can have live data.'],
  LIVE_NEEDS_INCREMENTAL: [
    'Live data needs a table that syncs only its new rows, and this one is copied whole each time.',
    'Use copy instead.',
  ],
  TABLE_CANNOT_SYNC: [
    'Teler cannot keep a copy of this table: it is a view, or it is no longer in the database.',
  ],
  COLUMN_HIDE_UNAVAILABLE: [
    "Teler cannot hide this table's left-out columns in a synced copy yet.",
    'Keep it direct, or bring those columns back in the Teler app first.',
  ],
  STORAGE_QUOTA_EXCEEDED: [
    'Your storage is full, so Teler cannot copy this table. Nothing was changed.',
    'Free up space, or change the plan in the Teler app.',
  ],
  ACCESS_DENIED: [
    'Only the owner of this connection, or an owner or admin of the organization, can do this.',
  ],
} satisfies RefusalWords

/** Why a source could not be read, by the reason Teler gives beside the code. */
const SOURCE_FAILURES: ReadonlyMap<string, RefusalWords[string]> = new Map([
  [
    'direct_login_too_powerful',
    [
      'This login can reach more than your tables, so Teler does not read the database directly with it.',
      'Use a read-only login: not a superuser, and without the PostgreSQL roles that read or write server files.',
    ],
  ],
  [
    'direct_postgres_too_old',
    [
      'Reading a table directly needs PostgreSQL 14 or later.',
      'Keep a synced copy, or upgrade the database.',
    ],
  ],
  [
    'direct_private_route',
    [
      'Teler cannot check a table to read directly over a private connection yet.',
      'Keep a synced copy.',
    ],
  ],
  [
    'user_credentials_invalid',
    [
      'The source refused the login, or does not let it read what Teler needs.',
      "Check the connection's credentials in the Teler app.",
    ],
  ],
  [
    'provider_unreachable',
    ['Teler could not reach the source, or it did not answer in time.', 'Try again in a moment.'],
  ],
])

function startsAgents(agents: number | undefined): RefusalWords[string] {
  const who = agents === undefined || agents === 1 ? 'Agent starts' : 'Agents start'
  return [
    `${agents ?? 'An'} ${who} when this table updates, and Teler cannot see changes in a table it reads directly.`,
    'Change when such Agents start in the Teler app, then try again.',
  ]
}

/** The refusals whose words depend on what Teler says beside the code. */
function detailedWords(error: unknown): RefusalWords {
  const details = error instanceof ApiError ? error.details : undefined
  const source = SOURCE_FAILURES.get(details?.errorCode ?? '')
  return {
    TABLE_STARTS_AGENTS: startsAgents(details?.agents),
    ...(source ? { STREAM_UPDATE_FAILED: source, DISCOVER_FAILED: source } : {}),
  }
}

/** Awaits a request about how tables are read; what Teler refuses is said in the CLI's own words. */
export async function inReadingWords<T>(request: Promise<T>): Promise<T> {
  return await request.catch((error: unknown) =>
    inOwnWords(Promise.reject(error), { ...REFUSALS, ...detailedWords(error) })
  )
}

function refusedWay({ type, dataMode }: { type: string; dataMode?: string }, way: Reading) {
  if (readsDirectly({ dataMode }) && way !== 'direct') return 'DATA_MODE_FIXED'
  if (way === 'copy' || type === 'postgres') return undefined
  return way === 'direct' ? 'DIRECT_NOT_ALLOWED' : 'LIVE_READS_NOT_ALLOWED'
}

/** What this connection cannot do, refused before its source is asked or a person confirms it. */
export function assertWayPossible(
  connection: { type: string; dataMode?: string },
  way: Reading
): void {
  const code = refusedWay(connection, way)
  if (!code) return
  const [message, hint]: RefusalWords[string] = REFUSALS[code]
  throw new CommandError(code, message, hint)
}

import { takeOption } from './command-args'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

/** How Teler reads a database: from a synced copy, or directly, with no copy. */
const DATA_MODES = ['copy', 'direct'] as const
type DataMode = (typeof DATA_MODES)[number]

interface Connection {
  id: string
  name: string
  dataMode?: string
}

/** `--data-mode` checked against the choices; undefined when it is absent. */
export function takeDataMode(args: string[]): DataMode | undefined {
  const value = takeOption(args, '--data-mode')
  const mode = DATA_MODES.find((choice) => choice === value)
  if (value !== undefined && !mode) {
    throw new UsageError(`--data-mode must be ${DATA_MODES.join(' or ')}`)
  }
  return mode
}

/** What a direct connection cannot have, refused before a secret is read. */
export function assertDirectPossible(
  type: string,
  asked: { frequency?: string; liveData: boolean }
): void {
  if (type !== 'postgres') {
    throw new UsageError('--data-mode direct is only for PostgreSQL connections')
  }
  if (asked.liveData || asked.frequency) {
    throw new UsageError(
      `--data-mode direct keeps no synced copy, so it takes no ${asked.liveData ? '--live-data' : '--frequency'}`
    )
  }
}

export function readsDirectly(connector: { dataMode?: string }): boolean {
  return connector.dataMode === 'direct'
}

/** A server from before direct connections ignores the setting and makes a synced copy one. */
export function assertCreatedDirect(created: Connection): void {
  if (readsDirectly(created)) return
  throw new CommandError(
    'DIRECT_UNAVAILABLE',
    `This Teler server cannot read a database directly yet, so ${escapeHumanCell(created.name)} (${created.id}) was created as a synced copy connection. Nothing was copied: it has no tables.`,
    'Delete it in the Teler app, and do not select tables on it: Teler would copy them.'
  )
}

/** What Teler answers about a direct connection, in the CLI's words, by code. */
const DIRECT_REFUSALS: Readonly<
  Record<string, readonly [message: string | ((tables: string) => string), hint?: string]>
> = {
  DIRECT_NOT_ALLOWED: [
    'Only a PostgreSQL connection can be read directly, and not together with live data.',
  ],
  DATA_MODE_FIXED: [
    'How Teler reads a database is chosen when it is connected and cannot change.',
    'To read it the other way, create another connection.',
  ],
  CONNECTOR_READS_DIRECTLY: [
    'Teler reads this connection directly, so it has nothing to sync or schedule.',
  ],
  DIRECT_TABLE_UNREADABLE: [
    (tables) => `Teler could not read ${tables}. Nothing was changed.`,
    'Check that the login may read the whole table, then try again, or leave it out.',
  ],
  DIRECT_TABLE_TOO_SLOW: [
    (tables) => `Reading the first rows of ${tables} took too long. Nothing was changed.`,
    'Try again with fewer tables at a time, or leave it out.',
  ],
}

/** A refusal about reading directly, explained; any other error is rethrown. */
export function explainDirectRefusal(error: unknown): never {
  const own = error instanceof ApiError && error.code ? DIRECT_REFUSALS[error.code] : undefined
  if (own && error instanceof ApiError && error.code) {
    const [message, hint] = own
    const tables = error.tables?.map(escapeHumanCell).join(', ') ?? 'one of those tables'
    throw new CommandError(
      error.code,
      typeof message === 'string' ? message : message(tables),
      hint
    )
  }
  throw error
}

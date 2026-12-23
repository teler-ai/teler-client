import { takeFlag } from './command-args'
import { ApiError, CommandError, UsageError } from './errors'

/**
 * How often a connection may sync. Every 10 minutes is for database connections only; Teler
 * refuses it for any other source.
 */
export const FREQUENCIES = ['manual', 'every_10_minutes', 'hourly', 'daily', 'weekly'] as const
export const FAST_FREQUENCY = 'every_10_minutes'

/** `--frequency` checked against the choices; undefined when it is absent. */
export function checkFrequency(frequency: string | undefined): string | undefined {
  if (frequency && !FREQUENCIES.some((value) => value === frequency)) {
    throw new UsageError(`--frequency must be one of ${FREQUENCIES.join(', ')}`)
  }
  return frequency
}

/** `--live-data` turns live data on and `--no-live-data` off; neither leaves it as it is. */
export function takeLiveData(args: string[]): boolean | undefined {
  const on = takeFlag(args, '--live-data')
  const off = takeFlag(args, '--no-live-data')
  if (on && off) throw new UsageError('Use --live-data or --no-live-data, not both')
  if (on) return true
  return off ? false : undefined
}

/** Live data: questions, dashboards and schedules also read the rows added since the last sync. */
export function liveDataNote(connector: { liveReads?: boolean }): string {
  return connector.liveReads ? ', live data' : ''
}

/** A live read takes about this many new rows; a table with more is read from its last copy alone. */
const LIVE_ROW_LIMIT = '200,000'

/**
 * Warns when syncs are too far apart for live data, with the command that fixes it. Teler shows the
 * same warning beside the setting. Empty when live data is off or the sync is the fastest one.
 */
export function slowSyncWarning(connector: {
  id: string
  liveReads?: boolean
  syncFrequency?: string
  syncPaused?: boolean
}): string {
  const { id, liveReads, syncFrequency, syncPaused } = connector
  if (!liveReads || (!syncPaused && (!syncFrequency || syncFrequency === FAST_FREQUENCY))) return ''
  const pace = syncPaused
    ? 'syncs are paused'
    : syncFrequency === 'manual'
      ? 'it syncs only when someone starts it'
      : `it syncs ${syncFrequency}`
  const flags = [
    ...(syncPaused ? ['--resume'] : []),
    ...(syncFrequency === FAST_FREQUENCY ? [] : [`--frequency ${FAST_FREQUENCY}`]),
  ]
  return (
    `Warning: ${pace}. If a table gets more than about ${LIVE_ROW_LIMIT} new rows between syncs, Teler can't read them live and uses the last synced copy instead.\n` +
    `To sync more often: \`teler connector update ${id} ${flags.join(' ')}\`. Dashboards and Agents set to run when data changes can then run more often and use more credits.\n`
  )
}

/** What Teler refuses to set on a source that cannot have it, in the CLI's words, by code. */
const SETTING_REFUSALS: Readonly<Record<string, string>> = {
  LIVE_READS_NOT_ALLOWED: 'Live data is only for PostgreSQL connections.',
  SYNC_FREQUENCY_NOT_ALLOWED: `${FAST_FREQUENCY} is only for database connections.`,
}

/** A refused frequency or live data setting, explained; any other error is rethrown. */
export function explainSettingRefusal(error: unknown): never {
  if (error instanceof ApiError && error.code) {
    const message = SETTING_REFUSALS[error.code]
    if (message) throw new CommandError(error.code, message)
  }
  throw error
}

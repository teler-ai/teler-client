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

/** Teler's refusal of live data for a source that is not PostgreSQL, in the CLI's words. */
export function explainLiveDataRefusal(error: unknown): never {
  if (error instanceof ApiError && error.code === 'LIVE_READS_NOT_ALLOWED') {
    throw new CommandError(error.code, 'Live data is only for PostgreSQL connections.')
  }
  throw error
}

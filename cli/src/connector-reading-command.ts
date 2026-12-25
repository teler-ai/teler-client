import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag } from './command-args'
import { emitJson } from './command-output'
import { slowSyncWarning } from './connector-live-data'
import {
  assertReadingOffered,
  assertWayPossible,
  connectionSchema,
  currentReading,
  inReadingWords,
  parseReading,
  tableSchema,
  type Reading,
} from './connector-table-reading'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'

const READING_USAGE =
  'Usage: teler connector reading <connector-id> <table> <copy|live|direct> [--yes] [--json]'

const answerSchema = z
  .object({
    stream: tableSchema.extend({ reading: z.string() }),
    /** Only for a table that goes back to a copy: whether its first sync could start. */
    firstSync: z.string().optional(),
  })
  .passthrough()

const ALREADY: Readonly<Record<Reading, string>> = {
  copy: 'read from its synced copy',
  live: 'read with live data',
  direct: 'read directly',
}

/** What becoming direct does, also to what already uses the table's copy. */
const toDirect = (table: string) =>
  `Every question about ${table} will run on your database. Teler stops using its copy at once and deletes it within a few days; backups keep it longer. Answers, charts and Files already made from it stay. ` +
  'Code Files that use it can no longer run, by hand or on a schedule. Dashboards that refresh when data changes refresh its charts at most once an hour, and live widgets rerun it at most every 5 minutes, changed or not; each time is charged. ' +
  'Its sync settings are forgotten: a later copy starts with the ones Teler detects. ' +
  'If the copy hides columns, their codes in earlier answers can no longer be shown as values.'

const toCopy = (table: string) =>
  `Teler copies ${table} and keeps it in sync. Until its first sync ends, nobody can ask about it.`

/** What happened, by Teler's answer: someone else may have changed the table at the same time. */
function outcome(
  connection: z.infer<typeof connectionSchema>,
  { stream, firstSync }: z.infer<typeof answerSchema>
): string {
  const { id } = connection
  const table = escapeHumanCell(stream.streamName)
  if (currentReading(stream) === 'direct') return `Teler now reads ${table} directly.\n`
  const live = stream.reading === 'live'
  const warning = live ? slowSyncWarning({ ...connection, liveReads: true }) : ''
  if (firstSync === 'queued')
    return `Teler is copying ${table}. You can ask about it when its first sync ends; \`teler connector tables ${id}\` shows it.\n${warning}`
  if (firstSync !== undefined) {
    // A name a shell would split or expand is left for the person to quote.
    const name = /^[\w.-]+$/.test(stream.streamName) ? stream.streamName : '<table>'
    return `Teler will keep a copy of ${table}, but its first sync has not started. Start it with \`teler connector sync ${id} --table ${name}\`.\n${warning}`
  }
  return `Live data is ${live ? 'on' : 'off'} for ${table}.\n${warning}`
}

/**
 * `teler connector reading`: how Teler reads one table from now on, as the table's menu in the app
 * sets it. Moving to or from `direct` drops the table's copy or makes one, so it needs --yes; live
 * data on or off is only a setting. One table per call: going back to a copy starts a sync, and no
 * table of the connection can move while one runs.
 */
export async function changeReading(
  client: TelerApiClient,
  output: Output,
  connectorId: string,
  args: string[]
): Promise<void> {
  const yes = takeFlag(args, '--yes')
  assertNoFlags(args)
  const [name, value] = args
  if (args.length !== 2 || name === undefined || value === undefined)
    throw new UsageError(READING_USAGE)
  const way = parseReading(value, 'How a table is read')
  const base = `/api/connector/${connectorId}`
  const connection = await client.json(base, connectionSchema)
  const table = connection.tables?.find(({ streamName }) => streamName === name)
  const shown = escapeHumanCell(name)
  if (!table) {
    throw new CommandError(
      'TABLE_NOT_SELECTED',
      `Not among this connection's tables: ${shown}.`,
      `\`teler connector tables ${connectorId}\` lists them.`
    )
  }
  assertReadingOffered([table])
  assertWayPossible(connection, way)
  const now = currentReading(table, connection)
  if (now === way) {
    if (output.json) return emitJson(output, { stream: { ...table, reading: now } })
    return output.write(`${shown} is already ${ALREADY[now]}.\n`)
  }
  if (!yes && (now === 'direct' || way === 'direct')) {
    throw new CommandError(
      'CONFIRMATION_REQUIRED',
      way === 'direct' ? toDirect(shown) : toCopy(shown),
      'Run it again with --yes to confirm.'
    )
  }
  const answer = await inReadingWords(
    openedToCli(
      client.json(`${base}/streams/${encodeURIComponent(name)}`, answerSchema, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reading: way }),
      })
    )
  )
  if (output.json) return emitJson(output, answer)
  output.write(outcome(connection, answer))
}

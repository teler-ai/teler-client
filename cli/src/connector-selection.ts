import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag } from './command-args'
import { emitJson } from './command-output'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

export const SELECT_USAGE = `Usage: teler connector select <connector-id> <table>... [--json]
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
        .object({ streamName: z.string(), ...settings, direct: z.boolean().optional() })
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

interface Selected {
  name: string
  syncMode: string
  cursorField?: string
  primaryKey?: string[]
}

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
 * they have, and a new one gets the settings Teler detects for it. Taking a table out deletes the
 * rows Teler synced for it (or, read directly, its column choices), so that needs --yes.
 */
export async function changeSelection(
  client: TelerApiClient,
  output: Output,
  connectorId: string,
  args: string[],
  remove: boolean
): Promise<void> {
  const yes = takeFlag(args, '--yes')
  assertNoFlags(args)
  if (args.length === 0) throw new UsageError(SELECT_USAGE)
  const base = `/api/connector/${connectorId}`
  const names = [...new Set(args)]
  const stored = await client.json(`${base}/tables`, storedSchema)
  const current = new Map(
    stored.tables.map((table) => [table.streamName, selected(table.streamName, table)])
  )
  let next: Selected[]
  if (remove) {
    const unknown = names.filter((name) => !current.has(name))
    if (unknown.length > 0) {
      throw new CommandError(
        'TABLE_NOT_SELECTED',
        `Not among this connection's tables: ${unknown.map(escapeHumanCell).join(', ')}.`,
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
        stored.tables.some((table) => table.direct)
          ? `Taking ${names.length} table(s) out stops questions from reading them, and forgets which columns were left out.`
          : `Taking ${names.length} table(s) out deletes the rows Teler synced for them.`,
        'Run it again with --yes to confirm.'
      )
    }
  } else {
    const adding = names.filter((name) => !current.has(name))
    if (adding.length === 0) {
      if (output.json) return emitJson(output, { selectedStreams: current.size, added: [] })
      return output.write('Those tables are already selected.\n')
    }
    const found = await client.json(`${base}/discover`, discoveredSchema, json('POST'))
    const detected = new Map(found.streams.map((stream) => [stream.name, stream.autoDetected]))
    const unknown = adding.filter((name) => !detected.has(name))
    if (unknown.length > 0) {
      throw new CommandError(
        'TABLE_NOT_FOUND',
        `The source has no table named ${unknown.map(escapeHumanCell).join(', ')}.`,
        `\`teler connector discover ${connectorId}\` lists the tables it can sync.`
      )
    }
    next = [
      ...current.values(),
      ...adding.map((name) =>
        selected(name, detected.get(name) ?? { syncMode: 'full_refresh_overwrite' })
      ),
    ]
  }
  const saved = await client.json(
    `${base}/streams`,
    z.object({ selectedStreams: z.number() }).passthrough(),
    json('PUT', { streams: next })
  )
  if (output.json) return emitJson(output, saved)
  output.write(
    remove
      ? `Took ${names.length} table(s) out; ${saved.selectedStreams} selected.\n`
      : `${saved.selectedStreams} table(s) selected.\n`
  )
}

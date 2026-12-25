import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { connectorAccess, CONNECTOR_ACCESS_USAGE } from './connector-access'
import {
  connectorSchema,
  createConnector,
  testConnection,
  CONNECTOR_CREATE_USAGE,
} from './connector-create'
import { explainDirectRefusal, explainNothingToSync, readsDirectly } from './connector-data-mode'
import {
  checkFrequency,
  explainSettingRefusal,
  FREQUENCIES,
  liveDataNote,
  slowSyncWarning,
  takeLiveData,
} from './connector-live-data'
import { changeReading } from './connector-reading-command'
import type { ReadStdin } from './connector-secret'
import { changeSelection, discoveredSchema } from './connector-selection'
import {
  clearedLine,
  clearedReadings,
  connectionSchema,
  inReadingWords,
  keepsLiveTable,
  readsLive,
  tableSchema,
} from './connector-table-reading'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { connectorProjects, CONNECTOR_PROJECTS_USAGE } from './item-projects-command'
import { assertProjectReference, resolveProjectReference } from './project-reference'

const USAGE = `Usage: teler connector list [--org <id>] [--project <id|slug>] [--json]
       teler connector show|test|discover|redetect|tables <connector-id> [--json]
       teler connector create --type <type> --name <name> ... (see \`teler connector create\`)
       teler connector schemas <connector-id> [--set <schema,...>] [--json]
       teler connector select <connector-id> <table>... [--reading copy|live|direct] [--json]
       teler connector deselect <connector-id> <table>... --yes [--json]
       teler connector reading <connector-id> <table> <copy|live|direct> [--yes] [--json]
       teler connector sync <connector-id> [--table <name>] [--json]
       teler connector update <connector-id> [--name <name>] [--frequency ${FREQUENCIES.join('|')}] [--live-data | --no-live-data] [--pause | --resume] [--json]
       teler connector access <connector-id> [...] (see \`teler connector access\`)
       teler ${CONNECTOR_PROJECTS_USAGE}`

const connectorIdSchema = z.string().regex(/^conn_[0-9a-hjkmnp-tv-z]{26}$/)

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }
}

/**
 * A sync or re-detect that met one already running: the same request works once it ends. What a
 * direct connection refuses is explained too.
 */
async function unlessSyncing<T>(connectorId: string, request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === 'SYNC_CONFLICT' || error.code === 'SYNC_IN_PROGRESS')
    ) {
      throw new CommandError(
        'SYNC_IN_PROGRESS',
        'A sync of this connection is already running.',
        `\`teler connector show ${connectorId}\` shows when it ends; then try again.`
      )
    }
    return explainDirectRefusal(error)
  }
}

function connectorLine(connector: z.infer<typeof connectorSchema>): string {
  const schedule = connector.syncPaused ? 'paused' : (connector.syncFrequency ?? '')
  const state = readsDirectly(connector) ? 'read directly' : schedule
  const shared = connector.sharingScope === 'org' ? 'org' : 'private'
  return `${connector.id}\t${escapeHumanCell(connector.type)}\t${escapeHumanCell(connector.status)}\t${state}${liveDataNote(connector)}\t${shared}\t${escapeHumanCell(connector.name)}\n`
}

/** One table's line. Without its `connection`, the table's `reading` says how it is read now. */
function tableLine(
  table: z.infer<typeof tableSchema>,
  connection?: z.infer<typeof connectorSchema>
): string {
  if (table.direct) {
    const leftOut = table.readable === false ? ', every column left out' : ''
    return `${escapeHumanCell(table.streamName)}\tread directly${leftOut}\n`
  }
  const rows = table.rowCount === null || table.rowCount === undefined ? '-' : table.rowCount
  const live = readsLive(table, connection) ? ', live data' : ''
  return `${escapeHumanCell(table.streamName)}\t${rows} rows\t${table.lastSyncAt ? `synced ${table.lastSyncAt}` : 'not synced yet'}${live}${table.sourceRef ? `\t${escapeHumanCell(table.sourceRef)}` : ''}\n`
}

async function list(client: TelerApiClient, output: Output, args: string[]) {
  const organization = takeOption(args, '--org')
  const project = takeOption(args, '--project')
  assertNoFlags(args)
  if (args.length > 0) throw new UsageError(USAGE)
  assertProjectReference(project)
  const organizationId = await resolveOrganizationId(client, organization)
  const projectId = await resolveProjectReference(client, project, organizationId)
  const query = new URLSearchParams({ organizationId })
  if (projectId) query.set('projectId', projectId)
  const listed = await client.json(
    `/api/connector?${query}`,
    z.object({ connectors: z.array(connectorSchema), total: z.number().optional() }).passthrough()
  )
  if (output.json) return emitJson(output, listed)
  if (listed.connectors.length === 0) return output.write('No connections.\n')
  for (const connector of listed.connectors) output.write(connectorLine(connector))
  if (listed.total !== undefined && listed.total > listed.connectors.length) {
    output.write(
      `Showing ${listed.connectors.length} of ${listed.total}; the Teler app lists all.\n`
    )
  }
}

async function show(client: TelerApiClient, output: Output, base: string) {
  const connector = await client.json(base, connectionSchema)
  if (output.json) return emitJson(output, connector)
  output.write(connectorLine(connector))
  if (connector.lastSyncError)
    output.write(`Last sync failed: ${escapeHumanCell(connector.lastSyncError)}\n`)
  for (const table of connector.tables ?? []) output.write(tableLine(table, connector))
}

async function schemas(client: TelerApiClient, output: Output, base: string, args: string[]) {
  const set = takeOption(args, '--set')
  assertNoFlags(args)
  if (args.length > 0) throw new UsageError(USAGE)
  if (set !== undefined) {
    const names = set
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    if (names.length === 0) throw new UsageError('--set needs at least one schema')
    const saved = await client.json(
      `${base}/schemas`,
      z.object({ schemas: z.array(z.string()) }).passthrough(),
      json('PUT', { schemas: names })
    )
    if (output.json) return emitJson(output, saved)
    return output.write(`Reading ${saved.schemas.map(escapeHumanCell).join(', ')}.\n`)
  }
  const listing = await client.json(
    `${base}/schemas`,
    z
      .object({
        schemas: z.array(z.object({ name: z.string(), tableCount: z.number() }).passthrough()),
        selected: z.array(z.string()).nullable(),
        defaultSchema: z.string(),
      })
      .passthrough()
  )
  if (output.json) return emitJson(output, listing)
  const selected = new Set(listing.selected ?? [listing.defaultSchema])
  for (const schema of listing.schemas) {
    output.write(
      `${selected.has(schema.name) ? '*' : ' '}\t${escapeHumanCell(schema.name)}\t${schema.tableCount} tables\n`
    )
  }
}

async function discover(client: TelerApiClient, output: Output, base: string) {
  const found = await client.json(`${base}/discover`, discoveredSchema, json('POST'))
  if (output.json) return emitJson(output, found)
  if (found.streams.length === 0) return output.write('No tables found.\n')
  // A connection read directly has no sync mode, whatever the source suggests.
  const direct = readsDirectly(await client.json(base, connectorSchema.partial()))
  for (const stream of found.streams) {
    const mode = direct ? undefined : stream.autoDetected?.syncMode
    output.write(`${escapeHumanCell(stream.name)}${mode ? `\t${escapeHumanCell(mode)}` : ''}\n`)
  }
}

async function update(client: TelerApiClient, output: Output, base: string, args: string[]) {
  const name = takeOption(args, '--name')
  const frequency = checkFrequency(takeOption(args, '--frequency'))
  const liveData = takeLiveData(args)
  const pause = takeFlag(args, '--pause')
  const resume = takeFlag(args, '--resume')
  assertNoFlags(args)
  if (args.length > 0 || (pause && resume)) throw new UsageError(USAGE)
  const patch = {
    ...(name ? { name } : {}),
    ...(frequency ? { syncFrequency: frequency } : {}),
    ...(liveData === undefined ? {} : { liveReads: liveData }),
    ...(pause || resume ? { syncPaused: pause } : {}),
  }
  if (Object.keys(patch).length === 0) throw new UsageError(USAGE)
  // A rename leaves the pace alone, so it says nothing about it.
  const paced = Boolean(liveData || frequency || pause || resume) && !output.json
  // Its answer says nothing about the tables, and a new live data setting replaces their own.
  const before =
    paced || liveData !== undefined ? await client.json(base, connectionSchema) : undefined
  const saved = await client
    .json(base, connectorSchema, json('PATCH', patch))
    .catch(explainSettingRefusal)
    .catch(explainDirectRefusal)
  // A server from before live data neither keeps the setting nor sends it back.
  if (liveData !== undefined && saved.liveReads === undefined) {
    const others = Object.keys(patch).length > 1 ? ' The other changes were saved.' : ''
    throw new CommandError(
      'LIVE_DATA_UNAVAILABLE',
      `This Teler server does not offer live data yet.${others}`
    )
  }
  const cleared = clearedReadings(before, saved)
  if (output.json) {
    return emitJson(output, cleared.length > 0 ? { ...saved, clearedReadings: cleared } : saved)
  }
  output.write(connectorLine(saved) + clearedLine(cleared))
  if (paced) {
    const live = saved.liveReads || keepsLiveTable(before, saved)
    output.write(slowSyncWarning({ ...saved, liveReads: live }))
  }
}

/**
 * `teler connector`: the organization's data connections, as the Data page manages them. Create a
 * database or Holded connection, choose its schemas and tables, sync it and decide who may use it.
 * Deleting a connection, a table's column settings and sources that sign in with a provider
 * are in the Teler app.
 */
export async function runConnectorCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output,
  readStdin?: ReadStdin
): Promise<boolean> {
  if (group !== 'connector') return false
  if (action === 'list') {
    await list(client, output, args)
    return true
  }
  if (action === 'create') {
    if (args.length === 0) throw new UsageError(CONNECTOR_CREATE_USAGE)
    await createConnector(client, output, args, readStdin)
    return true
  }
  if (action === 'projects') {
    await connectorProjects(client, output, args)
    return true
  }
  const actions = [
    'show',
    'test',
    'discover',
    'redetect',
    'tables',
    'schemas',
    'select',
    'deselect',
    'reading',
    'sync',
    'update',
    'access',
  ]
  if (!action || !actions.includes(action)) throw new UsageError(USAGE)
  const first = args.shift()
  if (first === undefined) {
    throw new UsageError(action === 'access' ? CONNECTOR_ACCESS_USAGE : USAGE)
  }
  const connectorId = parseControlInput(connectorIdSchema, first, 'connector ID')
  const base = `/api/connector/${connectorId}`
  if (action === 'access') {
    await connectorAccess(client, output, connectorId, args)
    return true
  }
  if (action === 'schemas') {
    await schemas(client, output, base, args)
    return true
  }
  if (action === 'update') {
    await update(client, output, base, args)
    return true
  }
  if (action === 'select' || action === 'deselect') {
    await unlessSyncing(
      connectorId,
      inReadingWords(changeSelection(client, output, connectorId, args, action === 'deselect'))
    )
    return true
  }
  if (action === 'reading') {
    await unlessSyncing(connectorId, changeReading(client, output, connectorId, args))
    return true
  }
  if (action === 'sync') {
    const table = takeOption(args, '--table')
    assertNoFlags(args)
    if (args.length > 0) throw new UsageError(USAGE)
    const started = await unlessSyncing(
      connectorId,
      client
        .json(
          table ? `${base}/streams/${encodeURIComponent(table)}/sync` : `${base}/sync`,
          z.object({ jobId: z.string() }).passthrough(),
          json('POST')
        )
        .catch((error: unknown) => explainNothingToSync(error, table))
    )
    if (output.json) emitJson(output, started)
    else
      output.write(
        `Sync started (${started.jobId}). \`teler connector show ${connectorId}\` shows its status and each table's last sync.\n`
      )
    return true
  }
  assertNoFlags(args)
  if (args.length > 0) throw new UsageError(USAGE)
  if (action === 'show') await show(client, output, base)
  else if (action === 'discover') await discover(client, output, base)
  else if (action === 'test') {
    await testConnection(client, `${base}/test`)
    if (output.json) emitJson(output, { success: true })
    else output.write('The connection works.\n')
  } else if (action === 'redetect') {
    const result = await unlessSyncing(
      connectorId,
      client.json(
        `${base}/refresh-streams`,
        z
          .object({
            updatedStreams: z.number(),
            missingStreams: z.array(z.string()),
            // Of a connection Teler reads directly: tables it found and could not read.
            uncheckedStreams: z.array(z.string()).optional(),
          })
          .passthrough(),
        json('POST')
      )
    )
    if (output.json) emitJson(output, result)
    else {
      const { updatedStreams, missingStreams, uncheckedStreams = [] } = result
      const names = (streams: string[]) => streams.map(escapeHumanCell).join(', ')
      const missing = missingStreams.length ? `; no longer found: ${names(missingStreams)}` : ''
      output.write(`${updatedStreams} table(s) updated${missing}.\n`)
      if (uncheckedStreams.length > 0) {
        output.write(
          `Not updated, because Teler could not read them: ${names(uncheckedStreams)}. Check that the login may read the whole table, or take it out with \`teler connector deselect\`.\n`
        )
      }
    }
  } else {
    const listed = await client.json(
      `${base}/tables`,
      z.object({ tables: z.array(tableSchema) }).passthrough()
    )
    if (output.json) emitJson(output, listed)
    else if (listed.tables.length === 0) output.write('No tables selected yet.\n')
    else for (const table of listed.tables) output.write(tableLine(table))
  }
  return true
}

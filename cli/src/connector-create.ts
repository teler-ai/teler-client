import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import {
  assertCreatedDirect,
  assertDirectPossible,
  readsDirectly,
  takeDataMode,
} from './connector-data-mode'
import {
  checkFrequency,
  explainSettingRefusal,
  FAST_FREQUENCY,
  FREQUENCIES,
  slowSyncWarning,
} from './connector-live-data'
import { readSecret, type ReadStdin } from './connector-secret'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { assertProjectReference, resolveProjectReference } from './project-reference'

export const CONNECTOR_CREATE_USAGE = `Usage: teler connector create --type <postgres|mysql|sql_server> --name <name> --host <host> --database <name> --username <user> --password-file <path|-> [--port <n>] [--no-ssl] [--ssl-insecure] [options]
       teler connector create --type <postgres|mysql|sql_server> --name <name> --connection-string-file <path|-> [options]
       teler connector create --type holded --name <name> --api-key-file <path|-> [options]
Options: [--data-mode copy|direct] [--frequency ${FREQUENCIES.join('|')}] [--live-data] [--share-with-org] [--project <id|slug>] [--org <id>] [--check-only] [--json]
  every_10_minutes is for databases; --live-data and --data-mode direct for PostgreSQL.`

const DATABASES = ['postgres', 'mysql', 'sql_server'] as const

export const connectorSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    status: z.string(),
    syncFrequency: z.string().optional(),
    syncPaused: z.boolean().optional(),
    sharingScope: z.string().optional(),
    lastSyncAt: z.string().nullable().optional(),
    lastSyncError: z.string().nullable().optional(),
    /** Live data; absent from servers that do not offer it. */
    liveReads: z.boolean().optional(),
    /** `direct`: no synced copy. Absent from servers that do not offer it. */
    dataMode: z.string().optional(),
  })
  .passthrough()

const testSchema = z
  .object({
    success: z.boolean(),
    error: z.string().optional(),
    message: z.string().optional(),
    errorCode: z.string().optional(),
  })
  .passthrough()

/** What a failed connection test says, in the server's own words. */
export function testFailure(result: z.infer<typeof testSchema>): CommandError {
  return new CommandError(
    result.errorCode ?? 'CONNECTION_TEST_FAILED',
    `The connection test failed: ${result.message ?? result.error ?? 'no reason given'}`
  )
}

export async function testConnection(
  client: TelerApiClient,
  path: string,
  body?: unknown
): Promise<void> {
  const result = await client.json(path, testSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  if (!result.success) throw testFailure(result)
}

/** Why Teler refused to save a connection, in the CLI's own words, by the refusal's code. */
const CREATE_REFUSALS: Readonly<Record<string, readonly [message: string, hint?: string]>> = {
  CONNECTOR_TRANSPORT_POLICY: [
    'Your organization requires verified TLS for database connections.',
    'Drop --no-ssl and --ssl-insecure, or ask an owner or admin to change the policy in the Teler app.',
  ],
  INVALID_CREDENTIALS: ['The connection details are not valid for this type of source.'],
  CONNECTOR_LIMIT: ['Your organization has reached its limit of connections.'],
  DUPLICATE_NAME: ['A connection with that name already exists.', 'Choose another --name.'],
}

/**
 * A refused create, explained. Teler checks the credentials before it saves and refuses with one
 * code for every source failure, so the credentials check is asked for the reason.
 */
async function explainRefusal(
  client: TelerApiClient,
  error: unknown,
  check: unknown
): Promise<never> {
  if (!(error instanceof ApiError) || !error.code) throw error
  const own = CREATE_REFUSALS[error.code]
  if (own) throw new CommandError(error.code, own[0], own[1])
  if (error.code !== 'NATIVE_SETUP_FAILED') throw error
  await testConnection(client, '/api/connector/test-credentials', check)
  throw new CommandError(
    error.code,
    'Teler could not connect to the source with these details. Nothing was saved.',
    'Run it again with --check-only to test them.'
  )
}

async function databaseCredentials(args: string[], readStdin?: ReadStdin) {
  const connectionStringFile = takeOption(args, '--connection-string-file')
  const host = takeOption(args, '--host')
  const port = takeOption(args, '--port')
  const database = takeOption(args, '--database')
  const username = takeOption(args, '--username')
  const passwordFile = takeOption(args, '--password-file')
  const noSsl = takeFlag(args, '--no-ssl')
  const sslInsecure = takeFlag(args, '--ssl-insecure')
  if (connectionStringFile) {
    if (host || port || database || username || passwordFile || noSsl || sslInsecure) {
      throw new UsageError('--connection-string-file replaces the other connection options')
    }
    return {
      connectionString: await readSecret(
        '--connection-string-file',
        connectionStringFile,
        readStdin
      ),
    }
  }
  if (!host || !database || !username || !passwordFile) throw new UsageError(CONNECTOR_CREATE_USAGE)
  if (noSsl && sslInsecure) throw new UsageError('Use --no-ssl or --ssl-insecure, not both')
  const portNumber = port === undefined ? undefined : Number(port)
  if (
    portNumber !== undefined &&
    (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)
  ) {
    throw new UsageError('--port must be an integer from 1 to 65535')
  }
  return {
    host,
    ...(portNumber === undefined ? {} : { port: portNumber }),
    database,
    username,
    password: await readSecret('--password-file', passwordFile, readStdin),
    ssl: !noSsl,
    ...(sslInsecure ? { sslInsecure: true } : {}),
  }
}

/**
 * `teler connector create`: a database or Holded connection from credentials read from a private
 * file or standard input. It starts as only yours (`--share-with-org` shares it with the
 * organization); Teler checks the credentials before saving it. `--check-only` checks them and
 * saves nothing. `--live-data` (PostgreSQL) makes questions, dashboards and schedules also read the
 * rows the source added since the last sync. `--data-mode direct` (PostgreSQL) keeps no synced copy:
 * they read the source itself, and this cannot change later. Sign-in providers and SAP SuccessFactors are set up in
 * the Teler app.
 */
export async function createConnector(
  client: TelerApiClient,
  output: Output,
  args: string[],
  readStdin?: ReadStdin
): Promise<void> {
  const type = takeOption(args, '--type')
  const name = takeOption(args, '--name')
  const frequency = checkFrequency(takeOption(args, '--frequency'))
  const liveData = takeFlag(args, '--live-data')
  const dataMode = takeDataMode(args)
  const project = takeOption(args, '--project')
  const organization = takeOption(args, '--org')
  const shareWithOrg = takeFlag(args, '--share-with-org')
  const checkOnly = takeFlag(args, '--check-only')
  if (!type || (!name && !checkOnly)) throw new UsageError(CONNECTOR_CREATE_USAGE)
  if (frequency === FAST_FREQUENCY && type === 'holded') {
    throw new UsageError(`--frequency ${FAST_FREQUENCY} is only for database connections`)
  }
  if (liveData && type !== 'postgres') {
    throw new UsageError('--live-data is only for PostgreSQL connections')
  }
  assertProjectReference(project)
  if (dataMode === 'direct') assertDirectPossible(type, { frequency, liveData })
  let credentials: Record<string, unknown>
  if (type === 'holded') {
    const apiKeyFile = takeOption(args, '--api-key-file')
    if (!apiKeyFile) throw new UsageError(CONNECTOR_CREATE_USAGE)
    credentials = { apiKey: await readSecret('--api-key-file', apiKeyFile, readStdin) }
  } else if (DATABASES.some((value) => value === type)) {
    credentials = await databaseCredentials(args, readStdin)
  } else {
    throw new UsageError(
      `--type must be one of ${[...DATABASES, 'holded'].join(', ')}; other sources are set up in the Teler app`
    )
  }
  assertNoFlags(args)
  if (args.length > 0) throw new UsageError(CONNECTOR_CREATE_USAGE)
  const organizationId = await resolveOrganizationId(client, organization)
  const projectId = await resolveProjectReference(client, project, organizationId)
  // An organization that manages access by project checks a connection only within a project.
  const check = {
    organizationId,
    type,
    credentials,
    ...(projectId ? { projectId } : {}),
    ...(dataMode ? { dataMode } : {}),
  }

  if (checkOnly) {
    await testConnection(client, '/api/connector/test-credentials', check)
    if (output.json) return emitJson(output, { success: true })
    return output.write('The credentials work. Nothing was saved.\n')
  }
  const created = await client
    .json('/api/connector', connectorSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...check,
        name,
        sharingScope: shareWithOrg ? 'org' : 'private',
        ...(frequency ? { syncFrequency: frequency } : {}),
        ...(liveData ? { liveReads: true } : {}),
      }),
    })
    .catch(explainSettingRefusal)
    .catch((error: unknown) => explainRefusal(client, error, check))
  if (dataMode === 'direct') assertCreatedDirect(created)
  // A server from before live data neither keeps the setting nor sends it back.
  if (liveData && created.liveReads === undefined) {
    throw new CommandError(
      'LIVE_DATA_UNAVAILABLE',
      `Created ${escapeHumanCell(created.name)} (${created.id}) without live data: this Teler server does not offer it yet.`,
      `Turn it on with \`teler connector update ${created.id} --live-data\` once it does.`
    )
  }
  if (output.json) return emitJson(output, created)
  output.write(
    `Created ${escapeHumanCell(created.name)} (${created.id}), ${shareWithOrg ? 'shared with the organization' : 'only yours'}${readsDirectly(created) ? ', read directly' : created.liveReads ? ', with live data' : ''}.\n` +
      `Next: \`teler connector discover ${created.id}\`, then \`teler connector select ${created.id} <table>...\`${readsDirectly(created) ? '' : ` and \`teler connector sync ${created.id}\``}.\n` +
      slowSyncWarning(created)
  )
}

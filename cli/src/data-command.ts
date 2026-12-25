import type { TelerApiClient } from './api'
import type { z } from 'zod'
import { assertNoFlags, parseLimit, takeFlag, takeOption } from './command-args'
import type { Output } from './chats'
import { resolveCliOrganizationId } from './chats'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import {
  dataOrganizationIdSchema,
  type dataTableSchema,
  dataTablesResponseSchema,
  describeDataTableInputSchema,
  describeDataTableResponseSchema,
  listDataTablesInputSchema,
} from './data-contract'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { runProjectChatSharingCommand } from './project-chat-sharing'
import { createProject, listProjects } from './project-command'
import { runProjectHousekeepingCommand } from './project-housekeeping-command'
import { runProjectNestingCommand } from './project-nesting-command'
import { lazy, resolveProjectReference } from './project-reference'

const LIST_FLAGS = {
  query: '--query',
  limit: '--limit',
  offset: '--offset',
  sourceType: '--source-type',
  all: '--all',
}

function parseOffset(raw: string | undefined): number {
  if (raw === undefined) return 0
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new UsageError('--offset must be a non-negative safe integer')
  }
  return value
}

function writePageHint(output: Output, label: string, nextOffset: number | null): void {
  if (nextOffset !== null) {
    output.write(`More ${label} are available; continue with --offset ${nextOffset}.\n`)
  }
}

/** Pages `--all` reads at most: 10,000 tables at the largest page size. */
const MAX_LIST_PAGES = 100

async function listDataTables(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  const projectReference = takeOption(args, '--project')
  const query = takeOption(args, '--query')
  const rawLimit = takeOption(args, '--limit')
  const rawOffset = takeOption(args, '--offset')
  const sourceType = takeOption(args, '--source-type')
  const all = takeFlag(args, '--all')
  assertNoFlags(args)
  if (args.length !== 0) {
    throw new UsageError(
      'Usage: teler data list --project <id|slug> [--query <text>] [--source-type document|connector] [--limit <count>] [--offset <count> | --all] [--org <id>]'
    )
  }
  if (all && rawOffset !== undefined) throw new UsageError('Use --all or --offset, not both')

  const organization = lazy(() => resolveCliOrganizationId(client, organizationOption))
  const projectId = await resolveProjectReference(client, projectReference, organization)
  const input = parseControlInput(
    listDataTablesInputSchema,
    {
      organizationId: organizationOption,
      projectId,
      query,
      limit: parseLimit(rawLimit, all ? 100 : 50, 100),
      offset: parseOffset(rawOffset),
      sourceType,
      all,
    },
    'data table list options',
    {
      flags: LIST_FLAGS,
      hints: { sourceType: 'document means uploaded Files, connector means synced data' },
    }
  )
  const organizationId = parseControlInput(
    dataOrganizationIdSchema,
    await organization(),
    'organization ID'
  )
  const tables: z.infer<typeof dataTableSchema>[] = []
  let page: z.infer<typeof dataTablesResponseSchema> | undefined
  let offset = input.offset
  for (let read = 0; read < (input.all ? MAX_LIST_PAGES : 1); read++) {
    const search = new URLSearchParams({
      organizationId,
      projectId: input.projectId,
      ...(input.query ? { query: input.query } : {}),
      limit: String(input.limit),
      offset: String(offset),
    })
    page = await client.json(`/api/data/tables?${search}`, dataTablesResponseSchema)
    tables.push(...page.tables)
    // A page that does not move forward would repeat itself: stop, and name where it stopped.
    if (page.nextOffset === null || page.nextOffset <= offset) break
    offset = page.nextOffset
  }
  const result = {
    tables: tables.filter((table) => !input.sourceType || table.sourceType === input.sourceType),
    truncated: page?.truncated ?? false,
    nextOffset: page?.nextOffset ?? null,
  }

  if (output.json) {
    emitJson(output, result)
    return
  }
  if (result.tables.length === 0) {
    output.write('No data tables found.\n')
    writePageHint(output, 'tables', result.nextOffset)
    return
  }
  output.write('ID\tREF\tNAME\tSOURCE\tTYPE\tSCOPE\tQUERYABLE\tROWS\tCOLUMNS\n')
  for (const table of result.tables) {
    const queryable = table.queryable ? 'yes' : `no (${table.unavailableReason ?? 'unavailable'})`
    output.write(
      [
        escapeHumanCell(table.id),
        escapeHumanCell(table.ref ?? '-'),
        escapeHumanCell(table.displayName),
        escapeHumanCell(table.source),
        escapeHumanCell(table.sourceType),
        escapeHumanCell(table.scope),
        escapeHumanCell(queryable),
        table.rowCount ?? '-',
        table.columnCount ?? '-',
      ].join('\t') + '\n'
    )
  }
  writePageHint(output, 'tables', result.nextOffset)
}

async function describeDataTable(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  const projectReference = takeOption(args, '--project')
  const rawLimit = takeOption(args, '--limit')
  const rawOffset = takeOption(args, '--offset')
  assertNoFlags(args)
  if (args.length !== 1) {
    throw new UsageError(
      'Usage: teler data describe <ref> --project <id|slug> [--limit <count>] [--offset <count>] [--org <id>]'
    )
  }

  const organization = lazy(() => resolveCliOrganizationId(client, organizationOption))
  const projectId = await resolveProjectReference(client, projectReference, organization)
  const input = parseControlInput(
    describeDataTableInputSchema,
    {
      organizationId: organizationOption,
      projectId,
      ref: args[0],
      limit: parseLimit(rawLimit, 100, 500),
      offset: parseOffset(rawOffset),
    },
    'data table describe options',
    { flags: { ...LIST_FLAGS, ref: '<ref>' } }
  )
  const organizationId = parseControlInput(
    dataOrganizationIdSchema,
    await organization(),
    'organization ID'
  )
  const search = new URLSearchParams({
    organizationId,
    projectId: input.projectId,
    ref: input.ref,
    limit: String(input.limit),
    offset: String(input.offset),
  })
  const result = await client.json(`/api/data/describe?${search}`, describeDataTableResponseSchema)

  if (output.json) {
    emitJson(output, result)
    return
  }
  output.write(`Table: ${escapeHumanCell(result.displayName)}\t${escapeHumanCell(result.ref)}\n`)
  output.write('COLUMN\tTYPE\tNULLABLE\n')
  for (const column of result.columns) {
    output.write(
      `${escapeHumanCell(column.name)}\t${escapeHumanCell(column.type ?? '-')}\t${column.nullable === undefined ? '-' : column.nullable ? 'yes' : 'no'}\n`
    )
  }
  writePageHint(output, 'columns', result.nextOffset)
}

export async function runDataCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group === 'data') {
    if (action === 'list') await listDataTables(args, client, output)
    else if (action === 'describe') await describeDataTable(args, client, output)
    else throw new UsageError('Unknown data command. Use list or describe.')
    return true
  }
  if (group === 'project') {
    if (action === 'list') await listProjects(args, client, output)
    else if (action === 'create') await createProject(args, client, output)
    else if (await runProjectNestingCommand(action, args, client, output)) return true
    else if (await runProjectChatSharingCommand(action, args, client, output)) return true
    else if (!(await runProjectHousekeepingCommand(group, action, args, client, output)))
      throw new UsageError('Unknown project command; `teler help` lists them.')
    return true
  }
  return false
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, parseLimit, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { lazy, resolveProjectReference } from './project-reference'
import { afterRemoval, reachColumn, readProjectItem, removeProjectItem } from './project-item-reach'
import { inOwnWords, type RefusalWords } from './refusal-words'
import { PROJECT_ID, PROJECT_SLUG } from './skill-project'

const REFUSALS: RefusalWords = {
  PROJECT_NOT_FOUND: [
    'This project was not found among those you can see; an archived one must be restored first.',
  ],
  PROJECT_IMMUTABLE: ['The General project cannot be changed or archived.'],
  ADMIN_REQUIRED: [
    'Only an owner or admin of the organization can change a project shared with it.',
  ],
  PROJECT_FILE_NOT_FOUND: [
    'The project or the File was not found among those you can see.',
    '`teler files list` shows File IDs; an archived project must be restored first.',
  ],
  PROJECT_FOLDER_NOT_FOUND: [
    'The project or the folder was not found among those you can see.',
    '`teler files list` shows folder paths; add --personal for a folder of your own.',
  ],
  PROJECT_FILE_REMOVE_FORBIDDEN: [
    'Only the person who added this File, or an owner or admin, can take it out of the project.',
    '`teler project files` says why it is there when nobody put it in this project.',
  ],
  PROJECT_CONNECTOR_NOT_FOUND: [
    'The project or the connection was not found among those you can use.',
    '`teler connector list` shows the connections you can use.',
  ],
  PROJECT_CONNECTOR_REMOVE_FORBIDDEN: [
    'Only the owner of this connection, or an owner or admin, can take it out of the project.',
    '`teler project connectors` says why it is there when nobody put it in this project.',
  ],
  'FORBIDDEN:ROLE_MISSING': [
    'Where your organization manages who works in each project, only an owner or admin can do this.',
  ],
}

/** Restoring looks among the archived projects the person manages, so the same code means that. */
const RESTORE_REFUSALS: RefusalWords = {
  ...REFUSALS,
  PROJECT_NOT_FOUND: [
    'No archived project you can restore has this ID; `teler project list --archived` shows them.',
  ],
  PROJECT_CLIENT_ARCHIVED: [
    'The project it is inside is archived too; restore that one first.',
    '`teler project list --archived` shows which one it is inside.',
  ],
}

const namedProject = z.object({ id: z.string(), name: z.string() }).passthrough()
const projectSchema = z
  .object({
    project: namedProject,
    /** The projects inside it that were archived or restored along with it. */
    inside: z.array(namedProject).optional(),
  })
  .passthrough()
const fileSchema = z
  .object({
    id: z.string(),
    type: z.string().optional(),
    path: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
  })
  .passthrough()
const connectorSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    type: z.string().optional(),
    status: z.string().optional(),
    tableCount: z.number().optional(),
  })
  .passthrough()
const listed = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().optional() }).passthrough()

const ID = '[0-9a-hjkmnp-tv-z]{26}'
const FILE_ID = new RegExp(`^doc_${ID}$`)
const CONNECTOR_ID = new RegExp(`^conn_${ID}$`)

/** The project a command names by ID or slug, and whatever else it was given. */
async function target(client: TelerApiClient, args: string[], count: number, usage: string) {
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  const reference = args[0]
  if (args.length !== count || reference === undefined) {
    throw new UsageError(`Usage: teler project ${usage} [--org <id>]`)
  }
  if (!PROJECT_ID.test(reference) && !PROJECT_SLUG.test(reference)) {
    throw new UsageError('Expected a project ID (prj_…) or slug; `teler project list` shows them')
  }
  const projectId = await resolveProjectReference(
    client,
    reference,
    lazy(() => resolveOrganizationId(client, organizationOption))
  )
  return `/api/projects/${projectId ?? reference}`
}

export { target as projectTarget }

function projectId(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

async function edit(client: TelerApiClient, output: Output, args: string[]) {
  const name = takeOption(args, '--name')
  const description = takeOption(args, '--description')
  const usage = 'edit <id|slug> [--name <name>] [--description <text>]'
  if (name === undefined && description === undefined) {
    throw new UsageError(`Usage: teler project ${usage} [--org <id>]`)
  }
  const path = await target(client, args, 1, usage)
  const result = await inOwnWords(
    client.json(path, projectSchema, {
      method: 'PATCH',
      body: JSON.stringify({
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
      }),
    }),
    REFUSALS
  )
  if (output.json) return emitJson(output, result)
  output.write(`${result.project.id}\t${escapeHumanCell(result.project.name)}\n`)
}

/** Archiving hides a project and keeps what is in it; restoring brings it back. */
async function retire(client: TelerApiClient, output: Output, args: string[], action: string) {
  // An archived project has left the list a slug is looked up in, so it is named by its ID.
  if (action === 'restore' && args[0] !== undefined && !PROJECT_ID.test(args[0])) {
    throw new UsageError(
      'Expected a project ID (prj_…); `teler project list --archived` shows archived projects'
    )
  }
  const path = await target(
    client,
    args,
    1,
    `${action} <${action === 'restore' ? 'id' : 'id|slug'}>`
  )
  const result = await inOwnWords(
    client.json(`${path}/${action}`, projectSchema, { method: 'POST', body: '{}' }),
    action === 'restore' ? RESTORE_REFUSALS : REFUSALS
  )
  if (output.json) return emitJson(output, result)
  const id = result.project.id
  output.write(
    action === 'archive'
      ? `Archived ${id}; its chats and Files are kept. \`teler project restore ${id}\` brings it back.\n`
      : `Restored ${id}.\n`
  )
  if (!result.inside?.length) return
  const names = result.inside.map(({ name }) => escapeHumanCell(name)).join(', ')
  output.write(`${action === 'archive' ? 'Archived' : 'Restored'} with it: ${names}.\n`)
}

async function files(client: TelerApiClient, output: Output, args: string[]) {
  const limit = parseLimit(takeOption(args, '--limit'), 50, 200)
  const path = await target(client, args, 1, 'files <id|slug> [--limit <count>]')
  const result = await inOwnWords(
    client.json(`${path}/files?limit=${limit}`, listed(fileSchema)),
    REFUSALS
  )
  if (output.json) return emitJson(output, result)
  if (result.items.length === 0) return output.write('No Files in this project.\n')
  for (const file of result.items) {
    output.write(
      `${file.id}\t${escapeHumanCell(file.type ?? '')}\t${escapeHumanCell(file.path ?? file.name ?? '')}${reachColumn(file.reach)}\n`
    )
  }
  if ((result.total ?? 0) > result.items.length) {
    output.write(`${result.total} in all; raise --limit to see more.\n`)
  }
}

async function connectors(client: TelerApiClient, output: Output, args: string[]) {
  const limit = parseLimit(takeOption(args, '--limit'), 50, 200)
  const path = await target(client, args, 1, 'connectors <id|slug> [--limit <count>]')
  const result = await inOwnWords(
    client.json(`${path}/connectors?limit=${limit}`, listed(connectorSchema)),
    REFUSALS
  )
  if (output.json) return emitJson(output, result)
  if (result.items.length === 0) return output.write('No connections in this project.\n')
  for (const item of result.items) {
    output.write(
      `${item.id}\t${escapeHumanCell(item.type ?? '')}\t${escapeHumanCell(item.status ?? '')}\t${escapeHumanCell(item.name)}${reachColumn(item.reach)}\n`
    )
  }
  if ((result.total ?? 0) > result.items.length) {
    output.write(`${result.total} in all; raise --limit to see more.\n`)
  }
}

/** Puts a File or a connection in a project, or takes it out; the item itself is kept. */
async function associate(
  client: TelerApiClient,
  output: Output,
  args: string[],
  action: 'add-file' | 'remove-file' | 'add-connector' | 'remove-connector'
) {
  const [verb, kind] = action.split('-') as ['add' | 'remove', 'file' | 'connector']
  const noun = kind === 'file' ? 'file-id' : 'connector-id'
  const path = await target(client, args, 2, `${action} <id|slug> <${noun}>`)
  const id = args[1] ?? ''
  if (!(kind === 'file' ? FILE_ID : CONNECTOR_ID).test(id)) {
    throw new UsageError(
      kind === 'file'
        ? 'Expected a File ID (doc_…); `teler files list` shows them'
        : 'Expected a connection ID (conn_…); `teler connector list` shows them'
    )
  }
  if (verb === 'remove') {
    const item = { path, projectId: projectId(path), kind, id }
    await inOwnWords(removeProjectItem(client, item), REFUSALS)
    // The client, a project inside, its folder or "every project" may still hold it.
    const now = await readProjectItem(client, item)
    if (output.json) return emitJson(output, { projectId: item.projectId, id, ...now })
    return output.write(afterRemoval(item, now))
  }
  await inOwnWords(
    client.request(`${path}/${kind}s/${id}`, { method: 'POST', body: '{}' }),
    REFUSALS
  )
  if (output.json) return emitJson(output, { projectId: projectId(path), id, inProject: true })
  output.write(`${id} is in project ${projectId(path)}.\n`)
}

async function addFolder(client: TelerApiClient, output: Output, args: string[]) {
  const personal = takeFlag(args, '--personal')
  const path = await target(client, args, 2, 'add-folder <id|slug> <folder-path> [--personal]')
  const result = await inOwnWords(
    client.json(`${path}/folders`, z.object({ documentId: z.string() }).passthrough(), {
      method: 'POST',
      body: JSON.stringify({ scope: personal ? 'personal' : 'organization', path: args[1] }),
    }),
    REFUSALS
  )
  if (output.json) return emitJson(output, { projectId: projectId(path), ...result })
  output.write(`Folder ${result.documentId} is in project ${projectId(path)}.\n`)
}

/**
 * `teler project edit|archive|restore|files|connectors|add-file|remove-file|add-folder|
 * add-connector|remove-connector`: the upkeep of a project. Deleting a project for good and
 * sharing a personal one with the organization stay in the Teler app.
 */
export async function runProjectHousekeepingCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'project') return false
  if (action === 'edit') await edit(client, output, args)
  else if (action === 'archive' || action === 'restore') await retire(client, output, args, action)
  else if (action === 'files') await files(client, output, args)
  else if (action === 'connectors') await connectors(client, output, args)
  else if (action === 'add-folder') await addFolder(client, output, args)
  else if (
    action === 'add-file' ||
    action === 'remove-file' ||
    action === 'add-connector' ||
    action === 'remove-connector'
  ) {
    await associate(client, output, args, action)
  } else return false
  return true
}

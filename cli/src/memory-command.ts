import { z } from 'zod'
import type { TelerApiClient } from './api'
import { resolveCliOrganizationId, type Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { projectListResponseSchema } from './data-contract'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { resolveProjectReference } from './project-reference'
import { inOwnWords, type RefusalWords } from './refusal-words'
import type { ResourceCommand } from './resource-options'

/** One of the person's memories; `projectId` null means it applies in every project. */
const memorySchema = z
  .object({
    id: z.string().regex(/^umem_[0-9a-hjkmnp-tv-z]{26}$/),
    name: z.string(),
    label: z.string(),
    type: z.enum(['preference', 'domain', 'feedback', 'reference']),
    active: z.boolean(),
    projectId: z.string().nullable().optional(),
    /** The place by name; only some lists carry it. */
    project: z
      .object({ id: z.string(), name: z.string(), isArchived: z.boolean().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
type Memory = z.infer<typeof memorySchema>
const memoryResponseSchema = z.object({ memory: memorySchema })

/**
 * A server that keeps memories per project always answers `projectId`: the project whose own
 * entries it read, or null for none. An older one has no such key, and would save an entry meant
 * for one project for all of them.
 */
const memoryListSchema = z.object({
  memories: z.array(memorySchema),
  projectId: z.string().nullable().optional(),
})

const UNSEEN_PROJECT =
  'This project was not found among those you can see in that organization; an archived one must be restored first.'

const REFUSALS: RefusalWords = {
  MEMORY_EXISTS: [
    'You already have a memory with this name there.',
    '`teler memory list --all-projects` shows where each of your memories applies.',
  ],
  MEMORY_PLACE_FULL: [
    'That place holds as many memories as it can, so nothing was moved.',
    'Delete a memory there first, or move one somewhere else.',
  ],
  MEMORY_ABOUT_YOU: ['This memory is about you, so it applies in every project.'],
  MEMORY_DISABLED: [
    'Your personal memory is switched off in this organization.',
    'Switch it on in the Teler app.',
  ],
  PROJECT_NOT_FOUND: [UNSEEN_PROJECT],
  NOT_FOUND: [
    'Teler found no memories to work on here.',
    'In an organization that manages who works in each project, name one you work in with --project <id|slug>.',
  ],
}

const MOVE_REFUSALS: RefusalWords = {
  ...REFUSALS,
  NOT_FOUND: [
    'In an organization that manages who works in each project, a memory stays in its project.',
  ],
}

function memoryPath(
  organizationId: string | undefined,
  id?: string,
  query: Readonly<Record<string, string>> = {}
): string {
  const search = new URLSearchParams({ ...(organizationId ? { organizationId } : {}), ...query })
  return `/api/memory${id ? `/${id}` : ''}${search.size > 0 ? `?${search}` : ''}`
}

/** The memories one request answers, once the server has shown that it keeps them per project. */
async function readPerProject(client: TelerApiClient, path: string, words: RefusalWords) {
  const { memories, projectId } = await inOwnWords(client.json(path, memoryListSchema), words)
  if (projectId === undefined)
    throw new CommandError(
      'PROJECT_MEMORIES_UNSUPPORTED',
      "This Teler server doesn't keep memories per project yet; nothing was changed.",
      'Without --project a memory applies in every project. Try again after the server is updated.'
    )
  return { memories, projectId }
}

interface Place {
  /** The project as asked. */
  asked: string
  /**
   * Where its own entries are: the project, or null for General, whose entries apply in every
   * project. In an organization that manages who works in each project, General keeps its own.
   */
  projectId: string | null
}

/** What applies in a project, and the place its own entries are in. */
async function readPlace(client: TelerApiClient, organizationId: string | undefined, id: string) {
  const path = memoryPath(organizationId, undefined, { projectId: id })
  const { memories, projectId } = await readPerProject(client, path, REFUSALS)
  if (projectId === null) {
    // General, or a project this person cannot open: the answer is the same for both.
    const organization = await resolveCliOrganizationId(client, organizationId)
    const search = new URLSearchParams({ organizationId: organization })
    const { projects } = await client.json(`/api/projects?${search}`, projectListResponseSchema)
    if (!projects.some((project) => project.id === id && project.isDefault))
      throw new CommandError(
        'PROJECT_NOT_FOUND',
        UNSEEN_PROJECT,
        '`teler project list` shows the projects you can see; --org names another organization.'
      )
  }
  const place: Place = { asked: id, projectId }
  return { memories, place }
}

function show(output: Output, value: unknown): void {
  output.write(`${JSON.stringify(value, null, output.json ? undefined : 2)}\n`)
}

function placeName({ projectId, project }: Memory): string {
  if (!projectId) return 'every project'
  return project ? `${project.name}${project.isArchived ? ' (archived)' : ''}` : projectId
}

function writeMemories(output: Output, memories: Memory[], withPlace: boolean): void {
  if (memories.length === 0) return output.write('No memories found.\n')
  for (const memory of memories) {
    const cells = [memory.id, memory.label, memory.active ? 'active' : 'inactive']
    if (withPlace) cells.push(placeName(memory))
    output.write(`${cells.map(escapeHumanCell).join('\t')}\n`)
  }
}

async function list(client: TelerApiClient, output: Output, command: ResourceCommand, id?: string) {
  const { organizationId } = command
  if (id) {
    const { memories, place } = await readPlace(client, organizationId, id)
    if (output.json) return emitJson(output, { memories, projectId: place.projectId })
    return writeMemories(output, memories, true)
  }
  const { memories } = command.allProjects
    ? await readPerProject(
        client,
        memoryPath(organizationId, undefined, { places: 'all' }),
        REFUSALS
      )
    : await inOwnWords(client.json(memoryPath(organizationId), memoryListSchema), REFUSALS)
  if (output.json) return emitJson(output, { memories })
  writeMemories(output, memories, command.allProjects === true)
}

/** One memory, wherever it applies; a server without places answers those of every project. */
async function findMemory(client: TelerApiClient, organizationId: string | undefined, id: string) {
  const path = memoryPath(organizationId, undefined, { places: 'all' })
  const { memories } = await inOwnWords(client.json(path, memoryListSchema), REFUSALS)
  return requireMemory(memories, id)
}

function requireMemory(memories: Memory[], id: string): Memory {
  const memory = memories.find((entry) => entry.id === id)
  if (!memory) throw new ApiError('Memory not found', 404)
  return memory
}

/** The memory a command names is not where the command says it is. */
const elsewhere = (id: string, project: string, how: string) =>
  new CommandError(
    'MEMORY_NOT_IN_PROJECT',
    `Memory ${id} ${how} project ${project}.`,
    `\`teler memory get ${id}\` shows its projectId; null means every project.`
  )

async function create(
  client: TelerApiClient,
  output: Output,
  command: ResourceCommand,
  id?: string
) {
  // Asked first: an older server would drop the project and save the memory for all of them.
  const place = id ? (await readPlace(client, command.organizationId, id)).place : undefined
  const { memory } = await inOwnWords(
    client.json(memoryPath(command.organizationId), memoryResponseSchema, {
      method: 'POST',
      // Only the body places a new memory; in the query a project is just where the person works.
      body: JSON.stringify({ ...command.body, ...(id ? { projectId: id } : {}) }),
    }),
    REFUSALS
  )
  if (place && memory.projectId !== place.projectId)
    throw new CommandError(
      'MEMORY_NOT_IN_PROJECT',
      `Memory ${memory.id} was saved outside project ${place.asked}.`,
      `Delete it with \`teler memory delete ${memory.id} --yes\` if you don't want it there.`
    )
  show(output, memory)
  if (!place || output.json) return
  output.write(
    place.projectId
      ? `It applies in project ${place.projectId}.\n`
      : 'It applies in every project: General keeps no memories of its own.\n'
  )
}

/** `teler memory list|get|create|update|delete`, with `--project` for one project's memories. */
export async function runMemoryCommand(
  client: TelerApiClient,
  output: Output,
  command: ResourceCommand
): Promise<void> {
  const { organizationId, action } = command
  const projectId = await resolveProjectReference(client, command.projectRef, () =>
    resolveCliOrganizationId(client, organizationId)
  )
  if (action === 'list') return list(client, output, command, projectId)
  if (action === 'create') return create(client, output, command, projectId)

  const id = command.id ?? ''
  if (action === 'get') {
    if (!projectId) return show(output, await findMemory(client, organizationId, id))
    const { memories } = await readPlace(client, organizationId, projectId)
    const memory = memories.find((entry) => entry.id === id)
    if (!memory) throw elsewhere(id, projectId, 'does not apply in')
    return show(output, memory)
  }

  // `--project` says where the entry is, so an entry of another place is never changed.
  let place: Place | undefined
  if (projectId) {
    const read = await readPlace(client, organizationId, projectId)
    const memory = read.memories.find((entry) => entry.id === id)
    if (!memory || memory.projectId !== read.place.projectId)
      throw elsewhere(id, projectId, 'is not in')
    place = read.place
  }
  const path = memoryPath(organizationId, id, projectId ? { projectId } : {})
  if (action === 'update') {
    const { memory } = await inOwnWords(
      client.json(path, memoryResponseSchema, {
        method: 'PATCH',
        body: JSON.stringify(command.body),
      }),
      REFUSALS
    )
    // Moved meanwhile: it was changed all the same, somewhere else.
    if (place && memory.projectId !== place.projectId)
      throw elsewhere(id, place.asked, 'was changed, but is no longer in')
    return show(output, memory)
  }
  await inOwnWords(client.request(path, { method: 'DELETE' }), REFUSALS)
  if (output.json) emitJson(output, { deleted: true, id })
  else output.write(`Deleted memory ${id}.\n`)
}

const MOVE_USAGE =
  'Usage: teler memory move <id> (--project <id|slug> | --every-project) [--org <id>]'

/** `teler memory move`: changes only where a memory applies, never together with its text. */
export async function runMemoryMoveCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'memory' || action !== 'move') return false
  const organizationId = takeOption(args, '--org')
  const reference = takeOption(args, '--project')
  const everyProject = takeFlag(args, '--every-project')
  assertNoFlags(args)
  if (args.length !== 1 || everyProject === (reference !== undefined))
    throw new UsageError(MOVE_USAGE)
  const id = memorySchema.shape.id.safeParse(args[0]).data
  if (!id) throw new UsageError('Invalid memory ID')
  const target =
    (await resolveProjectReference(client, reference, () =>
      resolveCliOrganizationId(client, organizationId)
    )) ?? null

  const { memories } = await readPerProject(
    client,
    memoryPath(organizationId, undefined, { places: 'all' }),
    MOVE_REFUSALS
  )
  const before = requireMemory(memories, id).projectId ?? null
  const { memory } = await inOwnWords(
    client.json(memoryPath(organizationId, id), memoryResponseSchema, {
      method: 'PATCH',
      body: JSON.stringify({ projectId: target }),
    }),
    MOVE_REFUSALS
  )
  // Null also answers a move to General, which keeps no memories of its own.
  const { projectId } = memory
  if (projectId === undefined || (projectId !== null && projectId !== target))
    throw new CommandError(
      'MEMORY_NOT_MOVED',
      `Teler answered, but memory ${id} is not where you asked.`,
      `\`teler memory get ${id}\` shows its projectId; null means every project.`
    )
  const changed = projectId !== before
  if (output.json) emitJson(output, { id, projectId, changed })
  else if (projectId)
    output.write(
      changed
        ? `Moved ${id} to project ${projectId}.\n`
        : `${id} is already in project ${projectId}.\n`
    )
  else output.write(`${id} ${changed ? 'now' : 'already'} applies in every project.\n`)
  return true
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { CommandError, UsageError } from './errors'
import { resolveFileTarget, type FileTargetOptions } from './file-target'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'
import { lazy, resolveProjectReference } from './project-reference'
import { inOwnWords, MANAGED_REFUSALS, type RefusalWords } from './refusal-words'
import { PROJECT_ID, PROJECT_SLUG } from './skill-project'

const CHANGE = '[--every-project --yes | --only <id|slug>[,<id|slug>...] [--yes]]'
export const FILE_PROJECTS_USAGE = `files projects <path|file-id> ${CHANGE} [--project <id|slug>] [--org <id>] [--json]`
export const CONNECTOR_PROJECTS_USAGE = `connector projects <connector-id> ${CHANGE} [--project <id|slug>] [--org <id>] [--json]`

/** The most projects Teler takes in one change. */
const MAX_PROJECTS = 500
const connectorIdSchema = z.string().regex(/^conn_[0-9a-hjkmnp-tv-z]{26}$/)

const namedSchema = z.object({ id: z.string(), name: z.string() })
const placementSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    /** Put there itself. */
    direct: z.boolean(),
    /** There through a folder or a connection that was put there. */
    inherited: z.boolean(),
    throughConnection: z.boolean(),
    mayRemove: z.boolean(),
  })
  .passthrough()
/** Where Teler can use an item. Projects the person cannot see are neither named nor counted. */
const reachSchema = z
  .object({
    projects: z.array(placementSchema),
    everyProject: z.boolean(),
    decidingFolder: namedSchema.nullable(),
    decidedByConnection: z.boolean(),
    /** Absent when the server does not say; false where only owners and admins choose. */
    mayChooseProjects: z.boolean().optional(),
  })
  .passthrough()
type Placement = z.infer<typeof placementSchema>
type Reach = z.infer<typeof reachSchema>

/** A File, a folder or a connection, and the routes that read and change where it is used. */
interface Item {
  /** What messages and commands call it: its ID, or a folder's path. */
  label: string
  json: { id: string } | { path: string }
  read: string
  write: string
  /** What a change sends beside the choice: a folder's place. */
  body: Readonly<Record<string, string>>
}

/** `Sales (prj_…)`, safe to print. */
export function namedProject(project: { id: string; name: string }): string {
  return `${escapeHumanCell(project.name)} (${escapeHumanCell(project.id)})`
}

function refusals(folder: Reach['decidingFolder']) {
  const which = folder ? `Its folder ${namedProject(folder)}` : 'A folder it is in'
  const change = folder
    ? `\`teler files projects ${escapeHumanCell(folder.id)} --only <project>\``
    : '`teler files projects <folder> --only <project>`'
  return {
    ...MANAGED_REFUSALS,
    'EVERY_PROJECT_FORBIDDEN:not_item_owner': [
      'Only the owner of a private item can change this for it.',
    ],
    'EVERY_PROJECT_FORBIDDEN:owner_or_admin': [
      'Only an owner or admin of the organization can change this for an item shared with it.',
    ],
    'EVERY_PROJECT_FORBIDDEN:private_item_managed': [
      'Your organization manages who works in each project, so a private item cannot be used in every project.',
    ],
    'EVERY_PROJECT_FORBIDDEN:sample': ["Teler's sample data stays in its sample project."],
    EVERY_PROJECT_FORBIDDEN: ['You cannot change in which projects this is used.'],
    DECIDED_BY_FOLDER: [
      `${which} is used in every project, so this is too.`,
      `Choose the folder's projects instead: ${change}.`,
    ],
    DECIDED_BY_CONNECTION: [
      'The connection that imported it is used in every project, so this is too.',
      "Choose the connection's projects instead: `teler connector projects <connector-id> --only <project>`.",
    ],
    BEING_DELETED: ['This is being deleted, so where it is used can no longer change.'],
    FILE_NOT_FOUND: ['This File was not found among those you can see.'],
    FOLDER_NOT_FOUND: ['This folder was not found among those you can see.'],
    PROJECT_CONNECTOR_NOT_FOUND: [
      'This connection was not found among those you can use.',
      '`teler connector list` shows the connections you can use.',
    ],
    PROJECT_NOT_FOUND: [
      'One of these projects was not found among those you can use; nothing was changed.',
    ],
  } satisfies RefusalWords
}

function through(project: Placement): string {
  return project.throughConnection ? 'through its connection' : 'through its folder'
}

function how(project: Placement): string {
  if (!project.inherited) return 'put there'
  return project.direct ? `put there, and ${through(project)}` : through(project)
}

function writeReach(output: Output, reach: Reach): void {
  const every = reach.everyProject
    ? ', now and later'
    : reach.decidingFolder
      ? `, through its folder ${namedProject(reach.decidingFolder)}`
      : reach.decidedByConnection
        ? ', through the connection that imported it'
        : undefined
  if (every !== undefined) output.write(`Used in every project${every}.\n`)
  const count = reach.projects.length
  if (count === 0) {
    if (every === undefined) output.write('Not in any project you can see.\n')
    return
  }
  output.write(
    `${every === undefined ? 'Used in' : 'Also put in'} ${count} project${count === 1 ? '' : 's'} you can see:\n`
  )
  for (const project of reach.projects) {
    const kept = project.direct && !project.mayRemove ? '\tyou cannot take it out' : ''
    output.write(
      `${escapeHumanCell(project.id)}\t${escapeHumanCell(project.name)}\t${how(project)}${kept}\n`
    )
  }
}

/** The project references of `--only`, without repeats; nothing is requested for a bad one. */
function projectReferences(value: string): string[] {
  const references = [
    ...new Set(
      value
        .split(',')
        .map((reference) => reference.trim())
        .filter(Boolean)
    ),
  ]
  if (
    references.length === 0 ||
    references.length > MAX_PROJECTS ||
    references.some((reference) => !PROJECT_ID.test(reference) && !PROJECT_SLUG.test(reference))
  ) {
    throw new UsageError(
      `--only takes 1 to ${MAX_PROJECTS} project IDs (prj_…) or slugs, separated by commas`
    )
  }
  return references
}

/** What `--only` takes away, for the person to confirm. */
function losses(label: string, leaving: Placement[], everyProject: boolean): string {
  const out = leaving.filter((project) => !project.inherited).map(namedProject)
  const stays = leaving.filter((project) => project.inherited)
  const sentences: string[] = []
  if (out.length > 0)
    sentences.push(
      `This takes ${label} out of ${out.join(', ')}${everyProject ? ', and stops using it in every project' : ''}.`
    )
  else if (everyProject) sentences.push(`This stops using ${label} in every project.`)
  if (stays.length > 0) {
    const where = stays.map((project) => `${namedProject(project)}, ${through(project)}`)
    sentences.push(
      `${label} stays in ${where.join(', and ')}: this takes back only that it was also put there itself.`
    )
  }
  return sentences.join(' ')
}

/**
 * Makes the named projects the ones the item is put in. What it would leave is read first and
 * needs --yes; what holds it afterwards comes from the answer, since a project the person may
 * not take it out of keeps it without a refusal.
 */
async function useOnlyIn(
  client: TelerApiClient,
  output: Output,
  item: Item,
  projectIds: string[],
  confirmed: boolean
): Promise<void> {
  const current = await readToChange(client, item)
  const words = refusals(current.decidingFolder)
  if (current.decidingFolder) {
    throw new CommandError('DECIDED_BY_FOLDER', ...words.DECIDED_BY_FOLDER)
  }
  if (current.decidedByConnection) {
    throw new CommandError('DECIDED_BY_CONNECTION', ...words.DECIDED_BY_CONNECTION)
  }
  const wanted = new Set(projectIds)
  const leaving = current.projects.filter(
    (project) => project.direct && project.mayRemove && !wanted.has(project.id)
  )
  if (!confirmed && (leaving.length > 0 || current.everyProject)) {
    throw new CommandError(
      'CONFIRMATION_REQUIRED',
      losses(item.label, leaving, current.everyProject),
      'Run it again with --yes to confirm.'
    )
  }
  const reach = await changeReach(client, item, { projectIds }, words)
  const still = reach.projects.filter((project) => !wanted.has(project.id))
  // Named even when --yes came first, so the person can put it back.
  const holding = new Set(reach.projects.map(({ id }) => id))
  const left = current.projects.filter(({ id }) => !holding.has(id))
  if (output.json) {
    const named = ({ id, name }: Placement) => ({ id, name })
    return emitJson(output, {
      ...item.json,
      ...reach,
      noLongerIn: left.map(named),
      stillIn: still.map(named),
    })
  }
  writeReach(output, reach)
  if (left.length > 0) output.write(`No longer in ${left.map(namedProject).join(', ')}.\n`)
  for (const project of still) {
    const why = !project.direct
      ? `, ${how(project)}`
      : project.mayRemove
        ? ''
        : ': you cannot take it out of that one'
    output.write(`Still in ${namedProject(project)}${why}.\n`)
  }
}

async function readReach(client: TelerApiClient, item: Item): Promise<Reach> {
  return await inOwnWords(openedToCli(client.json(item.read, reachSchema)), refusals(null))
}

/**
 * Reads an item before a change. A managed organization answers a member's change as if the item
 * were not found, or without saying who may choose, so that is said from the read.
 */
async function readToChange(client: TelerApiClient, item: Item): Promise<Reach> {
  const current = await readReach(client, item)
  if (current.mayChooseProjects === false) {
    throw new CommandError(
      'EVERY_PROJECT_FORBIDDEN',
      'Your organization manages who works in each project, so only its owners and admins choose in which projects an item is used.'
    )
  }
  return current
}

async function changeReach(
  client: TelerApiClient,
  item: Item,
  choice: { everyProject: true } | { projectIds: string[] },
  words: RefusalWords
): Promise<Reach> {
  return await inOwnWords(
    openedToCli(
      client.json(item.write, reachSchema, {
        method: 'PUT',
        body: JSON.stringify({ ...item.body, ...choice }),
      })
    ),
    words
  )
}

/**
 * `teler files projects` and `teler connector projects`: in which projects Teler can use an item.
 * It decides what the chats, Agents and pages of a project find, never who can open the item.
 */
async function itemProjects(
  client: TelerApiClient,
  output: Output,
  args: string[],
  usage: string,
  resolveItem: (reference: string, options: FileTargetOptions) => Promise<Item>
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  const projectOption = takeOption(args, '--project')
  const only = takeOption(args, '--only')
  const everyProject = takeFlag(args, '--every-project')
  const confirmed = takeFlag(args, '--yes')
  assertNoFlags(args)
  const reference = args[0]
  if (args.length !== 1 || reference === undefined || (everyProject && only !== undefined)) {
    throw new UsageError(`Usage: teler ${usage}`)
  }
  const references = only === undefined ? undefined : projectReferences(only)
  if (everyProject && !confirmed) {
    throw new CommandError(
      'CONFIRMATION_REQUIRED',
      `Chats, Agents and pages in every project, and in ones created later, will be able to read ${escapeHumanCell(reference)} (for a folder, everything in it, now and later). Who can open it does not change.`,
      'Run it again with --yes to confirm.'
    )
  }
  const organization = lazy(() => resolveOrganizationId(client, organizationOption))
  const projectId = await resolveProjectReference(client, projectOption, organization)
  const item = await resolveItem(reference, { organization, projectId })
  if (references) {
    const projectIds = new Set<string>()
    for (const project of references)
      projectIds.add((await resolveProjectReference(client, project, organization)) ?? project)
    return await useOnlyIn(client, output, item, [...projectIds], confirmed)
  }
  let reach: Reach
  if (everyProject) {
    const { decidingFolder } = await readToChange(client, item)
    reach = await changeReach(client, item, { everyProject: true }, refusals(decidingFolder))
  } else reach = await readReach(client, item)
  if (output.json) return emitJson(output, { ...item.json, ...reach })
  writeReach(output, reach)
}

/** `path` with the project of `--project`, where a managed organization checks the person's role. */
function inProject(path: string, projectId: string | undefined): string {
  return projectId ? `${path}?${new URLSearchParams({ projectId })}` : path
}

function byId(path: string, id: string, projectId: string | undefined): Item {
  const route = inProject(path, projectId)
  return { label: id, json: { id }, read: route, write: route, body: {} }
}

export async function fileProjects(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  await itemProjects(client, output, args, FILE_PROJECTS_USAGE, async (reference, options) => {
    const target = await resolveFileTarget(client, reference, options)
    if (target.kind === 'file')
      return byId(`/api/documents/${target.id}/projects`, target.id, options.projectId)
    const path = '/api/documents/folders/projects'
    const query = new URLSearchParams(target.place)
    if (options.projectId) query.set('projectId', options.projectId)
    return {
      label: escapeHumanCell(target.path),
      json: { path: target.path },
      read: `${path}?${query}`,
      write: inProject(path, options.projectId),
      body: target.place,
    }
  })
}

export async function connectorProjects(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  await itemProjects(client, output, args, CONNECTOR_PROJECTS_USAGE, async (reference, options) => {
    const id = parseControlInput(connectorIdSchema, reference, 'connector ID')
    return byId(`/api/connector/${id}/projects`, id, options.projectId)
  })
}

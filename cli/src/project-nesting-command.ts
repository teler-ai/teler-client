import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { projectCreateResponseSchema } from './data-contract'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'
import { fetchProjects, resolveOrganization } from './project-command'
import { projectTarget } from './project-housekeeping-command'
import {
  assertInside,
  assertNesting,
  clientOf,
  NESTING_REFUSALS,
  requireProject,
} from './project-nesting'
import { inOwnWords } from './refusal-words'
import { PROJECT_ID, PROJECT_SLUG } from './skill-project'

const count = z.number().int().nonnegative()
const countsSchema = z.object({ files: count, connections: count }).passthrough()
const namedCountsSchema = countsSchema.extend({ id: z.string(), name: z.string() })
const readsSchema = z
  .object({
    own: countsSchema,
    client: namedCountsSchema.nullable(),
    inside: z.array(namedCountsSchema),
    everyProject: countsSchema,
  })
  .passthrough()
const previewSchema = z.object({
  gains: countsSchema.extend({ folders: count, memories: count, knowledge: count }),
  gives: countsSchema.extend({ folders: count }),
})
type Preview = z.infer<typeof previewSchema>

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const and = new Intl.ListFormat('en-GB', { type: 'conjunction' })

/** What one project's chats will also read from another; counts of zero are left out. */
function alsoRead(who: string, from: string, counts: Partial<Preview['gains']>): string {
  const { files = 0, folders = 0, connections = 0, memories = 0, knowledge = 0 } = counts
  const parts = [
    files > 0 ? plural(files, 'File') : '',
    folders > 0 ? plural(folders, 'folder') : '',
    connections > 0 ? plural(connections, 'connection') : '',
    memories > 0 ? `${memories} of your memories` : '',
    knowledge > 0 ? plural(knowledge, 'Knowledge entry', 'Knowledge entries') : '',
  ].filter(Boolean)
  return parts.length > 0
    ? `${who} will also read ${and.format(parts)} from ${from}, and what is added there later.\n`
    : `${who} will also read what is added to ${from} later.\n`
}

/** What changes, counted; null when an older server keeps the preview from the CLI. */
async function readPreview(client: TelerApiClient, id: string, clientId: string) {
  const search = new URLSearchParams({ parentProjectId: clientId })
  try {
    return await inOwnWords(
      openedToCli(client.json(`/api/projects/${id}/inside-preview?${search}`, previewSchema)),
      NESTING_REFUSALS
    )
  } catch (error) {
    if (error instanceof ApiError && error.code === 'CLI_NOT_ALLOWED') return null
    throw error
  }
}

function assertReferences(references: readonly string[]): void {
  if (!references.every((value) => PROJECT_ID.test(value) || PROJECT_SLUG.test(value)))
    throw new UsageError('Expected a project ID (prj_…) or slug; `teler project list` shows them')
}

/** Moves a project inside another (its client) or, with null, out of the one it is in. */
async function place(client: TelerApiClient, id: string, parentProjectId: string | null) {
  const { project } = await inOwnWords(
    client.json(`/api/projects/${id}`, projectCreateResponseSchema, {
      method: 'PATCH',
      body: JSON.stringify({ parentProjectId }),
    }),
    NESTING_REFUSALS
  )
  return project
}

/** Without `--yes`, what each project will read of the other's; with it, puts one inside. */
async function putInside(client: TelerApiClient, output: Output, args: string[]) {
  const organizationOption = takeOption(args, '--org')
  const yes = takeFlag(args, '--yes')
  assertNoFlags(args)
  const [reference, holderReference] = args
  if (args.length !== 2 || reference === undefined || holderReference === undefined)
    throw new UsageError(
      'Usage: teler project put-inside <id|slug> <client-id|slug> [--yes] [--org <id>]'
    )
  assertReferences([reference, holderReference])
  const organizationId = await resolveOrganization(client, organizationOption)
  const { projects, nesting } = await fetchProjects(client, organizationId)
  const project = requireProject(projects, reference)
  const holder = requireProject(projects, holderReference)
  if (project.id === holder.id) throw new UsageError('A project cannot go inside itself')
  const holderName = escapeHumanCell(holder.name)
  if (project.parentProjectId === holder.id) {
    if (output.json) return emitJson(output, { project, changed: false })
    return output.write(`${project.id} is already inside ${holderName}.\n`)
  }
  assertNesting(nesting)

  if (yes) {
    const placed = await place(client, project.id, holder.id)
    assertInside(placed, holder)
    if (output.json) return emitJson(output, { project: placed, changed: true })
    return output.write(
      `${placed.id} is now inside ${holderName}. \`teler project take-out ${placed.id}\` takes it out again.\n`
    )
  }

  const preview = await readPreview(client, project.id, holder.id)
  const leaves = clientOf(project, projects) ?? null
  if (output.json)
    return emitJson(output, {
      project: { id: project.id, name: project.name },
      client: { id: holder.id, name: holder.name },
      leaves,
      preview,
      changed: false,
    })
  const name = escapeHumanCell(project.name)
  output.write(`Put ${name} inside ${holderName}?\n`)
  if (leaves)
    output.write(
      `It leaves ${escapeHumanCell(leaves.name)}: neither reads what is in the other any more.\n`
    )
  if (preview) {
    output.write(alsoRead('Its chats', holderName, preview.gains))
    output.write(alsoRead(`Chats in ${holderName}`, name, preview.gives))
  } else {
    output.write(
      `Its chats will also read the Files, connections, Knowledge and your memories in ${holderName}.\n` +
        `Chats in ${holderName} will also read the Files and connections in ${name}.\n` +
        'This Teler server does not show the CLI how many; the Teler app does.\n'
    )
  }
  const inOrganization = organizationOption ? ` --org ${organizationId}` : ''
  output.write(
    `Nothing has changed. To do it: teler project put-inside ${project.id} ${holder.id} --yes${inOrganization}\n`
  )
}

async function takeOut(client: TelerApiClient, output: Output, args: string[]) {
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  const [reference] = args
  if (args.length !== 1 || reference === undefined)
    throw new UsageError('Usage: teler project take-out <id|slug> [--org <id>]')
  assertReferences([reference])
  const organizationId = await resolveOrganization(client, organizationOption)
  const { projects, nesting } = await fetchProjects(client, organizationId)
  const project = requireProject(projects, reference)
  // Taking one out needs no plan, so only a server without projects inside projects is refused.
  if (nesting === undefined) assertNesting(nesting)
  const left = clientOf(project, projects)
  if (!left) {
    if (output.json) return emitJson(output, { project, changed: false })
    return output.write(`${project.id} is not inside another project.\n`)
  }
  const placed = await place(client, project.id, null)
  if (placed.parentProjectId !== null)
    throw new CommandError(
      'PROJECT_NOT_TAKEN_OUT',
      `Teler answered, but project ${project.id} is still inside another one.`,
      '`teler project list` shows where it is.'
    )
  if (output.json) return emitJson(output, { project: placed, changed: true })
  const name = escapeHumanCell(left.name)
  output.write(
    `${placed.id} is no longer inside ${name}. Its chats stop reading what is in ${name}, and chats there stop reading it.\n`
  )
}

/** What a chat in the project reads, counting only what this person can open. */
async function reads(client: TelerApiClient, output: Output, args: string[]) {
  const path = await projectTarget(client, args, 1, 'reads <id|slug>')
  const result = await inOwnWords(openedToCli(client.json(`${path}/reads`, readsSchema)), {
    PROJECT_NOT_FOUND: [
      'This project was not found among those you can see; an archived one must be restored first.',
    ],
    NOT_FOUND: ['This project was not found, or you have no role in it.'],
  })
  if (output.json) return emitJson(output, result)
  const line = (counts: z.infer<typeof countsSchema>, where: string) =>
    output.write(
      `${plural(counts.files, 'File')}\t${plural(counts.connections, 'connection')}\t${where}\n`
    )
  const named = ({ id, name }: { id: string; name: string }) => `${escapeHumanCell(name)} (${id})`
  line(result.own, 'in this project')
  if (result.client) line(result.client, `in ${named(result.client)}, which it is inside`)
  for (const inner of result.inside) line(inner, `in ${named(inner)}, inside it`)
  line(result.everyProject, 'used in every project')
}

/** `teler project put-inside|take-out|reads`: a project inside another one, its client. */
export async function runProjectNestingCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (action === 'put-inside') await putInside(client, output, args)
  else if (action === 'take-out') await takeOut(client, output, args)
  else if (action === 'reads') await reads(client, output, args)
  else return false
  return true
}

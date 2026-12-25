import type { TelerApiClient } from './api'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import type { Output } from './chats'
import { resolveCliOrganizationId } from './chats'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import {
  createProjectInputSchema,
  dataOrganizationIdSchema,
  listProjectsInputSchema,
  projectCreateResponseSchema,
  projectListResponseSchema,
} from './data-contract'
import { UsageError } from './errors'
import {
  assertInside,
  assertNesting,
  type ListedProject,
  NESTING_REFUSALS,
  projectLine,
  requireProject,
} from './project-nesting'
import { inOwnWords } from './refusal-words'

type ProjectScope = 'organization' | 'personal'

export async function resolveOrganization(client: TelerApiClient, option: string | undefined) {
  return parseControlInput(
    dataOrganizationIdSchema,
    await resolveCliOrganizationId(client, option),
    'organization ID'
  )
}

export async function fetchProjects(
  client: TelerApiClient,
  organizationId: string,
  archived = false
) {
  const search = new URLSearchParams({
    organizationId,
    ...(archived ? { status: 'archived' } : {}),
  })
  return await client.json(`/api/projects?${search}`, projectListResponseSchema)
}

export async function listProjects(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  const archived = takeFlag(args, '--archived')
  assertNoFlags(args)
  if (args.length !== 0) {
    throw new UsageError('Usage: teler project list [--archived] [--org <id>]')
  }
  const input = parseControlInput(
    listProjectsInputSchema,
    { organizationId: organizationOption, ...(archived ? { archived } : {}) },
    'project list options'
  )
  const result = await fetchProjects(
    client,
    await resolveOrganization(client, input.organizationId),
    input.archived
  )

  if (output.json) {
    emitJson(output, result)
    return
  }
  if (result.projects.length === 0) {
    return output.write(archived ? 'No archived projects.\n' : 'No projects found.\n')
  }
  for (const project of result.projects) output.write(projectLine(project, result.projects))
}

/**
 * The visible projects with exactly this name and scope; archived ones are not reused. With a
 * `parentProjectId`, only those inside that project; without one, those inside no other come first.
 */
function findProjects(
  projects: readonly ListedProject[],
  wanted: { name: string; scope: ProjectScope; parentProjectId?: string }
) {
  const matches = projects.filter(
    (project) =>
      !project.isArchived &&
      project.scope === wanted.scope &&
      project.name.trim() === wanted.name &&
      (!wanted.parentProjectId || project.parentProjectId === wanted.parentProjectId)
  )
  return matches.sort((a, b) => Number(!!a.parentProjectId) - Number(!!b.parentProjectId))
}

export async function createProject(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  const organizationOption = takeOption(args, '--org')
  const description = takeOption(args, '--description')
  const personal = takeFlag(args, '--personal')
  const ifMissing = takeFlag(args, '--if-missing')
  const inside = takeOption(args, '--inside')
  assertNoFlags(args)
  if (args.length !== 1) {
    throw new UsageError(
      'Usage: teler project create <name> [--inside <id|slug>] [--description <text>] [--personal] [--if-missing] [--org <id>]'
    )
  }
  const input = parseControlInput(
    createProjectInputSchema,
    {
      organizationId: organizationOption,
      name: args[0],
      description,
      scope: personal ? 'personal' : 'organization',
      ifMissing,
      inside,
    },
    'project create options',
    { flags: { inside: '--inside' } }
  )
  const organizationId = await resolveOrganization(client, input.organizationId)
  const list =
    input.ifMissing || input.inside ? await fetchProjects(client, organizationId) : undefined
  const projects = list?.projects ?? []
  let holder: ListedProject | undefined
  if (input.inside) {
    assertNesting(list?.nesting)
    holder = requireProject(projects, input.inside)
    if (personal && holder.scope !== 'personal')
      throw new UsageError(
        'The project it goes inside is shared with the organization, so this one is too: leave out --personal'
      )
  }
  // The two always have the same visibility.
  const scope = holder?.scope ?? input.scope
  if (input.ifMissing) {
    const matches = findProjects(projects, { name: input.name, scope, parentProjectId: holder?.id })
    const existing = matches[0]
    if (existing) {
      if (output.json) {
        emitJson(output, { project: existing, created: false })
        return
      }
      output.write(projectLine(existing, projects))
      if (matches.length > 1) {
        output.write(`${matches.length} projects have this name; showing the first.\n`)
      }
      return
    }
  }
  const body = {
    organizationId,
    name: input.name,
    scope,
    ...(input.description ? { description: input.description } : {}),
    ...(holder ? { parentProjectId: holder.id } : {}),
  }
  const result = await inOwnWords(
    client.json('/api/projects', projectCreateResponseSchema, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
    holder ? NESTING_REFUSALS : {}
  )
  if (holder) assertInside(result.project, holder)

  if (output.json) {
    emitJson(output, input.ifMissing ? { ...result, created: true } : result)
    return
  }
  output.write(projectLine(result.project, projects))
}

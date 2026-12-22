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
import { escapeHumanCell } from './human-cell'

type ProjectScope = 'organization' | 'personal'

async function resolveOrganization(client: TelerApiClient, option: string | undefined) {
  return parseControlInput(
    dataOrganizationIdSchema,
    await resolveCliOrganizationId(client, option),
    'organization ID'
  )
}

async function fetchProjects(client: TelerApiClient, organizationId: string, archived = false) {
  const search = new URLSearchParams({
    organizationId,
    ...(archived ? { status: 'archived' } : {}),
  })
  return await client.json(`/api/projects?${search}`, projectListResponseSchema)
}

function writeProjectLine(output: Output, project: { id: string; name: string }): void {
  output.write(`${escapeHumanCell(project.id)}\t${escapeHumanCell(project.name)}\n`)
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
  for (const project of result.projects) writeProjectLine(output, project)
}

/** The visible projects with exactly this name and scope; archived ones are not reused. */
async function findProjects(
  client: TelerApiClient,
  organizationId: string,
  name: string,
  scope: ProjectScope
) {
  const { projects } = await fetchProjects(client, organizationId)
  return projects.filter(
    (project) => !project.isArchived && project.scope === scope && project.name.trim() === name
  )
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
  assertNoFlags(args)
  if (args.length !== 1) {
    throw new UsageError(
      'Usage: teler project create <name> [--description <text>] [--personal] [--if-missing] [--org <id>]'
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
    },
    'project create options'
  )
  const organizationId = await resolveOrganization(client, input.organizationId)
  if (input.ifMissing) {
    const matches = await findProjects(client, organizationId, input.name, input.scope)
    const existing = matches[0]
    if (existing) {
      if (output.json) {
        emitJson(output, { project: existing, created: false })
        return
      }
      writeProjectLine(output, existing)
      if (matches.length > 1) {
        output.write(`${matches.length} projects have this name; showing the first.\n`)
      }
      return
    }
  }
  const body = {
    organizationId,
    name: input.name,
    scope: input.scope,
    ...(input.description ? { description: input.description } : {}),
  }
  const result = await client.json('/api/projects', projectCreateResponseSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  })

  if (output.json) {
    emitJson(output, input.ifMissing ? { ...result, created: true } : result)
    return
  }
  writeProjectLine(output, result.project)
}

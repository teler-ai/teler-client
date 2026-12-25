import { z } from 'zod'
import type { TelerApiClient } from './api'
import { escapeHumanCell } from './human-cell'
import { resolveCliOrganizationId, type Output } from './chats'
import { runMemoryCommand } from './memory-command'
import { resolveProjectReference } from './project-reference'
import type { ResourceCommand, ResourceKind } from './resource-options'
import { confirmSaved, getSkill, listSkills, skillPath, skillSchema } from './skill-project'

const typeIdSuffix = '[0-9a-hjkmnp-tv-z]{26}'
const idSchemas = {
  skill: z.string().regex(new RegExp(`^skll_${typeIdSuffix}$`)),
  agent: z.string().regex(new RegExp(`^agent_${typeIdSuffix}$`)),
} as const

const agentSchema = z
  .object({
    id: idSchemas.agent,
    name: z.string(),
    label: z.string().optional(),
    scope: z.enum(['personal', 'organization']).optional(),
  })
  .passthrough()
const agentListSchema = z.object({ agents: z.array(agentSchema) })

function emitValue(output: Output, value: unknown): void {
  output.write(`${JSON.stringify(value, null, output.json ? undefined : 2)}\n`)
}

function emitList(
  output: Output,
  kind: 'skill' | 'agent',
  value: { id: string; label?: string; name: string; scope?: string }[]
): void {
  if (output.json) {
    emitValue(output, { [`${kind}s`]: value })
    return
  }
  if (value.length === 0) {
    output.write(`No ${kind}s found.\n`)
    return
  }
  for (const item of value) {
    const label = escapeHumanCell(item.label ?? item.name)
    output.write(`${item.id}\t${label}${item.scope ? `\t${item.scope}` : ''}\n`)
  }
}

async function organizationId(client: TelerApiClient, command: ResourceCommand): Promise<string> {
  return resolveCliOrganizationId(client, command.organizationId)
}

function body(command: ResourceCommand, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...command.body, ...extra })
}

async function listAgents(client: TelerApiClient, organization: string) {
  return client.json(
    `/api/agent?organizationId=${encodeURIComponent(organization)}`,
    agentListSchema
  )
}

/** The project `--project` names, as an ID; undefined without one. */
async function projectOf(
  client: TelerApiClient,
  command: ResourceCommand
): Promise<string | undefined> {
  return resolveProjectReference(client, command.projectRef, () => organizationId(client, command))
}

async function runSkill(client: TelerApiClient, output: Output, command: ResourceCommand) {
  const project = await projectOf(client, command)
  if (command.action === 'list') {
    const result = await listSkills(client, await organizationId(client, command), project)
    return emitList(output, 'skill', result.skills)
  }
  if (command.action === 'get') {
    return emitValue(output, await getSkill(client, command.id ?? '', project))
  }
  if (command.action === 'create') {
    const organization = await organizationId(client, command)
    // An older server would drop projectId and create an entry outside the project: ask first.
    if (project) await listSkills(client, organization, project)
    const created = await client.json(skillPath(undefined, project), skillSchema, {
      method: 'POST',
      body: body(command, {
        organizationId: organization,
        ...(project ? { projectId: project } : {}),
      }),
    })
    return emitValue(output, project ? await confirmSaved(client, created, project) : created)
  }
  // Checked first, so an older server never changes or deletes an entry outside the project.
  if (project) await getSkill(client, command.id ?? '', project)
  if (command.action === 'update') {
    const updated = await client.json(skillPath(command.id ?? '', project), skillSchema, {
      method: 'PUT',
      body: body(command),
    })
    return emitValue(output, project ? await confirmSaved(client, updated, project) : updated)
  }
  await client.request(skillPath(command.id ?? '', project), { method: 'DELETE' })
  emitDeleted(output, 'skill', command.id ?? '')
}

async function runAgent(client: TelerApiClient, output: Output, command: ResourceCommand) {
  if (command.action === 'list') {
    const result = await listAgents(client, await organizationId(client, command))
    return emitList(output, 'agent', result.agents)
  }
  if (command.action === 'get') {
    return emitValue(output, await client.json(`/api/agent/${command.id}`, agentSchema))
  }
  if (command.action === 'create') {
    const created = await client.json('/api/agent', agentSchema, {
      method: 'POST',
      body: body(command, { organizationId: await organizationId(client, command) }),
    })
    return emitValue(output, created)
  }
  if (command.action === 'update') {
    const updated = await client.json(`/api/agent/${command.id}`, agentSchema, {
      method: 'PATCH',
      body: body(command),
    })
    return emitValue(output, updated)
  }
  await client.request(`/api/agent/${command.id}`, { method: 'DELETE' })
  // Deleting archives an Agent: it can be brought back from the Agents page for 30 days.
  if (output.json) emitValue(output, { deleted: true, id: command.id ?? '' })
  else
    output.write(
      `Deleted agent ${command.id ?? ''}. You can restore it from the Agents page for 30 days.\n`
    )
}

function emitDeleted(output: Output, kind: ResourceKind, id: string): void {
  if (output.json) emitValue(output, { deleted: true, id })
  else output.write(`Deleted ${kind} ${id}.\n`)
}

export async function runResourceCommand(
  client: TelerApiClient,
  output: Output,
  command: ResourceCommand
): Promise<void> {
  if (command.kind === 'skill') return runSkill(client, output, command)
  if (command.kind === 'memory') return runMemoryCommand(client, output, command)
  return runAgent(client, output, command)
}

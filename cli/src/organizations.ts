import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags } from './command-args'
import { emitJson } from './command-output'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

/** The sign-in's session; the server adds `organizations` only when asked, and older ones never do. */
export const ME_WITH_ORGANIZATIONS_PATH = '/api/teler-cli/me?include=organizations'

export const organizationSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  role: z.string(),
})

export const organizationsFieldSchema = z.array(organizationSchema).optional()

const organizationsMeSchema = z.object({
  activeOrganizationId: z.string().nullable(),
  organizations: organizationsFieldSchema,
})

/** `Name (org_id)` for the active organization, or null when the names are unknown. */
export function describeActiveOrganization(status: {
  activeOrganizationId: string | null
  organizations?: z.infer<typeof organizationSchema>[]
}): string | null {
  const active = status.organizations?.find(({ id }) => id === status.activeOrganizationId)
  return active ? `${escapeHumanCell(active.name)} (${escapeHumanCell(active.id)})` : null
}

async function listOrganizations(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  assertNoFlags(args)
  if (args.length !== 0) throw new UsageError('Usage: teler org list [--json]')
  const me = await client.json(ME_WITH_ORGANIZATIONS_PATH, organizationsMeSchema)
  if (!me.organizations) {
    throw new CommandError(
      'ORGANIZATIONS_UNSUPPORTED',
      'This Teler server is too old to list organizations.',
      'Update the server, or pass --org <id> with an organization ID you already know.'
    )
  }
  if (output.json) {
    emitJson(output, {
      organizations: me.organizations,
      activeOrganizationId: me.activeOrganizationId,
    })
    return
  }
  if (me.organizations.length === 0) return output.write('No organizations.\n')
  for (const organization of me.organizations) {
    const marker = organization.id === me.activeOrganizationId ? '*' : ' '
    output.write(
      `${marker} ${escapeHumanCell(organization.id)}\t${escapeHumanCell(organization.name)}\t${escapeHumanCell(organization.role)}\n`
    )
  }
}

export async function runOrgCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'org') return false
  if (action !== 'list') throw new UsageError('Unknown org command. Use list.')
  await listOrganizations(args, client, output)
  return true
}

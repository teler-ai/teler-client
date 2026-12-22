import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { ME_WITH_ORGANIZATIONS_PATH, organizationsFieldSchema } from './organizations'

const USAGE = `Usage: teler members [list] [--org <id>] [--json]
       teler members invitations [--org <id>] [--json]
       teler members invite <email> [--org <id>] [--json]
       teler members cancel-invite <invitation-id> [--json]`

const invitationIdSchema = z.string().regex(/^invite_[0-9a-hjkmnp-tv-z]{26}$/)
const emailSchema = z.string().email()

const memberSchema = z
  .object({
    id: z.string(),
    role: z.string(),
    user: z.object({ name: z.string().nullable().optional(), email: z.string() }).passthrough(),
  })
  .passthrough()
const membersSchema = z.object({ members: z.array(memberSchema), total: z.number() }).passthrough()
const invitationSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    role: z.string().nullable(),
    status: z.string(),
    expiresAt: z.string().nullable().optional(),
  })
  .passthrough()

/** The Members page of the organization in the Teler app, where everything else about members happens. */
async function membersPageUrl(client: TelerApiClient, organizationId: string): Promise<string> {
  const me = await client
    .json(ME_WITH_ORGANIZATIONS_PATH, z.object({ organizations: organizationsFieldSchema }))
    .catch(() => null)
  const slug = me?.organizations?.find(({ id }) => id === organizationId)?.slug
  const origin = client.baseUrl.origin
  return slug ? `${origin}/organizations/${encodeURIComponent(slug)}/members` : origin
}

async function listMembers(client: TelerApiClient, output: Output, organizationId: string) {
  const query = new URLSearchParams({ organizationId })
  const listed = await client.json(`/api/auth/organization/list-members?${query}`, membersSchema)
  if (output.json) return emitJson(output, listed)
  for (const member of listed.members) {
    const name = member.user.name ? `${escapeHumanCell(member.user.name)}\t` : ''
    output.write(
      `${escapeHumanCell(member.id)}\t${escapeHumanCell(member.role)}\t${name}${escapeHumanCell(member.user.email)}\n`
    )
  }
  if (listed.total > listed.members.length) {
    output.write(`Showing ${listed.members.length} of ${listed.total}; the Teler app lists all.\n`)
  }
}

/**
 * Invitations someone can still accept: pending and not expired (an expired one stays `pending`).
 * Accepted, cancelled and expired ones are history the app keeps.
 */
async function listInvitations(client: TelerApiClient, output: Output, organizationId: string) {
  const query = new URLSearchParams({ organizationId })
  const all = await client.json(
    `/api/auth/organization/list-invitations?${query}`,
    z.array(invitationSchema)
  )
  const now = Date.now()
  const pending = all.filter(
    (invitation) =>
      invitation.status === 'pending' &&
      !(invitation.expiresAt && Date.parse(invitation.expiresAt) <= now)
  )
  if (output.json) return emitJson(output, { invitations: pending })
  if (pending.length === 0) return output.write('No pending invitations.\n')
  for (const invitation of pending) {
    output.write(
      `${escapeHumanCell(invitation.id)}\t${escapeHumanCell(invitation.role ?? 'member')}\t${escapeHumanCell(invitation.email)}${invitation.expiresAt ? `\texpires ${escapeHumanCell(invitation.expiresAt)}` : ''}\n`
    )
  }
}

/** The refusals that mean "a person does this in the app", in the CLI's own words. */
const IN_APP: Readonly<Record<string, string>> = {
  TELER_CLI_INVITE_OUTSIDE:
    "The CLI invites colleagues on your organization's own email domains only.",
  TELER_CLI_INVITE_ROLE: 'The CLI invites members only.',
}

async function invite(
  client: TelerApiClient,
  output: Output,
  organizationId: string,
  email: string
) {
  try {
    const invitation = await client.json('/api/auth/organization/invite-member', invitationSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId, email, role: 'member' }),
    })
    if (output.json) return emitJson(output, invitation)
    output.write(`Invited ${escapeHumanCell(invitation.email)} as a member (${invitation.id})\n`)
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    const words = error.code ? IN_APP[error.code] : undefined
    // A codeless 403 is Teler's own refusal: no free seat, a plan without a team, or the person is
    // not an owner or admin there. The Members page says which. Any coded refusal keeps its code.
    if (!words && (error.status !== 403 || error.code)) throw error
    const url = await membersPageUrl(client, organizationId)
    throw words
      ? new CommandError(
          error.code ?? '',
          words,
          `Invite them from Members in the Teler app: ${url}`
        )
      : new CommandError(
          'INVITE_REFUSED',
          'Teler refused the invitation: the plan may have no free seat or team, or only owners and admins invite there.',
          `Members in the Teler app shows why: ${url}`
        )
  }
}

async function cancelInvite(client: TelerApiClient, output: Output, invitationId: string) {
  const cancelled = await client
    .json('/api/auth/organization/cancel-invitation', invitationSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invitationId }),
    })
    .catch((error: unknown) => {
      // The server names no organization for an ID it cannot find, so it refuses the organization.
      if (error instanceof ApiError && error.code === 'TELER_CLI_ORGANIZATION_DENIED') {
        throw new CommandError(
          'INVITATION_NOT_FOUND',
          'No invitation with that ID in an organization this sign-in may use.',
          '`teler members invitations` lists the pending ones.'
        )
      }
      throw error
    })
  if (output.json) return emitJson(output, cancelled)
  output.write(`Cancelled the invitation for ${escapeHumanCell(cancelled.email)}\n`)
}

/**
 * `teler members`: the organization's members and invitations, inviting a colleague on its own
 * email domains as a member, and cancelling an invitation. Changing a role, removing a member,
 * invite links and inviting anyone else happen in the Teler app.
 */
export async function runMembersCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'members') return false
  if (action?.startsWith('-')) {
    args.unshift(action)
    return runMembersCommand(group, undefined, args, client, output)
  }
  const organization = action === 'cancel-invite' ? undefined : takeOption(args, '--org')
  assertNoFlags(args)
  if (action === 'cancel-invite') {
    if (args.length !== 1) throw new UsageError(USAGE)
    await cancelInvite(
      client,
      output,
      parseControlInput(invitationIdSchema, args[0], 'invitation ID')
    )
    return true
  }
  const expected = action === 'invite' ? 1 : 0
  if (args.length !== expected) throw new UsageError(USAGE)
  if (action === 'invite') {
    const email = parseControlInput(emailSchema, args[0], 'email address')
    await invite(client, output, await resolveOrganizationId(client, organization), email)
    return true
  }
  if (action !== undefined && action !== 'list' && action !== 'invitations') {
    throw new UsageError(USAGE)
  }
  const organizationId = await resolveOrganizationId(client, organization)
  if (action === 'invitations') await listInvitations(client, output, organizationId)
  else await listMembers(client, output, organizationId)
  return true
}

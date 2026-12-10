import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import {
  MEMBER_PRESET_NAMES,
  MEMBER_PRESETS,
  presetOf,
  type MemberPreset,
} from './agent-access-presets'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import {
  approvalUrl,
  pendingApprovalSchema,
  waitForAgentAccessRequest,
  type AgentAccessRequestStatus,
  type PendingApproval,
} from './agent-access-request'

const organizationIdSchema = z.string().regex(/^org_[0-9a-hjkmnp-tv-z]{26}$/)
const policyMetadata = z.object({
  revision: z.number().int().positive(),
  policy: z.object({
    formatVersion: z.literal(1),
    catalogVersion: z.literal(1),
    default: z.string(),
    // Only the count is emitted; policy selectors and untrusted details stay private.
    rules: z.array(z.unknown()).max(256),
  }),
})
const responseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    organizationId: organizationIdSchema,
    membershipId: z.string().regex(/^member_[0-9a-hjkmnp-tv-z]{26}$/),
    organization: policyMetadata.extend({
      policy: policyMetadata.shape.policy.extend({
        default: z.enum(['permitted', 'approval_required', 'blocked']),
      }),
    }),
    member: policyMetadata.extend({
      policy: policyMetadata.shape.policy.extend({ default: z.enum(['allow', 'ask', 'never']) }),
    }),
  }),
})

function summary(data: z.infer<typeof responseSchema>['data']) {
  const metadata = (value: z.infer<typeof policyMetadata>) => ({
    revision: value.revision,
    default: value.policy.default,
    ruleCount: value.policy.rules.length,
  })
  return {
    organizationId: data.organizationId,
    membershipId: data.membershipId,
    organizationPolicy: metadata(data.organization),
    memberPolicy: { ...metadata(data.member), preset: presetOf(data.member.policy) },
  }
}

/** `--preset`: one the app offers; Allow everything also needs `--yes`, as the app confirms it. */
function takePreset(args: string[]): MemberPreset {
  const preset = takeOption(args, '--preset')
  const confirmed = takeFlag(args, '--yes')
  if (!MEMBER_PRESET_NAMES.includes(preset as MemberPreset))
    throw new UsageError(
      `teler agent-access set requires --preset ${MEMBER_PRESET_NAMES.join('|')}`
    )
  if (preset === 'allow-everything' && !confirmed)
    throw new UsageError(
      'allow-everything lets Agents act without asking you first; pass --yes to set it'
    )
  return preset as MemberPreset
}

/** A request a person declined, let expire, or that Teler refused: nothing changed. */
const UNAPPLIED: Readonly<
  Record<Exclude<AgentAccessRequestStatus['status'], 'pending' | 'applied'>, [string, string]>
> = {
  declined: ['AGENT_ACCESS_REQUEST_DECLINED', 'Nothing was changed.'],
  expired: [
    'AGENT_ACCESS_REQUEST_EXPIRED',
    'Nothing was changed. Run the command again to ask again.',
  ],
  refused: [
    'AGENT_ACCESS_REQUEST_REFUSED',
    'Agent Access changed since you asked, or you can no longer make this change. Check it with `teler agent-access show` and ask again.',
  ],
}

function isPending(
  value: z.infer<typeof responseSchema> | z.infer<typeof pendingApprovalSchema>
): value is z.infer<typeof pendingApprovalSchema> {
  return 'pendingApproval' in value.data
}

function pendingLine(pending: PendingApproval, url: string) {
  const what = pending.scope === 'organization' ? "The organization's Agent Access" : 'Agent Access'
  return `${what} change is waiting for approval in the Teler app; nothing has changed yet.\nApprove it at ${url} before ${pending.expiresAt}.\n`
}

export async function runAgentAccessCommand(
  client: TelerApiClient,
  output: Output,
  action: string | undefined,
  args: string[]
): Promise<void> {
  if (action !== 'show' && action !== 'set') {
    throw new UsageError('Usage: teler agent-access show|set [--org <id>]')
  }
  const suppliedOrganization = takeOption(args, '--org')
  if (suppliedOrganization)
    parseControlInput(organizationIdSchema, suppliedOrganization, 'organization ID')
  const preset = action === 'set' ? takePreset(args) : undefined
  const wait = action === 'set' && takeFlag(args, '--wait')
  assertNoFlags(args)
  if (args.length) throw new UsageError('Unexpected Agent Access arguments')
  const organizationId = parseControlInput(
    organizationIdSchema,
    await resolveOrganizationId(client, suppliedOrganization),
    'organization ID'
  )
  const endpoint = `/api/organization/${organizationId}/agent-access-policy`
  let result = await client.json(endpoint, responseSchema)
  if (result.data.organizationId !== organizationId) {
    throw new ApiError('Teler API returned an invalid response', 502)
  }
  if (preset !== undefined && presetOf(result.data.member.policy) !== preset) {
    const membershipId = result.data.membershipId
    const changed = await client.json(endpoint, z.union([responseSchema, pendingApprovalSchema]), {
      method: 'PATCH',
      // This CLI can wait for a person's approval (HTTP 202); an older one is refused instead.
      headers: { Prefer: 'respond-async' },
      body: JSON.stringify({
        scope: 'member',
        expectedRevision: result.data.member.revision,
        existingChatOverrides: 'preserve',
        policy: { formatVersion: 1, catalogVersion: 1, ...MEMBER_PRESETS[preset] },
      }),
    })
    if (isPending(changed)) {
      // Teler asks a person to approve it in the app; the CLI never decides it.
      const pending = changed.data.pendingApproval
      const url = approvalUrl(client, pending.approvalPath)
      // Printed before any wait, so the person gets the link while the CLI waits.
      if (output.json)
        emitJson(output, {
          status: 'pending_approval',
          requestId: pending.requestId,
          scope: pending.scope,
          expiresAt: pending.expiresAt,
          approvalUrl: url,
        })
      else output.write(pendingLine(pending, url))
      if (!wait) return
      const decided = await waitForAgentAccessRequest(client, organizationId, pending.requestId)
      if (decided.status === 'pending')
        throw new CommandError(
          UNAPPLIED.expired[0],
          'The approval request expired.',
          UNAPPLIED.expired[1]
        )
      if (decided.status !== 'applied') {
        const [code, hint] = UNAPPLIED[decided.status]
        throw new CommandError(code, `The Agent Access change was ${decided.status}.`, hint)
      }
      result = await client.json(endpoint, responseSchema)
    } else result = changed
    if (
      result.data.organizationId !== organizationId ||
      result.data.membershipId !== membershipId
    ) {
      throw new ApiError('Teler API returned an invalid response', 502)
    }
  }
  const value = summary(result.data)
  if (output.json) emitJson(output, value)
  else
    output.write(
      `Agent Access on ${organizationId}: member preset ${value.memberPolicy.preset}, default ${value.memberPolicy.default}, revision ${value.memberPolicy.revision}, ${value.memberPolicy.ruleCount} rules; organization ${value.organizationPolicy.default}.\n`
    )
}

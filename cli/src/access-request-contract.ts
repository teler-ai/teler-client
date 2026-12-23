import { z } from 'zod'
import { escapeHumanCell } from './human-cell'

export const accessRequestIdSchema = z.string().regex(/^access_req_[0-9a-hjkmnp-tv-z]{26}$/)

/** The answers Teler takes when a request is declined, as the CLI spells them. */
export const DECLINE_REASONS = {
  'not-needed': 'not_needed',
  sensitive: 'sensitive',
  'ask-for-summary': 'ask_for_summary',
  'not-now': 'not_now',
} as const

const personSchema = z
  .object({ userId: z.string(), name: z.string().nullable().optional() })
  .passthrough()

/** One access request as Teler shows it; unknown fields are kept for --json. */
export const accessRequestSchema = z
  .object({
    id: accessRequestIdSchema,
    organizationId: z.string(),
    group: z
      .object({
        kind: z.string(),
        id: z.string(),
        owner: personSchema.optional(),
        connectionName: z.string().nullable().optional(),
        restrictedCount: z.number().optional(),
      })
      .passthrough(),
    requester: personSchema,
    origin: z
      .object({
        kind: z.string(),
        title: z.string().nullable().optional(),
        discordChannel: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
    reason: z.string(),
    status: z.string(),
    createdAt: z.string(),
    decidedAt: z.string().nullable().optional(),
    decidedBy: personSchema.nullable().optional(),
    /** `system` when nobody answered: they got access another way. */
    decisionSource: z.string().optional(),
    declineReason: z.string().nullable().optional(),
    grantedCount: z.number().optional(),
  })
  .passthrough()
export type AccessRequest = z.infer<typeof accessRequestSchema>

/** What the person who answers sees: the request and the items it would give. */
export const accessReviewSchema = accessRequestSchema.extend({
  items: z.array(
    z
      .object({
        id: z.string(),
        kind: z.string(),
        name: z.string(),
        rowCount: z.number().nullable().optional(),
      })
      .passthrough()
  ),
})
export type AccessReview = z.infer<typeof accessReviewSchema>

export const accessActivitySchema = z
  .object({
    pending: z.array(accessRequestSchema),
    latestDecision: accessRequestSchema.nullable(),
    answered: z.array(accessRequestSchema),
  })
  .passthrough()

export const meSchema = z
  .object({
    user: z.object({ id: z.string() }).passthrough(),
    activeOrganizationId: z.string().nullable(),
  })
  .passthrough()

/** A chat is the one kind the CLI gives, with the roles of a chat's share list. */
export function cliRoles(request: AccessRequest): ('view' | 'collaborate')[] {
  return request.group.kind === 'chat' ? ['view', 'collaborate'] : []
}

function name(person: { name?: string | null } | null | undefined, fallback: string): string {
  return escapeHumanCell(person?.name?.trim() || fallback)
}

/** What is asked for, in a few words. */
export function asksFor(request: AccessRequest): string {
  const { group } = request
  switch (group.kind) {
    case 'chat':
      return request.origin?.title
        ? `the chat "${escapeHumanCell(request.origin.title)}"`
        : `a chat of ${name(group.owner, 'yours')}`
    case 'connector':
      return `tables of ${group.connectionName ? escapeHumanCell(group.connectionName) : 'a connection'}`
    case 'personal_files':
      return `personal Files of ${name(group.owner, 'a member')}`
    case 'organization_files':
      return `organization Files uploaded by ${name(group.owner, 'a member')}`
    default:
      return escapeHumanCell(group.kind)
  }
}

export function requesterName(request: AccessRequest): string {
  return name(request.requester, request.requester.userId)
}

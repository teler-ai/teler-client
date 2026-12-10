import { z } from 'zod'
import { resolveApiUrl, type TelerApiClient } from './api'
import { ApiError } from './errors'

const requestIdSchema = z.string().regex(/^setupchg_[0-9a-hjkmnp-tv-z]{26}$/)
const scopeSchema = z.enum(['member', 'organization'])
// A path in the app, never another origin.
const approvalPathSchema = z
  .string()
  .max(200)
  .regex(/^\/[A-Za-z0-9/_-]+$/)

/**
 * Teler's answer to an Agent Access change the CLI may not make alone (HTTP 202): nothing changed,
 * and a person approves it in the Teler app.
 */
export const pendingApprovalSchema = z.object({
  success: z.literal(true),
  data: z.object({
    pendingApproval: z.object({
      requestId: requestIdSchema,
      scope: scopeSchema,
      expiresAt: z.iso.datetime({ offset: true }),
      approvalPath: approvalPathSchema,
    }),
  }),
})
export type PendingApproval = z.infer<typeof pendingApprovalSchema>['data']['pendingApproval']

const statusSchema = z.object({
  success: z.literal(true),
  data: z.object({
    requestId: requestIdSchema,
    scope: scopeSchema,
    status: z.enum(['pending', 'applied', 'declined', 'expired', 'refused']),
    expiresAt: z.iso.datetime({ offset: true }),
    revision: z.number().int().positive().nullable(),
    approvalPath: approvalPathSchema,
  }),
})
export type AgentAccessRequestStatus = z.infer<typeof statusSchema>['data']

/** Where the person approves it: the app page on the configured Teler origin. */
export function approvalUrl(client: TelerApiClient, path: string): string {
  return resolveApiUrl(client.baseUrl, path)
}

export async function readAgentAccessRequest(
  client: TelerApiClient,
  organizationId: string,
  requestId: string
): Promise<AgentAccessRequestStatus> {
  const result = await client.json(
    `/api/organization/${organizationId}/agent-access-policy/requests/${requestId}`,
    statusSchema
  )
  if (result.data.requestId !== requestId) {
    throw new ApiError('Teler API returned an invalid response', 502)
  }
  return result.data
}

export interface WaitOptions {
  intervalMs?: number
  sleep?: (milliseconds: number) => Promise<void>
  now?: () => number
}

/**
 * Reads the request until a person decides it in the app or its deadline passes. The status is
 * redacted: it says what happened, never the policy.
 */
export async function waitForAgentAccessRequest(
  client: TelerApiClient,
  organizationId: string,
  requestId: string,
  options: WaitOptions = {}
): Promise<AgentAccessRequestStatus> {
  const intervalMs = options.intervalMs ?? 3_000
  const sleep = options.sleep ?? ((milliseconds) => Bun.sleep(milliseconds))
  const now = options.now ?? Date.now
  for (;;) {
    const current = await readAgentAccessRequest(client, organizationId, requestId)
    if (current.status !== 'pending') return current
    // One more read after the deadline lets Teler say it expired; a clock far off stops here.
    const left = new Date(current.expiresAt).getTime() - now()
    if (left < -60_000) return current
    await sleep(Math.max(0, Math.min(intervalMs, left + 1_000)))
  }
}

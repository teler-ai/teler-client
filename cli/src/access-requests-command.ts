import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { inOwnWords, type RefusalWords } from './refusal-words'
import {
  DECLINE_REASONS,
  accessActivitySchema,
  accessRequestIdSchema,
  accessRequestSchema,
  accessReviewSchema,
  asksFor,
  cliRoles,
  meSchema,
  requesterName,
  type AccessRequest,
  type AccessReview,
} from './access-request-contract'

const USAGE = [
  'Usage: teler access-requests [list] [--org <id>]',
  '       teler access-requests show <request-id> [--org <id>]',
  '       teler access-requests give <request-id> [--view|--edit] [--org <id>]',
  `       teler access-requests decline <request-id> [--reason ${Object.keys(DECLINE_REASONS).join('|')}] [--org <id>]`,
].join('\n')

const REFUSALS: RefusalWords = {
  ACCESS_REQUEST_NOT_FOUND: [
    'This access request was not found in that organization, or it was withdrawn.',
    '`teler access-requests` lists the ones you can see; --org picks another organization.',
  ],
  ACCESS_DENIED: ['Only the person who can give this access answers the request.'],
  ALREADY_DECIDED: ['This request was already answered.'],
  GIVE_IN_APP: [
    'Tables and Files are given in the Teler app, where you pick what to give.',
    'Answer it on Home in the Teler app, or decline it with `teler access-requests decline`.',
  ],
  INVALID_SELECTION: ['This chat can no longer be given, or it is already shared with them.'],
}

/** One organization for the whole command, and the signed-in person to tell their own requests. */
async function scope(client: TelerApiClient, organization: string | undefined) {
  const me = await client.json('/api/teler-cli/me', meSchema)
  const organizationId = organization ?? me.activeOrganizationId
  if (!organizationId) throw new Error('No active organization; pass --org <organization-id>')
  return { userId: me.user.id, query: new URLSearchParams({ organizationId }) }
}

function line(request: AccessRequest, mine: boolean): string {
  const who = mine ? 'you asked' : requesterName(request)
  return `${request.id}\t${escapeHumanCell(request.status)}\t${who}\t${asksFor(request)}\t${request.createdAt}\n`
}

async function list(client: TelerApiClient, output: Output, organization?: string) {
  const { userId, query } = await scope(client, organization)
  const activity = await client.json(`/api/access/activity?${query}`, accessActivitySchema)
  const mine = (request: AccessRequest) => request.requester.userId === userId
  const waiting = activity.pending.filter((request) => !mine(request))
  const asked = activity.pending.filter(mine)
  if (output.json)
    return emitJson(output, {
      waiting,
      asked,
      latestDecision: activity.latestDecision,
      answered: activity.answered,
    })
  if (waiting.length === 0) output.write('No access request waits for your answer.\n')
  else output.write('Waiting for your answer:\n')
  for (const request of waiting) output.write(line(request, false))
  if (asked.length > 0) output.write('Your requests:\n')
  for (const request of asked) output.write(line(request, true))
  if (activity.latestDecision)
    output.write(`Latest answer to you:\n${line(activity.latestDecision, true)}`)
  if (waiting.length > 0)
    output.write('`teler access-requests show <request-id>` shows one and how to answer it.\n')
}

/** The review for whoever answers, or the plain request for the person who asked. */
async function read(
  client: TelerApiClient,
  id: string,
  query: URLSearchParams
): Promise<{ request: AccessRequest; items: AccessReview['items'] | null }> {
  try {
    const review = await client.json(
      `/api/access/requests/${id}/review?${query}`,
      accessReviewSchema
    )
    return { request: review, items: review.items }
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'ACCESS_DENIED') throw error
    const path = `/api/access/requests/${id}?${query}`
    return { request: await client.json(path, accessRequestSchema), items: null }
  }
}

async function show(client: TelerApiClient, output: Output, id: string, organization?: string) {
  const { userId, query } = await scope(client, organization)
  const { request, items } = await inOwnWords(read(client, id, query), REFUSALS)
  const answerable = items !== null && request.status === 'pending'
  const roles = answerable ? cliRoles(request) : []
  const answerUrl = `${client.baseUrl.origin}/home`
  if (output.json) return emitJson(output, { ...request, cliRoles: roles, answerUrl })
  const mine = request.requester.userId === userId
  output.write(`${request.id}\t${escapeHumanCell(request.status)}\n`)
  output.write(`From: ${mine ? 'you' : requesterName(request)}\n`)
  output.write(`For: ${asksFor(request)}\n`)
  if (request.origin?.discordChannel)
    output.write(`Started in: #${escapeHumanCell(request.origin.discordChannel)}\n`)
  if (request.reason.trim()) output.write(`Reason: ${escapeHumanCell(request.reason)}\n`)
  output.write(`Asked: ${request.createdAt}\n`)
  for (const item of items ?? []) {
    const rows = item.rowCount == null ? '' : `\t${item.rowCount} rows`
    output.write(
      `  ${item.id}\t${escapeHumanCell(item.kind)}\t${escapeHumanCell(item.name)}${rows}\n`
    )
  }
  if (!answerable) return
  if (roles.length > 0)
    output.write(
      `Give: teler access-requests give ${request.id} (they can view it; --edit lets them write too)\n`
    )
  else output.write(`Give in the Teler app, where you pick what to give: ${answerUrl}\n`)
  output.write(`Decline: teler access-requests decline ${request.id}\n`)
}

const decidedSchema = accessRequestSchema

/** They got access another way: Teler itself settled the request as given, and they still have it. */
function hasAccessAnyway({ status, decisionSource, group }: AccessRequest): boolean {
  return status === 'given' && decisionSource === 'system' && !group.restrictedCount
}

/** Where the owner of a chat sees who reads it; other kinds are managed in the app. */
function sharesHint({ group }: AccessRequest): string | undefined {
  return group.kind === 'chat'
    ? `\`teler chat shares ${escapeHumanCell(group.id)}\` lists the people it is shared with by name; a chat open to the whole organization has more readers.`
    : undefined
}

function writeHasAccess(output: Output, request: AccessRequest): void {
  if (output.json) return emitJson(output, request)
  const hint = sharesHint(request)
  output.write(
    `${requesterName(request)} already has access to ${asksFor(request)}; what they can do did not change.\n` +
      (hint ? `${hint}\n` : '')
  )
}

async function give(
  client: TelerApiClient,
  output: Output,
  id: string,
  edit: boolean,
  organization?: string
) {
  const { query } = await scope(client, organization)
  const review = await inOwnWords(
    client.json(`/api/access/requests/${id}/review?${query}`, accessReviewSchema),
    REFUSALS
  )
  // Reading it settles it when they already have access, so this is where that usually shows.
  if (hasAccessAnyway(review)) return writeHasAccess(output, review)
  // A given request lists no items, and Teler refuses a give without any as malformed.
  if (review.status !== 'pending')
    throw new CommandError('ALREADY_DECIDED', 'This request was already answered.')
  if (cliRoles(review).length === 0)
    throw new CommandError(
      'GIVE_IN_APP',
      'Tables and Files are given in the Teler app, where you pick what to give.',
      `Answer it on Home in the Teler app (${client.baseUrl.origin}/home), or decline it with \`teler access-requests decline ${id}\`.`
    )
  const permission = edit ? 'collaborate' : 'view'
  const decided = await inOwnWords(
    client.json(`/api/access/requests/${id}/decide?${query}`, decidedSchema, {
      method: 'POST',
      body: JSON.stringify({
        decision: 'given',
        itemIds: review.items.map((item) => item.id),
        permission,
      }),
    }),
    REFUSALS
  )
  if (hasAccessAnyway(decided)) return writeHasAccess(output, decided)
  if (output.json) return emitJson(output, { ...decided, permission })
  output.write(
    `Gave ${requesterName(decided)} ${asksFor(decided)}: they can ${edit ? 'view and write in' : 'view'} it.\n`
  )
}

/** Declines it; when it is no longer waiting because they have access, the request as it is now. */
async function sendDecline(
  client: TelerApiClient,
  id: string,
  query: URLSearchParams,
  reason: string | null
): Promise<AccessRequest> {
  const path = `/api/access/requests/${id}`
  try {
    return await client.json(`${path}/decide?${query}`, decidedSchema, {
      method: 'POST',
      body: JSON.stringify({ decision: 'declined', reason }),
    })
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'ALREADY_DECIDED') throw error
    const current = await client.json(`${path}?${query}`, accessRequestSchema).catch(() => null)
    if (current && hasAccessAnyway(current)) return current
    throw error
  }
}

async function decline(
  client: TelerApiClient,
  output: Output,
  id: string,
  reason: string | null,
  organization?: string
) {
  const { query } = await scope(client, organization)
  const decided = await inOwnWords(sendDecline(client, id, query, reason), REFUSALS)
  if (hasAccessAnyway(decided))
    throw new CommandError(
      'ALREADY_HAS_ACCESS',
      `Nothing was declined: ${requesterName(decided)} already has access to ${asksFor(decided)}.`,
      sharesHint(decided)
    )
  if (output.json) return emitJson(output, decided)
  output.write(`Declined ${requesterName(decided)}'s request for ${asksFor(decided)}.\n`)
}

function parseReason(raw: string): string {
  const key = raw.replaceAll('_', '-')
  const reason = z.enum(Object.keys(DECLINE_REASONS) as [string, ...string[]]).safeParse(key)
  if (!reason.success)
    throw new UsageError(`--reason must be one of ${Object.keys(DECLINE_REASONS).join(', ')}`)
  return DECLINE_REASONS[reason.data as keyof typeof DECLINE_REASONS]
}

/**
 * `teler access-requests`: the requests a colleague made for something of the member's (a chat,
 * a connection's tables, Files) and the member's own, as Home lists them in the app. The member
 * declines any request and gives a chat, as `teler chat share` does; tables and Files are given in
 * the app, where the member picks them.
 */
export async function runAccessRequestsCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'access-requests') return false
  if (action !== undefined && action.startsWith('-')) args.unshift(action)
  const verb = action === undefined || action.startsWith('-') ? 'list' : action
  if (!['list', 'show', 'give', 'decline'].includes(verb)) throw new UsageError(USAGE)
  const organization = takeOption(args, '--org')
  const edit = verb === 'give' && takeFlag(args, '--edit')
  const view = verb === 'give' && takeFlag(args, '--view')
  if (edit && view) throw new UsageError('Pass --view or --edit, not both')
  const reason = verb === 'decline' ? takeOption(args, '--reason') : undefined
  assertNoFlags(args)
  if (verb === 'list') {
    if (args.length !== 0) throw new UsageError(USAGE)
    await list(client, output, organization)
    return true
  }
  if (args.length !== 1) throw new UsageError(USAGE)
  const id = parseControlInput(accessRequestIdSchema, args[0], 'access request ID')
  if (verb === 'show') await show(client, output, id, organization)
  else if (verb === 'give') await give(client, output, id, edit, organization)
  else
    await decline(
      client,
      output,
      id,
      reason === undefined ? null : parseReason(reason),
      organization
    )
  return true
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { ApiError, CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { inOwnWords, type RefusalWords } from './refusal-words'

const ID = '[0-9a-hjkmnp-tv-z]{26}'
const NOTICE_ID = new RegExp(`^notif_${ID}$`)
const SKILL_ID = new RegExp(`^skll_${ID}$`)

const KNOWLEDGE_REFUSALS: RefusalWords = {
  SKILL_NOT_FOUND: [
    'This Knowledge entry was not found among those you can see.',
    '`teler skill list` shows them.',
  ],
  INVALID_SCOPE: [
    'Only a personal entry that belongs to no project can be sent to the organization.',
  ],
  ACCESS_DENIED: ['Only the owner of a personal Knowledge entry can send it for review.'],
  SKILL_EXISTS: [
    'The organization already has a Knowledge entry with this name.',
    'It may be your own copy waiting for review; otherwise rename yours.',
  ],
  KNOWLEDGE_RUN_CEILING_REACHED: [
    'The organization already holds as many Knowledge entries as one run can carry (256).',
    'One has to be removed before another is added.',
  ],
  ADMIN_REQUIRED: [
    'Only an owner or admin can turn a Knowledge entry off or on for everyone.',
    'Leave out --everyone to change it for yourself.',
  ],
}

/**
 * What each switch changed. The personal and the organization-wide switch-off are separate, and
 * an entry is used only when neither is set, so turning one back on does not promise the other.
 */
const TOGGLED: Record<string, string> = {
  'disable:personal': 'Turned {id} off for you.',
  'disable:organization': 'Turned {id} off for everyone in the organization.',
  'enable:personal':
    'Removed your own switch-off for {id}. If an owner or admin turned it off for everyone, it stays off.',
  'enable:organization':
    'Removed the organization-wide switch-off for {id}. Someone who turned it off for themselves still has it off.',
}

/** `teler notifications read <id>` and `read-all`: mark the person's own notices read. */
async function markRead(client: TelerApiClient, output: Output, action: string, args: string[]) {
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  const one = action === 'read'
  const id = args[0] ?? ''
  if (args.length !== (one ? 1 : 0)) {
    throw new UsageError(
      one
        ? 'Usage: teler notifications read <notification-id> [--org <id>]'
        : 'Usage: teler notifications read-all [--org <id>]'
    )
  }
  if (one && !NOTICE_ID.test(id)) {
    throw new UsageError('Expected a notification ID (notif_…); `teler notifications` lists them')
  }
  const organizationId = await resolveOrganizationId(client, organizationOption)
  const query = new URLSearchParams({ organizationId })
  if (one) {
    try {
      await client.request(`/api/notifications/${id}/read?${query}`, { method: 'POST' })
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error
      throw new CommandError(
        'NOTIFICATION_NOT_FOUND',
        'This notification was not found among yours in this organization.',
        'Pass --org <id> for another organization; `teler notifications --all` lists them.'
      )
    }
    if (output.json) emitJson(output, { id, read: true })
    else output.write(`Marked ${id} read.\n`)
    return
  }
  const { updated } = await client.json(
    `/api/notifications/read-all?${query}`,
    z.object({ updated: z.number() }),
    { method: 'POST' }
  )
  if (output.json) emitJson(output, { organizationId, updated })
  else output.write(updated === 0 ? 'Nothing was unread.\n' : `Marked ${updated} read.\n`)
}

function skillId(args: string[], usage: string): string {
  const id = args[0] ?? ''
  if (args.length !== 1) throw new UsageError(`Usage: teler skill ${usage}`)
  if (!SKILL_ID.test(id)) {
    throw new UsageError('Expected a Knowledge entry ID (skll_…); `teler skill list` shows them')
  }
  return id
}

/** Sends the person's own entry to the organization; an owner or admin reviews it in the app. */
async function submit(client: TelerApiClient, output: Output, args: string[]) {
  assertNoFlags(args)
  const id = skillId(args, 'submit <skill-id>')
  const copy = await inOwnWords(
    client.json(
      `/api/skills/${id}/copy-to-org`,
      z.object({ id: z.string(), label: z.string().optional() }).passthrough(),
      { method: 'POST' }
    ),
    KNOWLEDGE_REFUSALS
  )
  if (output.json) return emitJson(output, copy)
  output.write(
    `Sent ${escapeHumanCell(copy.label ?? id)} for review as ${copy.id}. An owner or admin approves it in the Teler app; your own entry stays as it is.\n`
  )
}

/** Turns an entry off or back on: for the person, or with --everyone for the organization. */
async function toggle(client: TelerApiClient, output: Output, action: string, args: string[]) {
  const everyone = takeFlag(args, '--everyone')
  const confirmed = takeFlag(args, '--yes')
  assertNoFlags(args)
  const id = skillId(args, `${action} <skill-id> [--everyone --yes]`)
  if (everyone && !confirmed) {
    throw new UsageError(
      `--everyone turns this entry ${action === 'disable' ? 'off' : 'on'} for the whole organization; pass --yes to confirm.`
    )
  }
  const disable = action === 'disable'
  await inOwnWords(
    client.request(
      `/api/skills/${id}/disable${!disable && everyone ? '?orgWide=true' : ''}`,
      disable
        ? { method: 'POST', body: JSON.stringify({ orgWide: everyone }) }
        : { method: 'DELETE' }
    ),
    {
      ...KNOWLEDGE_REFUSALS,
      ACCESS_DENIED: ['You are not a member of the organization this entry belongs to.'],
    }
  )
  const scope = everyone ? 'organization' : 'personal'
  if (output.json) return emitJson(output, { id, change: disable ? 'off' : 'on', scope })
  output.write(`${TOGGLED[`${action}:${scope}`]?.replace('{id}', id) ?? id}\n`)
}

/**
 * `teler notifications read|read-all` and `teler skill submit|disable|enable`. Approving or
 * rejecting an entry sent for review stays in the Teler app.
 */
export async function runUpkeepCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group === 'notifications' && (action === 'read' || action === 'read-all')) {
    await markRead(client, output, action, args)
  } else if (group === 'skill' && action === 'submit') {
    await submit(client, output, args)
  } else if (group === 'skill' && (action === 'disable' || action === 'enable')) {
    await toggle(client, output, action, args)
  } else return false
  return true
}

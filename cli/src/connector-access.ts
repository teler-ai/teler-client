import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { inOwnWords } from './refusal-words'

export const CONNECTOR_ACCESS_USAGE = `Usage: teler connector access <connector-id> [--json]
       teler connector access <connector-id> --eligible [--json]
       teler connector access <connector-id> --scope <private|org> [--yes] [--json]
       teler connector access <connector-id> --add <user-id> [--json]
       teler connector access <connector-id> --remove <user-id> [--json]
       teler connector access <connector-id> --refresh [--json]`

const userIdSchema = z.string().regex(/^user_[0-9a-hjkmnp-tv-z]{26}$/)
const personSchema = z.object({ userId: z.string(), name: z.string().nullable() }).passthrough()
const accessSchema = z
  .object({
    scope: z.string(),
    members: z.array(personSchema.extend({ role: z.string().optional() })),
    affectedMembers: z.array(personSchema).optional(),
    canEdit: z.boolean().optional(),
  })
  .passthrough()

function post(body?: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }
}

function writePeople(output: Output, people: readonly z.infer<typeof personSchema>[]) {
  for (const person of people) {
    const role = typeof person.role === 'string' ? `\t${escapeHumanCell(person.role)}` : ''
    output.write(`${person.userId}${role}\t${escapeHumanCell(person.name ?? '')}\n`)
  }
}

/**
 * `teler connector access`: who may use a connection, as its Access dialog shows it. Its owner
 * shares it with the organization or makes it private again, and adds or removes one person.
 * Sharing it with everyone, or making it private when people lose access, needs --yes.
 */
export async function connectorAccess(
  client: TelerApiClient,
  output: Output,
  connectorId: string,
  args: string[]
): Promise<void> {
  await inOwnWords(changeAccess(client, output, connectorId, args), {
    NOT_CONNECTOR_OWNER: [
      'Only the owner of this connection changes who may use it.',
      `\`teler connector access ${connectorId}\` shows who may use it now.`,
    ],
  })
}

async function changeAccess(
  client: TelerApiClient,
  output: Output,
  connectorId: string,
  args: string[]
): Promise<void> {
  const base = `/api/connector/${connectorId}/access`
  const scope = takeOption(args, '--scope')
  const add = takeOption(args, '--add')
  const remove = takeOption(args, '--remove')
  const eligible = takeFlag(args, '--eligible')
  const refresh = takeFlag(args, '--refresh')
  const yes = takeFlag(args, '--yes')
  assertNoFlags(args)
  const chosen = [scope, add, remove, eligible || undefined, refresh || undefined].filter(
    (value) => value !== undefined
  )
  if (args.length > 0 || chosen.length > 1) throw new UsageError(CONNECTOR_ACCESS_USAGE)

  if (eligible) {
    const listed = await client.json(
      `${base}/eligible`,
      z.object({ members: z.array(personSchema) })
    )
    if (output.json) return emitJson(output, listed)
    if (listed.members.length === 0) return output.write('Everyone eligible already has access.\n')
    return writePeople(output, listed.members)
  }
  if (add || remove) {
    const userId = parseControlInput(userIdSchema, add ?? remove, 'user ID')
    const result = add
      ? await client.json(`${base}/add`, z.object({ granted: z.boolean() }), post({ userId }))
      : await client.json(`${base}/${userId}`, z.object({ removed: z.boolean() }), {
          method: 'DELETE',
        })
    if (output.json) return emitJson(output, result)
    const changed = 'granted' in result ? result.granted : result.removed
    return output.write(
      add
        ? changed
          ? `${userId} may now use this connection.\n`
          : `${userId} already had access.\n`
        : changed
          ? `${userId} no longer has access.\n`
          : `${userId} had no access to remove.\n`
    )
  }
  if (refresh) {
    const result = await client.json(
      `${base}/refresh`,
      z.object({ addedMembers: z.array(z.string()) }),
      post()
    )
    if (output.json) return emitJson(output, result)
    return output.write(`Gave access to ${result.addedMembers.length} more member(s).\n`)
  }
  const access = await client.json(base, accessSchema)
  if (scope === undefined) {
    if (output.json) return emitJson(output, access)
    output.write(
      `${access.scope === 'org' ? 'Shared with the organization' : 'Private'}${access.canEdit === false ? ' (only its owner changes this)' : ''}\n`
    )
    return writePeople(output, access.members)
  }
  if (scope !== 'private' && scope !== 'org') throw new UsageError(CONNECTOR_ACCESS_USAGE)
  const losing = scope === 'private' ? (access.affectedMembers ?? []) : []
  if (scope === 'org' && access.scope !== 'org' && !yes) {
    throw new CommandError(
      'CONFIRMATION_REQUIRED',
      'Sharing this connection lets every member of the organization use its data.',
      'Run it again with --yes to confirm.'
    )
  }
  if (losing.length > 0 && !yes) {
    throw new CommandError(
      'CONFIRMATION_REQUIRED',
      `Making this connection private takes access from ${losing.length} member(s): ${losing
        .map((person) => escapeHumanCell(person.name ?? person.userId))
        .join(', ')}.`,
      'Run it again with --yes to confirm.'
    )
  }
  const changed = await client.json(
    base,
    z.object({ scope: z.string(), removedMembers: z.array(z.string()) }).passthrough(),
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scope,
        ...(scope === 'private'
          ? { expectedAffectedMemberIds: losing.map((person) => person.userId) }
          : {}),
      }),
    }
  )
  if (output.json) return emitJson(output, changed)
  output.write(
    changed.scope === 'org'
      ? `Shared with the organization. \`teler connector access ${connectorId} --refresh\` gives its current members access.\n`
      : `Private now; ${changed.removedMembers.length} member(s) lost access.\n`
  )
}

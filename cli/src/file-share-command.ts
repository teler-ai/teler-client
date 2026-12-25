import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { ApiError, CommandError, UsageError } from './errors'
import { resolveFileId } from './file-target'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'
import { lazy, resolveProjectReference } from './project-reference'
import { inOwnWords, MANAGED_REFUSALS, type RefusalWords } from './refusal-words'

const OPTIONS = '[--project <id|slug>] [--org <id>] [--json]'
export const FILE_SHARES_USAGE = `files shares <path|file-id> ${OPTIONS}`
export const FILE_SHARE_USAGE = `files share <path|file-id> <email|user-id> ${OPTIONS}`
export const FILE_UNSHARE_USAGE = `files unshare <path|file-id> <user-id> ${OPTIONS}`

const userIdSchema = z.string().regex(/^user_[0-9a-hjkmnp-tv-z]{26}$/)
const emailSchema = z.string().email()
const grantsSchema = z.array(z.looseObject({ userId: z.string(), role: z.string() }))
const sharedSchema = z.object({
  success: z.literal(true),
  /** What the person can do now: more than a viewer when they already could. */
  role: z.string().optional(),
  alreadyShared: z.boolean().optional(),
})
const memberSchema = z.object({
  userId: z.string(),
  user: z.object({ email: z.string(), name: z.string().nullable().optional() }),
})
const membersSchema = z.object({ members: z.array(memberSchema), total: z.number() })
type Member = z.infer<typeof memberSchema>

const REFUSALS: RefusalWords = {
  ...MANAGED_REFUSALS,
  DOCUMENT_NOT_FOUND: ['This File was not found among those you can read.'],
  ACCESS_DENIED: ['You cannot change who this File is shared with.'],
  FILE_SHARE_IN_APP: [
    'The CLI changes who can read only your own personal Files, not folders or organization Files.',
    'Use the Teler app for the rest.',
  ],
  GRANT_NOT_FOUND: [
    'This File is not shared with that person.',
    '`teler files shares` lists who it is shared with.',
  ],
}
const SHARE_REFUSALS: RefusalWords = {
  ...REFUSALS,
  ACCESS_DENIED: [
    'You cannot share this File with that person: only active members of its organization can be given one.',
    '`teler members list` shows who is in the organization.',
  ],
}
const UNSHARE_REFUSALS: RefusalWords = {
  ...REFUSALS,
  FILE_SHARE_IN_APP: [
    'The CLI takes back only read access to a personal File of your own: this is not one, or the person can do more than read it.',
    '`teler files shares` shows the role each person has; change it in the Teler app.',
  ],
}

/** The organization's members: all of them, or those up to the first one `found` accepts. */
async function readMembers(
  client: TelerApiClient,
  organizationId: string,
  found: (member: Member) => boolean = () => false
): Promise<Member[]> {
  const members: Member[] = []
  for (;;) {
    const query = new URLSearchParams({
      organizationId,
      sortBy: 'createdAt',
      offset: String(members.length),
    })
    const page = await client.json(`/api/auth/organization/list-members?${query}`, membersSchema)
    members.push(...page.members)
    if (page.members.length === 0 || members.length >= page.total || page.members.some(found))
      return members
  }
}

/** The user ID of the colleague an email address or a `user_…` ID names. */
async function resolvePerson(
  client: TelerApiClient,
  person: string,
  organization: () => Promise<string>
): Promise<string> {
  if (userIdSchema.safeParse(person).success) return person
  const wanted = person.toLowerCase()
  const isPerson = ({ user }: Member) => user.email.toLowerCase() === wanted
  const members = await inOwnWords(readMembers(client, await organization(), isPerson), {
    FORBIDDEN: [
      'You cannot look members up by email address in this organization.',
      'Name the person by their user ID (user_…), or share the File in the Teler app.',
    ],
  })
  const member = members.find(isPerson)
  if (!member) {
    throw new CommandError(
      'USER_NOT_FOUND',
      'No member of this organization has this email address.',
      '`teler members list` shows who is in the organization.'
    )
  }
  return member.userId
}

/**
 * The File a command names, its permissions route and the organization to look people up in. A
 * command that also names a person checks what it was given before anything is requested.
 */
async function sharedFile(
  client: TelerApiClient,
  args: string[],
  usage: string,
  person?: { schema: z.ZodType; expected: string }
) {
  const organizationOption = takeOption(args, '--org')
  const projectOption = takeOption(args, '--project')
  assertNoFlags(args)
  const [target, named = ''] = args
  if (target === undefined || args.length !== (person ? 2 : 1))
    throw new UsageError(`Usage: teler ${usage}`)
  if (person && !person.schema.safeParse(named).success) throw new UsageError(person.expected)
  const organization = lazy(() => resolveOrganizationId(client, organizationOption))
  const projectId = await resolveProjectReference(client, projectOption, organization)
  const id = await resolveFileId(client, target, { organization, projectId })
  const query = projectId ? `?${new URLSearchParams({ projectId })}` : ''
  const path = (userId?: string) =>
    `/api/documents/${id}/permissions${userId ? `/${userId}` : ''}${query}`
  return { id, person: named, path, organization }
}

/** `teler files shares`: the people a File was given to by name, beside those who read it anyway. */
export async function listShares(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const { id, path, organization } = await sharedFile(client, args, FILE_SHARES_USAGE)
  const grants = await inOwnWords(openedToCli(client.json(path(), grantsSchema)), {
    ...REFUSALS,
    ACCESS_DENIED: ['You do not have access to this File or its organization.'],
  })
  if (grants.length === 0) {
    if (output.json) return emitJson(output, { id, sharedWith: [] })
    return output.write('Not shared with anyone by name.\n')
  }
  // The names are a help: someone who cannot list the members still sees the IDs.
  const members = await readMembers(client, await organization()).catch((error: unknown) => {
    if (error instanceof ApiError) return []
    throw error
  })
  const people = new Map(members.map(({ userId, user }) => [userId, user]))
  const sharedWith = grants.map((grant) => ({ ...grant, ...people.get(grant.userId) }))
  if (output.json) return emitJson(output, { id, sharedWith })
  for (const { userId, role } of grants) {
    const person = people.get(userId)
    output.write(
      `${[userId, role, person?.email ?? '', person?.name ?? ''].map(escapeHumanCell).join('\t')}\n`
    )
  }
}

/** `teler files share`: lets one colleague read a personal File of the person's own. */
export async function shareFile(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const { id, person, path, organization } = await sharedFile(client, args, FILE_SHARE_USAGE, {
    schema: z.union([emailSchema, userIdSchema]),
    expected: 'Expected the email address or the user ID (user_…) of a colleague',
  })
  const userId = await resolvePerson(client, person, organization)
  const { success, ...result } = await inOwnWords(
    openedToCli(
      client.json(path(), sharedSchema, {
        method: 'POST',
        body: JSON.stringify({ userId, role: 'viewer' }),
      })
    ),
    SHARE_REFUSALS
  )
  if (output.json) return emitJson(output, { id, userId, shared: success, ...result })
  output.write(
    result.alreadyShared
      ? `${userId} already had ${id} shared with them${result.role ? ` (${escapeHumanCell(result.role)})` : ''}; nothing changed.\n`
      : `Shared ${id} with ${userId}, who can read it now. Teler does not notify them.\n`
  )
}

/** `teler files unshare`: takes back what `files share` or the app gave one person. */
export async function unshareFile(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const {
    id,
    person: userId,
    path,
  } = await sharedFile(client, args, FILE_UNSHARE_USAGE, {
    schema: userIdSchema,
    expected: 'Expected a user ID (user_…); `teler files shares` lists them',
  })
  await inOwnWords(
    openedToCli(client.request(path(userId), { method: 'DELETE' })),
    UNSHARE_REFUSALS
  )
  if (output.json) emitJson(output, { id, userId, shared: false })
  else output.write(`${userId} no longer has ${id} shared with them.\n`)
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import { readAttention } from './attention'
import { resolveChatId, resolveTaskId } from './chat-id'
import type { Output } from './chats'
import { assertNoFlags, parseLimit, takeFlag, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { lazy, resolveProjectReference } from './project-reference'
import { inOwnWords, type RefusalWords } from './refusal-words'

const REFUSALS: RefusalWords = {
  CHAT_NOT_FOUND: ['This chat was not found.', '`teler chat list` shows your chats.'],
  ACCESS_DENIED: ['You do not have access to this chat or its organization.'],
  NOT_OWNER: ['Only the owner of a chat can share it or stop sharing it.'],
  USER_NOT_FOUND: [
    "No member of the chat's organization has this email address, or they have no role in the chat's project.",
    '`teler members list` shows who is in the organization.',
  ],
  SELF_SHARE: ['You cannot share a chat with yourself.'],
  RECIPIENT_VIEW_ONLY: [
    'This person can only view chats in this project.',
    'Share it with --view.',
  ],
  ALREADY_SHARED: [
    'This chat is already shared with that person.',
    'To change what they can do, `teler chat unshare` them and share again.',
  ],
  NOT_IN_ORG: ['A chat outside an organization cannot be shared.'],
  SHARE_NOT_FOUND: [
    'This chat is not shared with that person.',
    '`teler chat shares` lists who it is shared with.',
  ],
  JOB_CHAT_UNSUPPORTED: ['This is a background job chat; use its parent chat instead.'],
  CHAT_ORGANIZATION_REQUIRED: ['A chat outside an organization cannot be moved to a project.'],
  CHAT_OPERATION_IN_PROGRESS: ['This chat is busy with another change; try again in a moment.'],
  PROJECT_NOT_FOUND: ['This project was not found among those you can see in that organization.'],
  TASK_NOT_FOUND: ['This reply was not found in the chat.'],
  CANCEL_FORBIDDEN: ['Only the person who asked can stop this reply.'],
}

/** Renaming, restoring and moving a chat are its owner's: there the same code means that. */
const OWNER_REFUSALS: RefusalWords = {
  ...REFUSALS,
  ACCESS_DENIED: ['Only the owner of a chat can rename, restore or move it.'],
}

const userIdSchema = z.string().regex(/^user_[0-9a-hjkmnp-tv-z]{26}$/)
const chatSchema = z
  .object({ id: z.string(), title: z.string().nullable().optional() })
  .passthrough()
const sharedUserSchema = z
  .object({
    userId: z.string(),
    email: z.string(),
    name: z.string().nullable().optional(),
    permission: z.string().optional(),
    sharedAt: z.string().optional(),
  })
  .passthrough()
const searchSchema = z
  .object({
    chats: z.array(chatSchema.extend({ lastActivityAt: z.string().nullable().optional() })),
    total: z.number().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough()

function body(method: string, payload: unknown): RequestInit {
  return { method, body: JSON.stringify(payload) }
}

function oneChat(args: string[], count: number, usage: string): string {
  if (args.length !== count) throw new UsageError(`Usage: teler chat ${usage}`)
  return resolveChatId(args[0] ?? '')
}

/** Stops the reply running in a chat, as Stop does in the app. */
async function stop(client: TelerApiClient, output: Output, args: string[]) {
  assertNoFlags(args)
  if (args.length < 1 || args.length > 2) {
    throw new UsageError('Usage: teler chat stop <chat-id-or-url> [<task-id>]')
  }
  const chatId = resolveChatId(args[0] ?? '')
  let taskId = args[1] === undefined ? undefined : resolveTaskId(args[1])
  if (!taskId) {
    const attention = await readAttention(client)
    const running = attention.running.chats.find((chat) => chat.id === chatId)?.taskId
    if (!running) {
      throw new CommandError(
        'NOTHING_RUNNING',
        'No reply of yours is running in this chat, if the chat is yours.',
        '`teler status` shows what is running; in a chat shared with you, name the task ID.'
      )
    }
    taskId = resolveTaskId(running)
  }
  const result = await inOwnWords(
    client.json(
      `/api/chat/${chatId}/task/${taskId}/cancel`,
      z.object({ cancelled: z.union([z.boolean(), z.number()]) }),
      { method: 'POST' }
    ),
    REFUSALS
  )
  const stopped = Boolean(result.cancelled)
  if (output.json) emitJson(output, { chatId, taskId, stopped })
  else output.write(stopped ? `Stopped ${taskId}.\n` : `${taskId} had already ended.\n`)
}

/** Renames a chat or brings an archived one back; only its owner can. */
async function update(
  client: TelerApiClient,
  output: Output,
  chatId: string,
  change: { title: string } | { isArchived: false }
) {
  const chat = await inOwnWords(
    client.json(`/api/chat/${chatId}`, chatSchema, body('PATCH', change)),
    OWNER_REFUSALS
  )
  if (output.json) return emitJson(output, chat)
  output.write(
    'title' in change
      ? `Renamed ${chatId} to ${escapeHumanCell(chat.title ?? change.title)}.\n`
      : `Restored ${chatId}; it is back in chat lists.\n`
  )
}

async function move(client: TelerApiClient, output: Output, args: string[]) {
  const reference = takeOption(args, '--project')
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  const usage = 'move <chat-id-or-url> --project <id|slug> [--org <id>]'
  const chatId = oneChat(args, 1, usage)
  if (reference === undefined) throw new UsageError(`Usage: teler chat ${usage}`)
  const projectId = await resolveProjectReference(
    client,
    reference,
    lazy(() => resolveOrganizationId(client, organizationOption))
  )
  const result = await inOwnWords(
    client.json(
      `/api/chat/${chatId}/project`,
      z.object({ changed: z.boolean() }).passthrough(),
      body('PATCH', { projectId })
    ),
    OWNER_REFUSALS
  )
  if (output.json) return emitJson(output, { chatId, projectId, changed: result.changed })
  output.write(
    result.changed
      ? `Moved ${chatId} to ${projectId}.\n`
      : `${chatId} is already in ${projectId}.\n`
  )
}

async function shares(client: TelerApiClient, output: Output, chatId: string) {
  const result = await inOwnWords(
    client.json(`/api/chat/${chatId}/share`, z.object({ sharedWith: z.array(sharedUserSchema) })),
    REFUSALS
  )
  if (output.json) return emitJson(output, result)
  if (result.sharedWith.length === 0) return output.write('Not shared with anyone.\n')
  for (const person of result.sharedWith) {
    const can = person.permission === 'view' ? 'view' : 'edit'
    output.write(
      `${person.userId}\t${can}\t${escapeHumanCell(person.email)}\t${escapeHumanCell(person.name ?? '')}\n`
    )
  }
}

async function share(client: TelerApiClient, output: Output, args: string[]) {
  const viewOnly = takeFlag(args, '--view')
  assertNoFlags(args)
  const chatId = oneChat(args, 2, 'share <chat-id-or-url> <email> [--view]')
  const email = z.string().email().safeParse(args[1])
  if (!email.success) throw new UsageError('Expected the email address of a colleague')
  const permission = viewOnly ? 'view' : 'collaborate'
  const result = await inOwnWords(
    client.json(
      `/api/chat/${chatId}/share`,
      z.object({ sharedWith: z.object({ userId: z.string() }).passthrough() }),
      body('POST', { email: email.data, permission })
    ),
    REFUSALS
  )
  if (output.json) return emitJson(output, { chatId, permission, ...result })
  output.write(
    `Shared ${chatId} with ${result.sharedWith.userId}, who can ${viewOnly ? 'view' : 'view and write in'} it.\n`
  )
}

async function unshare(client: TelerApiClient, output: Output, args: string[]) {
  assertNoFlags(args)
  const chatId = oneChat(args, 2, 'unshare <chat-id-or-url> <user-id>')
  const userId = userIdSchema.safeParse(args[1])
  if (!userId.success) {
    throw new UsageError('Expected a user ID (user_…); `teler chat shares` lists them')
  }
  await inOwnWords(
    client.request(`/api/chat/${chatId}/share/${userId.data}`, { method: 'DELETE' }),
    REFUSALS
  )
  if (output.json) emitJson(output, { chatId, userId: userId.data, shared: false })
  else output.write(`${userId.data} no longer has ${chatId} shared with them.\n`)
}

/** Finds the chats the person can see by title in one organization; archived ones are left out. */
async function search(client: TelerApiClient, output: Output, args: string[]) {
  const reference = takeOption(args, '--project')
  const limit = parseLimit(takeOption(args, '--limit'), 20, 50)
  const offset = Number(takeOption(args, '--offset') ?? '0')
  if (!Number.isInteger(offset) || offset < 0) {
    throw new UsageError('--offset must be a whole number, 0 or more')
  }
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  const text = args[0]?.trim()
  if (args.length !== 1 || !text) {
    throw new UsageError(
      'Usage: teler chat search <text> [--project <id|slug>] [--limit <count>] [--offset <count>] [--org <id>]'
    )
  }
  if (text.length > 200) throw new UsageError('The search text has at most 200 characters')
  const organizationId = await resolveOrganizationId(client, organizationOption)
  const projectId = await resolveProjectReference(client, reference, organizationId)
  const query = new URLSearchParams({ q: text, organizationId, limit: String(limit) })
  if (offset > 0) query.set('offset', String(offset))
  if (projectId) query.set('projectId', projectId)
  const result = await inOwnWords(client.json(`/api/chat/search?${query}`, searchSchema), REFUSALS)
  if (output.json) return emitJson(output, result)
  if (result.chats.length === 0) return output.write('No chats have this in their title.\n')
  for (const chat of result.chats) {
    output.write(`${chat.id}\t${chat.lastActivityAt ?? ''}\t${escapeHumanCell(chat.title ?? '')}\n`)
  }
  if (result.hasMore) {
    output.write(
      `More chats match; --offset ${offset + result.chats.length} shows the next ones.\n`
    )
  }
}

/**
 * `teler chat stop|rename|unarchive|move|shares|share|unshare|search`: the upkeep of a chat that
 * its owner does in the app. Copying or continuing a chat stays in the app.
 */
export async function runChatHousekeepingCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'chat') return false
  if (action === 'stop') await stop(client, output, args)
  else if (action === 'move') await move(client, output, args)
  else if (action === 'share') await share(client, output, args)
  else if (action === 'unshare') await unshare(client, output, args)
  else if (action === 'search') await search(client, output, args)
  else if (action === 'rename') {
    assertNoFlags(args)
    const chatId = oneChat(args, 2, 'rename <chat-id-or-url> <title>')
    const title = (args[1] ?? '').trim()
    if (title.length < 1 || title.length > 200) {
      throw new UsageError('A chat title has 1 to 200 characters')
    }
    await update(client, output, chatId, { title })
  } else if (action === 'unarchive' || action === 'shares') {
    assertNoFlags(args)
    const chatId = oneChat(args, 1, `${action} <chat-id-or-url>`)
    if (action === 'shares') await shares(client, output, chatId)
    else await update(client, output, chatId, { isArchived: false })
  } else return false
  return true
}

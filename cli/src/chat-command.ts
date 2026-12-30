import { z } from 'zod'
import type { TelerApiClient } from './api'
import { runChatHousekeepingCommand } from './chat-housekeeping-command'
import { resolveChatId } from './chat-id'
import { runChatInboxCommand } from './chat-inbox-command'
import { listArtifacts, listChats, resolveCliOrganizationId, showChat, type Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { createPrivateChat } from './new-chat'
import { assertProjectReference, resolveProjectReference } from './project-reference'
import { reworded } from './refusal-words'

const titleSchema = z.string().trim().min(1).max(200)
const chatPostsSchema = z.object({ items: z.array(z.unknown()) })

/** `teler chat create`: an empty private chat, for artifacts and posts the person writes. */
async function createChatCommand(client: TelerApiClient, output: Output, args: string[]) {
  const project = takeOption(args, '--project')
  const titleOption = takeOption(args, '--title')
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  if (args.length > 0 || project === undefined || titleOption === undefined)
    throw new UsageError('Usage: teler chat create --project <id|slug> --title <text> [--org <id>]')
  const title = parseControlInput(titleSchema, titleOption, '--title')
  assertProjectReference(project)
  const organizationId = await resolveCliOrganizationId(client, organizationOption)
  const projectId = await resolveProjectReference(client, project, organizationId)
  const chatId = await createPrivateChat(client, { organizationId, projectId, title })
  if (output.json) emitJson(output, { chatId, title, scope: 'personal' })
  else
    output.write(
      `Created ${chatId}, "${escapeHumanCell(title)}". It is empty, and only you can read it.\n`
    )
}

/** What a deletion takes with it, with the number of posts when Teler can tell. */
async function deletionNotice(client: TelerApiClient, chatId: string): Promise<string> {
  // Someone else's private post in a shared chat is not counted: the person cannot see it.
  const posts = await client
    .json(`/api/post/chat/${chatId}`, chatPostsSchema)
    .then(({ items }) => items.length)
    .catch(() => 0)
  return (
    'Deleting a chat is permanent and cannot be undone. ' +
    `Its posts${posts > 0 ? ` (you can see ${posts})` : ''} and its charts on dashboards go with it. ` +
    'Pass --yes to confirm, or use `teler chat archive` to keep them all.'
  )
}

/** Permanently deletes one of the person's own chats, as Delete in the Teler app does. */
async function deleteChat(client: TelerApiClient, output: Output, args: string[]) {
  const confirmed = takeFlag(args, '--yes')
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError('Usage: teler chat delete <chat-id-or-url> --yes')
  const chatId = resolveChatId(args[0] ?? '')
  if (!confirmed) throw new UsageError(await deletionNotice(client, chatId))
  try {
    await client.request(`/api/chat/${chatId}?permanent=true`, { method: 'DELETE' })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error
    // A server that predates CLI chat deletion refuses the route itself, without a code.
    if (error.code === undefined)
      throw new ApiError(
        'Teler refused to delete this chat from the CLI (HTTP 403).',
        403,
        'CHAT_DELETE_REFUSED',
        undefined,
        undefined,
        'Older Teler servers do not let the CLI delete chats; delete it in the Teler app.'
      )
    if (error.code === 'ACCESS_DENIED') throw reworded(error, 'You can only delete your own chats.')
    throw error
  }
  if (output.json) emitJson(output, { chatId, deleted: true })
  else output.write(`Deleted chat ${chatId}.\n`)
}

/**
 * Archives one of the person's own chats: it leaves chat lists but keeps its messages, and
 * `chat show` still opens it, and `chat unarchive` brings it back.
 */
async function archiveChat(client: TelerApiClient, output: Output, args: string[]) {
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError('Usage: teler chat archive <chat-id-or-url>')
  const chatId = resolveChatId(args[0] ?? '')
  try {
    // Without `permanent`, Teler's delete route archives the chat instead of erasing it.
    await client.request(`/api/chat/${chatId}`, { method: 'DELETE' })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error
    // A server that predates CLI chat deletion refuses the route itself, without a code.
    if (error.code === undefined)
      throw new ApiError(
        'Teler refused to archive this chat from the CLI (HTTP 403).',
        403,
        'CHAT_ARCHIVE_REFUSED',
        undefined,
        undefined,
        'Older Teler servers do not let the CLI archive chats.',
        undefined,
        undefined,
        error.requestId
      )
    if (error.code === 'ACCESS_DENIED')
      throw reworded(error, 'You can only archive your own chats.')
    throw error
  }
  if (output.json) emitJson(output, { chatId, archived: true })
  else
    output.write(
      `Archived chat ${chatId}; it no longer appears in chat lists. \`teler chat show\` still opens it and \`teler chat unarchive\` brings it back.\n`
    )
}

/**
 * `teler chat list|create|show|artifacts|archive|delete`, then the chat inbox and upkeep commands;
 * `chat seen` belongs to the attention commands.
 */
export async function runChatCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'chat') return false
  if (action === 'list') {
    const limitRaw = takeOption(args, '--limit')
    assertNoFlags(args)
    if (args.length > 0) throw new UsageError('Usage: teler chat list [--limit <count>]')
    const limit = limitRaw ? Number(limitRaw) : 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new UsageError('--limit must be an integer from 1 to 100')
    }
    await listChats(client, output, limit)
    return true
  }
  if (action === 'create') {
    await createChatCommand(client, output, args)
    return true
  }
  if (action === 'show' || action === 'artifacts') {
    assertNoFlags(args)
    if (args.length !== 1) throw new UsageError(`Usage: teler chat ${action} <chat-id-or-url>`)
    const chatId = resolveChatId(args[0] ?? '')
    if (action === 'show') await showChat(client, output, chatId)
    else await listArtifacts(client, output, chatId)
    return true
  }
  if (action === 'archive') {
    await archiveChat(client, output, args)
    return true
  }
  if (action === 'delete') {
    await deleteChat(client, output, args)
    return true
  }
  if (await runChatInboxCommand(action, args, client, output)) return true
  return runChatHousekeepingCommand(group, action, args, client, output)
}

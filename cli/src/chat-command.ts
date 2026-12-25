import type { TelerApiClient } from './api'
import { runChatHousekeepingCommand } from './chat-housekeeping-command'
import { resolveChatId } from './chat-id'
import { runChatInboxCommand } from './chat-inbox-command'
import { listArtifacts, listChats, showChat, type Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { ApiError, UsageError } from './errors'

/** The same refusal in the CLI's own words, keeping its code and request ID. */
function withMessage(error: ApiError, message: string): ApiError {
  const { status, code, retryAfterMs, capabilities, hint, reason, reasons, requestId } = error
  return new ApiError(
    message,
    status,
    code,
    retryAfterMs,
    capabilities,
    hint,
    reason,
    reasons,
    requestId
  )
}

/** Permanently deletes one of the person's own chats, as Delete in the Teler app does. */
async function deleteChat(client: TelerApiClient, output: Output, args: string[]) {
  const confirmed = takeFlag(args, '--yes')
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError('Usage: teler chat delete <chat-id-or-url> --yes')
  if (!confirmed)
    throw new UsageError(
      'Deleting a chat is permanent and cannot be undone; pass --yes to confirm, or use `teler chat archive` to keep it.'
    )
  const chatId = resolveChatId(args[0] ?? '')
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
    if (error.code === 'ACCESS_DENIED')
      throw withMessage(error, 'You can only delete your own chats.')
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
      throw withMessage(error, 'You can only archive your own chats.')
    throw error
  }
  if (output.json) emitJson(output, { chatId, archived: true })
  else
    output.write(
      `Archived chat ${chatId}; it no longer appears in chat lists. \`teler chat show\` still opens it and \`teler chat unarchive\` brings it back.\n`
    )
}

/**
 * `teler chat list|show|artifacts|archive|delete`, then the chat inbox and upkeep commands;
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

import { CommandError } from './errors'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { TelerApiClient } from './api'
import { projectListResponseSchema } from './data-contract'
import { requireProject } from './project-nesting'
import { assertProjectReference, resolveProjectReference } from './project-reference'
import { readSse } from './sse'
import { watchTask } from './task-stream'
export { watchTask } from './task-stream'

const chatIdSchema = z.string().regex(/^chat_[0-9a-hjkmnp-tv-z]{26}$/)
const taskIdSchema = z.string().regex(/^atask_[0-9a-hjkmnp-tv-z]{26}$/)
const listSchema = z.object({
  chats: z.array(z.object({ id: chatIdSchema, title: z.string().nullable() }).passthrough()),
  total: z.number(),
  hasMore: z.boolean(),
})
const chatSchema = z.object({ id: chatIdSchema }).passthrough()
const createdChatSchema = z.object({ id: chatIdSchema, scope: z.string().nullish() })
const meSchema = z.object({ activeOrganizationId: z.string().nullable() })
const acceptedSchema = z.object({
  taskId: taskIdSchema,
  messageId: z.string().regex(/^msg_[0-9a-hjkmnp-tv-z]{26}$/),
})

export interface TerminalSize {
  columns: number
  rows: number
  /** How many columns `text` takes on that terminal. */
  width: (text: string) => number
}

export interface Output {
  json: boolean
  metadataOnly: boolean
  write: (text: string) => void
  /** The terminal that `write` prints to, read when needed; absent for pipes and files. */
  terminal?: () => TerminalSize | undefined
}

export async function readTaskAcceptance(
  response: Response
): Promise<z.infer<typeof acceptedSchema>> {
  if (response.status === 202) {
    const accepted = acceptedSchema.safeParse((await response.json()) as unknown)
    if (accepted.success) return accepted.data
    throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid response')
  }
  if (!response.body)
    throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid response')
  for await (const event of readSse(response.body)) {
    if (event.kind === 'done') break
    if (!event.value || typeof event.value !== 'object') continue
    const chunk = event.value as Record<string, unknown>
    if (chunk.type !== 'data-agent-task') continue
    const accepted = acceptedSchema.safeParse(chunk.data)
    if (accepted.success) return accepted.data
  }
  throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid response')
}

export async function resolveCliOrganizationId(
  client: TelerApiClient,
  organizationId?: string,
  signal?: AbortSignal
): Promise<string> {
  if (organizationId) return organizationId
  const activeOrganizationId = (await client.json('/api/teler-cli/me', meSchema, { signal }))
    .activeOrganizationId
  if (!activeOrganizationId) {
    throw new Error('No active organization; pass --org <organization-id>')
  }
  return activeOrganizationId
}

function emitValue(output: Output, value: unknown): void {
  output.write(`${JSON.stringify(value, null, output.json ? undefined : 2)}\n`)
}

const seenSchema = z.object({ chatId: chatIdSchema, lastViewedAt: z.string() })

/** The person saw the chat's result: its finished turn no longer waits for them anywhere. */
export async function markChatSeen(
  client: TelerApiClient,
  chatId: string,
  signal?: AbortSignal
): Promise<z.infer<typeof seenSchema>> {
  return client.json(`/api/chat/${chatId}/seen`, seenSchema, { method: 'POST', signal })
}

export async function listChats(client: TelerApiClient, output: Output, limit = 20) {
  const result = await client.json(`/api/chat?limit=${limit}&offset=0`, listSchema)
  if (output.json) return emitValue(output, result)
  if (result.chats.length === 0) return output.write('No chats found.\n')
  for (const chat of result.chats) output.write(`${chat.id}\t${chat.title ?? 'Untitled'}\n`)
}

export async function showChat(client: TelerApiClient, output: Output, chatId: string) {
  emitValue(output, await client.json(`/api/chat/${chatId}`, chatSchema))
}

export async function listArtifacts(client: TelerApiClient, output: Output, chatId: string) {
  const response = await client.request(`/api/chat/${chatId}/artifact`)
  emitValue(output, (await response.json()) as unknown)
}

async function streamResponse(response: Response, output: Output) {
  let taskId: string | undefined
  let messageId: string | undefined
  let streamedText = ''
  if (!response.body) return { taskId, messageId, streamedText }
  for await (const event of readSse(response.body)) {
    if (event.kind === 'done') break
    if (!event.value || typeof event.value !== 'object') continue
    const chunk = event.value as Record<string, unknown>
    if (!output.metadataOnly && chunk.type === 'text-delta' && typeof chunk.delta === 'string') {
      if (output.json) emitValue(output, { type: 'turn.delta', data: { delta: chunk.delta } })
      else {
        output.write(chunk.delta)
        streamedText += chunk.delta
      }
    }
    if (chunk.type === 'data-agent-task' && chunk.data && typeof chunk.data === 'object') {
      const candidate = (chunk.data as Record<string, unknown>).taskId
      const parsedTaskId = taskIdSchema.safeParse(candidate)
      if (parsedTaskId.success) {
        taskId = parsedTaskId.data
        messageId = acceptedSchema.safeParse(chunk.data).data?.messageId
      } else if (output.metadataOnly)
        throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid task response')
      if (output.json && (!output.metadataOnly || parsedTaskId.success)) {
        emitValue(output, {
          type: 'turn.agent_task',
          data: output.metadataOnly ? { taskId: parsedTaskId.data } : chunk.data,
        })
      }
    }
    if (chunk.type === 'error' && typeof chunk.errorText === 'string') {
      emitValue(output, { type: 'error', data: { message: 'The Teler turn failed' } })
      throw new CommandError('TASK_FAILED', 'The Teler turn failed')
    }
  }
  return { taskId, messageId, streamedText }
}

/**
 * The project of a chat that starts shared, by ID. A personal project has nobody to share with, so
 * it is refused here, before the chat exists.
 */
async function sharedProjectId(
  client: TelerApiClient,
  reference: string,
  organizationId: string,
  signal?: AbortSignal
): Promise<string> {
  const path = `/api/projects?${new URLSearchParams({ organizationId })}`
  const { projects } = await client.json(path, projectListResponseSchema, { signal })
  const project = requireProject(projects, reference)
  if (project.scope !== 'organization')
    throw new CommandError(
      'PROJECT_NOT_SHARED',
      'This project is only yours, so there is nobody to share its chats with.',
      'Nothing was sent. Use --private, or name a project shared with the organization.'
    )
  return project.id
}

export async function sendMessage(
  client: TelerApiClient,
  output: Output,
  options: {
    chatId?: string
    newChat: boolean
    organizationId?: string
    title?: string
    /** The project a new chat starts in, by ID or slug; the organization's default when omitted. */
    projectId?: string
    /**
     * Who can read a new chat: only the person (`personal`), or everyone who can open its project
     * (`organization`). When omitted, the project and the person's own choice there decide.
     */
    scope?: 'personal' | 'organization'
    message: string
    modelSet?: 'lite' | 'pro'
    wait: boolean
    signal?: AbortSignal
  }
): Promise<void> {
  let chatId = options.chatId
  assertProjectReference(options.projectId)
  if (options.newChat) {
    const organizationId = await resolveCliOrganizationId(
      client,
      options.organizationId,
      options.signal
    )
    // Without --project the chat goes to the default project, which is never a personal one.
    const projectId =
      options.scope === 'organization' && options.projectId !== undefined
        ? await sharedProjectId(client, options.projectId, organizationId, options.signal)
        : await resolveProjectReference(client, options.projectId, organizationId)
    const created = await client.json('/api/chat', createdChatSchema, {
      method: 'POST',
      body: JSON.stringify({
        organizationId,
        mindsetName: 'default',
        ...(options.title ? { title: options.title } : {}),
        ...(projectId ? { projectId } : {}),
        // Omission preserves the answer setup default; an explicit selection freezes the new chat.
        ...(options.modelSet ? { modelSetOverride: options.modelSet } : {}),
        ...(options.scope ? { scope: options.scope } : {}),
      }),
      signal: options.signal,
    })
    chatId = created.id
    const { scope } = created
    if (output.json)
      emitValue(output, { type: 'chat.created', data: { chatId, ...(scope ? { scope } : {}) } })
    // Checked before the message goes: nothing private may land in a chat others can read.
    if (options.scope && scope !== options.scope)
      throw new CommandError(
        'CHAT_SCOPE_MISMATCH',
        `Teler did not make ${chatId} ${options.scope === 'personal' ? 'private' : 'shared'}, so your message was not sent.`,
        `\`teler chat delete ${chatId} --yes\` removes the empty chat.`
      )
    if (!output.json && scope === 'organization')
      output.write(
        `Everyone who can open its project can read ${chatId}${options.scope ? '' : '; --private starts a chat only you can read'}.\n`
      )
  }
  if (!chatId) throw new Error('A chat ID is required')

  const response = await client.request(`/api/chat/${chatId}/message`, {
    method: 'POST',
    signal: options.signal,
    body: JSON.stringify({
      messages: [{ id: `cli_${randomUUID()}`, role: 'user', content: options.message }],
      modelSet: options.modelSet ?? 'lite',
    }),
  })
  if (response.status === 202) {
    const acceptedResult = acceptedSchema.safeParse((await response.json()) as unknown)
    if (!acceptedResult.success)
      throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid response')
    const accepted = acceptedResult.data
    if (output.json) emitValue(output, { type: 'turn.accepted', data: { chatId, ...accepted } })
    else output.write(`Task ${accepted.taskId} accepted for ${chatId}.\n`)
    if (options.wait) {
      await watchTask(client, output, chatId, accepted.taskId, options.signal, {
        messageId: accepted.messageId,
      })
      await markSeenQuietly(client, output, chatId, options.signal)
    }
    return
  }
  const streamed = await streamResponse(response, output)
  if (options.wait && streamed.taskId) {
    await watchTask(client, output, chatId, streamed.taskId, options.signal, streamed)
    await markSeenQuietly(client, output, chatId, options.signal)
  } else if (!output.json) output.write('\n')
}

/**
 * A watched turn was printed in full: the chat counts as seen. Metadata-only automation saw no
 * content, so it marks nothing. Best effort, never fatal.
 */
export async function markSeenQuietly(
  client: TelerApiClient,
  output: Output,
  chatId: string,
  signal?: AbortSignal
): Promise<void> {
  if (output.metadataOnly) return
  await markChatSeen(client, chatId, signal).catch(() => undefined)
}

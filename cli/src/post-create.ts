import { z } from 'zod'
import type { TelerApiClient } from './api'
import { resolveCliOrganizationId } from './chats'
import { ApiError, CommandError, UsageError } from './errors'
import { createPrivateChat } from './new-chat'
import { POST_WRITE_REFUSALS } from './post-refusals'
import { assertProjectReference, resolveProjectReference } from './project-reference'
import { resourceIdSchema, resourcePath } from './read-resources'
import { inOwnWords, reworded } from './refusal-words'

/** What Teler takes as a chat's title. */
const MAX_CHAT_TITLE = 200
const createdPostSchema = z.looseObject({ id: resourceIdSchema('post') })

export interface PostToCreate {
  /** The JSON of `--file`, sent as it is but for the chat the CLI makes. */
  post: Record<string, unknown>
  organizationId?: string
  /** `--project`: where the CLI makes a chat for a post that names none. */
  project?: string
  idempotencyKey?: string
}

/** Refuses, before anything is made, a file and options that cannot become a post. */
function assertHasChat({ post, project, idempotencyKey }: PostToCreate): void {
  const hasChat = post.chatId !== undefined && post.chatId !== null
  if (project === undefined) {
    if (hasChat) return
    throw new UsageError(
      'A post belongs to a chat: put its `chatId` in the file, or name a project with --project and the CLI makes a private chat for it.'
    )
  }
  assertProjectReference(project)
  if (hasChat)
    throw new UsageError(
      'Use either `chatId` in the file or --project, which makes a new chat for the post.'
    )
  if (Array.isArray(post.artifactIds) && post.artifactIds.length > 0)
    throw new UsageError(
      'A post shows charts of its own chat, and a new chat has no charts: put the `chatId` of the chat that has them in the file, without --project.'
    )
  if (idempotencyKey !== undefined)
    throw new UsageError(
      '--idempotency-key needs `chatId` in the file: with --project every try makes a new chat.'
    )
}

/**
 * Whether Teler surely made no post: it refused the request. After a redirect, no answer, a server
 * error or an answer the CLI cannot read, the post may be there.
 */
const isRefusal = ({ status }: ApiError) => status >= 400 && status < 500 && status !== 408

/** Why a post was not made, or may not have been, saying what became of the chat made for it. */
function withNewChat(error: unknown, chatId: string, organizationId: string): unknown {
  if (!(error instanceof ApiError)) return error
  // Not the general advice to repeat it with the same key, which --project does not take.
  if (error.status === 429)
    return new CommandError(
      error.code ?? 'RATE_LIMITED',
      `Teler takes no more requests just now, so the post was not made. The empty chat ${chatId} made for it is left.`,
      `Wait ${error.retryAfterMs ? `${Math.ceil(error.retryAfterMs / 1000)} seconds` : 'a minute'}, then put ${chatId} in the file as \`chatId\` and try again without --project.`
    )
  if (isRefusal(error))
    return reworded(
      error,
      `${error.message.replace(/\.?$/, '.')} The empty chat made for this post is left: put ${chatId} in the file as \`chatId\` to try again without --project, or remove it with \`teler chat delete ${chatId} --yes\`.`
    )
  // Not the refusal's own hint: a retry would make a second post, and deleting the chat the first.
  return new CommandError(
    'POST_UNCERTAIN',
    `Teler gave no clear answer (${error.code ?? error.status}), so the post may have been made, in the new chat ${chatId}.`,
    `Look with \`teler post list --org ${organizationId}\` first. If the post is not there, put ${chatId} in the file as \`chatId\` to try again without --project.`
  )
}

/**
 * `teler post create`: the post of a file. Every post belongs to a chat, so with `--project` and
 * no chat the CLI first makes an empty private one, named after the post, and says so in its answer.
 */
export async function createPost(client: TelerApiClient, options: PostToCreate): Promise<unknown> {
  assertHasChat(options)
  const { post, project, idempotencyKey } = options
  const organizationId = await resolveCliOrganizationId(client, options.organizationId)
  const path = await resourcePath(client, 'post', organizationId)
  const send = async (body: Record<string, unknown>) => {
    return await inOwnWords(
      client.json(path, createdPostSchema, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      }),
      POST_WRITE_REFUSALS
    )
  }
  if (project === undefined) return await send(post)

  const projectId = await resolveProjectReference(client, project, organizationId)
  const title =
    typeof post.title === 'string'
      ? post.title.trim().slice(0, MAX_CHAT_TITLE) || undefined
      : undefined
  const chatId = await createPrivateChat(
    client,
    { organizationId, projectId, title },
    ', so the post was not made'
  )
  const createdChat = { chatId, ...(title ? { title } : {}), scope: 'personal' }
  try {
    return { ...(await send({ ...post, chatId })), createdChat }
  } catch (error) {
    throw withNewChat(error, chatId, organizationId)
  }
}

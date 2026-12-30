import { z } from 'zod'
import type { TelerApiClient } from './api'
import { CommandError } from './errors'

const createdChatSchema = z.object({
  id: z.string().regex(/^chat_[0-9a-hjkmnp-tv-z]{26}$/),
  scope: z.string().nullish(),
})

export interface NewChat {
  organizationId: string
  /** The project it starts in; the organization's default when omitted. */
  projectId?: string
  title?: string
  modelSet?: 'lite' | 'pro'
  /**
   * Who can read it: only the person (`personal`), or everyone who can open its project
   * (`organization`). When omitted, the project and the person's own choice there decide.
   */
  scope?: 'personal' | 'organization'
}

/** Makes a chat with no message in it, which costs no credits. */
export async function createChat(
  client: TelerApiClient,
  { organizationId, projectId, title, modelSet, scope }: NewChat,
  signal?: AbortSignal
): Promise<z.infer<typeof createdChatSchema>> {
  return client.json('/api/chat', createdChatSchema, {
    method: 'POST',
    body: JSON.stringify({
      organizationId,
      mindsetName: 'default',
      ...(title ? { title } : {}),
      ...(projectId ? { projectId } : {}),
      // Omission preserves the answer setup default; an explicit selection freezes the new chat.
      ...(modelSet ? { modelSetOverride: modelSet } : {}),
      ...(scope ? { scope } : {}),
    }),
    signal,
  })
}

/** An older server drops `scope` and answers as if it had worked, so the answer decides. */
export function assertChatScope(
  chat: { id: string; scope?: string | null },
  scope: 'personal' | 'organization',
  /** What did not happen because of it, as the end of a sentence. */
  consequence: string
): void {
  if (chat.scope === scope) return
  throw new CommandError(
    'CHAT_SCOPE_MISMATCH',
    `Teler did not make ${chat.id} ${scope === 'personal' ? 'private' : 'shared'}${consequence}.`,
    `\`teler chat delete ${chat.id} --yes\` removes the empty chat.`
  )
}

/** An empty chat only the person can read, checked before anything goes into it. */
export async function createPrivateChat(
  client: TelerApiClient,
  chat: Omit<NewChat, 'scope'>,
  consequence = ''
): Promise<string> {
  const created = await createChat(client, { ...chat, scope: 'personal' })
  assertChatScope(created, 'personal', consequence)
  return created.id
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { resolveChatId } from './chat-id'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

const suffix = '[0-9a-hjkmnp-tv-z]{26}'
const askIdSchema = z.string().regex(new RegExp(`^ask_${suffix}$`))
const USAGE =
  'Usage: teler asks [--chat <chat-id-or-url>] [--org <id>] | teler asks show <ask-id> [--org <id>]'

const needSchema = z
  .object({
    kind: z.string(),
    capability: z.string().optional(),
    subject: z.object({ type: z.string(), id: z.string(), name: z.string() }).optional(),
  })
  .passthrough()
/** One ask as `GET /api/asks/:id` reads it; unknown fields are kept for --json. */
const askSchema = z
  .object({
    id: askIdSchema,
    webPath: z.string().optional(),
    chatId: z.string().nullable(),
    state: z.string(),
    expiresAt: z.string().nullable(),
    needs: z.array(needSchema),
  })
  .passthrough()
export type Ask = z.infer<typeof askSchema>
const askListSchema = z.object({ asks: z.array(askSchema) }).passthrough()

/**
 * Where the person answers an ask in the app: the page the server names, or the chat it was asked
 * in. Only a path on this origin is followed; anything else falls back to the chat or nothing.
 */
export function askWebUrl(client: TelerApiClient, ask: Ask): string | undefined {
  const origin = client.baseUrl.origin
  if (ask.webPath?.startsWith('/') && !ask.webPath.startsWith('//')) {
    const url = new URL(ask.webPath, origin)
    if (url.origin === origin) return url.toString()
  }
  return ask.chatId && CHAT_ID.test(ask.chatId) ? `${origin}/chat/${ask.chatId}` : undefined
}

const CHAT_ID = /^chat_[0-9a-hjkmnp-tv-z]{26}$/

export async function listChatAsks(
  client: TelerApiClient,
  organizationId: string,
  chatId: string,
  signal?: AbortSignal
): Promise<Ask[]> {
  const query = new URLSearchParams({ organizationId, chatId })
  return (await client.json(`/api/asks?${query}`, askListSchema, { signal })).asks
}

/** What an ask is about, in a few words: its needs' capabilities or what they would pay for. */
function about(ask: Ask): string {
  const words = ask.needs.map((need) =>
    need.subject
      ? `${need.kind} for ${need.subject.name}`
      : need.capability
        ? `${need.kind} ${need.capability}`
        : need.kind
  )
  return escapeHumanCell([...new Set(words)].join(', '))
}

function emitAsks(client: TelerApiClient, output: Output, asks: Ask[], none = ''): void {
  const withUrls = asks.map((ask) => ({ ...ask, answerUrl: askWebUrl(client, ask) ?? null }))
  if (output.json) return emitJson(output, { asks: withUrls })
  if (withUrls.length === 0) return output.write(none)
  for (const ask of withUrls) {
    output.write(`${ask.id}\t${escapeHumanCell(ask.state)}\t${about(ask)}\n`)
    if (ask.answerUrl) output.write(`  Answer in the Teler app: ${ask.answerUrl}\n`)
  }
}

/**
 * `teler asks`: what waits for the person's answer, and where to give it. The CLI reads asks but
 * never answers one: Teler takes an answer only from a person in the app or on the iPhone.
 */
export async function runAsksCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'asks') return false
  if (action !== undefined && action !== 'show') args.unshift(action)
  const organization = takeOption(args, '--org')
  const chat = action === 'show' ? undefined : takeOption(args, '--chat')
  assertNoFlags(args)
  const organizationId = await resolveOrganizationId(client, organization)
  if (action === 'show') {
    if (args.length !== 1) throw new UsageError(USAGE)
    const askId = parseControlInput(askIdSchema, args[0], 'ask ID')
    const query = new URLSearchParams({ organizationId })
    const ask = await client.json(`/api/asks/${askId}?${query}`, askSchema)
    emitAsks(client, output, [ask])
    return true
  }
  if (args.length !== 0) throw new UsageError(USAGE)
  // Without --chat: the Agent, schedule and dashboard approvals waiting outside any chat. A run
  // started from the CLI names its own approval in its receipt.
  const asks = chat
    ? await listChatAsks(client, organizationId, resolveChatId(chat))
    : (
        await client.json(
          `/api/asks/waiting?${new URLSearchParams({ organizationId })}`,
          askListSchema
        )
      ).asks
  emitAsks(
    client,
    output,
    asks,
    chat
      ? 'Nothing in this chat waits for your answer.\n'
      : 'No Agent, schedule or dashboard approval waits for you. `teler asks --chat <chat-id>` checks one chat.\n'
  )
  return true
}

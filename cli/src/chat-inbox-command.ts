import { z } from 'zod'
import type { TelerApiClient } from './api'
import { resolveChatId } from './chat-id'
import type { Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'
import { resolveProjectReference } from './project-reference'
import { inOwnWords, type RefusalWords } from './refusal-words'

const NOT_FOUND = ['This chat was not found.', '`teler chat list` shows your chats.'] as const
const ACTION_REFUSALS: RefusalWords = {
  CHAT_NOT_FOUND: NOT_FOUND,
  RESOURCE_NOT_FOUND: NOT_FOUND,
  NOT_FOUND,
  ACCESS_DENIED: ['Only the owner of a chat can snooze, wake, close or reopen it.'],
  CHAT_RUNNING: [
    'This chat is still running; try again when it finishes.',
    '`teler chat stop` stops it now.',
  ],
  SNOOZE_OUT_OF_RANGE: [
    'A snooze must end in the future and within 366 days.',
    "If the time you gave does, check this computer's clock.",
  ],
}
const INBOX_REFUSALS: RefusalWords = {
  ACCESS_DENIED: ['You do not have access to this organization.'],
  RESOURCE_NOT_FOUND: [
    'This organization was not found among those of your sign-in.',
    '`teler org list` shows them.',
  ],
  PROJECT_NOT_FOUND: ['This project was not found among those you can see in that organization.'],
  NOT_FOUND: ['This organization or project was not found among those you can see.'],
}

const timestamp = z.iso.datetime({ offset: true })
const stateSchema = z
  .object({
    /** The chat's last turn asked a question, or waits for an approval. */
    needsYou: z.string().nullable(),
    snoozedUntil: timestamp.nullable(),
    settledAt: timestamp.nullable(),
  })
  .passthrough()
type InboxState = z.infer<typeof stateSchema>
const changedSchema = z.object({ chatId: z.string(), inbox: stateSchema }).passthrough()
const pageSchema = z
  .object({
    chats: z.array(
      z
        .object({
          id: z.string().regex(/^chat_[0-9a-hjkmnp-tv-z]{26}$/),
          title: z.string().nullable(),
          inbox: stateSchema,
        })
        .passthrough()
    ),
    total: z.number(),
    hasMore: z.boolean(),
  })
  .passthrough()
type Page = z.infer<typeof pageSchema>
const inboxSchema = z
  .object({ open: pageSchema, snoozed: pageSchema, settled: pageSchema, shared: pageSchema })
  .passthrough()

/** The sections in the words of the app, which says Closed where the API says `settled`. */
const SECTIONS = { open: 'open', snoozed: 'snoozed', closed: 'settled', shared: 'shared' } as const
type Section = keyof typeof SECTIONS
const sectionSchema = z.enum(['open', 'snoozed', 'closed', 'shared'])
/** Teler pages these; the open and snoozed chats come whole, up to a limit of its own. */
const PAGED: ReadonlySet<Section> = new Set(['closed', 'shared'])
const MAX_OFFSET = 10_000

const DAY_MS = 86_400_000
const MAX_SNOOZE_DAYS = 366
const UNIT_MS = new Map([
  ['m', 60_000],
  ['h', 3_600_000],
  ['d', DAY_MS],
])
/** An ISO time with its offset; the seconds may be left out. */
const untilSchema = z.union([timestamp, z.iso.datetime({ offset: true, precision: -1 })])

/** When a snooze ends, from exactly one of `--until <time>` and `--for <duration>`. */
function snoozeEnd(until: string | undefined, duration: string | undefined): string {
  if ((until === undefined) === (duration === undefined)) {
    throw new UsageError('teler chat snooze takes exactly one of --until or --for')
  }
  const now = Date.now()
  let end: number
  if (duration !== undefined) {
    const [, count, unit] = /^(\d{1,6})([mhd])$/.exec(duration) ?? []
    const unitMs = UNIT_MS.get(unit ?? '')
    if (unitMs === undefined) {
      throw new UsageError('--for takes minutes, hours or days, such as 30m, 3h or 2d')
    }
    end = now + Number(count) * unitMs
  } else {
    const time = untilSchema.safeParse(until)
    if (!time.success) {
      throw new UsageError(
        '--until takes an ISO time with its offset, such as 2026-01-05T09:00+01:00'
      )
    }
    end = Date.parse(time.data)
  }
  if (end <= now) throw new UsageError('A snooze must end in the future')
  if (end > now + MAX_SNOOZE_DAYS * DAY_MS) {
    throw new UsageError(`A snooze must end within ${MAX_SNOOZE_DAYS} days`)
  }
  return new Date(end).toISOString()
}

/** Where the chat is now, as Teler answered: a message meanwhile may have moved it. */
function stateWords(chatId: string, state: InboxState): string {
  if (state.snoozedUntil) {
    return `${chatId} is snoozed until ${state.snoozedUntil}; a new message or \`teler chat wake\` wakes it earlier.\n`
  }
  if (state.settledAt) {
    return `${chatId} is closed; a new message or \`teler chat reopen\` brings it back.\n`
  }
  return `${chatId} is open: neither snoozed nor closed.\n`
}

async function change(
  client: TelerApiClient,
  output: Output,
  action: 'snooze' | 'wake' | 'close' | 'reopen',
  args: string[]
) {
  const usage = `${action} <chat-id-or-url>${action === 'snooze' ? ' (--until <time> | --for <duration>)' : ''}`
  const until = action === 'snooze' ? takeOption(args, '--until') : undefined
  const duration = action === 'snooze' ? takeOption(args, '--for') : undefined
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError(`Usage: teler chat ${usage} [--json]`)
  const chatId = resolveChatId(args[0] ?? '')
  const request = () => {
    switch (action) {
      case 'snooze':
        return client.json(`/api/chat/${chatId}/snooze`, changedSchema, {
          method: 'PUT',
          body: JSON.stringify({ until: snoozeEnd(until, duration) }),
        })
      case 'wake':
        return client.json(`/api/chat/${chatId}/snooze`, changedSchema, { method: 'DELETE' })
      case 'close':
        return client.json(`/api/chat/${chatId}/settle`, changedSchema, { method: 'PUT' })
      case 'reopen':
        return client.json(`/api/chat/${chatId}/settle`, changedSchema, { method: 'DELETE' })
    }
  }
  const changed = await inOwnWords(openedToCli(request()), ACTION_REFUSALS)
  if (output.json) return emitJson(output, changed)
  output.write(stateWords(chatId, changed.inbox))
  // What waits for the person is read apart from the inbox: closing a chat does not mark it seen.
  if (action === 'close' && changed.inbox.settledAt) {
    output.write('`teler status` may still list its unseen answer until `teler chat seen`.\n')
  }
}

const NEEDS = new Map([
  ['question', 'asks you a question'],
  ['approval', 'waits for your approval'],
])

function detail({ needsYou, snoozedUntil, settledAt }: InboxState): string {
  if (snoozedUntil) return `until ${snoozedUntil}`
  if (settledAt) return `since ${settledAt}`
  return needsYou === null ? '' : (NEEDS.get(needsYou) ?? 'needs you')
}

interface Asked {
  offset: number
  /** The end of an empty answer: only the chats of one project were asked for. */
  scope: string
  /** The options the next page needs again. */
  again: string
}

function writeSection(output: Output, section: Section, page: Page, asked: Asked) {
  for (const chat of page.chats) {
    output.write(
      `${chat.id}\t${section}\t${detail(chat.inbox)}\t${escapeHumanCell(chat.title ?? 'Untitled')}\n`
    )
  }
  if (!page.hasMore) return
  const listed = asked.offset + page.chats.length
  output.write(
    `${page.total} chats are ${section}; ` +
      (PAGED.has(section)
        ? `--section ${section} --offset ${listed}${asked.again} shows the next ones.\n`
        : `only the first ${listed} are listed.\n`)
  )
}

/** The person's chats of one organization by inbox section, as the app's chat list sorts them. */
async function inbox(client: TelerApiClient, output: Output, args: string[]) {
  const sectionOption = takeOption(args, '--section')
  const offsetOption = takeOption(args, '--offset')
  const reference = takeOption(args, '--project')
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  if (args.length > 0) {
    throw new UsageError(
      'Usage: teler chat inbox [--section open|snoozed|closed|shared] [--offset <count>] [--project <id|slug>] [--org <id>] [--json]'
    )
  }
  const parsed = sectionSchema.optional().safeParse(sectionOption)
  if (!parsed.success) throw new UsageError('--section must be open, snoozed, closed or shared')
  const section = parsed.data
  const paged = section !== undefined && PAGED.has(section)
  if (offsetOption !== undefined && !paged) {
    throw new UsageError('--offset needs --section closed or --section shared')
  }
  const offset = Number(offsetOption ?? '0')
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new UsageError(`--offset must be a whole number from 0 to ${MAX_OFFSET}`)
  }
  const organizationId = await resolveOrganizationId(client, organizationOption)
  const projectId = await resolveProjectReference(client, reference, organizationId)
  const query = new URLSearchParams({ organizationId })
  if (projectId) {
    query.set('projectId', projectId)
    // With the chats of the projects inside it, as the app lists them; most projects hold none.
    query.set('inside', 'include')
  }
  if (offset > 0) query.set('offset', String(offset))
  const given = [organizationOption && '--org', reference && '--project'].filter(Boolean)
  const asked = {
    offset,
    scope: reference ? ' for this project' : '',
    again: given.length > 0 ? ` with the same ${given.join(' and ')}` : '',
  }
  if (section && paged) {
    const page = await inOwnWords(
      openedToCli(
        client.json(
          `/api/chat-inbox/${section === 'closed' ? 'settled' : 'shared'}?${query}`,
          pageSchema
        )
      ),
      INBOX_REFUSALS
    )
    return writePage(output, section, page, asked)
  }
  const all = await inOwnWords(
    openedToCli(client.json(`/api/chat-inbox?${query}`, inboxSchema)),
    INBOX_REFUSALS
  )
  if (section) return writePage(output, section, all[SECTIONS[section]], asked)
  if (output.json) return emitJson(output, all)
  for (const each of sectionSchema.options) writeSection(output, each, all[SECTIONS[each]], asked)
  if (sectionSchema.options.every((each) => all[SECTIONS[each]].chats.length === 0)) {
    output.write(`No chats in your inbox${asked.scope}.\n`)
  }
}

function writePage(output: Output, section: Section, page: Page, asked: Asked) {
  if (output.json) return emitJson(output, page)
  if (page.chats.length === 0) {
    return output.write(`No ${asked.offset > 0 ? 'more ' : ''}${section} chats${asked.scope}.\n`)
  }
  writeSection(output, section, page, asked)
}

/**
 * `teler chat inbox|snooze|wake|close|reopen`: where the person's chats wait for them, as Snooze,
 * Wake now, Close and Reopen do in the app. A new message wakes or reopens a chat by itself.
 */
export async function runChatInboxCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (action === 'inbox') await inbox(client, output, args)
  else if (action === 'snooze' || action === 'wake' || action === 'close' || action === 'reopen')
    await change(client, output, action, args)
  else return false
  return true
}

import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { UsageError } from './errors'
import { openedToCli } from './older-server'
import { projectTarget } from './project-housekeeping-command'
import { inOwnWords, type RefusalWords } from './refusal-words'

const REFUSALS: RefusalWords = {
  PROJECT_NOT_FOUND: [
    'This project was not found among those you can see; an archived one must be restored first.',
  ],
  NOT_FOUND: ['This project was not found, or you have no role in it.'],
  ADMIN_REQUIRED: [
    'Only an owner or admin of the organization can change how new chats start for everyone in a project.',
    '--mine changes it for your own new chats.',
  ],
  PROJECT_NOT_SHARED: ['This project is only yours, so there is nobody to share its chats with.'],
}

const sharingSchema = z.object({
  chatSharing: z
    .object({
      /** How new chats start for everyone who has made no choice of their own. */
      projectDefault: z.boolean(),
      /** The person's own choice; null follows the project. */
      mine: z.boolean().nullable(),
      /** How the person's next chat here starts. */
      newChatsShared: z.boolean(),
      canManage: z.boolean(),
    })
    .passthrough(),
})

const CHOICES: Readonly<Record<string, boolean | null>> = { on: true, off: false, default: null }
const USAGE = 'chat-sharing <id|slug> [--mine on|off|default | --default on|off] [--yes]'

function choice(option: string, value: string, allowed: readonly string[]): boolean | null {
  const chosen = allowed.includes(value) ? CHOICES[value] : undefined
  if (chosen === undefined)
    throw new UsageError(
      `${option} must be ${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1) ?? ''}`
    )
  return chosen
}

const word = (shared: boolean) => (shared ? 'shared' : 'private')

/**
 * `teler project chat-sharing`: whether new chats in a project start shared with everyone who can
 * open it. It prints what the server answers after a change too, never what was asked.
 */
export async function runProjectChatSharingCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (action !== 'chat-sharing') return false
  const mine = takeOption(args, '--mine')
  const projectDefault = takeOption(args, '--default')
  const yes = takeFlag(args, '--yes')
  if (mine !== undefined && projectDefault !== undefined)
    throw new UsageError('Use --mine or --default, one at a time')
  let change: { path: string; newChatsShared: boolean | null } | undefined
  if (mine !== undefined)
    change = { path: '/mine', newChatsShared: choice('--mine', mine, ['on', 'off', 'default']) }
  else if (projectDefault !== undefined)
    change = { path: '', newChatsShared: choice('--default', projectDefault, ['on', 'off']) }
  const needsYes = () =>
    new UsageError(
      `${mine === undefined ? "Everyone's" : 'Your'} new chats in this project, also those started in the app, would start readable by everyone who can open it: add --yes to do it`
    )
  if (change?.newChatsShared && !yes) throw needsYes()
  const project = await projectTarget(client, args, 1, USAGE)
  const request = (path: string, init?: RequestInit) =>
    inOwnWords(
      openedToCli(client.json(`${project}/chat-sharing${path}`, sharingSchema, init)),
      REFUSALS
    )
  // Clearing a private choice starts sharing where the project's default is shared.
  if (change?.newChatsShared === null && !yes) {
    const { projectDefault, newChatsShared } = (await request('')).chatSharing
    if (projectDefault && !newChatsShared) throw needsYes()
  }
  const { chatSharing } = await request(
    change?.path ?? '',
    change && {
      method: 'PUT',
      body: JSON.stringify({ newChatsShared: change.newChatsShared }),
    }
  )
  if (output.json) {
    emitJson(output, { projectId: project.slice(project.lastIndexOf('/') + 1), chatSharing })
    return true
  }
  output.write(
    chatSharing.newChatsShared
      ? 'Your new chats here start shared: everyone who can open the project can read them.\n'
      : 'Your new chats here start private: only you can read them.\n'
  )
  const own =
    chatSharing.mine === null
      ? ''
      : ` Your own choice, ${word(chatSharing.mine)}, comes first; --mine default clears it.`
  const manage = chatSharing.canManage ? '; you can change it with --default on|off' : ''
  output.write(`Project default: ${word(chatSharing.projectDefault)}${manage}.${own}\n`)
  if (change) output.write('Chats that already exist stay as they are.\n')
  return true
}

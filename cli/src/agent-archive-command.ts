import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { minute } from './file-trash'
import { lazy, resolveProjectReference } from './project-reference'
import { PROJECT_ID } from './skill-project'

const agentIdSchema = z.string().regex(/^agent_[0-9a-hjkmnp-tv-z]{26}$/)
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/)

const archivedSchema = z.looseObject({
  agents: z.array(
    z.looseObject({
      id: z.string(),
      label: z.string(),
      scope: z.enum(['personal', 'organization']),
      archivedAt: z.string(),
      purgeAt: z.string(),
      deleting: z.boolean(),
    })
  ),
})
const restoredSchema = z.looseObject({
  id: z.string(),
  pausedScheduleIds: z.array(z.string()).optional(),
})
const count = z.number().int().nonnegative()
const previewSchema = z.looseObject({
  counts: z.looseObject({
    chats: count,
    chatsKept: count,
    files: count,
    filesKept: count,
    dashboards: count,
    schedules: count,
  }),
  blockers: z.array(z.string()),
  fingerprint: fingerprintSchema,
})
const deletingSchema = z.looseObject({ operationId: z.string(), status: z.literal('deleting') })

/** A text a server sent, for a terminal: control and format characters (escapes, newlines) go. */
const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, '')

type Refusal = (id: string, inProject: string) => [message: string, hint: string]

/**
 * What a refusal's code means for these commands, in the CLI's words and next step. `inProject`
 * is ` --project <id>` when the command was given one, so a command it names repeats it.
 */
const REFUSALS: Readonly<Record<string, Refusal>> = {
  AGENT_NOT_FOUND: (_id, inProject) => [
    'No deleted Agent with that ID',
    `\`teler agent archived${inProject}\` lists the deleted Agents you can restore.`,
  ],
  ADMIN_REQUIRED: () => [
    'Only an organization owner or admin can do this for this Agent',
    'Ask an owner or admin, or use the Teler app.',
  ],
  AGENT_DELETING: (_id, inProject) => [
    'This Agent is being deleted permanently, so it cannot be restored',
    `\`teler agent archived${inProject}\` shows it until the deletion is done.`,
  ],
  AGENT_EXISTS: () => [
    'A live Agent already has this name',
    'Rename or delete that Agent, then restore this one again.',
  ],
  AGENT_MUST_BE_ARCHIVED: (id) => [
    'Only a deleted Agent can be deleted permanently',
    `Delete it first with \`teler agent delete ${id} --yes\`.`,
  ],
  DATA_DELETION_CHANGED: (id, inProject) => [
    'The Agent changed since the preview, so nothing was deleted',
    `Run \`teler agent delete-permanently ${id}${inProject}\` again without --confirm, read the new preview, then confirm with its fingerprint.`,
  ],
  DATA_DELETION_BUSY: () => [
    'Another permanent deletion is running in this organization',
    'Try again in a few minutes.',
  ],
  DATA_DELETION_REFUSED: (id, inProject) => [
    'Teler refused to delete this Agent permanently',
    `Run \`teler agent delete-permanently ${id}${inProject}\` without --confirm to see what blocks it.`,
  ],
}

/** Teler's refusals in the CLI's words; a 403 with no code is a server that lacks these routes. */
async function explained<T>(
  id: string,
  projectId: string | undefined,
  request: () => Promise<T>
): Promise<T> {
  try {
    return await request()
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    const refusal = error.code ? Object.hasOwn(REFUSALS, error.code) && REFUSALS[error.code] : null
    if (refusal && error.code)
      throw new CommandError(error.code, ...refusal(id, projectId ? ` --project ${projectId}` : ''))
    if (error.status === 403 && !error.code)
      throw new CommandError(
        'CLI_NOT_ALLOWED',
        'This server does not allow these commands for CLI sign-ins',
        'Do it in the Teler app, or try again after the server is updated.'
      )
    throw error
  }
}

interface Scope {
  /** The project ID to send, when `--project` named one. */
  projectId: string | undefined
  organizationId: () => Promise<string>
}

/**
 * `--project` and `--org`. Where the organization is not itself asked for, `--org` only picks
 * where a project slug is looked up, so it is refused when there is no slug to look up.
 */
async function takeScope(
  client: TelerApiClient,
  args: string[],
  orgOnlyForSlug: boolean
): Promise<Scope> {
  const project = takeOption(args, '--project')
  const organization = takeOption(args, '--org')
  if (
    orgOnlyForSlug &&
    organization !== undefined &&
    (project === undefined || PROJECT_ID.test(project))
  )
    throw new UsageError(
      '--org only picks where a --project slug is looked up; use it with --project <slug>'
    )
  const organizationId = lazy(() => resolveOrganizationId(client, organization))
  const projectId = await resolveProjectReference(client, project, organizationId)
  return { projectId, organizationId }
}

function agentArgument(args: string[], usage: string): string {
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError(`Usage: teler agent ${usage}`)
  return parseControlInput(agentIdSchema, args[0], 'Agent ID')
}

const pathOf = (path: string, projectId: string | undefined) =>
  projectId ? `${path}?${new URLSearchParams({ projectId })}` : path

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** `teler agent archived`: the deleted Agents that can still be restored. */
async function archived(client: TelerApiClient, output: Output, args: string[]) {
  const usage = 'archived [--project <id|slug>] [--org <id>] [--json]'
  const scope = await takeScope(client, args, false)
  assertNoFlags(args)
  if (args.length > 0) throw new UsageError(`Usage: teler agent ${usage}`)
  const query = new URLSearchParams({ organizationId: await scope.organizationId() })
  if (scope.projectId) query.set('projectId', scope.projectId)
  const result = await explained('', scope.projectId, () =>
    client.json(`/api/agent/archived?${query}`, archivedSchema)
  )
  if (output.json) return emitJson(output, result)
  if (result.agents.length === 0) return output.write('No deleted Agents.\n')
  for (const agent of result.agents) {
    const until = agent.deleting ? 'deleting' : `restore until ${minute(agent.purgeAt)}`
    output.write(
      plain(
        `${agent.id}  ${agent.label}  ${agent.scope}  deleted ${minute(agent.archivedAt)}  ${until}`
      ) + '\n'
    )
  }
}

/** `teler agent restore`: bring a deleted Agent back; its schedules stay paused. */
async function restore(client: TelerApiClient, output: Output, args: string[]) {
  const scope = await takeScope(client, args, true)
  const id = agentArgument(args, 'restore <agent-id> [--project <id|slug> [--org <id>]] [--json]')
  const restored = await explained(id, scope.projectId, () =>
    client.json(pathOf(`/api/agent/${id}/restore`, scope.projectId), restoredSchema, {
      method: 'POST',
    })
  )
  if (output.json) return emitJson(output, restored)
  const paused = restored.pausedScheduleIds?.length ?? 0
  const note =
    paused > 0
      ? ` Its ${plural(paused, 'schedule')} ${paused === 1 ? 'stays' : 'stay'} paused; resume ${paused === 1 ? 'it' : 'them'} in the app.`
      : ''
  output.write(`Restored ${id}.${note}\n`)
}

function previewText(id: string, preview: z.infer<typeof previewSchema>, project?: string) {
  const { counts } = preview
  const goes = [
    'the Agent and its versions',
    counts.chats > 0 ? plural(counts.chats, 'run chat') : '',
    counts.files > 0 ? plural(counts.files, 'file') : '',
    counts.dashboards > 0 ? plural(counts.dashboards, 'dashboard') : '',
    counts.schedules > 0 ? plural(counts.schedules, 'schedule') : '',
  ].filter(Boolean)
  const kept = [
    counts.chatsKept > 0 ? plural(counts.chatsKept, 'chat') : '',
    counts.filesKept > 0 ? plural(counts.filesKept, 'file') : '',
  ].filter(Boolean)
  const lines = [`Deletes ${goes[0]}${goes.length > 1 ? `, ${goes.slice(1).join(', ')}` : ''}.`]
  if (kept.length > 0) lines.push(`Keeps ${kept.join(' and ')} used elsewhere.`)
  for (const blocker of preview.blockers) lines.push(`Blocked: ${plain(blocker)}`)
  const inProject = project ? ` --project ${project}` : ''
  lines.push(
    `This cannot be undone. To delete it, run: teler agent delete-permanently ${id} --confirm ${preview.fingerprint}${inProject}`
  )
  return `${lines.join('\n')}\n`
}

/**
 * `teler agent delete-permanently`: without `--confirm`, what it would delete and keep; with the
 * fingerprint of that preview, the deletion. The fingerprint is sent as given, never read again,
 * so the deletion refuses when the Agent changed since the person saw it.
 */
async function deletePermanently(client: TelerApiClient, output: Output, args: string[]) {
  const confirm = takeOption(args, '--confirm')
  const scope = await takeScope(client, args, true)
  const id = agentArgument(
    args,
    'delete-permanently <agent-id> [--confirm <fingerprint>] [--project <id|slug> [--org <id>]] [--json]'
  )
  const fingerprint =
    confirm === undefined
      ? undefined
      : parseControlInput(fingerprintSchema, confirm, '--confirm', {
          hint: 'use the fingerprint the preview printed',
        })
  const path = pathOf(`/api/agent/${id}/data-deletion`, scope.projectId)
  if (fingerprint === undefined) {
    const preview = await explained(id, scope.projectId, () => client.json(path, previewSchema))
    if (output.json) return emitJson(output, preview)
    return output.write(previewText(id, preview, scope.projectId))
  }
  const started = await explained(id, scope.projectId, () =>
    client.json(path, deletingSchema, {
      method: 'POST',
      body: JSON.stringify({ fingerprint, requestKey: crypto.randomUUID() }),
    })
  )
  if (output.json) return emitJson(output, started)
  output.write(`Deleting ${id} permanently; it leaves \`teler agent archived\` once done.\n`)
}

/** The deleted-Agent commands; false for any other action. */
export async function runAgentArchiveCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (action === 'archived') await archived(client, output, args)
  else if (action === 'restore') await restore(client, output, args)
  else if (action === 'delete-permanently') await deletePermanently(client, output, args)
  else return false
  return true
}

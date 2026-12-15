import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption, withTimeout } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { askWebUrl, listChatAsks } from './asks-command'

const suffix = '[0-9a-hjkmnp-tv-z]{26}'
const typedId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_${suffix}$`))
const agentIdSchema = typedId('agent')
export const agentRunIdSchema = typedId('agent_run')
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

/** One saved-Agent run as `GET /api/agent-run/:id` reads it; unknown fields are kept for --json. */
const runDetailSchema = z
  .object({
    id: agentRunIdSchema,
    // Only a saved Agent's run names one; other runs are shown without.
    agentId: agentIdSchema.nullable().optional(),
    agentName: z.string().nullable().optional(),
    // A status this CLI does not know yet is shown as it is and waited on like a running one.
    status: z.string().min(1).max(40),
    chatId: typedId('chat').nullable().optional(),
    organizationId: z.string(),
    errorMessage: z.string().nullable().optional(),
    resultSummary: z.string().nullable().optional(),
    creditsUsed: z.string().nullable().optional(),
  })
  .passthrough()
export type AgentRunDetail = z.infer<typeof runDetailSchema>

const cancelledSchema = z.object({ cancelled: z.number().int().nonnegative() })
const postSchema = z.object({ id: typedId('post') }).passthrough()
const deliverySchema = z
  .object({
    alertEmail: z
      .object({ toOwner: z.boolean(), colleagueNames: z.array(z.string()) })
      .passthrough()
      .optional(),
    lastSentAt: z.string().nullable().optional(),
    trouble: z
      .object({
        state: z.string(),
        retryAt: z.string().nullable().optional(),
        recipientName: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough()
const retrySchema = z.object({ requeued: z.number().int().nonnegative() })

function lines(text: string): string {
  return text
    .split('\n')
    .map((line) => escapeHumanCell(line))
    .join('\n')
}

/**
 * The run's receipt: id, status, Agent and credits, then its summary or what went wrong. With
 * --json it is one document, with `extra` (the generated key, where to approve) merged in.
 */
export function emitAgentRun(
  output: Output,
  run: AgentRunDetail,
  extra: Record<string, unknown> = {}
): void {
  if (output.json) return emitJson(output, { ...run, ...extra })
  const name = escapeHumanCell(run.agentName ?? run.agentId ?? '-')
  const credits = run.creditsUsed ? `\tcredits=${run.creditsUsed}` : ''
  output.write(`${run.id}\t${escapeHumanCell(run.status)}\t${name}${credits}\n`)
  if (output.metadataOnly) return
  if (run.resultSummary) output.write(`${lines(run.resultSummary.replace(/\n+$/, ''))}\n`)
  if (run.errorMessage) output.write(`${lines(run.errorMessage)}\n`)
}

function oneRunId(args: string[], usage: string): string {
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError(`Usage: teler agent ${usage}`)
  return parseControlInput(agentRunIdSchema, args[0], 'run ID')
}

export interface FollowDependencies {
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
}

function sleepUnlessAborted(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'))
    const timer = setTimeout(resolve, milliseconds)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      },
      { once: true }
    )
  })
}

/** Where the person answers the approval a waiting run asks for. */
async function whereToApprove(
  client: TelerApiClient,
  run: AgentRunDetail,
  signal?: AbortSignal
): Promise<string> {
  const asks = run.chatId
    ? await listChatAsks(client, run.organizationId, run.chatId, signal).catch(() => [])
    : []
  const url = asks.map((ask) => askWebUrl(client, ask)).find(Boolean)
  const origin = client.baseUrl.origin
  return url ?? (run.agentId ? `${origin}/agents/${run.agentId}` : origin)
}

/**
 * Read a run until it finishes, then print its receipt. A run that waits for someone's approval
 * says once where to give it and keeps waiting. Exits 1 when it failed or was cancelled.
 */
export async function followAgentRun(
  client: TelerApiClient,
  output: Output,
  runId: string,
  timeout: string | undefined,
  dependencies: FollowDependencies = {},
  extra: Record<string, unknown> = {}
): Promise<void> {
  const sleep = dependencies.sleep ?? sleepUnlessAborted
  const receipt: Record<string, unknown> = { ...extra }
  let last: AgentRunDetail | undefined
  try {
    await withTimeout(timeout, async (signal) => {
      for (;;) {
        last = await client.json(`/api/agent-run/${runId}`, runDetailSchema, { signal })
        if (TERMINAL.has(last.status)) return
        // Said once; --json keeps one document and names the place in the final receipt.
        if (last.status === 'waiting' && receipt.approvalUrl === undefined) {
          receipt.approvalUrl = await whereToApprove(client, last, signal)
          if (!output.json)
            output.write(
              `${runId} waits for your approval in the Teler app: ${receipt.approvalUrl}\n`
            )
        }
        // A person answers in minutes, not seconds: read less often while the run waits.
        await sleep(last.status === 'waiting' ? 5000 : 1000, signal)
      }
    })
  } catch (error) {
    if (error instanceof CommandError && error.code === 'TIMEOUT' && last) {
      emitAgentRun(output, last, receipt)
      throw new CommandError(
        'TIMEOUT',
        `Waiting timed out; the run goes on. Follow it again: teler agent run-show ${runId} --wait`
      )
    }
    throw error
  }
  if (!last) return
  emitAgentRun(output, last, receipt)
  if (last.status !== 'completed')
    throw new CommandError('AGENT_RUN_NOT_COMPLETED', `The run ended ${last.status}`)
}

/** `teler agent run-show`: one run's receipt, or with --wait, its receipt once it ends. */
async function runShow(client: TelerApiClient, output: Output, args: string[]) {
  const wait = takeFlag(args, '--wait')
  const timeout = takeOption(args, '--timeout')
  if (timeout !== undefined && !wait) throw new UsageError('--timeout is only valid with --wait')
  const runId = oneRunId(args, 'run-show <run-id> [--wait [--timeout <seconds>]]')
  if (wait) return await followAgentRun(client, output, runId, timeout)
  emitAgentRun(output, await client.json(`/api/agent-run/${runId}`, runDetailSchema))
}

/** `teler agent run-cancel`: stop a run and the runs it started, as Stop does in the app. */
async function runCancel(client: TelerApiClient, output: Output, args: string[]) {
  const runId = oneRunId(args, 'run-cancel <run-id>')
  const result = await client.json(`/api/agent-run/${runId}/cancel`, cancelledSchema, {
    method: 'POST',
  })
  if (output.json) return emitJson(output, { runId, ...result })
  output.write(
    result.cancelled === 0
      ? `${runId} had already finished; nothing to stop\n`
      : `Stopped ${runId}${result.cancelled > 1 ? ` and ${result.cancelled - 1} run(s) it started` : ''}\n`
  )
}

/** `teler agent run-post`: compose a finished run's result as a private post. */
async function runPost(client: TelerApiClient, output: Output, args: string[]) {
  const runId = oneRunId(args, 'run-post <run-id>')
  const post = await client.json(`/api/agent-run/${runId}/post`, postSchema, { method: 'POST' })
  if (output.json) return emitJson(output, post)
  output.write(`Posted ${runId} as ${post.id} (private). Read it: teler post get ${post.id}\n`)
}

/** `teler agent delivery`: how an Agent's result emails fared; --retry sends the failed ones again. */
async function delivery(
  client: TelerApiClient,
  output: Output,
  args: string[],
  organizationId: () => Promise<string>
) {
  const retry = takeFlag(args, '--retry')
  const organization = takeOption(args, '--org')
  assertNoFlags(args)
  if (args.length !== 1)
    throw new UsageError('Usage: teler agent delivery <agent-id> [--retry] [--org <id>]')
  const agentId = parseControlInput(agentIdSchema, args[0], 'Agent ID')
  const query = new URLSearchParams({ organizationId: organization ?? (await organizationId()) })
  if (retry) {
    const result = await client.json(
      `/api/agent/${agentId}/result-delivery/retry?${query}`,
      retrySchema,
      { method: 'POST' }
    )
    if (output.json) return emitJson(output, result)
    return output.write(
      result.requeued === 0
        ? 'No failed emails to send again\n'
        : `Sending ${result.requeued} failed email(s) again\n`
    )
  }
  const read = await client.json(`/api/agent/${agentId}/result-delivery?${query}`, deliverySchema)
  if (output.json) return emitJson(output, read)
  output.write(deliveryWords(agentId, read))
}

function deliveryWords(agentId: string, read: z.infer<typeof deliverySchema>): string {
  const email = read.alertEmail
  const to = [...(email?.toOwner ? ['you'] : []), ...(email?.colleagueNames ?? [])]
  const trouble = read.trouble
  const troubleLine = !trouble
    ? 'none'
    : trouble.state === 'waiting'
      ? `an email is late${trouble.retryAt ? `; it is tried again at ${trouble.retryAt}` : ''}`
      : `an email to ${trouble.recipientName ?? 'a recipient'} could not be confirmed. Send it again: teler agent delivery ${agentId} --retry`
  return (
    [
      `Alert email to: ${to.length ? to.map((name) => escapeHumanCell(name)).join(', ') : 'nobody'}`,
      `Last sent: ${escapeHumanCell(read.lastSentAt ?? 'never')}`,
      `Trouble: ${escapeHumanCell(troubleLine)}`,
    ].join('\n') + '\n'
  )
}

/** The run commands beside `teler agent run`; false when the action is not one of them. */
export async function runAgentRunFollowCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output,
  organizationId: () => Promise<string>
): Promise<boolean> {
  if (action === 'run-show') await runShow(client, output, args)
  else if (action === 'run-cancel') await runCancel(client, output, args)
  else if (action === 'run-post') await runPost(client, output, args)
  else if (action === 'delivery') await delivery(client, output, args, organizationId)
  else return false
  return true
}

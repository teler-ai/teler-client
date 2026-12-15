import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

const suffix = '[0-9a-hjkmnp-tv-z]{26}'
export const agentIdSchema = z.string().regex(new RegExp(`^agent_${suffix}$`))
const revisionSchema = z.coerce.number().int().min(1).max(2_147_483_647)
const capSchema = z.number().int().min(1).max(1_000_000)

const toggledSchema = z.object({ disabled: z.boolean() }).passthrough()
const runCapSchema = z
  .object({
    agentId: z.string(),
    monthlyCreditCap: z.number().nullable(),
    creditsUsedThisMonth: z.number(),
    capResetsAt: z.string(),
    usualMonthCredits: z.string().nullable().optional(),
    stopped: z.boolean().optional(),
  })
  .passthrough()
const versionsSchema = z
  .object({
    currentRevision: z.number().int(),
    versions: z.array(
      z
        .object({
          revision: z.number().int(),
          source: z.string(),
          actorDisplayName: z.string().nullable(),
          changedFields: z.array(z.string()),
          createdAt: z.string(),
        })
        .passthrough()
    ),
    nextBeforeRevision: z.number().int().nullable().optional(),
  })
  .passthrough()
const restoredSchema = z
  .object({
    revision: z.number().int(),
    changed: z.boolean(),
    waitingVersionId: z.string().optional(),
  })
  .passthrough()
const approvalsSchema = z
  .object({
    approvalExpiryHours: z.number().nullable(),
    alwaysAllowed: z.array(
      z.object({ capability: z.string(), since: z.string(), held: z.boolean() }).passthrough()
    ),
  })
  .passthrough()
const sendsSchema = z
  .object({
    choices: z.array(z.object({ destinationId: z.string(), label: z.string() }).passthrough()),
    picked: z.array(z.string()),
    email: z
      .object({ recipients: z.array(z.object({ address: z.string() }).passthrough()) })
      .passthrough()
      .optional(),
  })
  .passthrough()

function oneAgent(args: string[], usage: string): string {
  assertNoFlags(args)
  if (args.length !== 1) throw new UsageError(`Usage: teler agent ${usage}`)
  return parseControlInput(agentIdSchema, args[0], 'Agent ID')
}

function changeInApp(client: TelerApiClient, agentId: string): string {
  return `Change it in the Teler app: ${client.baseUrl.origin}/agents/${agentId}\n`
}

/** `teler agent enable|disable`: turn an Agent on or off for you, or for everyone (admins). */
async function toggle(client: TelerApiClient, output: Output, action: string, args: string[]) {
  const orgWide = takeFlag(args, '--org-wide')
  const agentId = oneAgent(args, `${action} <agent-id> [--org-wide]`)
  // A starter schedule proposal is accepted in the app, where its schedule is shown.
  const body = action === 'enable' ? { orgWide, scheduleChoice: 'none' } : { orgWide }
  const result = await client.json(`/api/agent/${agentId}/${action}`, toggledSchema, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (output.json) return emitJson(output, { agentId, ...result })
  const who = orgWide ? 'for everyone in the organization' : 'for you'
  output.write(`${agentId} is ${result.disabled ? 'off' : 'on'} ${who}\n`)
}

/** `teler agent run-cap`: the most credits an Agent's runs may use a month. */
async function runCap(client: TelerApiClient, output: Output, args: string[]) {
  const monthly = takeOption(args, '--monthly-credits')
  const none = takeFlag(args, '--none')
  const confirmed = takeFlag(args, '--yes')
  const agentId = oneAgent(
    args,
    'run-cap <agent-id> [--monthly-credits <1-1000000> | --none] --yes'
  )
  if (monthly !== undefined && none) throw new UsageError('Use --monthly-credits or --none')
  const path = `/api/agent/${agentId}/run-cap`
  if (monthly === undefined && !none) {
    const read = await client.json(path, runCapSchema)
    if (output.json) return emitJson(output, read)
    return output.write(capWords(read))
  }
  // Either way the Agent's runs may spend more (or stop at once): the person says yes first.
  if (!confirmed) throw new UsageError('Changing what an Agent may spend needs --yes')
  const creditsPerMonth = none
    ? null
    : parseControlInput(capSchema, Number(monthly), '--monthly-credits')
  const saved = await client.json(path, runCapSchema, {
    method: 'PUT',
    body: JSON.stringify({ creditsPerMonth }),
  })
  if (output.json) return emitJson(output, saved)
  output.write(capWords(saved))
}

function capWords(cap: z.infer<typeof runCapSchema>): string {
  const limit =
    cap.monthlyCreditCap === null
      ? 'no monthly cap'
      : `a cap of ${cap.monthlyCreditCap} credits a month`
  const stopped = cap.stopped ? '; stopped at its cap until it resets' : ''
  return `${cap.agentId} has ${limit}; ${cap.creditsUsedThisMonth} used this month, resets ${cap.capResetsAt}${stopped}\n`
}

/** `teler agent versions`: an Agent's recorded versions, newest first. */
async function versions(client: TelerApiClient, output: Output, args: string[]) {
  const agentId = oneAgent(args, 'versions <agent-id>')
  const read = await client.json(`/api/agent/${agentId}/versions`, versionsSchema)
  if (output.json) return emitJson(output, read)
  for (const version of read.versions) {
    const live = version.revision === read.currentRevision ? '\tlive' : ''
    const who = escapeHumanCell(version.actorDisplayName ?? '-')
    const fields = escapeHumanCell(version.changedFields.join(',') || '-')
    output.write(
      `${version.revision}\t${version.createdAt}\t${escapeHumanCell(version.source)}\t${who}\t${fields}${live}\n`
    )
  }
}

/** `teler agent restore-version`: make an earlier version the Agent's definition again. */
async function restoreVersion(client: TelerApiClient, output: Output, args: string[]) {
  assertNoFlags(args)
  if (args.length !== 2)
    throw new UsageError('Usage: teler agent restore-version <agent-id> <revision>')
  const agentId = parseControlInput(agentIdSchema, args[0], 'Agent ID')
  const revision = parseControlInput(revisionSchema, args[1], 'revision')
  // Restore applies to the version read now: a change made meanwhile refuses it.
  const { currentRevision } = await client.json(
    `/api/agent/${agentId}/versions?limit=1`,
    versionsSchema
  )
  const restored = await client.json(
    `/api/agent/${agentId}/versions/${revision}/restore`,
    restoredSchema,
    { method: 'POST', body: JSON.stringify({ expectedRevision: currentRevision }) }
  )
  if (output.json) return emitJson(output, restored)
  if (restored.waitingVersionId)
    return output.write(
      `Saved revision ${revision} as a version that waits for its tests: teler agent tests ${agentId}\n`
    )
  output.write(
    restored.changed
      ? `Restored revision ${revision}; ${agentId} is now at revision ${restored.revision}\n`
      : `${agentId} already matches revision ${revision}\n`
  )
}

/** `teler agent approvals`: how long its runs wait for an approval and what is always allowed. */
async function approvals(client: TelerApiClient, output: Output, args: string[]) {
  const agentId = oneAgent(args, 'approvals <agent-id>')
  const read = await client.json(`/api/agent-run-approvals/${agentId}`, approvalsSchema)
  if (output.json) return emitJson(output, read)
  const hours = read.approvalExpiryHours
  output.write(
    `A run waits for an approval ${hours === null ? 'until someone decides' : `up to ${hours} hour(s)`}\n`
  )
  for (const allowed of read.alwaysAllowed)
    output.write(
      `always allowed\t${escapeHumanCell(allowed.capability)}\tsince ${allowed.since}${allowed.held ? '' : '\t(not in effect)'}\n`
    )
  output.write(changeInApp(client, agentId))
}

/** `teler agent sends`: where an Agent posts and who it emails outside Teler. */
async function sends(client: TelerApiClient, output: Output, args: string[]) {
  const agentId = oneAgent(args, 'sends <agent-id>')
  const read = await client.json(`/api/agent-outbound-sends/${agentId}`, sendsSchema)
  if (output.json) return emitJson(output, read)
  const labels = new Map(read.choices.map((choice) => [choice.destinationId, choice.label]))
  const postsIn = read.picked.map((id) => escapeHumanCell(labels.get(id) ?? id))
  const sendsTo = (read.email?.recipients ?? []).map((to) => escapeHumanCell(to.address))
  output.write(`Posts in: ${postsIn.join(', ') || 'nowhere'}\n`)
  output.write(`Sends to: ${sendsTo.join(', ') || 'nobody'}\n`)
  output.write(changeInApp(client, agentId))
}

/** An Agent's settings, as its owner changes them on the Agent page; false for other actions. */
export async function runAgentConfigCommand(
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (action === 'enable' || action === 'disable') await toggle(client, output, action, args)
  else if (action === 'run-cap') await runCap(client, output, args)
  else if (action === 'versions') await versions(client, output, args)
  else if (action === 'restore-version') await restoreVersion(client, output, args)
  else if (action === 'approvals') await approvals(client, output, args)
  else if (action === 'sends') await sends(client, output, args)
  else return false
  return true
}

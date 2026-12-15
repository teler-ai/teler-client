import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { agentIdSchema } from './agent-config-command'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'

const runIdSchema = z.string().regex(/^agent_run_[0-9a-hjkmnp-tv-z]{26}$/)
const organizationIdSchema = z.string().regex(/^org_[0-9a-hjkmnp-tv-z]{26}$/)
const exampleIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .max(64)
const limitSchema = z.coerce.number().int().min(1).max(2_000)
const reasonSchema = z.string().trim().min(1).max(280)

const roundSchema = z
  .object({
    id: z.string(),
    revision: z.number().int(),
    waitingVersionId: z.string().nullable(),
    status: z.string(),
    startedAt: z.string(),
    credits: z.string(),
    pending: z.number().int().optional(),
    counts: z.object({
      passes: z.number(),
      fails: z.number(),
      differs: z.number(),
      errors: z.number(),
    }),
  })
  .passthrough()
/** `GET /api/agent-tests/:agentId`, as much of it as the CLI prints; the rest is kept for --json. */
const testsSchema = z
  .object({
    agentId: z.string(),
    revision: z.number().int(),
    limitCredits: z.string(),
    waiting: z
      .object({
        id: z.string(),
        baseRevision: z.number().int(),
        savedByName: z.string().nullable(),
        savedAt: z.string(),
        changedFields: z.array(z.string()),
        state: z.string().optional(),
      })
      .passthrough()
      .nullable(),
    examples: z
      .object({
        version: z.number().int(),
        rows: z.array(
          z.object({ id: z.string(), name: z.string(), kind: z.string() }).passthrough()
        ),
      })
      .passthrough()
      .nullable(),
    rounds: z.array(roundSchema),
    estimate: z.object({ credits: z.string(), basis: z.string() }).passthrough(),
  })
  .passthrough()
type Tests = z.infer<typeof testsSchema>
const okSchema = z.object({ ok: z.literal(true) })
const agentOrganizationSchema = z.object({ organizationId: organizationIdSchema }).passthrough()

const USAGE = `Usage: teler agent tests <agent-id> [--org <id>]
       teler agent tests add-run <agent-id> <run-id> [--name <text>] [--org <id>]
       teler agent tests run <agent-id> [--waiting] [--example <id>] [--retry-errors] --yes [--org <id>]
       teler agent tests limit <agent-id> --credits <n> --yes [--org <id>]
       teler agent tests make-live <agent-id> --reason <text> --yes [--org <id>]
       teler agent tests discard <agent-id> [--org <id>]`

function emitTests(output: Output, tests: Tests): void {
  if (output.json) return emitJson(output, tests)
  output.write(
    `${tests.agentId}\trevision ${tests.revision}\ttest limit ${tests.limitCredits} credits\tnext round about ${tests.estimate.credits} credits\n`
  )
  const waiting = tests.waiting
  if (waiting)
    output.write(
      `waiting\t${waiting.id}\t${escapeHumanCell(waiting.state ?? '-')}\tsaved by ${escapeHumanCell(waiting.savedByName ?? '-')} ${waiting.savedAt}\tchanged ${escapeHumanCell(waiting.changedFields.join(',') || '-')}\n`
    )
  for (const example of tests.examples?.rows ?? [])
    output.write(
      `example\t${escapeHumanCell(example.id)}\t${escapeHumanCell(example.kind)}\t${escapeHumanCell(example.name)}\n`
    )
  const latest = [...tests.rounds].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  for (const round of latest.slice(0, 5)) {
    const { passes, fails, differs, errors } = round.counts
    const on = round.waitingVersionId ? 'waiting version' : `revision ${round.revision}`
    output.write(
      `round\t${round.id}\t${escapeHumanCell(round.status)}\t${on}\tpass ${passes} fail ${fails} differ ${differs} error ${errors}\tcredits=${round.credits}\n`
    )
  }
}

/** `teler agent tests …`: an Agent's Tests, as its Tests tab shows and runs them. */
export async function runAgentTestsCommand(
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<void> {
  const verbs = new Set(['add-run', 'run', 'limit', 'make-live', 'discard'])
  const verb = args[0] !== undefined && verbs.has(args[0]) ? args.shift() : 'show'
  const org = takeOption(args, '--org')
  const name = takeOption(args, '--name')
  const example = takeOption(args, '--example')
  const credits = takeOption(args, '--credits')
  const reason = takeOption(args, '--reason')
  const waitingFlag = takeFlag(args, '--waiting')
  const retryErrors = takeFlag(args, '--retry-errors')
  const confirmed = takeFlag(args, '--yes')
  assertNoFlags(args)
  const expected = verb === 'add-run' ? 2 : 1
  if (args.length !== expected) throw new UsageError(USAGE)
  const agentId = parseControlInput(agentIdSchema, args[0], 'Agent ID')
  // The Tests live in the Agent's organization: read it from the Agent unless --org names it.
  const organizationId = org
    ? parseControlInput(organizationIdSchema, org, '--org')
    : (await client.json(`/api/agent/${agentId}`, agentOrganizationSchema)).organizationId
  const base = `/api/agent-tests/${agentId}`
  const query = `?${new URLSearchParams({ organizationId })}`
  const read = () => client.json(`${base}${query}`, testsSchema)
  const send = <T>(path: string, schema: z.ZodType<T>, method: string, body: unknown) =>
    client.json(`${base}${path}${query}`, schema, { method, body: JSON.stringify(body) })

  if (verb === 'show') return emitTests(output, await read())
  if (verb === 'add-run') {
    const runId = parseControlInput(runIdSchema, args[1], 'run ID')
    const current = await read()
    const body = {
      runId,
      expectedVersion: current.examples?.version ?? null,
      ...(name === undefined ? {} : { name }),
    }
    return emitTests(output, await send('/examples/from-run', testsSchema, 'POST', body))
  }
  if (verb === 'run') {
    const current = await read()
    // A round runs the Agent on every example and costs credits like its runs.
    if (!confirmed)
      throw new UsageError(
        `A test round costs about ${current.estimate.credits} credits; pass --yes once the person agrees`
      )
    if (waitingFlag && !current.waiting)
      throw new CommandError('NO_WAITING_VERSION', 'No version waits for its tests')
    const body = {
      ...(waitingFlag && current.waiting ? { waitingVersionId: current.waiting.id } : {}),
      ...(example === undefined
        ? {}
        : { exampleId: parseControlInput(exampleIdSchema, example, '--example') }),
      ...(retryErrors ? { retryErrorsOnly: true } : {}),
    }
    return emitTests(output, await send('/rounds', testsSchema, 'POST', body))
  }
  if (verb === 'limit') {
    if (credits === undefined) throw new UsageError(USAGE)
    if (!confirmed) throw new UsageError('Changing what the tests may spend needs --yes')
    const body = { credits: parseControlInput(limitSchema, credits, '--credits') }
    return emitTests(output, await send('/limit', testsSchema, 'PUT', body))
  }
  const current = await read()
  if (!current.waiting)
    throw new CommandError('NO_WAITING_VERSION', 'No version waits for its tests')
  const waitingVersionId = current.waiting.id
  if (verb === 'make-live') {
    if (reason === undefined) throw new UsageError(USAGE)
    // Making a version live without passing tests is the person's call, with their reason.
    if (!confirmed) throw new UsageError('Making a version live without its tests needs --yes')
    const body = { waitingVersionId, reason: parseControlInput(reasonSchema, reason, '--reason') }
    await send('/waiting/make-live', okSchema, 'POST', body)
  } else await send('/waiting/discard', okSchema, 'POST', { waitingVersionId })
  if (output.json) return emitJson(output, { agentId, waitingVersionId, decided: verb })
  output.write(
    verb === 'make-live'
      ? `${waitingVersionId} is live on ${agentId}\n`
      : `Discarded ${waitingVersionId}; ${agentId} stays at revision ${current.revision}\n`
  )
}

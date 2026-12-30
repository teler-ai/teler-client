import { readSse } from './sse'
import { runResourceAction } from './resource-actions'
import { runPostTranslateCommand } from './post-translate-command'
import { runPostExportCommand } from './post-export-command'
import { runPostPageCommand } from './post-page-command'
import { runPostStyleCommand } from './post-style-command'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { takeFlag } from './command-args'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { CommandError, UsageError } from './errors'
import { runPostCheckCommand } from './post-check-command'
import { createPost } from './post-create'
import { POST_WRITE_REFUSALS } from './post-refusals'
import { inOwnWords } from './refusal-words'
import {
  getDashboard,
  getPost,
  listDashboards,
  listPosts,
  resourcePath,
  resourceIdSchema,
  emitResource,
} from './read-resources'

const postDraftErrorCodeSchema = z.enum([
  'CANCELLED',
  'GENERATION_FAILED',
  'INSUFFICIENT_CREDITS',
  'POST_NOT_FOUND',
  'ARTIFACT_NOT_IN_CHAT',
])
const POST_DRAFT_ERROR_MESSAGES = {
  CANCELLED: 'Post draft generation was cancelled',
  GENERATION_FAILED: 'Post draft generation failed',
  INSUFFICIENT_CREDITS: 'Not enough credits to generate a post draft',
  POST_NOT_FOUND: 'Post not found',
  ARTIFACT_NOT_IN_CHAT: 'A selected chart or file is not available in this post’s chat',
}

function takeOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new UsageError(`${name} requires a value`)
  args.splice(index, 2)
  return value
}

function parseInteger(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number
): number {
  if (raw === undefined) return fallback
  const value = Number(raw)
  if (
    !Number.isInteger(value) ||
    value < min ||
    value > (name === '--limit' ? 100 : Number.MAX_SAFE_INTEGER)
  ) {
    throw new UsageError(
      `${name} must be an integer ${name === '--limit' ? 'from 1 to 100' : 'of 0 or greater'}`
    )
  }
  return value
}

export async function runResourceCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group === 'artifact' && action === 'source') {
    const organizationId = takeOption(args, '--org')
    if (args.length !== 1 || !/^artifact_[0-9a-hjkmnp-tv-z]{26}$/.test(args[0] ?? ''))
      throw new UsageError('Usage: teler artifact source <artifact-id> [--org <id>]')
    const path = await resourcePath(client, `artifact/${args[0]}/source`, organizationId)
    emitResource(
      output,
      await client.json(path, z.object({ timestamp: z.string(), source: z.string() }).strict())
    )
    return true
  }
  if (group !== 'post' && group !== 'dashboard') return false
  const organizationId = takeOption(args, '--org')
  if (group === 'post' && action === 'translate') {
    await runPostTranslateCommand(client, output, args, organizationId)
    return true
  }
  if (group === 'post') {
    const context = { client, output, organizationId }
    if (await runPostPageCommand(action, args, context)) return true
    if (await runPostCheckCommand(action, args, context)) return true
    if (await runPostStyleCommand(action, args, context)) return true
    if (await runPostExportCommand(action, args, context)) return true
  }
  if (await runResourceAction(group, action, args, client, output, organizationId)) return true
  if (action === 'list') {
    const projectId = takeOption(args, '--project')
    const limit = parseInteger(takeOption(args, '--limit'), '--limit', 20, 1)
    const offset = parseInteger(takeOption(args, '--offset'), '--offset', 0, 0)
    const filters = Object.fromEntries(
      [
        'cursor',
        'ownership',
        'visibility',
        'query',
        'sort',
        'order',
        ...(group === 'post' ? ['formats'] : []),
      ].map((key) => [key, takeOption(args, `--${key}`)])
    )
    if (args.some((arg) => arg.startsWith('-'))) throw new UsageError('Unknown option')
    if (args.length > 0) throw new UsageError(`Usage: teler ${group} list [options]`)
    const options = { organizationId, projectId, limit, offset, ...filters }
    if (group === 'post') await listPosts(client, output, options)
    else await listDashboards(client, output, options)
    return true
  }
  if (action === 'get') {
    const widgetIds = group === 'dashboard' ? takeOption(args, '--widget-ids') : undefined
    const include = takeOption(args, '--include') ?? 'both'
    if (include && !['metadata', 'data', 'both'].includes(include))
      throw new UsageError('--include must be metadata, data, or both')
    if (args.some((arg) => arg.startsWith('-')) || args.length !== 1) {
      throw new UsageError(`Usage: teler ${group} get <${group}-id> [--org <id>]`)
    }
    if (group === 'post') await getPost(client, output, args[0] ?? '', organizationId, include)
    else await getDashboard(client, output, args[0] ?? '', organizationId, include, widgetIds)
    return true
  }
  if (['create', 'update', 'delete', 'refresh', 'move', 'generate'].includes(action ?? '')) {
    const file = takeOption(args, '--file')
    const yes = takeFlag(args, '--yes')
    const idempotencyKey = takeOption(args, '--idempotency-key')
    const creatingPost = group === 'post' && action === 'create'
    const project = creatingPost ? takeOption(args, '--project') : undefined
    if (args.some((arg) => arg.startsWith('-'))) throw new UsageError('Unknown option')
    const creating = action === 'create'
    if (args.length !== (creating ? 0 : 1))
      throw new UsageError(
        `Usage: teler ${group} ${action} ${creating ? '' : '<id>'} [--file <json-file>]`
      )
    if (!creating && !resourceIdSchema(group).safeParse(args[0]).success)
      throw new UsageError(`Invalid ${group} ID`)
    if (action === 'delete' && !yes) throw new UsageError('Deletion requires --yes')
    if (action === 'refresh' && group !== 'dashboard')
      throw new UsageError('Only dashboards support refresh')
    if (action === 'generate' && group !== 'post')
      throw new UsageError('Only posts support generate')
    const needsBody = ['create', 'update', 'move', 'generate'].includes(action ?? '')
    if (needsBody && !file) throw new UsageError('--file is required')
    if (!needsBody && file) throw new UsageError('--file is not supported for this operation')
    let body: string | undefined
    if (file) {
      try {
        const value: unknown = JSON.parse(await readFile(file, 'utf8'))
        if (!z.record(z.string(), z.unknown()).safeParse(value).success) throw new Error()
        body = JSON.stringify(value)
      } catch {
        throw new UsageError('Unable to read a JSON object from --file')
      }
    }
    if (creatingPost && body) {
      const post = JSON.parse(body) as Record<string, unknown>
      emitResource(
        output,
        await createPost(client, { post, organizationId, project, idempotencyKey })
      )
      return true
    }
    const suffix =
      action === 'move'
        ? '/project'
        : action === 'refresh'
          ? '/refresh'
          : action === 'generate'
            ? '/generate'
            : ''
    const path = await resourcePath(
      client,
      group + (creating ? '' : `/${args[0]}`) + suffix,
      organizationId
    )
    if (creating && group === 'dashboard' && body) {
      const organization = new URL(path, client.baseUrl).searchParams.get('organizationId')
      body = JSON.stringify({ ...JSON.parse(body), organizationId: organization })
    }
    const sent = client.request(path, {
      method:
        action === 'delete'
          ? 'DELETE'
          : ['update', 'move'].includes(action ?? '')
            ? 'PATCH'
            : 'POST',
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    })
    const written = group === 'post' && action === 'update'
    const response = await (written ? inOwnWords(sent, POST_WRITE_REFUSALS) : sent)
    if (
      action === 'generate' &&
      response.body &&
      response.headers.get('Content-Type')?.includes('text/event-stream')
    ) {
      let completed = false
      for await (const event of readSse(response.body)) {
        if (event.kind !== 'data') continue
        if (event.value && typeof event.value === 'object' && 'type' in event.value) {
          if (event.value.type === 'error') {
            const code =
              postDraftErrorCodeSchema.safeParse(
                'code' in event.value ? event.value.code : undefined
              ).data ?? 'GENERATION_FAILED'
            throw new CommandError(code, POST_DRAFT_ERROR_MESSAGES[code])
          }
          if (event.value.type === 'complete') completed = true
        }
        emitResource(output, event.value)
      }
      if (!completed)
        throw new CommandError('GENERATION_FAILED', 'Post draft generation did not complete')
      return true
    }
    emitResource(output, response.status === 204 ? { deleted: true } : await response.json())
    return true
  }
  throw new UsageError(
    `Unknown ${group} command. Use list, get, create, update, delete, move, ${group === 'dashboard' ? 'or refresh' : 'generate, or translate'}.`
  )
}

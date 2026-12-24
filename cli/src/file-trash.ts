import { z } from 'zod'
import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { codeFileIdSchema } from './code-file-contract'
import { emitJson, resolveOrganizationId } from './command-output'
import { CommandError, UsageError } from './errors'
import { resolveFileTarget } from './file-target'

const trashedSchema = z.object({
  deleted: z.number().int(),
  recoverableUntil: z.string().nullable().optional(),
})
const restoredSchema = z.object({ restored: z.number().int() })
const trashSchema = z.object({
  items: z.array(
    z.looseObject({
      id: codeFileIdSchema,
      name: z.string(),
      path: z.string().nullable(),
      scope: z.enum(['organization', 'personal']),
      deletedAt: z.string().nullable(),
      recoverableUntil: z.string().nullable(),
    })
  ),
  total: z.number().int(),
})

interface OrganizationOption {
  organizationId?: string
  signal?: AbortSignal
}

/** A time the server gave, to the minute, in UTC. */
export function minute(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

export async function trashFile(
  client: TelerApiClient,
  output: Output,
  options: OrganizationOption & { target: string }
): Promise<void> {
  const file = await resolveFileTarget(client, options.target, {
    organization: () => resolveOrganizationId(client, options.organizationId, options.signal),
    signal: options.signal,
  })
  if (file.kind === 'folder') {
    throw new CommandError('FOLDER_DELETE_IN_APP', 'Folders are deleted in the Teler app')
  }
  const { id } = file
  const result = await client.json(`/api/documents/${id}`, trashedSchema, {
    method: 'DELETE',
    signal: options.signal,
  })
  const recoverableUntil = result.recoverableUntil ?? null
  if (output.json) return emitJson(output, { id, status: 'trashed', recoverableUntil })
  output.write(
    recoverableUntil
      ? `Moved to trash; restore until ${minute(recoverableUntil)} with \`teler files restore ${id}\`.\n`
      : `Moved to trash; restore it with \`teler files restore ${id}\`.\n`
  )
}

export async function restoreFile(
  client: TelerApiClient,
  output: Output,
  options: { id: string; signal?: AbortSignal }
): Promise<void> {
  if (!codeFileIdSchema.safeParse(options.id).success) {
    throw new UsageError('Name the File by its ID, as `teler files trash` shows it')
  }
  const result = await client.json(`/api/documents/${options.id}/restore`, restoredSchema, {
    method: 'POST',
    signal: options.signal,
  })
  if (output.json) return emitJson(output, { id: options.id, status: 'restored', ...result })
  output.write(`Restored ${options.id}.\n`)
}

export async function listTrash(
  client: TelerApiClient,
  output: Output,
  options: OrganizationOption & { limit: number; offset: number }
): Promise<void> {
  const organizationId = await resolveOrganizationId(client, options.organizationId, options.signal)
  const query = new URLSearchParams({
    organizationId,
    deleted: 'true',
    limit: String(options.limit),
    offset: String(options.offset),
  })
  const result = await client.json(`/api/documents?${query}`, trashSchema, {
    signal: options.signal,
  })
  if (output.json) return emitJson(output, result)
  if (result.items.length === 0) return output.write('The trash is empty.\n')
  for (const item of result.items) {
    // The path as `files` commands take it: /personal/… or /organization/….
    const path = `/${item.scope}/${(item.path ?? item.name).replace(/^\/+/, '')}`
    const until = item.recoverableUntil ? `restore until ${minute(item.recoverableUntil)}` : ''
    output.write(`${item.id}  ${path}  ${until}`.trimEnd() + '\n')
  }
  const shown = options.offset + result.items.length
  if (shown < result.total) {
    output.write(`${result.total - shown} more; use --offset ${shown}.\n`)
  }
}

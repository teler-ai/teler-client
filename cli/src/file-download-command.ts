import { z } from 'zod'
import type { TelerApiClient } from './api'
import { MAX_DOWNLOAD_BYTES, saveDownload } from './artifact-command'
import type { Output } from './chats'
import { assertNoFlags, takeOption } from './command-args'
import { emitJson, resolveOrganizationId } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { resolveFileId } from './file-target'
import { minute } from './file-trash'
import { escapeHumanCell } from './human-cell'
import { openedToCli } from './older-server'
import { lazy, resolveProjectReference } from './project-reference'
import { inOwnWords, MANAGED_REFUSALS, type RefusalWords } from './refusal-words'

export const FILE_DOWNLOAD_USAGE =
  'files download <path|file-id> --output <local-file> [--revision <revision-id>] [--project <id|slug>] [--org <id>] [--json]'
export const FILE_VERSIONS_USAGE =
  'files versions <path|file-id> [--before <version>] [--project <id|slug>] [--org <id>] [--json]'

const revisionIdSchema = z.string().regex(/^frev_[0-9a-hjkmnp-tv-z]{26}$/)
const beforeSchema = z.coerce.number().int().positive()
/** What Teler keeps of a File: one content, or for an uploaded one several forms of it. */
const descriptorSchema = z.looseObject({
  byteLength: z.number().nullable().optional(),
  representations: z
    .array(
      z.looseObject({
        role: z.string(),
        byteLength: z.number().nullable(),
        available: z.boolean(),
      })
    )
    .optional(),
})
const versionsSchema = z.looseObject({
  revisions: z.array(
    z.looseObject({ revisionId: z.string(), version: z.number(), createdAt: z.string() })
  ),
  nextBeforeVersion: z.number().nullable(),
})

const REFUSALS: RefusalWords = {
  ...MANAGED_REFUSALS,
  ACCESS_DENIED: ['You cannot download this File.'],
  CONTENT_NOT_FOUND: [
    'This File was not found in this organization, or its content is no longer kept.',
    'Name the organization it is in with --org.',
  ],
  CONTENT_NOT_READY: ['Teler is still processing this File; try again in a moment.'],
}
const REVISION_REFUSALS: RefusalWords = {
  ...REFUSALS,
  ACCESS_DENIED: ['Only the person who created this File can download its earlier versions.'],
  CONTENT_NOT_FOUND: [
    'This File has no such version.',
    '`teler files versions <path|file-id>` lists them.',
  ],
}
const VERSION_REFUSALS: RefusalWords = {
  ...REFUSALS,
  ACCESS_DENIED: ['Only the person who created this File can see its versions.'],
}

/** A download follows the person's Agent Access, and has no approval to wait for. */
const AGENT_ACCESS: Readonly<Record<string, string>> = {
  CAPABILITY_DENIED: 'Your Agent Access does not let the CLI read this File.',
  CAPABILITY_APPROVAL_REQUIRED:
    'Your Agent Access asks you before this File is read, and a download cannot wait for your answer.',
  POLICY_UNAVAILABLE:
    'Teler could not read your Agent Access for this File, so it was not downloaded.',
}

async function underAgentAccess<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    const code = error instanceof ApiError ? error.code : undefined
    const message = code && AGENT_ACCESS[code]
    if (!message) throw error
    // A command's own error: the general next step for these codes is a run's `--capabilities`.
    throw new CommandError(
      code,
      message,
      'Download it in the Teler app; `teler agent-access show` shows your policy.'
    )
  }
}

/** The File a command names, and the query its content routes take. */
async function readTarget(
  client: TelerApiClient,
  args: string[],
  usage: string
): Promise<{ id: string; query: URLSearchParams }> {
  const organizationOption = takeOption(args, '--org')
  const projectOption = takeOption(args, '--project')
  assertNoFlags(args)
  const target = args[0]
  if (args.length !== 1 || target === undefined) throw new UsageError(`Usage: teler ${usage}`)
  const organization = lazy(() => resolveOrganizationId(client, organizationOption))
  const projectId = await resolveProjectReference(client, projectOption, organization)
  const id = await resolveFileId(client, target, { organization, projectId })
  const query = new URLSearchParams({ organizationId: await organization() })
  if (projectId) query.set('projectId', projectId)
  return { id, query }
}

/** Which form of the File to ask for; fails when none is kept, or it is too large to download. */
async function currentForm(
  client: TelerApiClient,
  id: string,
  query: URLSearchParams
): Promise<string | undefined> {
  const descriptor = await inOwnWords(
    client.json(`/api/files/${id}/content-descriptor?${query}`, descriptorSchema),
    REFUSALS
  )
  const forms = descriptor.representations
  // The file as it was uploaded; a File made from a chart or a table is that artifact.
  const form = ['original', 'artifact']
    .map((role) => forms?.find((kept) => kept.role === role && kept.available))
    .find((kept) => kept !== undefined)
  if (forms && !form) {
    throw new CommandError(
      'ORIGINAL_NOT_AVAILABLE',
      'Teler keeps no original of this File, for example because columns were hidden when it was uploaded.',
      '`teler files read` gives its text, and `teler data query` the rows of a table.'
    )
  }
  const size = forms ? form?.byteLength : descriptor.byteLength
  if (size && size > MAX_DOWNLOAD_BYTES) {
    const mebibytes = Math.ceil(size / (1024 * 1024))
    throw new CommandError(
      'FILE_TOO_LARGE',
      `The CLI downloads Files of up to 32 MiB; this one has ${mebibytes} MiB.`,
      'Download it in the Teler app.'
    )
  }
  return form?.role
}

/** `teler files download`: the exact bytes of a File, or of one of its versions, in a local file. */
export async function downloadFile(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const destination = takeOption(args, '--output')
  const revisionOption = takeOption(args, '--revision')
  if (destination === undefined) throw new UsageError(`Usage: teler ${FILE_DOWNLOAD_USAGE}`)
  const revision =
    revisionOption === undefined
      ? undefined
      : parseControlInput(revisionIdSchema, revisionOption, '--revision')
  const { id, query } = await readTarget(client, args, FILE_DOWNLOAD_USAGE)
  if (revision) query.set('revisionId', revision)
  else {
    const form = await currentForm(client, id, query)
    if (form) query.set('representation', form)
  }
  const response = await inOwnWords(
    underAgentAccess(openedToCli(client.request(`/api/files/${id}/content?${query}`))),
    revision ? REVISION_REFUSALS : REFUSALS
  )
  // The version the bytes are, in the server's words; an uploaded File has none.
  const saved = revisionIdSchema.safeParse(response.headers.get('X-Teler-File-Revision')).data
  const { path, bytes } = await saveDownload(response, destination, 'File')
  if (output.json) {
    return emitJson(output, { id, revisionId: saved ?? null, downloadedTo: path, bytes })
  }
  output.write(`Saved ${id}${saved ? ` (version ${saved})` : ''} to ${path} (${bytes} bytes).\n`)
}

/** `teler files versions`: the versions Teler keeps of a File it wrote, newest first. */
export async function listVersions(
  client: TelerApiClient,
  output: Output,
  args: string[]
): Promise<void> {
  const beforeOption = takeOption(args, '--before')
  const before =
    beforeOption === undefined
      ? undefined
      : parseControlInput(beforeSchema, beforeOption, '--before')
  const { id, query } = await readTarget(client, args, FILE_VERSIONS_USAGE)
  if (before !== undefined) query.set('beforeVersion', String(before))
  const read = await inOwnWords(
    openedToCli(client.json(`/api/files/${id}/revisions?${query}`, versionsSchema)),
    VERSION_REFUSALS
  )
  if (output.json) return emitJson(output, { id, ...read })
  if (read.revisions.length === 0) {
    return output.write(
      before === undefined
        ? 'No versions: Teler keeps them for the Files it writes, not for uploaded ones.\n'
        : 'No earlier versions.\n'
    )
  }
  for (const revision of read.revisions) {
    output.write(
      `${escapeHumanCell(revision.revisionId)}\t${revision.version}\t${escapeHumanCell(minute(revision.createdAt))}\n`
    )
  }
  if (read.nextBeforeVersion !== null)
    output.write(`More: teler files versions ${id} --before ${read.nextBeforeVersion}\n`)
}

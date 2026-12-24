import { lstat, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { saveDownload } from './artifact-command'
import { takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, UsageError } from './errors'
import { POST_NOT_FOUND } from './post-refusals'
import { postArguments, postRequest, type PostContext } from './post-request'
import { POST_LANGUAGES } from './post-translate-command'
import { resourcePath } from './read-resources'
import type { RefusalWords } from './refusal-words'
import { timeZoneSchema } from './schedule-contract'

const languageSchema = z.string().toLowerCase().pipe(z.enum(POST_LANGUAGES))
const REFUSALS: RefusalWords = {
  // Anyone who can open a post can make its PDF, not only its author.
  ACCESS_DENIED: POST_NOT_FOUND,
  POST_CHANGED: ['The post changed while its PDF was made, so nothing was saved.', 'Try again.'],
  FORMAT_UNSUPPORTED: ['Teler cannot make a PDF of this kind of post.'],
  PDF_RENDER_FAILED: [
    'Teler could not draw this post as a PDF: a chart of it may be empty, broken or too large.',
    'Download its PDF in the Teler app instead.',
  ],
  PDF_RENDERER_NOT_CONFIGURED: [
    'This Teler server cannot make PDFs.',
    'The administrator of the server can set that up.',
  ],
  PDF_RENDERER_BUSY: ['Teler cannot make this PDF just now, usually because it is making another.'],
}
const USAGE = 'export <post-id> --output <file.pdf> [--language <language>] [--timezone <zone>]'

/** A zone this computer knows too: Teler refuses another without saying which part is wrong. */
const knownTimeZoneSchema = timeZoneSchema.refine((timeZone) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone }))
  } catch {
    return false
  }
}, 'unknown time zone')

/** This computer's time zone, which the dates in the PDF are then in; none when it has no name. */
const localTimeZone = () =>
  timeZoneSchema.safeParse(Intl.DateTimeFormat().resolvedOptions().timeZone).data

/** Fails for a destination that is taken or in no folder, before a request that takes long. */
async function assertNewFile(destination: string): Promise<void> {
  const target = resolve(destination)
  const isTaken = await lstat(target).then(
    () => true,
    () => false
  )
  const folder = await stat(dirname(target)).catch(() => undefined)
  if (isTaken || !folder?.isDirectory())
    throw new UsageError('--output must name a new file, in a folder that exists')
}

/**
 * `teler post export` without `--file`: Teler draws the saved post and answers its PDF, which can
 * take over a minute, so a destination that cannot be written is refused before asking. With
 * `--file` the PDF is made from the HTML given, and this returns false.
 */
export async function runPostExportCommand(
  action: string | undefined,
  args: string[],
  { client, output, organizationId }: PostContext
): Promise<boolean> {
  if (action !== 'export' || args.includes('--file')) return false
  const destination = takeOption(args, '--output')
  const languageOption = takeOption(args, '--language')
  const timeZoneOption = takeOption(args, '--timezone')
  const [postId] = postArguments(args, [1], USAGE)
  if (destination === undefined) throw new UsageError(`Usage: teler post ${USAGE}`)
  const language =
    languageOption === undefined
      ? undefined
      : parseControlInput(languageSchema, languageOption, '--language')
  const timeZone =
    timeZoneOption === undefined
      ? localTimeZone()
      : parseControlInput(knownTimeZoneSchema, timeZoneOption, '--timezone', {
          hint: 'use an IANA zone such as Europe/Madrid',
        })
  await assertNewFile(destination)
  const path = await resourcePath(client, `post/${postId}/server-pdf`, organizationId)
  const response = await postRequest(
    client.request(path, { method: 'POST', body: JSON.stringify({ language, timeZone }) }),
    REFUSALS
  )
  if (!response.headers.get('Content-Type')?.startsWith('application/pdf'))
    throw new ApiError('Teler API returned an invalid response', 502)
  const revision = z.iso.datetime().safeParse(response.headers.get('X-Teler-Post-Revision')).data
  const saved = await saveDownload(response, destination, 'PDF')
  if (output.json) emitJson(output, { postId, ...saved, revision: revision ?? null })
  else output.write(`Saved to ${saved.path}\n`)
  return true
}

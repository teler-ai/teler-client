import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { saveDownload } from './artifact-command'
import { takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { ApiError, CommandError, UsageError } from './errors'
import { minute } from './file-trash'
import { escapeHumanCell } from './human-cell'
import { postArguments, postRequest, type PostContext } from './post-request'
import { resourceIdSchema, resourcePath } from './read-resources'
import type { RefusalWords } from './refusal-words'

const versionSchema = z.coerce.number().int().positive().max(2_147_483_647)
const revisionSchema = z.iso.datetime()
/** What the server and an HTTP header take as a key. */
const keySchema = z.string().regex(/^[\x21-\x7e]{1,128}$/)
const titleSchema = z.string().trim().min(1).max(200)

const pageNumberSchema = z.looseObject({ version: z.number().int().optional() })
const postSchema = z.looseObject({
  revision: z.string().optional(),
  page: pageNumberSchema.optional(),
  isPageHidden: z.boolean().optional(),
})
const copySchema = z.looseObject({
  id: resourceIdSchema('post'),
  title: z.string().nullable(),
  visibility: z.string(),
  revision: z.string(),
  duplicate: z.looseObject({ filesNotCopied: z.number().int().nonnegative() }),
})
const versionsSchema = z.looseObject({
  versions: z.array(
    z.looseObject({
      number: z.number().int(),
      kind: z.string(),
      source: z.string(),
      createdAt: z.string(),
    })
  ),
})
const versionPageSchema = z.looseObject({
  page: z.looseObject({ kind: z.string(), version: z.number().int() }).optional(),
  written: z.string().optional(),
})
const restoredSchema = z.looseObject({
  revision: z.string(),
  visibility: z.string(),
  page: pageNumberSchema.optional(),
})

/** Restoring writes no page of the person's own, so these refusals ask for something else there. */
const RESTORE_REFUSALS: RefusalWords = {
  INVALID_PAGE: [
    'Teler no longer accepts that version of the page as it is, so nothing was restored.',
    'Get it with `teler post page <post-id> <version>`, fix each issue listed, and send it with `teler post update`.',
  ],
  CONFLICT: [
    'This post has changed since that revision, so nothing was restored.',
    'Look at it again (`teler post page <post-id>`), then restore with the revision it shows.',
  ],
}

const versionArgument = (value: string | undefined) =>
  parseControlInput(versionSchema, value, 'page version', {
    hint: '`teler post pages <post-id>` lists their numbers',
  })

const readPost = async ({ client, organizationId }: PostContext, postId: string) =>
  await postRequest(
    client.json(
      `${await resourcePath(client, `post/${postId}`, organizationId)}&include=metadata`,
      postSchema
    )
  )

/** `teler post duplicate`: a second, private post like this one, for its author to change. */
async function duplicate({ client, output, organizationId }: PostContext, args: string[]) {
  const titleOption = takeOption(args, '--title')
  const keyOption = takeOption(args, '--idempotency-key')
  const usage = 'duplicate <post-id> [--title <text>] [--idempotency-key <key>]'
  const [postId] = postArguments(args, [1], usage)
  const title =
    titleOption === undefined ? undefined : parseControlInput(titleSchema, titleOption, '--title')
  const idempotencyKey =
    keyOption === undefined
      ? randomUUID()
      : parseControlInput(keySchema, keyOption, '--idempotency-key', {
          hint: 'use 1 to 128 letters, digits or signs, without spaces',
        })
  const path = await resourcePath(client, `post/${postId}/duplicate`, organizationId)
  const copy = await namingKeyOnLoss(
    postRequest(
      client.json(path, copySchema, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(title === undefined ? {} : { title }),
      })
    ),
    idempotencyKey
  )
  const { filesNotCopied } = copy.duplicate
  if (output.json)
    return emitJson(output, {
      postId: copy.id,
      copyOf: postId,
      title: copy.title,
      visibility: copy.visibility,
      filesNotCopied,
      revision: copy.revision,
      idempotencyKey,
    })
  const named = copy.title ? `, "${escapeHumanCell(copy.title)}"` : ''
  output.write(
    `Copied ${postId} to ${copy.id}${named}.${copy.visibility === 'private' ? ' Only you can see it.' : ''}\n`
  )
  if (filesNotCopied === 1) output.write('1 File was not copied: you can no longer attach it.\n')
  else if (filesNotCopied > 1)
    output.write(`${filesNotCopied} Files were not copied: you can no longer attach them.\n`)
}

/**
 * When the answer about a copy may have been lost (no answer, or a server error), says which key
 * to send again: a copy counts toward the month's posts, so a retry must not make a second one.
 */
async function namingKeyOnLoss<T>(request: Promise<T>, idempotencyKey: string): Promise<T> {
  try {
    return await request
  } catch (error) {
    if (!(error instanceof ApiError) || error.status < 500) throw error
    throw new CommandError(
      'POST_COPY_UNCERTAIN',
      error.message,
      `Retry with --idempotency-key ${idempotencyKey}: if the copy was made, it is not made again.`
    )
  }
}

/** `teler post pages`: the versions of a post's page that Teler keeps, newest first. */
async function pages({ client, output, organizationId }: PostContext, args: string[]) {
  const [postId] = postArguments(args, [1], 'pages <post-id>')
  const path = await resourcePath(client, `post/${postId}/pages`, organizationId)
  const { versions } = await postRequest(client.json(path, versionsSchema))
  if (output.json) return emitJson(output, { postId, versions })
  if (versions.length === 0)
    return output.write('This post keeps no page versions: it is still plain Markdown.\n')
  for (const { number, kind, source, createdAt } of versions)
    output.write(
      `${[number, kind, source, minute(createdAt)].map((cell) => escapeHumanCell(String(cell))).join('\t')}\n`
    )
}

const pagesOff = () =>
  new CommandError(
    'POST_PAGES_OFF',
    'This Teler server is not showing designed pages now',
    '`teler post get <post-id>` shows the text of the post.'
  )

/**
 * `teler post page`: one version of the page in the form `post create` and `post update` take, the
 * one the post shows when none is named. The post's revision is read first: a change between the
 * two reads then makes an update fail, and never overwrite what someone else saved.
 */
async function page(context: PostContext, args: string[]) {
  const { client, output, organizationId } = context
  const destination = takeOption(args, '--output')
  const usage = 'page <post-id> [<version>] [--output <file.html>]'
  const [postId, named] = postArguments(args, [1, 2], usage)
  const asked = named === undefined ? undefined : versionArgument(named)
  const post = await readPost(context, postId)
  const wanted = asked ?? post.page?.version
  if (wanted === undefined && post.isPageHidden) throw pagesOff()
  if (wanted === undefined)
    throw new CommandError(
      'POST_HAS_NO_PAGE',
      'This post has no page yet: it is plain Markdown',
      '`teler post get <post-id>` shows its text; change it with `content` in `teler post update`.'
    )
  const path = await resourcePath(client, `post/${postId}/pages/${wanted}`, organizationId)
  const kept = await postRequest(client.json(`${path}&form=written`, versionPageSchema))
  if (!kept.page) throw pagesOff()
  if (kept.written === undefined)
    throw new CommandError(
      'CLI_NOT_ALLOWED',
      'This Teler server does not give the CLI a page it can send back yet',
      'Use the Teler app.'
    )
  const { kind, version } = kept.page
  const { revision } = post
  const about = { postId, version, kind, ...(revision ? { revision } : {}) }
  const saved =
    destination === undefined
      ? undefined
      : await saveDownload(new Response(kept.written), destination, 'Page')
  if (output.json) return emitJson(output, { ...about, ...(saved ?? { page: kept.written }) })
  output.write(saved ? `Saved to ${saved.path}\n` : `${printable(kept.written)}\n\n`)
  output.write(
    `Version ${version} (${escapeHumanCell(kind)}).${revision ? ` To change it, send the page with expectedRevision ${escapeHumanCell(revision)}.` : ''}\n`
  )
}

/** Text of several lines, safe to print in a terminal. */
const printable = (text: string) => text.replace(/(?![\n\t])\p{Cc}/gu, '')

/** `teler post restore-page`: writes an earlier version again as the newest one. */
async function restorePage(context: PostContext, args: string[]) {
  const { client, output, organizationId } = context
  const given = takeOption(args, '--revision')
  const yes = takeFlag(args, '--yes')
  const usage = 'restore-page <post-id> <version> --yes [--revision <revision>]'
  const [postId, named] = postArguments(args, [2], usage)
  const restoredVersion = versionArgument(named)
  if (given !== undefined)
    parseControlInput(revisionSchema, given, '--revision', {
      hint: 'use the revision `teler post page <post-id>` shows',
    })
  if (!yes)
    throw new UsageError(
      "Restoring a page changes at once what the post's readers see; pass --yes to do it"
    )
  const expectedRevision = given ?? (await readPost(context, postId)).revision
  if (expectedRevision === undefined)
    throw new ApiError('Teler API returned an invalid response', 502)
  const path = await resourcePath(
    client,
    `post/${postId}/pages/${restoredVersion}/restore`,
    organizationId
  )
  const post = await postRequest(
    client.json(path, restoredSchema, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision }),
    }),
    RESTORE_REFUSALS
  )
  const version = post.page?.version
  const { visibility, revision } = post
  if (output.json)
    return emitJson(output, { postId, restoredVersion, version, visibility, revision })
  output.write(
    `Restored version ${restoredVersion}: ${postId} now shows it${version === undefined ? '' : ` as version ${version}`}.${visibility === 'private' ? '' : ' Its readers see it now.'}\n` +
      `The page it replaced is still in \`teler post pages ${postId}\`. Revision: ${escapeHumanCell(revision)}\n`
  )
}

/** `teler post duplicate|pages|page|restore-page`; false for any other action. */
export async function runPostPageCommand(
  action: string | undefined,
  args: string[],
  context: PostContext
): Promise<boolean> {
  if (action === 'duplicate') await duplicate(context, args)
  else if (action === 'pages') await pages(context, args)
  else if (action === 'page') await page(context, args)
  else if (action === 'restore-page') await restorePage(context, args)
  else return false
  return true
}

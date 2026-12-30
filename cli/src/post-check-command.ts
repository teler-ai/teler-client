import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { takeOption } from './command-args'
import { emitJson } from './command-output'
import { UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { postArguments, postRequest, type PostContext } from './post-request'
import { resourcePath } from './read-resources'
import type { RefusalWords } from './refusal-words'

const checkedSchema = z.looseObject({
  page: z.looseObject({ kind: z.string() }),
  content: z.string(),
})

/** Nothing is saved whatever the answer, so these refusals say something else here. */
const CHECK_REFUSALS: RefusalWords = {
  INVALID_PAGE: [
    "Teler can't use this page as it is.",
    'Fix each issue listed, then check the page again.',
  ],
  CLI_NOT_ALLOWED: [
    'This Teler server does not let the CLI check a page yet.',
    '`teler post update` checks the page too, and saves nothing when it refuses it.',
  ],
}

async function readPage(path: string): Promise<string> {
  let page: string
  try {
    page = await readFile(path, 'utf8')
  } catch {
    throw new UsageError('Unable to read the page from --page')
  }
  if (!page.trim()) throw new UsageError('The file of --page is empty')
  return page
}

/** `teler post check`: whether Teler takes this page for a post of the person's own, saving nothing. */
export async function runPostCheckCommand(
  action: string | undefined,
  args: string[],
  { client, output, organizationId }: PostContext
): Promise<boolean> {
  if (action !== 'check') return false
  const file = takeOption(args, '--page')
  const usage = 'check <post-id> --page <file.html>'
  const [postId] = postArguments(args, [1], usage)
  if (file === undefined) throw new UsageError(`Usage: teler post ${usage}`)
  const page = await readPage(file)
  const path = await resourcePath(client, `post/${postId}/pages/check`, organizationId)
  const checked = await postRequest(
    client.json(path, checkedSchema, { method: 'POST', body: JSON.stringify({ page }) }),
    CHECK_REFUSALS
  )
  const { kind } = checked.page
  const textLength = checked.content.length
  if (output.json) emitJson(output, { postId, ok: true, kind, textLength })
  else
    output.write(
      `The page is fine for ${escapeHumanCell(postId)}: ${textLength.toLocaleString('en')} characters of text. Nothing was saved.\n`
    )
  return true
}

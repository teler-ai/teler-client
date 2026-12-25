import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { codeFileIdSchema } from './code-file-contract'
import { takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { parseControlInput } from './control-args'
import { CommandError, UsageError } from './errors'
import { escapeHumanCell } from './human-cell'
import { postArguments, postRequest, type PostContext } from './post-request'
import { resourcePath } from './read-resources'
import { refusalIssues } from './refusal-issues'
import type { RefusalWords } from './refusal-words'

const MAX_CSS_BYTES = 1_000_000
const nameSchema = z.string().trim().min(1).max(120)

const PICK_STYLE = '`teler post style <post-id>` lists the style Files you can use.'
const STYLE_REFUSED = [
  "This style has CSS a post cannot use, so the post's style did not change.",
  'Fix each issue listed, then try again.',
] as const
const REFUSALS: RefusalWords = {
  STYLE_FILE_NOT_FOUND: ["That style File was not found in this post's organization.", PICK_STYLE],
  STYLE_FILE_NOT_READY: ['That style File is still being saved.', 'Try again in a moment.'],
  POST_STYLE_NOT_WEB_PACKAGE: ['That File is not a style File.', PICK_STYLE],
  POST_STYLE_NO_CSS: ['That style File has no CSS.', PICK_STYLE],
  POST_STYLE_REFUSED: STYLE_REFUSED,
  FILES_NOT_ALLOWED: ['Your role or your Agent Access does not let you use or save Files here.'],
}

const fileSchema = z.looseObject({ documentId: z.string(), name: z.string() })
const stateSchema = z.looseObject({
  choice: z.enum(['organization', 'plain', 'own']),
  own: fileSchema.nullable(),
  organization: fileSchema.nullable(),
})
const styleSchema = stateSchema.extend({ files: z.array(fileSchema) })
/** Saved CSS answers 200 also when a post cannot use it, and then nothing changed. */
const writtenSchema = z.union([
  stateSchema.extend({ applied: z.literal(true), fileId: z.string() }),
  z.looseObject({ applied: z.literal(false) }),
])
type StyleState = z.infer<typeof stateSchema>

const named = ({ name, documentId }: z.infer<typeof fileSchema>) =>
  `${escapeHumanCell(name)} (${escapeHumanCell(documentId)})`

function wornStyle({ choice, own, organization }: StyleState): string {
  if (choice === 'plain') return 'no style'
  if (choice === 'own') return `its own style${own ? `, ${named(own)}` : ''}`
  return `the organization's style${organization ? `, ${named(organization)}` : ', and the organization has set none'}`
}

/** `teler post style`: what a post wears, and the style Files its author can choose from. */
async function style({ client, output, organizationId }: PostContext, args: string[]) {
  const [postId] = postArguments(args, [1], 'style <post-id>')
  const path = await resourcePath(client, `post/${postId}/style`, organizationId)
  const state = await postRequest(client.json(path, styleSchema))
  const { choice, own, organization, files } = state
  if (output.json) return emitJson(output, { postId, choice, own, organization, files })
  output.write(`This post wears ${wornStyle(state)}.\n`)
  if (files.length === 0) return output.write('There are no style Files to choose from.\n')
  output.write('Style Files you can use:\n')
  for (const file of files)
    output.write(`${escapeHumanCell(file.documentId)}\t${escapeHumanCell(file.name)}\n`)
}

async function readCss(path: string): Promise<string> {
  let css: string
  try {
    if ((await stat(path)).size > MAX_CSS_BYTES)
      throw new UsageError('The CSS is larger than 1 MB; make it smaller')
    css = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof UsageError) throw error
    throw new UsageError('Unable to read the CSS from --css-file')
  }
  if (!css.trim()) throw new UsageError('The file of --css-file is empty')
  return css
}

const SET_USAGE =
  'set-style <post-id> (--organization | --plain | --style-file <doc-id> | --css-file <file> --name <name>)'

/** The one choice a command makes: a style to wear, or CSS to save as a style File and wear. */
async function chosenStyle(args: string[]) {
  const organization = takeFlag(args, '--organization')
  const plain = takeFlag(args, '--plain')
  const fileId = takeOption(args, '--style-file')
  const cssFile = takeOption(args, '--css-file')
  const nameOption = takeOption(args, '--name')
  const [postId] = postArguments(args, [1], SET_USAGE)
  const choices = [organization, plain, fileId !== undefined, cssFile !== undefined]
  if (
    choices.filter(Boolean).length !== 1 ||
    (cssFile === undefined) !== (nameOption === undefined)
  )
    throw new UsageError(`Usage: teler post ${SET_USAGE}`)
  if (cssFile !== undefined) {
    const name = parseControlInput(nameSchema, nameOption, '--name')
    return { postId, css: { css: await readCss(cssFile), name } }
  }
  if (fileId === undefined)
    return { postId, choice: { style: organization ? 'organization' : 'plain' } }
  return {
    postId,
    choice: {
      style: 'file',
      fileId: parseControlInput(codeFileIdSchema, fileId, '--style-file', {
        hint: '`teler post style <post-id>` lists the IDs',
      }),
    },
  }
}

/** `teler post set-style`: changes what one post wears, for all its readers. */
async function setStyle({ client, output, organizationId }: PostContext, args: string[]) {
  const { postId, css, choice } = await chosenStyle(args)
  let state: StyleState
  let fileId: string | undefined
  if (css) {
    const path = await resourcePath(client, `post/${postId}/style/css`, organizationId)
    const written = await postRequest(
      client.json(path, writtenSchema, { method: 'POST', body: JSON.stringify(css) }),
      REFUSALS
    )
    if (!written.applied)
      throw new CommandError('POST_STYLE_REFUSED', ...STYLE_REFUSED, refusalIssues(written))
    state = written
    fileId = written.fileId
  } else {
    const path = await resourcePath(client, `post/${postId}/style`, organizationId)
    state = await postRequest(
      client.json(path, stateSchema, { method: 'PUT', body: JSON.stringify(choice) }),
      REFUSALS
    )
  }
  const { choice: worn, own, organization } = state
  if (output.json)
    return emitJson(output, {
      postId,
      choice: worn,
      own,
      organization,
      ...(fileId ? { fileId } : {}),
    })
  output.write(`This post now wears ${wornStyle(state)}.\n`)
}

/** `teler post style|set-style`; false for any other action. */
export async function runPostStyleCommand(
  action: string | undefined,
  args: string[],
  context: PostContext
): Promise<boolean> {
  if (action === 'style') await style(context, args)
  else if (action === 'set-style') await setStyle(context, args)
  else return false
  return true
}

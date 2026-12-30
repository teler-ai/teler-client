import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const postId = `post_${suffix}`
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function pageFile(html: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-check-'))
  directories.push(directory)
  const file = join(directory, 'page.html')
  await writeFile(file, html)
  return file
}

const check = async (answer: () => unknown, ...more: string[]) => {
  const { fetch, sent } = server(answer)
  const file = await pageFile('<p>Hi</p>')
  return { sent, ...(await cli(['post', 'check', postId, '--page', file, ...more], fetch)) }
}

describe('post check', () => {
  it('says that a page can be saved and how much text it has', async () => {
    const answer = () => ({
      page: { kind: 'report', version: 0, html: '<p>Hi</p>' },
      content: 'x'.repeat(1234),
    })
    const plain = await check(answer)
    expect(plain.stderr).toBe('')
    expect(plain.sent).toEqual([
      {
        method: 'POST',
        path: `/api/post/${postId}/pages/check?organizationId=${orgId}`,
        body: { page: '<p>Hi</p>' },
      },
    ])
    expect(plain.stdout).toBe(
      `${postId} can take this page: 1,234 characters of text. Nothing was saved.\n`
    )
    const json = await check(answer, '--json')
    expect(JSON.parse(json.stdout)).toEqual({ postId, ok: true, kind: 'report', textLength: 1234 })
  })

  it('lists what to change in a page Teler refuses', async () => {
    const result = await check(() =>
      Response.json(
        {
          error: 'Server words the CLI does not repeat',
          code: 'INVALID_PAGE',
          issues: [{ code: 'css-color', message: 'Use a colour of the style', path: '' }],
        },
        { status: 422 }
      )
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe(
      [
        "teler: Teler can't use this page as it is.",
        '  css-color: Use a colour of the style',
        'hint: Fix each issue listed, then check the page again.',
        'code: INVALID_PAGE',
        '',
      ].join('\n')
    )
  })

  it('says so when the server does not open the check to the CLI', async () => {
    for (const answer of [
      () => Response.json({ error: 'Forbidden' }, { status: 403 }),
      () => refusal(403, 'FORBIDDEN'),
    ]) {
      const result = await check(answer, '--json')
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'CLI_NOT_ALLOWED',
        message: 'This Teler server does not let the CLI check a page yet.',
        hint: '`teler post update` checks the page too, and saves nothing when it refuses it.',
      })
    }
  })

  it('needs a post and a page file it can read before it sends anything', async () => {
    const { fetch, sent } = server(() => ({}))
    const file = await pageFile('<p>Hi</p>')
    for (const args of [
      ['post', 'check', postId],
      ['post', 'check', '--page', file],
      ['post', 'check', 'nope', '--page', file],
      ['post', 'check', postId, '--page', `${file}.missing`],
      ['post', 'check', postId, '--page', await pageFile(' ')],
    ])
      expect((await cli(args, fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

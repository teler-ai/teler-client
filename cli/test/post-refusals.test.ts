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

async function jsonFile(value: unknown): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-refusals-'))
  directories.push(directory)
  const file = join(directory, 'post.json')
  await writeFile(file, JSON.stringify(value))
  return file
}

const update = async (answer: () => unknown, ...json: string[]) =>
  cli(
    ['post', 'update', postId, '--file', await jsonFile({ page: '<p>Hi</p>' }), ...json],
    server(answer).fetch
  )

const invalidPage = (issues: unknown) => () =>
  Response.json(
    { error: 'Server words the CLI does not repeat', code: 'INVALID_PAGE', issues },
    { status: 422 }
  )

describe('a refused post page', () => {
  it('prints each issue with its place, in text and in JSON', async () => {
    const answer = invalidPage([
      { code: 'page-chart', message: 'Name a chart with `data-artifact`', path: 'figure[1]' },
      { code: 'page-color', message: 'Use a colour of the style', path: '' },
    ])
    const plain = await update(answer)
    expect(plain.exitCode).toBe(1)
    expect(plain.stdout).toBe('')
    expect(plain.stderr).toBe(
      [
        "teler: Teler can't use this page, so nothing was saved.",
        '  page-chart: Name a chart with `data-artifact` (figure[1])',
        '  page-color: Use a colour of the style',
        'hint: Fix each issue listed, then send the page again.',
        'code: INVALID_PAGE',
        '',
      ].join('\n')
    )
    const json = await update(answer, '--json')
    expect(JSON.parse(json.stderr).error).toMatchObject({
      code: 'INVALID_PAGE',
      status: 422,
      retryable: false,
      issues: [
        { code: 'page-chart', message: 'Name a chart with `data-artifact`', path: 'figure[1]' },
        { code: 'page-color', message: 'Use a colour of the style' },
      ],
    })
  })

  it('bounds the issues and takes control characters out of them', async () => {
    const issue = {
      code: 'page-text',
      message: `Bad\u001b[31m\ntext\u202e ${'x'.repeat(3000)}`,
      path: 'p\u0007[2]',
    }
    const json = await update(
      invalidPage([
        issue,
        { code: 'not a code', message: 'dropped' },
        'dropped',
        ...Array(40).fill(issue),
      ]),
      '--json'
    )
    const { issues } = JSON.parse(json.stderr).error as {
      issues: { code: string; message: string; path: string }[]
    }
    expect(issues).toHaveLength(20)
    expect(issues[0]?.path).toBe('p[2]')
    expect(issues[0]?.message).toStartWith('Bad[31m text xxx')
    expect(issues[0]?.message).toHaveLength(1000)
    const plain = await update(invalidPage([issue]))
    expect(plain.stderr.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  })

  it('stays a plain refusal when the issues are missing or malformed', async () => {
    for (const issues of [undefined, 'text', [], [null]]) {
      const result = await update(invalidPage(issues), '--json')
      const { error } = JSON.parse(result.stderr) as { error: Record<string, unknown> }
      expect(error.code).toBe('INVALID_PAGE')
      expect(error).not.toHaveProperty('issues')
      expect(result.stderr).not.toContain('Server words')
    }
  })

  it('never repeats issues of a refusal that is not about a page or a style', async () => {
    const result = await update(
      () =>
        Response.json(
          { code: 'INVALID_INPUT', issues: [{ code: 'custom', message: 'private', path: '' }] },
          { status: 400 }
        ),
      '--json'
    )
    expect(result.stderr).not.toContain('private')
  })
})

describe('refusals of `post create` and `post update`', () => {
  it.each([
    ['POST_IS_PAGE', 409, 'designed page', 'teler post page <post-id> --output'],
    ['CONFLICT', 409, 'changed', 'teler post page <post-id>'],
    ['POST_QUOTA_EXCEEDED', 402, 'this month', 'next month'],
    ['IDEMPOTENCY_KEY_CONFLICT', 409, 'different request', 'new key'],
  ])('says what %s means and what to do', async (code, status, message, hint) => {
    const file = await jsonFile({ chatId: `chat_${suffix}`, title: 'Q3' })
    for (const args of [
      ['post', 'create'],
      ['post', 'update', postId],
    ]) {
      const { fetch } = server(() => refusal(status, code))
      const result = await cli([...args, '--file', file, '--org', orgId, '--json'], fetch)
      const { error } = JSON.parse(result.stderr) as { error: Record<string, unknown> }
      expect(error).toMatchObject({ code, status, retryable: false })
      expect(error.message).toContain(message)
      expect(error.hint).toContain(hint)
      expect(result.stderr).not.toContain('Server words')
    }
  })

  it('leaves the refusals of a dashboard as they are', async () => {
    const file = await jsonFile({ name: 'Sales' })
    const { fetch } = server(() => refusal(409, 'CONFLICT'))
    const result = await cli(
      ['dashboard', 'update', `dash_${suffix}`, '--file', file, '--json'],
      fetch
    )
    expect(JSON.parse(result.stderr).error.message).toBe('Teler API request failed (409 CONFLICT)')
  })
})

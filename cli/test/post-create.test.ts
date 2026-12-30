import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix, type Sent } from './housekeeping.test-support'

const chatId = `chat_${suffix}`
const postId = `post_${suffix}`
const projectId = `prj_${suffix}`
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function jsonFile(value: unknown): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-create-'))
  directories.push(directory)
  const file = join(directory, 'post.json')
  await writeFile(file, JSON.stringify(value))
  return file
}

const create = async (
  value: unknown,
  fetch: ReturnType<typeof server>['fetch'],
  ...more: string[]
) => cli(['post', 'create', '--file', await jsonFile(value), ...more, '--json'], fetch)

/** Makes the chat, then answers the post with `answer`. */
const teler = (answer: () => unknown, scope = 'personal') =>
  server(({ path }: Sent) => (path === '/api/chat' ? { id: chatId, scope } : answer()))

const error = (stderr: string) => JSON.parse(stderr).error as Record<string, unknown>

describe('post create in a project, without a chat', () => {
  it('makes a private chat named after the post, writes the post in it and says so', async () => {
    const { fetch, sent } = teler(() => Response.json({ id: postId, chatId }, { status: 201 }))
    const post = { title: 'Q3 revenue', content: 'Up.' }
    const result = await create(post, fetch, '--project', projectId)
    expect(result.stderr).toBe('')
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/chat',
        body: {
          organizationId: orgId,
          mindsetName: 'default',
          title: 'Q3 revenue',
          projectId,
          scope: 'personal',
        },
      },
      {
        method: 'POST',
        path: `/api/post?organizationId=${orgId}`,
        body: { ...post, chatId },
      },
    ])
    expect(JSON.parse(result.stdout)).toEqual({
      id: postId,
      chatId,
      createdChat: { chatId, title: 'Q3 revenue', scope: 'personal' },
    })
  })

  it('makes a chat without a title for a post without one', async () => {
    const { fetch, sent } = teler(() => ({ id: postId, chatId }))
    const result = await create({ content: 'Up.' }, fetch, '--project', projectId)
    expect(sent[0]?.body).not.toHaveProperty('title')
    expect(JSON.parse(result.stdout).createdChat).toEqual({ chatId, scope: 'personal' })
  })

  it('says which empty chat a refused post leaves, and how to remove it', async () => {
    const page = () =>
      Response.json(
        {
          error: 'Server words the CLI does not repeat',
          code: 'INVALID_PAGE',
          issues: [{ code: 'css-color', message: 'Use a colour of the style', path: '' }],
        },
        { status: 422 }
      )
    const refused = await create({ page: '<p>Hi</p>' }, teler(page).fetch, '--project', projectId)
    expect(refused.exitCode).toBe(1)
    expect(error(refused.stderr)).toMatchObject({
      code: 'INVALID_PAGE',
      status: 422,
      message: `Teler can't use this page, so nothing was saved. The empty chat made for this post is left: put ${chatId} in the file as \`chatId\` to try again without --project, or remove it with \`teler chat delete ${chatId} --yes\`.`,
      issues: [{ code: 'css-color', message: 'Use a colour of the style' }],
      hint: 'Fix each issue listed, then send the page again.',
    })
    const other = await create(
      { content: 'Up.' },
      teler(() => refusal(404, 'PROJECT_NOT_FOUND')).fetch,
      '--project',
      projectId
    )
    expect(error(other.stderr)).toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      message: expect.stringContaining(`teler chat delete ${chatId} --yes`),
      hint: expect.stringContaining('teler project list'),
    })
  })

  it('does not call the chat empty when the post may be in it', async () => {
    for (const answer of [
      () => Response.json({}, { status: 502 }),
      () => Response.json({}, { status: 408 }),
      () => new Response(null, { status: 303, headers: { Location: '/elsewhere' } }),
      () => new Response('{"id":"post_', { status: 201 }),
      () => Response.json({}, { status: 201 }),
      () => {
        throw new Error('no connection')
      },
    ]) {
      const { fetch, sent } = teler(answer)
      const lost = await create({ content: 'Up.' }, fetch, '--project', projectId)
      expect(sent).toHaveLength(2)
      expect([lost.exitCode, lost.stdout]).toEqual([1, ''])
      const { message, hint, ...rest } = error(lost.stderr)
      expect(rest).toEqual({ code: 'POST_UNCERTAIN', retryable: false })
      expect(message).toContain(`may have been made, in the new chat ${chatId}`)
      // It may be in another organization than the one in use.
      expect(hint).toContain(`teler post list --org ${orgId}`)
      expect(lost.stderr).not.toMatch(/chat delete|idempotency-key/)
    }
  })

  it('says when to try again with the chat after too many requests', async () => {
    const busy = (headers?: Record<string, string>) => () =>
      Response.json({ code: 'RATE_LIMITED' }, { status: 429, headers })
    for (const [answer, wait] of [
      [busy(), 'Wait a minute'],
      [busy({ 'Retry-After': '20' }), 'Wait 20 seconds'],
    ] as const) {
      const result = await create({ content: 'Up.' }, teler(answer).fetch, '--project', projectId)
      expect(error(result.stderr)).toMatchObject({
        code: 'RATE_LIMITED',
        hint: `${wait}, then put ${chatId} in the file as \`chatId\` and try again without --project.`,
      })
      expect(result.stderr).not.toContain('idempotency-key')
    }
  })

  it('writes no post when the chat is not private', async () => {
    const { fetch, sent } = teler(() => ({ id: postId }), 'organization')
    const result = await create({ content: 'Up.' }, fetch, '--project', projectId)
    expect(error(result.stderr)).toMatchObject({
      code: 'CHAT_SCOPE_MISMATCH',
      message: `Teler did not make ${chatId} private, so the post was not made.`,
    })
    expect(sent).toHaveLength(1)
  })

  it('makes no chat for a file that needs another one', async () => {
    const { fetch, sent } = teler(() => ({ id: postId }))
    for (const [post, words] of [
      [{ chatId, content: 'Up.' }, 'either `chatId` in the file or --project'],
      [{ content: 'Up.', artifactIds: [`artifact_${suffix}`] }, 'a new chat has no charts'],
    ] as const) {
      const result = await create(post, fetch, '--project', projectId)
      expect(result.exitCode).toBe(2)
      expect(error(result.stderr).message).toContain(words)
    }
    const keyed = await create(
      { content: 'Up.' },
      fetch,
      '--project',
      projectId,
      '--idempotency-key',
      'k'
    )
    expect(keyed.exitCode).toBe(2)
    expect(error(keyed.stderr).message).toContain('--idempotency-key needs `chatId`')
    expect((await create({ content: 'Up.' }, fetch, '--project', 'Not A Slug')).exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

describe('post create without --project', () => {
  it('sends the file as it is', async () => {
    const { fetch, sent } = teler(() => ({ id: postId, chatId }))
    const result = await create({ chatId, content: 'Up.' }, fetch)
    expect(sent).toEqual([
      {
        method: 'POST',
        path: `/api/post?organizationId=${orgId}`,
        body: { chatId, content: 'Up.' },
      },
    ])
    expect(JSON.parse(result.stdout)).toEqual({ id: postId, chatId })
  })

  it('says what a file without a chat is missing', async () => {
    const { fetch, sent } = teler(() => ({ id: postId }))
    const result = await create({ content: 'Up.' }, fetch)
    expect(result.exitCode).toBe(2)
    expect(error(result.stderr).message).toBe(
      'A post belongs to a chat: put its `chatId` in the file, or name a project with --project and the CLI makes a private chat for it.'
    )
    expect(sent).toEqual([])
  })

  it('takes --project on no other post command', async () => {
    const { fetch, sent } = teler(() => ({ id: postId }))
    const file = await jsonFile({ title: 'x' })
    const result = await cli(
      ['post', 'update', postId, '--file', file, '--project', projectId],
      fetch
    )
    expect(result.exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

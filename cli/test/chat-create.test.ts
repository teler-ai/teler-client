import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const chatId = `chat_${suffix}`
const projectId = `prj_${suffix}`
const create = ['chat', 'create', '--project', projectId, '--title', 'Q3 revenue']

describe('teler chat create', () => {
  it('makes an empty chat only the person can read, and sends no message', async () => {
    const { fetch, sent } = server(() =>
      Response.json({ id: chatId, scope: 'personal' }, { status: 201 })
    )
    const plain = await cli(create, fetch)
    expect(plain).toEqual({
      exitCode: 0,
      stderr: '',
      stdout: `Created ${chatId}, "Q3 revenue". It is empty, and only you can read it.\n`,
    })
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
    ])
    const json = await cli([...create, '--json'], fetch)
    expect(JSON.parse(json.stdout)).toEqual({ chatId, title: 'Q3 revenue', scope: 'personal' })
  })

  it('reports no success for a chat that Teler did not make private', async () => {
    for (const answer of [{ id: chatId, scope: 'organization' }, { id: chatId }]) {
      const result = await cli([...create, '--json'], server(() => answer).fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'CHAT_SCOPE_MISMATCH',
        message: `Teler did not make ${chatId} private.`,
        hint: `\`teler chat delete ${chatId} --yes\` removes the empty chat.`,
      })
    }
  })

  it('needs a project and a title before it sends anything', async () => {
    const { fetch, sent } = server(() => ({ id: chatId, scope: 'personal' }))
    const usage = 'Usage: teler chat create'
    for (const [words, ...args] of [
      [usage],
      [usage, '--title', 'Q3'],
      [usage, '--project', projectId],
      ['--title', '--project', projectId, '--title', ' '],
      ['--title', '--project', projectId, '--title', 'x'.repeat(201)],
      ['slug', '--project', 'Not A Slug', '--title', 'Q3'],
      [usage, ...create.slice(2), 'extra'],
      ['Unknown option', ...create.slice(2), '--shared'],
    ]) {
      const result = await cli(['chat', 'create', ...args], fetch)
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain(words ?? '')
    }
    expect(sent).toEqual([])
  })

  it('names the next step for a project the person cannot see', async () => {
    const result = await cli(
      [...create, '--json'],
      server(() => refusal(404, 'PROJECT_NOT_FOUND')).fetch
    )
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      hint: expect.stringContaining('teler project list'),
    })
  })
})

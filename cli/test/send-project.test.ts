import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'
import type { CredentialStore } from '../src/credentials'

const chatId = 'chat_01m2mgs69ge8nvmkdg6924cgg9'
const taskId = 'atask_01m2mgs69ge8nvmkdg6924cgg9'
const messageId = 'msg_01m2mgs69ge8nvmkdg6924cgg9'
const organizationId = 'org_01m2mgs69ge8nvmkdg6924cgg9'
const projectId = 'prj_01m2mgs69ge8nvmkdg6924cgg9'

const store: CredentialStore = {
  get: async () => 'test-token',
  set: async () => undefined,
  delete: async () => undefined,
}

async function send(
  args: string[],
  chatResponse = () => Response.json({ id: chatId }),
  format = ['--json'],
  projects: unknown[] = []
) {
  const requests: { path: string; method: string; body: unknown }[] = []
  let stdout = ''
  let stderr = ''
  const exitCode = await main(['send', ...args, ...format, 'Analyze sales'], {
    env: { TELER_URL: 'https://app.teler.example' },
    store,
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
    fetch: async (url, init) => {
      const path = new URL(url).pathname
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown)
      requests.push({ path, method: init?.method ?? 'GET', body })
      if (path === '/api/projects') return Response.json({ projects })
      if (path === '/api/chat') return chatResponse()
      if (path === `/api/chat/${chatId}/message`)
        return Response.json({ taskId, messageId }, { status: 202 })
      return Response.json({}, { status: 404 })
    },
  })
  return { exitCode, requests, stdout, stderr }
}

describe('teler send --new --project', () => {
  it('starts the new chat in that project', async () => {
    const result = await send(['--new', '--org', organizationId, '--project', projectId])
    expect(result.exitCode).toBe(0)
    expect(result.requests[0]).toEqual({
      path: '/api/chat',
      method: 'POST',
      body: { organizationId, mindsetName: 'default', projectId },
    })
  })

  it('leaves the project out when none is named', async () => {
    const result = await send(['--new', '--org', organizationId])
    expect(result.requests[0]?.body).toEqual({ organizationId, mindsetName: 'default' })
  })

  it('takes --project only with --new, and only a project ID or slug', async () => {
    for (const args of [
      ['--chat', chatId, '--project', projectId],
      ['--new', '--org', organizationId, '--project', 'Not A Slug'],
    ]) {
      const result = await send(args)
      expect(result.exitCode).toBe(2)
      expect(result.requests).toEqual([])
      expect(JSON.parse(result.stderr).error.code).toBe('INVALID_INPUT')
    }
  })

  it('names the next step when the project is not one the person can see', async () => {
    const result = await send(['--new', '--org', organizationId, '--project', projectId], () =>
      Response.json({ error: 'Project not found', code: 'PROJECT_NOT_FOUND' }, { status: 404 })
    )
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      hint: expect.stringContaining('teler project list'),
    })
  })
})

describe('teler send --new --private and --shared', () => {
  const start = ['--new', '--org', organizationId]
  const made = (scope?: string) => () => Response.json({ id: chatId, ...(scope ? { scope } : {}) })
  const paths = (result: { requests: { path: string }[] }) =>
    result.requests.map(({ path }) => path)
  const sentPaths = ['/api/chat', `/api/chat/${chatId}/message`]

  it('asks for the scope and reports the one the server answers', async () => {
    for (const [flag, scope] of [
      ['--private', 'personal'],
      ['--shared', 'organization'],
    ] as const) {
      const result = await send([...start, flag], made(scope))
      expect(result.exitCode).toBe(0)
      expect(result.requests[0]?.body).toEqual({ organizationId, mindsetName: 'default', scope })
      expect(JSON.parse(result.stdout.split('\n')[0] ?? '')).toEqual({
        type: 'chat.created',
        data: { chatId, scope },
      })
    }
  })

  it('says who can read a chat the server made shared, unasked', async () => {
    const shared = await send(start, made('organization'), [])
    expect(shared.requests[0]?.body).toEqual({ organizationId, mindsetName: 'default' })
    expect(shared.stdout).toStartWith(
      `Everyone who can open its project can read ${chatId}; --private starts a chat only you can read.\n`
    )
    const asked = await send([...start, '--shared'], made('organization'), [])
    expect(asked.stdout).toStartWith(`Everyone who can open its project can read ${chatId}.\n`)
    for (const scope of ['personal', undefined]) {
      const quiet = await send(start, made(scope), [])
      expect(quiet.stdout).toStartWith('Task ')
    }
  })

  it('sends nothing when the new chat is not what was asked for', async () => {
    for (const [flag, scope] of [
      ['--private', 'organization'],
      ['--private', undefined],
      ['--shared', 'personal'],
    ] as const) {
      const result = await send([...start, flag], made(scope))
      expect(result.exitCode).toBe(1)
      expect(paths(result)).toEqual(['/api/chat'])
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'CHAT_SCOPE_MISMATCH',
        hint: expect.stringContaining(`teler chat delete ${chatId} --yes`),
      })
    }
    expect(paths(await send(start, made('organization')))).toEqual(sentPaths)
  })

  const project = (scope: string) => ({
    id: projectId,
    slug: 'sales',
    name: 'Sales',
    description: null,
    scope,
    isDefault: false,
    isArchived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  it('shares no chat of a personal project, and starts none', async () => {
    for (const reference of [projectId, 'sales']) {
      const args = [...start, '--shared', '--project', reference]
      const result = await send(args, made('organization'), ['--json'], [project('personal')])
      expect(result.exitCode).toBe(1)
      expect(paths(result)).toEqual(['/api/projects'])
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'PROJECT_NOT_SHARED',
        message: 'This project is only yours, so there is nobody to share its chats with.',
        hint: expect.stringContaining('--private'),
      })
    }
  })

  it('shares a chat only in a project it finds in the list', async () => {
    for (const reference of [projectId, 'sales']) {
      const args = [...start, '--shared', '--project', reference]
      const shared = await send(args, made('organization'), [], [project('organization')])
      expect(paths(shared)).toEqual(['/api/projects', ...sentPaths])
      expect(shared.requests[1]?.body).toMatchObject({ projectId, scope: 'organization' })

      const unseen = await send(args, made('organization'))
      expect(unseen.exitCode).toBe(1)
      expect(paths(unseen)).toEqual(['/api/projects'])
      expect(JSON.parse(unseen.stderr).error.code).toBe('PROJECT_NOT_FOUND')
    }
  })

  it('asks nothing more about the project unless the chat is to be shared in it', async () => {
    const named = ['--project', projectId]
    expect(paths(await send([...start, ...named], made('organization')))).toEqual(sentPaths)
    expect(paths(await send([...start, ...named, '--private'], made('personal')))).toEqual(
      sentPaths
    )
    // The organization's default project is never a personal one.
    expect(paths(await send([...start, '--shared'], made('organization')))).toEqual(sentPaths)
  })

  it('takes one of them, and only with --new', async () => {
    for (const args of [
      [...start, '--private', '--shared'],
      ['--chat', chatId, '--private'],
      ['--chat', chatId, '--shared'],
    ]) {
      const result = await send(args)
      expect([args, result.exitCode]).toEqual([args, 2])
      expect(result.requests).toEqual([])
    }
  })
})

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

async function send(args: string[], chatResponse = () => Response.json({ id: chatId })) {
  const requests: { path: string; method: string; body: unknown }[] = []
  let stderr = ''
  const exitCode = await main(['send', ...args, '--json', 'Analyze sales'], {
    env: { TELER_URL: 'https://app.teler.example' },
    store,
    writeOut: () => undefined,
    writeErr: (text) => void (stderr += text),
    fetch: async (url, init) => {
      const path = new URL(url).pathname
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown)
      requests.push({ path, method: init?.method ?? 'GET', body })
      if (path === '/api/chat') return chatResponse()
      if (path === `/api/chat/${chatId}/message`)
        return Response.json({ taskId, messageId }, { status: 202 })
      return Response.json({}, { status: 404 })
    },
  })
  return { exitCode, requests, stderr }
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

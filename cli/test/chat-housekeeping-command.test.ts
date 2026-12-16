import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const chatId = `chat_${suffix}`
const taskId = `atask_${suffix}`
const projectId = `prj_${suffix}`
const userId = `user_${suffix}`
const one = `/api/chat/${chatId}`
const attention = (running: unknown[]) => ({
  cursor: '2026-01-01T00:00:00.000Z',
  running: { chats: running, agentRuns: [] },
  waiting: { chats: [] },
  unreadNotifications: [],
  finished: { chats: [], agentRuns: [] },
  notifications: [],
})
const runningChat = {
  id: chatId,
  title: 'Sales',
  organizationId: orgId,
  projectId: null,
  taskId,
  status: 'running',
  startedAt: null,
}

describe('teler chat stop', () => {
  it('stops the reply teler status shows running in the chat', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/attention') ? attention([runningChat]) : { cancelled: true }
    )
    const result = await cli(['chat', 'stop', chatId], teler.fetch)
    expect([result.exitCode, result.stdout]).toEqual([0, `Stopped ${taskId}.\n`])
    expect(teler.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/attention',
      `POST ${one}/task/${taskId}/cancel`,
    ])
  })

  it('stops a named reply without looking it up, and says when it had ended', async () => {
    const teler = server(() => ({ cancelled: false }))
    const result = await cli(['chat', 'stop', chatId, taskId, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual({ chatId, taskId, stopped: false })
    expect(teler.sent).toHaveLength(1)
  })

  it('asks nothing of the chat when no reply of the person runs there', async () => {
    const teler = server(() => attention([]))
    const result = await cli(['chat', 'stop', chatId], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      'No reply of yours is running in this chat, if the chat is yours.'
    )
    expect(result.stderr).toContain('in a chat shared with you, name the task ID')
    expect(teler.sent).toHaveLength(1)
  })

  it('refuses a task ID the attention answer malformed, before it reaches a path', async () => {
    const teler = server(() => attention([{ ...runningChat, taskId: '../../agent' }]))
    const result = await cli(['chat', 'stop', chatId], teler.fetch)
    expect(result.exitCode).toBe(2)
    expect(teler.sent).toHaveLength(1)
  })

  it('says who can stop a reply someone else asked for', async () => {
    const teler = server(() => refusal(403, 'CANCEL_FORBIDDEN'))
    const result = await cli(['chat', 'stop', chatId, taskId], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Only the person who asked can stop this reply.')
    expect(result.stderr).not.toContain('Server words')
  })
})

describe('teler chat rename, unarchive and move', () => {
  it('renames a chat and brings an archived one back', async () => {
    const teler = server(({ body }) => ({ id: chatId, title: 'Q3 sales', ...(body as object) }))
    const renamed = await cli(['chat', 'rename', chatId, '  Q3 sales '], teler.fetch)
    expect(renamed.stdout).toBe(`Renamed ${chatId} to Q3 sales.\n`)
    const restored = await cli(['chat', 'unarchive', chatId], teler.fetch)
    expect(restored.stdout).toBe(`Restored ${chatId}; it is back in chat lists.\n`)
    expect(teler.sent).toEqual([
      { method: 'PATCH', path: one, body: { title: 'Q3 sales' } },
      { method: 'PATCH', path: one, body: { isArchived: false } },
    ])
  })

  it('says that renaming, restoring and moving are the owner’s', async () => {
    const teler = server(() => refusal(403, 'ACCESS_DENIED'))
    for (const argv of [
      ['chat', 'rename', chatId, 'x'],
      ['chat', 'unarchive', chatId],
      ['chat', 'move', chatId, '--project', projectId],
    ]) {
      const result = await cli(argv, teler.fetch)
      expect(result.stderr).toContain('Only the owner of a chat can rename, restore or move it.')
    }
    const listed = await cli(['chat', 'shares', chatId], teler.fetch)
    expect(listed.stderr).toContain('You do not have access to this chat or its organization.')
  })

  it('refuses an empty or overlong title before any request', async () => {
    const teler = server(() => ({}))
    for (const title of ['  ', 'x'.repeat(201)]) {
      expect((await cli(['chat', 'rename', chatId, title], teler.fetch)).exitCode).toBe(2)
    }
    expect(teler.sent).toHaveLength(0)
  })

  it('moves a chat to a project named by ID or by slug', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/projects')
        ? { projects: [project('reports')] }
        : { changed: true, previousProjectId: null }
    )
    const byId = await cli(['chat', 'move', chatId, '--project', projectId], teler.fetch)
    expect(byId.stdout).toBe(`Moved ${chatId} to ${projectId}.\n`)
    await cli(['chat', 'move', chatId, '--project', 'reports', '--org', orgId], teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'PATCH', path: `${one}/project`, body: { projectId } },
      { method: 'GET', path: `/api/projects?organizationId=${orgId}`, body: undefined },
      { method: 'PATCH', path: `${one}/project`, body: { projectId } },
    ])
  })

  it('says when the chat is already there, and needs a project', async () => {
    const teler = server(() => ({ changed: false }))
    const same = await cli(['chat', 'move', chatId, '--project', projectId], teler.fetch)
    expect(same.stdout).toBe(`${chatId} is already in ${projectId}.\n`)
    expect((await cli(['chat', 'move', chatId], teler.fetch)).exitCode).toBe(2)
    expect(teler.sent).toHaveLength(1)
  })
})

function project(slug: string) {
  return {
    id: projectId,
    slug,
    name: 'Reports',
    description: null,
    scope: 'organization',
    isDefault: false,
    isArchived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('teler chat shares, share and unshare', () => {
  const person = { userId, email: 'ana@acme.example', name: 'Ana', permission: 'view' }

  it('lists who a chat is shared with', async () => {
    const teler = server(() => ({ sharedWith: [person] }))
    const result = await cli(['chat', 'shares', chatId], teler.fetch)
    expect(result.stdout).toBe(`${userId}\tview\tana@acme.example\tAna\n`)
    const none = server(() => ({ sharedWith: [] }))
    expect((await cli(['chat', 'shares', chatId], none.fetch)).stdout).toBe(
      'Not shared with anyone.\n'
    )
  })

  it('shares with a colleague to read and write, or only to read with --view', async () => {
    const teler = server(() => ({ sharedWith: { userId, email: 'ana@acme.example' } }))
    const shared = await cli(['chat', 'share', chatId, 'ana@acme.example'], teler.fetch)
    expect(shared.stdout).toBe(`Shared ${chatId} with ${userId}, who can view and write in it.\n`)
    const viewer = await cli(['chat', 'share', chatId, 'ana@acme.example', '--view'], teler.fetch)
    expect(viewer.stdout).toBe(`Shared ${chatId} with ${userId}, who can view it.\n`)
    expect(teler.sent.map(({ body }) => body)).toEqual([
      { email: 'ana@acme.example', permission: 'collaborate' },
      { email: 'ana@acme.example', permission: 'view' },
    ])
  })

  it('says why sharing was refused, and refuses what is not an email address', async () => {
    for (const [code, words] of [
      ['USER_NOT_FOUND', "or they have no role in the chat's project."],
      ['ALREADY_SHARED', 'This chat is already shared with that person.'],
      ['NOT_OWNER', 'Only the owner of a chat can share it or stop sharing it.'],
      ['SELF_SHARE', 'You cannot share a chat with yourself.'],
      ['RECIPIENT_VIEW_ONLY', 'This person can only view chats in this project.'],
    ] as const) {
      const teler = server(() => refusal(code === 'USER_NOT_FOUND' ? 404 : 403, code))
      const result = await cli(['chat', 'share', chatId, 'ana@acme.example'], teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
    }
    const teler = server(() => ({}))
    expect((await cli(['chat', 'share', chatId, 'ana'], teler.fetch)).exitCode).toBe(2)
    expect(teler.sent).toHaveLength(0)
  })

  it('stops sharing with one person, named by user ID', async () => {
    const teler = server(() => new Response(null, { status: 204 }))
    const result = await cli(['chat', 'unshare', chatId, userId], teler.fetch)
    expect(result.stdout).toBe(`${userId} no longer has ${chatId} shared with them.\n`)
    expect(teler.sent).toEqual([
      { method: 'DELETE', path: `${one}/share/${userId}`, body: undefined },
    ])
    expect((await cli(['chat', 'unshare', chatId, 'ana@acme.example'], teler.fetch)).exitCode).toBe(
      2
    )
    expect(teler.sent).toHaveLength(1)
  })
})

describe('teler chat search', () => {
  const found = { id: chatId, title: 'Q3 sales', lastActivityAt: '2026-01-02T03:04:05.000Z' }

  it('finds chats by title in the active organization, or in one project', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/projects')
        ? { projects: [project('reports')] }
        : { chats: [found], total: 3, hasMore: true }
    )
    const result = await cli(['chat', 'search', 'sales', '--limit', '1'], teler.fetch)
    expect(result.stdout).toBe(
      `${chatId}\t2026-01-02T03:04:05.000Z\tQ3 sales\nMore chats match; --offset 1 shows the next ones.\n`
    )
    await cli(['chat', 'search', 'sales', '--project', 'reports', '--offset', '50'], teler.fetch)
    expect(teler.sent.map(({ path }) => path)).toEqual([
      `/api/chat/search?q=sales&organizationId=${orgId}&limit=1`,
      `/api/projects?organizationId=${orgId}`,
      `/api/chat/search?q=sales&organizationId=${orgId}&limit=20&offset=50&projectId=${projectId}`,
    ])
  })

  it('keeps the limit, the offset and the text within what Teler accepts', async () => {
    const teler = server(() => ({ chats: [], total: 0, hasMore: false }))
    for (const argv of [
      ['chat', 'search', 'sales', '--limit', '51'],
      ['chat', 'search', 'sales', '--offset', '-1'],
      ['chat', 'search', 'sales', '--offset', 'two'],
      ['chat', 'search', 'x'.repeat(201)],
    ]) {
      expect([argv, (await cli(argv, teler.fetch)).exitCode]).toEqual([argv, 2])
    }
    expect((await cli(['chat', 'search', 'sales', '--limit', '50'], teler.fetch)).exitCode).toBe(0)
    expect(teler.sent).toHaveLength(1)
  })

  it('says when nothing matches and needs some text', async () => {
    const teler = server(() => ({ chats: [], total: 0, hasMore: false }))
    const none = await cli(['chat', 'search', 'zzz'], teler.fetch)
    expect(none.stdout).toBe('No chats have this in their title.\n')
    expect((await cli(['chat', 'search', ' '], teler.fetch)).exitCode).toBe(2)
    expect((await cli(['chat', 'search'], teler.fetch)).exitCode).toBe(2)
    expect(teler.sent).toHaveLength(1)
  })
})

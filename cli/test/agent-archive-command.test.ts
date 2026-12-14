import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const agentId = `agent_${suffix}`
const projectId = `prj_${suffix}`
const organizationId = 'org_test'
const fingerprint = 'ab'.repeat(32)
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }

interface Sent {
  method: string
  path: string
  query: Record<string, string>
  body: unknown
}

function server(answer: (sent: Sent) => Response) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/teler-cli/me')
      return Response.json({ user: { id: 'user_1', name: null }, activeOrganizationId: 'org_test' })
    const request: Sent = {
      method: init?.method ?? 'GET',
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    }
    sent.push(request)
    return answer(request)
  }
  return { fetch, sent }
}

async function cli(argv: string[], fetch: ReturnType<typeof server>['fetch']) {
  let stdout = ''
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    fetch,
    writeOut: (text) => (stdout += text),
    writeErr: (text) => (stderr += text),
  })
  return { exitCode, stdout, stderr }
}

const archivedAgent = (over: Record<string, unknown> = {}) => ({
  id: agentId,
  label: 'Weekly sales',
  scope: 'organization',
  archivedAt: '2026-12-01T10:15:30.000Z',
  purgeAt: '2026-12-31T10:15:30.000Z',
  archivedByYou: true,
  archivedByName: null,
  deleting: false,
  ...over,
})

describe('teler agent archived', () => {
  it('lists deleted Agents with when they can be restored until', async () => {
    const api = server(() =>
      Response.json({
        agents: [
          archivedAgent(),
          archivedAgent({ id: `agent_02${suffix.slice(2)}`, deleting: true }),
        ],
      })
    )
    const result = await cli(['agent', 'archived'], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(api.sent).toEqual([
      { method: 'GET', path: '/api/agent/archived', query: { organizationId }, body: undefined },
    ])
    expect(result.stdout.split('\n')).toEqual([
      `${agentId}  Weekly sales  organization  deleted 2026-12-01 10:15 UTC  restore until 2026-12-31 10:15 UTC`,
      `agent_02${suffix.slice(2)}  Weekly sales  organization  deleted 2026-12-01 10:15 UTC  deleting`,
      '',
    ])
  })

  it('emits the response as it is with --json', async () => {
    const body = { agents: [archivedAgent({ archivedByName: 'A. Member' })] }
    const api = server(() => Response.json(body))
    const result = await cli(['agent', 'archived', '--org', 'org_other', '--json'], api.fetch)
    expect(JSON.parse(result.stdout)).toEqual(body)
    expect(api.sent[0]?.query).toEqual({ organizationId: 'org_other' })
  })

  it('says when nothing is deleted', async () => {
    const api = server(() => Response.json({ agents: [] }))
    const result = await cli(['agent', 'archived'], api.fetch)
    expect(result.stdout).toBe('No deleted Agents.\n')
  })

  it('sends the project of a managed project with the organization', async () => {
    const api = server(() => Response.json({ agents: [] }))
    await cli(['agent', 'archived', '--project', projectId], api.fetch)
    expect(api.sent[0]?.query).toEqual({ organizationId, projectId })
  })

  it('looks a project slug up before it asks', async () => {
    const api = server((sent) =>
      sent.path === '/api/agent/archived'
        ? Response.json({ agents: [] })
        : Response.json({
            projects: [
              {
                id: projectId,
                slug: 'sales',
                name: 'Sales',
                description: null,
                scope: 'organization',
                isDefault: false,
                isArchived: false,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          })
    )
    const result = await cli(['agent', 'archived', '--project', 'sales'], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(api.sent.at(-1)?.query).toEqual({ organizationId, projectId })
  })

  it('rejects an invalid project and extra arguments without a request', async () => {
    const api = server(() => Response.json({ agents: [] }))
    expect((await cli(['agent', 'archived', '--project', 'Not A Slug'], api.fetch)).exitCode).toBe(
      2
    )
    const extra = await cli(['agent', 'archived', 'oops'], api.fetch)
    expect(extra.exitCode).toBe(2)
    expect(extra.stderr).toContain('Usage: teler agent archived')
    expect(api.sent).toEqual([])
  })

  it('says what to do when the server does not allow it for CLI sign-ins', async () => {
    const api = server(() => Response.json({ error: 'Forbidden' }, { status: 403 }))
    const result = await cli(['agent', 'archived'], api.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('does not allow')
    expect(result.stderr).toContain('Teler app')
  })
})

describe('teler agent restore', () => {
  const restored = (pausedScheduleIds: string[]) =>
    Response.json({ id: agentId, name: 'weekly-sales', pausedScheduleIds })

  it('restores a deleted Agent', async () => {
    const api = server(() => restored([]))
    const result = await cli(['agent', 'restore', agentId], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(`Restored ${agentId}.\n`)
    expect(api.sent).toEqual([
      { method: 'POST', path: `/api/agent/${agentId}/restore`, query: {}, body: undefined },
    ])
  })

  it('says its schedules stay paused', async () => {
    const api = server(() => restored(['sched_1', 'sched_2']))
    const result = await cli(['agent', 'restore', agentId], api.fetch)
    expect(result.stdout).toBe(
      `Restored ${agentId}. Its 2 schedules stay paused; resume them in the app.\n`
    )
    const one = await cli(['agent', 'restore', agentId], server(() => restored(['sched_1'])).fetch)
    expect(one.stdout).toContain('Its 1 schedule stays paused')
  })

  it('emits the restored Agent with --json', async () => {
    const api = server(() => restored(['sched_1']))
    const result = await cli(['agent', 'restore', agentId, '--json'], api.fetch)
    expect(JSON.parse(result.stdout)).toEqual({
      id: agentId,
      name: 'weekly-sales',
      pausedScheduleIds: ['sched_1'],
    })
  })

  it('sends the project with the request', async () => {
    const api = server(() => restored([]))
    await cli(['agent', 'restore', agentId, '--project', projectId], api.fetch)
    expect(api.sent[0]?.query).toEqual({ projectId })
  })

  it('needs one Agent ID', async () => {
    const api = server(() => restored([]))
    expect((await cli(['agent', 'restore'], api.fetch)).exitCode).toBe(2)
    expect((await cli(['agent', 'restore', 'weekly-sales'], api.fetch)).exitCode).toBe(2)
    expect(api.sent).toEqual([])
  })

  it.each([
    [404, 'AGENT_NOT_FOUND', 'No deleted Agent'],
    [403, 'ADMIN_REQUIRED', 'owner or admin'],
    [409, 'AGENT_DELETING', 'being deleted permanently'],
    [409, 'AGENT_EXISTS', 'already has this name'],
  ])('explains %i %s', async (status, code, words) => {
    const api = server(() => Response.json({ error: 'refused', code }, { status }))
    const result = await cli(['agent', 'restore', agentId], api.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(words)
    expect(result.stderr).not.toContain('Teler API request failed')
  })

  it('leaves a plan limit to the usual plan hint', async () => {
    const api = server(() =>
      Response.json({ error: 'Plan', code: 'PLAN_LIMIT_EXCEEDED' }, { status: 403 })
    )
    const result = await cli(['agent', 'restore', agentId], api.fetch)
    expect(result.stderr).toContain('PLAN_LIMIT_EXCEEDED')
    expect(result.stderr).toContain('plan')
  })
})

describe('teler agent delete-permanently', () => {
  const counts = {
    chats: 3,
    chatsKept: 2,
    files: 4,
    filesKept: 1,
    dashboards: 0,
    schedules: 1,
  }
  const preview = (over: Record<string, unknown> = {}) =>
    Response.json({ counts, blockers: [], fingerprint, ...over })

  it('previews what goes and what stays, and changes nothing', async () => {
    const api = server(() => preview())
    const result = await cli(['agent', 'delete-permanently', agentId], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(api.sent).toEqual([
      { method: 'GET', path: `/api/agent/${agentId}/data-deletion`, query: {}, body: undefined },
    ])
    expect(result.stdout).toBe(
      'Deletes the Agent and its versions, 3 run chats, 4 files, 1 schedule.\n' +
        'Keeps 2 chats and 1 file used elsewhere.\n' +
        `This cannot be undone. To delete it, run: teler agent delete-permanently ${agentId} --confirm ${fingerprint}\n`
    )
  })

  it('names the blockers and the project it reads in', async () => {
    const api = server(() => preview({ blockers: ['A schedule is running'] }))
    const result = await cli(
      ['agent', 'delete-permanently', agentId, '--project', projectId],
      api.fetch
    )
    expect(api.sent[0]?.query).toEqual({ projectId })
    expect(result.stdout).toContain('Blocked: A schedule is running')
    // The command to repeat keeps the project it was read in.
    expect(result.stdout).toContain(`--confirm ${fingerprint} --project ${projectId}`)
  })

  it('omits parts that are zero', async () => {
    const api = server(() =>
      preview({
        counts: { ...counts, chats: 0, files: 0, schedules: 0, chatsKept: 0, filesKept: 0 },
      })
    )
    const result = await cli(['agent', 'delete-permanently', agentId], api.fetch)
    expect(result.stdout).toContain('Deletes the Agent and its versions.\n')
    expect(result.stdout).not.toContain('Keeps')
  })

  it('emits the preview with --json', async () => {
    const api = server(() => preview())
    const result = await cli(['agent', 'delete-permanently', agentId, '--json'], api.fetch)
    expect(JSON.parse(result.stdout)).toEqual({ counts, blockers: [], fingerprint })
  })

  it('confirms with the fingerprint it was given, without reading the preview again', async () => {
    const api = server(() =>
      Response.json({ operationId: 'op_1', status: 'deleting' }, { status: 202 })
    )
    const result = await cli(
      ['agent', 'delete-permanently', agentId, '--confirm', fingerprint, '--project', projectId],
      api.fetch
    )
    expect(result.exitCode).toBe(0)
    expect(api.sent).toHaveLength(1)
    const [request] = api.sent
    expect(request).toMatchObject({
      method: 'POST',
      path: `/api/agent/${agentId}/data-deletion`,
      query: { projectId },
    })
    expect(request?.body).toEqual({
      fingerprint,
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(result.stdout).toBe(
      `Deleting ${agentId} permanently; it leaves \`teler agent archived\` once done.\n`
    )
  })

  it('emits the operation with --json', async () => {
    const api = server(() =>
      Response.json({ operationId: 'op_1', status: 'deleting' }, { status: 202 })
    )
    const result = await cli(
      ['agent', 'delete-permanently', agentId, '--confirm', fingerprint, '--json'],
      api.fetch
    )
    expect(JSON.parse(result.stdout)).toEqual({ operationId: 'op_1', status: 'deleting' })
  })

  it('rejects a malformed fingerprint before any request', async () => {
    const api = server(() => preview())
    for (const bad of ['abc', 'AB'.repeat(32), `${fingerprint}0`]) {
      const result = await cli(
        ['agent', 'delete-permanently', agentId, '--confirm', bad],
        api.fetch
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--confirm')
      expect(result.stderr).not.toContain(bad)
    }
    expect(api.sent).toEqual([])
  })

  it('says to preview again when the Agent changed', async () => {
    const api = server(() =>
      Response.json({ error: 'changed', code: 'DATA_DELETION_CHANGED' }, { status: 409 })
    )
    const result = await cli(
      ['agent', 'delete-permanently', agentId, '--confirm', fingerprint],
      api.fetch
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('changed since the preview')
    expect(result.stderr).toContain(`teler agent delete-permanently ${agentId}`)
    expect(result.stderr).toContain('without --confirm')
  })

  it.each([
    [409, 'DATA_DELETION_BUSY', 'Another permanent deletion'],
    [409, 'DATA_DELETION_REFUSED', 'refused'],
    [409, 'AGENT_MUST_BE_ARCHIVED', 'deleted Agent'],
    [403, 'ADMIN_REQUIRED', 'owner or admin'],
    [404, 'AGENT_NOT_FOUND', 'No deleted Agent'],
  ])('explains %i %s', async (status, code, words) => {
    const api = server(() => Response.json({ error: 'refused', code }, { status }))
    const result = await cli(['agent', 'delete-permanently', agentId], api.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(words)
    expect(result.stderr).not.toContain('Teler API request failed')
  })

  it('needs one Agent ID', async () => {
    const api = server(() => preview())
    expect((await cli(['agent', 'delete-permanently'], api.fetch)).exitCode).toBe(2)
    const result = await cli(['agent', 'delete-permanently', agentId, 'extra'], api.fetch)
    expect(result.stderr).toContain('Usage: teler agent delete-permanently')
    expect(api.sent).toEqual([])
  })
})

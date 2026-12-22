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

/** The `--json` error of a failed command: its code, message and hint. */
function failure(result: { stdout: string; stderr: string }) {
  const body: unknown = JSON.parse(result.stderr || result.stdout)
  return (body as { error: { code: string; message: string; hint?: string } }).error
}

const projectSummary = {
  id: projectId,
  slug: 'sales',
  name: 'Sales',
  description: null,
  scope: 'organization',
  isDefault: false,
  isArchived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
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
        : Response.json({ projects: [projectSummary] })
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

  it('prints a label without the escapes and newlines it holds', async () => {
    const label = 'Sales\u001b]8;;x\u0007 report\nforged  line\u202e'
    const api = server(() => Response.json({ agents: [archivedAgent({ label })] }))
    const result = await cli(['agent', 'archived'], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout.split('\n')).toHaveLength(2)
    expect(result.stdout).toContain('Sales]8;;x reportforged  line')
    // Only the line's own newline is left; no escape or direction-control character is.
    expect(result.stdout.replace(/\n$/, '')).not.toMatch(/[\p{Cc}\p{Cf}]/u)
    // --json is the response as it came.
    const json = await cli(['agent', 'archived', '--json'], api.fetch)
    expect(JSON.parse(json.stdout).agents[0].label).toBe(label)
  })

  it('says when the server does not allow it for CLI sign-ins', async () => {
    const api = server(() => Response.json({ error: 'Forbidden' }, { status: 403 }))
    const result = await cli(['agent', 'archived', '--json'], api.fetch)
    expect(result.exitCode).toBe(1)
    expect(failure(result).code).toBe('CLI_NOT_ALLOWED')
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

  it('refuses --org without a project slug to look up, before any request', async () => {
    const api = server(() => restored([]))
    for (const extra of [[], ['--project', projectId]]) {
      const result = await cli(
        ['agent', 'restore', agentId, '--org', 'org_other', ...extra],
        api.fetch
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--org only picks where a --project slug is looked up')
    }
    expect(api.sent).toEqual([])
  })

  it('takes --org to look a project slug up', async () => {
    const lookups: string[] = []
    const api = server((sent) => {
      if (sent.path === '/api/projects') {
        lookups.push(sent.query.organizationId ?? '')
        return Response.json({ projects: [projectSummary] })
      }
      return restored([])
    })
    const result = await cli(
      ['agent', 'restore', agentId, '--project', 'sales', '--org', 'org_other'],
      api.fetch
    )
    expect(result.exitCode).toBe(0)
    expect(lookups).toEqual(['org_other'])
    expect(api.sent.at(-1)?.query).toEqual({ projectId })
  })

  it('needs one Agent ID', async () => {
    const api = server(() => restored([]))
    expect((await cli(['agent', 'restore'], api.fetch)).exitCode).toBe(2)
    expect((await cli(['agent', 'restore', 'weekly-sales'], api.fetch)).exitCode).toBe(2)
    expect(api.sent).toEqual([])
  })

  it.each([
    [404, 'AGENT_NOT_FOUND'],
    [403, 'ADMIN_REQUIRED'],
    [409, 'AGENT_DELETING'],
    [409, 'AGENT_EXISTS'],
  ])('explains %i %s in its own words', async (status, code) => {
    const api = server(() => Response.json({ error: 'refused', code }, { status }))
    const result = await cli(['agent', 'restore', agentId, '--json'], api.fetch)
    expect(result.exitCode).toBe(1)
    const error = failure(result)
    expect(error.code).toBe(code)
    expect(error.message).not.toContain('Teler API request failed')
    expect(error.hint).toBeTruthy()
  })

  it('keeps the project in the next step it names', async () => {
    const api = server(() =>
      Response.json({ error: 'refused', code: 'AGENT_DELETING' }, { status: 409 })
    )
    const result = await cli(
      ['agent', 'restore', agentId, '--project', projectId, '--json'],
      api.fetch
    )
    expect(failure(result).hint).toContain(`teler agent archived --project ${projectId}`)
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
    expect(result.stderr).not.toContain('--project')
  })

  it('keeps the project in the preview command a changed Agent sends back to', async () => {
    const api = server(() =>
      Response.json({ error: 'changed', code: 'DATA_DELETION_CHANGED' }, { status: 409 })
    )
    const result = await cli(
      [
        'agent',
        'delete-permanently',
        agentId,
        '--confirm',
        fingerprint,
        '--project',
        projectId,
        '--json',
      ],
      api.fetch
    )
    const error = failure(result)
    expect(error.code).toBe('DATA_DELETION_CHANGED')
    expect(error.hint).toContain(`teler agent delete-permanently ${agentId} --project ${projectId}`)
  })

  it('sends the project in the query and nothing extra in the body', async () => {
    const api = server(() =>
      Response.json({ operationId: 'op_1', status: 'deleting' }, { status: 202 })
    )
    await cli(
      ['agent', 'delete-permanently', agentId, '--confirm', fingerprint, '--project', projectId],
      api.fetch
    )
    expect(api.sent).toHaveLength(1)
    expect(api.sent[0]?.query).toEqual({ projectId })
    const body = api.sent[0]?.body as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['fingerprint', 'requestKey'])
    expect(body.fingerprint).toBe(fingerprint)
  })

  it('refuses --org without a project slug to look up, before any request', async () => {
    const api = server(() => preview())
    for (const extra of [[], ['--project', projectId]]) {
      const result = await cli(
        ['agent', 'delete-permanently', agentId, '--org', 'org_other', ...extra],
        api.fetch
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--org only picks where a --project slug is looked up')
    }
    expect(api.sent).toEqual([])
  })

  it('says when the server does not allow it for CLI sign-ins', async () => {
    const api = server(() => Response.json({ error: 'Forbidden' }, { status: 403 }))
    for (const extra of [[], ['--confirm', fingerprint]]) {
      const result = await cli(
        ['agent', 'delete-permanently', agentId, ...extra, '--json'],
        api.fetch
      )
      expect(result.exitCode).toBe(1)
      expect(failure(result).code).toBe('CLI_NOT_ALLOWED')
    }
  })

  it.each([
    [409, 'DATA_DELETION_BUSY'],
    [409, 'DATA_DELETION_REFUSED'],
    [409, 'AGENT_MUST_BE_ARCHIVED'],
    [403, 'ADMIN_REQUIRED'],
    [404, 'AGENT_NOT_FOUND'],
  ])('explains %i %s in its own words', async (status, code) => {
    const api = server(() => Response.json({ error: 'refused', code }, { status }))
    const result = await cli(['agent', 'delete-permanently', agentId, '--json'], api.fetch)
    expect(result.exitCode).toBe(1)
    const error = failure(result)
    expect(error.code).toBe(code)
    expect(error.message).not.toContain('Teler API request failed')
    expect(error.hint).toBeTruthy()
  })

  it('needs one Agent ID', async () => {
    const api = server(() => preview())
    expect((await cli(['agent', 'delete-permanently'], api.fetch)).exitCode).toBe(2)
    const result = await cli(['agent', 'delete-permanently', agentId, 'extra'], api.fetch)
    expect(result.stderr).toContain('Usage: teler agent delete-permanently')
    expect(api.sent).toEqual([])
  })
})

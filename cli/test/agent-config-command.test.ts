import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const agentId = `agent_${suffix}`
const orgId = `org_${suffix}`
const runId = `agent_run_${suffix}`
const waitId = `agentwait_${suffix}`
const origin = 'https://app.teler.example'
const env = { TELER_URL: origin, TELER_TOKEN: 'private-token' }

interface Sent {
  method: string
  path: string
  body: unknown
}

function server(answer: (sent: Sent) => Response) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const text = typeof init?.body === 'string' ? init.body : undefined
    const request = {
      method: init?.method ?? 'GET',
      path: parsed.pathname + parsed.search,
      body: text === undefined ? undefined : (JSON.parse(text) as unknown),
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

describe('teler agent enable and disable', () => {
  it('turns an Agent off for everyone and on for you, never accepting a starter schedule', async () => {
    const api = server((sent) => Response.json({ disabled: sent.path.endsWith('/disable') }))
    const off = await cli(['agent', 'disable', agentId, '--org-wide'], api.fetch)
    expect(off.stdout).toBe(`${agentId} is off for everyone in the organization\n`)
    const on = await cli(['agent', 'enable', agentId], api.fetch)
    expect(on.stdout).toBe(`${agentId} is on for you\n`)
    const unconfirmed = await cli(['agent', 'enable', agentId, '--org-wide'], api.fetch)
    expect(unconfirmed.exitCode).toBe(2)
    expect(api.sent).toEqual([
      { method: 'POST', path: `/api/agent/${agentId}/disable`, body: { orgWide: true } },
      {
        method: 'POST',
        path: `/api/agent/${agentId}/enable`,
        body: { orgWide: false, scheduleChoice: 'none' },
      },
    ])
  })
})

describe('teler agent run-cap', () => {
  const cap = (monthlyCreditCap: number | null) =>
    Response.json({
      agentId,
      monthlyCreditCap,
      creditsUsedThisMonth: 12,
      capResetsAt: '2027-01-01T00:00:00.000Z',
      stopped: false,
    })

  it('reads the cap, and changes it only with --yes', async () => {
    const api = server((sent) => cap(sent.method === 'PUT' ? 40 : null))
    const read = await cli(['agent', 'run-cap', agentId], api.fetch)
    expect(read.stdout).toBe(
      `${agentId} has no monthly cap; 12 used this month, resets 2027-01-01T00:00:00.000Z\n`
    )
    const refused = await cli(['agent', 'run-cap', agentId, '--monthly-credits', '40'], api.fetch)
    expect(refused.exitCode).toBe(2)
    const set = await cli(
      ['agent', 'run-cap', agentId, '--monthly-credits', '40', '--yes'],
      api.fetch
    )
    expect(set.stdout).toContain('a cap of 40 credits a month')
    expect(api.sent.map((sent) => [sent.method, sent.body])).toEqual([
      ['GET', undefined],
      ['PUT', { creditsPerMonth: 40 }],
    ])
  })
})

describe('teler agent versions and restore-version', () => {
  const history = {
    agentId,
    currentRevision: 3,
    versions: [
      {
        revision: 3,
        source: 'page',
        actorDisplayName: 'Alex',
        changedFields: ['content'],
        createdAt: '2026-12-14T10:00:00.000Z',
        previousRevision: 2,
      },
      {
        revision: 2,
        source: 'chat_proposal',
        actorDisplayName: null,
        changedFields: [],
        createdAt: '2026-12-13T10:00:00.000Z',
        previousRevision: 1,
      },
    ],
    nextBeforeRevision: null,
  }

  it('names how to page back past the newest versions', async () => {
    const api = server(() => Response.json({ ...history, nextBeforeRevision: 2 }))
    const listed = await cli(['agent', 'versions', agentId, '--before', '4'], api.fetch)
    expect(listed.stdout).toEndWith(`More: teler agent versions ${agentId} --before 2\n`)
    expect(api.sent[0]?.path).toBe(`/api/agent/${agentId}/versions?beforeRevision=4`)
  })

  it('lists versions and restores one at the revision it read', async () => {
    const api = server((sent) =>
      sent.method === 'POST'
        ? Response.json({ agentId, restoredFrom: 2, revision: 4, changed: true })
        : Response.json(history)
    )
    const listed = await cli(['agent', 'versions', agentId], api.fetch)
    expect(listed.stdout).toBe(
      '3\t2026-12-14T10:00:00.000Z\tpage\tAlex\tcontent\tlive\n' +
        '2\t2026-12-13T10:00:00.000Z\tchat_proposal\t-\t-\n'
    )
    const restored = await cli(['agent', 'restore-version', agentId, '2'], api.fetch)
    expect(restored.stdout).toBe(`Restored revision 2; ${agentId} is now at revision 4\n`)
    expect(api.sent.at(-1)).toEqual({
      method: 'POST',
      path: `/api/agent/${agentId}/versions/2/restore`,
      body: { expectedRevision: 3 },
    })
  })

  it('says when a restored version waits for its tests', async () => {
    const api = server((sent) =>
      sent.method === 'POST'
        ? Response.json({
            agentId,
            restoredFrom: 2,
            revision: 3,
            changed: true,
            waitingVersionId: waitId,
          })
        : Response.json(history)
    )
    const restored = await cli(['agent', 'restore-version', agentId, '2'], api.fetch)
    expect(restored.stdout).toBe(
      `Saved revision 2 as a version that waits for its tests: teler agent tests ${agentId}\n`
    )
  })
})

describe('teler agent approvals and sends', () => {
  it('shows them and where to change them, escaping what the server wrote', async () => {
    const api = server((sent) =>
      sent.path.startsWith('/api/agent-run-approvals')
        ? Response.json({
            agentId,
            pausesOn: true,
            approvalExpiryHours: 24,
            alwaysAllowed: [
              { capability: 'files.create', since: '2026-12-01T00:00:00.000Z', held: true },
            ],
          })
        : Response.json({
            sendsOn: true,
            rules: null,
            choices: [{ destinationId: 'dest_1', kind: 'slack', label: '#sales\u001b[2J' }],
            picked: ['dest_1'],
            email: {
              available: true,
              canSaveOutside: true,
              recipients: [{ address: 'ops@example.com', state: 'ok' }],
            },
          })
    )
    const approvals = await cli(['agent', 'approvals', agentId], api.fetch)
    expect(approvals.stdout).toBe(
      'A run waits for an approval up to 24 hour(s)\n' +
        'always allowed\tfiles.create\tsince 2026-12-01T00:00:00.000Z\n' +
        `Change it in the Teler app: ${origin}/agents/${agentId}\n`
    )
    const sends = await cli(['agent', 'sends', agentId], api.fetch)
    expect(sends.stdout).toBe(
      'Posts in: #sales\\x1b[2J\n' +
        'Sends to: ops@example.com\n' +
        `Change it in the Teler app: ${origin}/agents/${agentId}\n`
    )
  })
})

const testsView = (extra: Record<string, unknown> = {}) => ({
  agentId,
  revision: 3,
  limitCredits: '20',
  waiting: null,
  examples: {
    fileId: 'f',
    revisionId: 'r',
    version: 2,
    rows: [{ id: 'ex-1', name: 'March', kind: 'check' }],
    frozen: {},
  },
  rounds: [],
  estimate: { credits: '4.5', basis: 'last_round' },
  improve: null,
  ...extra,
})

describe('teler agent tests', () => {
  it('reads the Agent’s organization, then its Tests there', async () => {
    const api = server((sent) =>
      sent.path === `/api/agent/${agentId}`
        ? Response.json({ id: agentId, organizationId: orgId })
        : Response.json(testsView())
    )
    const shown = await cli(['agent', 'tests', agentId], api.fetch)
    expect(shown.stdout).toBe(
      `${agentId}\trevision 3\ttest limit 20 credits\tnext round about 4.5 credits\n` +
        'example\tex-1\tcheck\tMarch\n'
    )
    expect(api.sent.map((sent) => sent.path)).toEqual([
      `/api/agent/${agentId}`,
      `/api/agent-tests/${agentId}?organizationId=${orgId}`,
    ])
  })

  it('adds a run as an example at the examples version it read', async () => {
    const api = server(() => Response.json(testsView()))
    await cli(
      ['agent', 'tests', 'add-run', agentId, runId, '--name', 'March', '--org', orgId],
      api.fetch
    )
    expect(api.sent.at(-1)).toEqual({
      method: 'POST',
      path: `/api/agent-tests/${agentId}/examples/from-run?organizationId=${orgId}`,
      body: { runId, expectedVersion: 2, name: 'March' },
    })
  })

  it('runs a round only once the cost is agreed, on the waiting version when asked', async () => {
    const waiting = {
      id: waitId,
      baseRevision: 3,
      savedByName: null,
      savedAt: '2026-12-14T10:00:00.000Z',
      changedFields: ['content'],
      state: 'unproven',
    }
    const api = server(() => Response.json(testsView({ waiting })))
    const refused = await cli(['agent', 'tests', 'run', agentId, '--org', orgId], api.fetch)
    expect(refused.exitCode).toBe(2)
    expect(refused.stderr).toContain('about 4.5 credits')
    await cli(['agent', 'tests', 'run', agentId, '--waiting', '--yes', '--org', orgId], api.fetch)
    expect(api.sent.filter((sent) => sent.method === 'POST')).toEqual([
      {
        method: 'POST',
        path: `/api/agent-tests/${agentId}/rounds?organizationId=${orgId}`,
        body: { waitingVersionId: waitId },
      },
    ])
  })

  it('shows the waiting version with where to decide it, and leaves the decision to the app', async () => {
    const waiting = {
      id: waitId,
      baseRevision: 3,
      savedByName: 'Alex',
      savedAt: '2026-12-14T10:00:00.000Z',
      changedFields: [],
    }
    const api = server(() => Response.json(testsView({ waiting })))
    const shown = await cli(['agent', 'tests', agentId, '--org', orgId], api.fetch)
    expect(shown.stdout).toContain(
      `  Make it live or discard it in the Teler app: ${origin}/agents/${agentId}\n`
    )
    for (const verb of ['make-live', 'discard']) {
      const refused = await cli(
        ['agent', 'tests', verb, agentId, '--yes', '--org', orgId],
        api.fetch
      )
      expect(refused.exitCode).toBe(2)
    }
    expect(api.sent.filter((sent) => sent.method !== 'GET')).toEqual([])
  })

  it('says an Agent needs an example before its tests can have a limit', async () => {
    const api = server(() =>
      Response.json({ error: 'Not found', code: 'CONTENT_NOT_FOUND' }, { status: 404 })
    )
    const refused = await cli(
      ['agent', 'tests', 'limit', agentId, '--credits', '20', '--yes', '--org', orgId],
      api.fetch
    )
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('This Agent has no test examples yet')
    expect(refused.stderr).toContain(`teler agent tests add-run ${agentId} <run-id>`)
  })
})

import { describe, expect, it } from 'bun:test'
import { TelerApiClient } from '../src/api'
import { waitForAgentAccessRequest } from '../src/agent-access-request'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const organizationId = `org_${suffix}`
const requestId = `setupchg_${suffix}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }
const expiresAt = '2026-12-10T12:15:00.000Z'
const approvalPath = `/setup-changes/${requestId}`
const approvalUrl = `https://app.teler.example${approvalPath}`
const requestPath = `/api/organization/${organizationId}/agent-access-policy/requests/${requestId}`

function policyResponse(memberDefault: string) {
  return {
    success: true,
    data: {
      organizationId,
      membershipId: `member_${suffix}`,
      organization: {
        revision: 3,
        policy: { formatVersion: 1, catalogVersion: 1, default: 'permitted', rules: [] },
      },
      member: {
        revision: memberDefault === 'ask' ? 7 : 8,
        policy: { formatVersion: 1, catalogVersion: 1, default: memberDefault, rules: [] },
      },
    },
  }
}

function pending(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      pendingApproval: { requestId, scope: 'member', expiresAt, approvalPath, ...overrides },
    },
  }
}

function status(value: string) {
  return {
    success: true,
    data: {
      requestId,
      scope: 'member',
      status: value,
      expiresAt,
      revision: value === 'applied' ? 8 : null,
      approvalPath,
    },
  }
}

/** Teler answers a loosening change with HTTP 202: a person approves it in the app. */
async function run(argv: string[], answers: { patch?: unknown; decision?: string } = {}) {
  const calls: string[] = []
  const prefer: (string | null)[] = []
  let stdout = ''
  let stderr = ''
  let applied = false
  const exitCode = await main(argv, {
    env,
    writeOut: (text) => {
      stdout += text
    },
    writeErr: (text) => {
      stderr += text
    },
    fetch: async (url, init) => {
      const method = init?.method ?? 'GET'
      const path = new URL(url).pathname
      calls.push(`${method} ${path}`)
      if (method === 'PATCH') {
        prefer.push(new Headers(init?.headers).get('Prefer'))
        return Response.json(answers.patch ?? pending(), { status: 202 })
      }
      if (path === requestPath) {
        const decision = answers.decision ?? 'pending'
        applied = decision === 'applied'
        return Response.json(status(decision))
      }
      return Response.json(policyResponse(applied ? 'allow' : 'ask'))
    },
  })
  return { exitCode, calls, prefer, stdout, stderr }
}

const loosen = ['agent-access', 'set', '--org', organizationId, '--preset', 'allow-everything']
const policyPath = `/api/organization/${organizationId}/agent-access-policy`

describe('a CLI change that waits for approval in the app', () => {
  it('prints the link and exits 0 without changing or deciding anything', async () => {
    const result = await run([...loosen, '--yes'])
    expect(result.exitCode).toBe(0)
    expect(result.calls).toEqual([`GET ${policyPath}`, `PATCH ${policyPath}`])
    expect(result.stdout).toBe(
      `Agent Access change is waiting for approval in the Teler app; nothing has changed yet.\nApprove it at ${approvalUrl} before ${expiresAt}.\n`
    )
  })

  it('tells Teler it can wait for approval, so an older CLI is refused instead', async () => {
    const result = await run([...loosen, '--yes'])
    expect(result.prefer).toEqual(['respond-async'])
  })

  it('gives automation the request, its deadline and the link', async () => {
    const result = await run([...loosen, '--yes', '--json'])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'pending_approval',
      requestId,
      scope: 'member',
      expiresAt,
      approvalUrl,
    })
  })

  it('with --wait, ends with the new policy once a person approves it', async () => {
    const result = await run([...loosen, '--yes', '--wait'], { decision: 'applied' })
    expect(result.exitCode).toBe(0)
    expect(result.calls).toEqual([
      `GET ${policyPath}`,
      `PATCH ${policyPath}`,
      `GET ${requestPath}`,
      `GET ${policyPath}`,
    ])
    expect(result.stdout).toContain('waiting for approval in the Teler app')
    expect(result.stdout).toContain('allow-everything')
  })

  it('with --wait --json, gives the link first, then the result', async () => {
    const result = await run([...loosen, '--yes', '--wait', '--json'], { decision: 'applied' })
    expect(result.exitCode).toBe(0)
    const [first, last] = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(first).toMatchObject({ status: 'pending_approval', requestId, approvalUrl })
    expect(last.memberPolicy.preset).toBe('allow-everything')
  })

  it('with --wait, fails with a code when the request is declined, expired or refused', async () => {
    for (const decision of ['declined', 'expired', 'refused']) {
      const result = await run([...loosen, '--yes', '--wait', '--json'], { decision })
      expect(result.exitCode).toBe(1)
      const error = JSON.parse(result.stderr).error
      expect(error.code).toBe(`AGENT_ACCESS_REQUEST_${decision.toUpperCase()}`)
      expect(error.hint.length).toBeGreaterThan(0)
      expect(result.calls.filter((call) => call.startsWith('PATCH'))).toHaveLength(1)
    }
  })

  it('refuses a link to another origin', async () => {
    for (const path of ['//evil.example/x', 'https://evil.example/x', '/a?b=c']) {
      const result = await run([...loosen, '--yes'], { patch: pending({ approvalPath: path }) })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).not.toContain('evil.example')
    }
  })

  it('never prints the token', async () => {
    for (const argv of [
      [...loosen, '--yes'],
      [...loosen, '--yes', '--json'],
    ]) {
      const result = await run(argv)
      expect(result.stdout + result.stderr).not.toContain('private-token')
    }
  })
})

describe('waiting for a decision', () => {
  function client(decisions: string[]) {
    const reads: string[] = []
    const api = new TelerApiClient(new URL('https://app.teler.example'), undefined, async (url) => {
      reads.push(new URL(url).pathname)
      return Response.json(status(decisions.shift() ?? 'pending'))
    })
    return { api, reads }
  }

  it('reads until the request is decided, sleeping between reads', async () => {
    const { api, reads } = client(['pending', 'pending', 'declined'])
    const sleeps: number[] = []
    const decided = await waitForAgentAccessRequest(api, organizationId, requestId, {
      intervalMs: 3_000,
      now: () => new Date(expiresAt).getTime() - 600_000,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds)
      },
    })
    expect(decided.status).toBe('declined')
    expect(reads).toEqual([requestPath, requestPath, requestPath])
    expect(sleeps).toEqual([3_000, 4_500])
  })

  it('backs off between reads, up to 15 seconds', async () => {
    const { api } = client(['pending', 'pending', 'pending', 'pending', 'pending', 'declined'])
    const sleeps: number[] = []
    await waitForAgentAccessRequest(api, organizationId, requestId, {
      intervalMs: 3_000,
      now: () => new Date(expiresAt).getTime() - 600_000,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds)
      },
    })
    expect(sleeps).toEqual([3_000, 4_500, 6_750, 10_125, 15_000])
  })

  it('waits through a few transient failures, honouring Retry-After', async () => {
    const answers: Response[] = [
      new Response('', { status: 503 }),
      new Response('', { status: 429, headers: { 'Retry-After': '7' } }),
      Response.json(status('applied')),
    ]
    const api = new TelerApiClient(new URL('https://app.teler.example'), undefined, async () =>
      answers.shift()!
    )
    const sleeps: number[] = []
    const decided = await waitForAgentAccessRequest(api, organizationId, requestId, {
      intervalMs: 3_000,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds)
      },
    })
    expect(decided.status).toBe('applied')
    expect(sleeps).toEqual([6_000, 7_000])
  })

  it('gives up after repeated transient failures, and at once on any other', async () => {
    let reads = 0
    const failing = (status: number) =>
      new TelerApiClient(new URL('https://app.teler.example'), undefined, async () => {
        reads += 1
        return new Response('', { status })
      })
    const sleep = async () => {}
    await expect(
      waitForAgentAccessRequest(failing(503), organizationId, requestId, { sleep })
    ).rejects.toMatchObject({ status: 503 })
    expect(reads).toBe(6)
    reads = 0
    await expect(
      waitForAgentAccessRequest(failing(404), organizationId, requestId, { sleep })
    ).rejects.toMatchObject({ status: 404 })
    expect(reads).toBe(1)
  })

  it('stops once the deadline is well past, even if Teler still says pending', async () => {
    const { api, reads } = client([])
    let clock = new Date(expiresAt).getTime() - 2_000
    const decided = await waitForAgentAccessRequest(api, organizationId, requestId, {
      intervalMs: 3_000,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds + 30_000
      },
    })
    expect(decided.status).toBe('pending')
    expect(reads.length).toBeLessThan(5)
  })
})

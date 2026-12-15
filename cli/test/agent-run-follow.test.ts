import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'
import { TelerApiClient } from '../src/api'
import { followAgentRun } from '../src/agent-run-follow'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const agentId = `agent_${suffix}`
const runId = `agent_run_${suffix}`
const chatId = `chat_${suffix}`
const orgId = `org_${suffix}`
const askId = `ask_${suffix}`
const origin = 'https://app.teler.example'
const env = { TELER_URL: origin, TELER_TOKEN: 'private-token' }

interface Sent {
  method: string
  path: string
}

function server(answer: (sent: Sent) => Response) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const request = { method: init?.method ?? 'GET', path: parsed.pathname + parsed.search }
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

const run = (status: string, extra: Record<string, unknown> = {}) =>
  Response.json({
    id: runId,
    agentId,
    agentName: 'Weekly check',
    status,
    chatId,
    organizationId: orgId,
    resultSummary: null,
    errorMessage: null,
    creditsUsed: '0',
    ...extra,
  })

describe('teler agent run-show', () => {
  it('shows a run, its result and nothing a terminal would run', async () => {
    const api = server(() => run('completed', { resultSummary: 'Done.\n\u001b[31mred\u001b[0m' }))
    const result = await cli(['agent', 'run-show', runId], api.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(
      `${runId}\tcompleted\tWeekly check\tcredits=0\nDone.\n\\x1b[31mred\\x1b[0m\n`
    )
    expect(api.sent).toEqual([{ method: 'GET', path: `/api/agent-run/${runId}` }])
  })

  it('exits 1 when the run it waited for failed', async () => {
    const api = server(() => run('failed', { errorMessage: 'The Agent could not finish.' }))
    const result = await cli(['agent', 'run-show', runId, '--wait', '--json'], api.fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ id: runId, status: 'failed' })
    expect(JSON.parse(result.stderr).error.code).toBe('AGENT_RUN_NOT_COMPLETED')
  })

  it('refuses --timeout without --wait and a malformed run ID', async () => {
    const api = server(() => run('completed'))
    expect((await cli(['agent', 'run-show', runId, '--timeout', '5'], api.fetch)).exitCode).toBe(2)
    expect((await cli(['agent', 'run-show', 'agent_run_nope'], api.fetch)).exitCode).toBe(2)
    expect(api.sent).toEqual([])
  })
})

describe('following a run that waits for an approval', () => {
  it('says once where to approve it, then waits for it to finish', async () => {
    const statuses = ['running', 'waiting', 'waiting', 'completed']
    const api = server((sent) =>
      sent.path.startsWith('/api/asks')
        ? Response.json({
            asks: [
              {
                id: askId,
                webPath: `/agents/${agentId}`,
                chatId,
                state: 'open',
                expiresAt: null,
                needs: [{ kind: 'run_tool_approval', capability: 'files.create' }],
              },
            ],
          })
        : run(statuses.shift() ?? 'completed', { resultSummary: 'Saved the report.' })
    )
    let stdout = ''
    const output = { json: false, metadataOnly: false, write: (text: string) => (stdout += text) }
    const client = new TelerApiClient(new URL(origin), 'private-token', api.fetch)
    const pauses: number[] = []
    await followAgentRun(client, output, runId, undefined, {
      sleep: async (milliseconds) => void pauses.push(milliseconds),
    })
    expect(stdout).toBe(
      `${runId} waits for your approval in the Teler app: ${origin}/agents/${agentId}\n` +
        `${runId}\tcompleted\tWeekly check\tcredits=0\nSaved the report.\n`
    )
    expect(pauses).toEqual([1000, 5000, 5000])
    expect(api.sent.filter((sent) => sent.path.startsWith('/api/asks'))).toEqual([
      { method: 'GET', path: `/api/asks?organizationId=${orgId}&chatId=${chatId}` },
    ])
  })
})

describe('teler agent run-cancel, run-post and delivery', () => {
  it('stops a run and says what it stopped', async () => {
    const api = server(() => Response.json({ cancelled: 2 }))
    const result = await cli(['agent', 'run-cancel', runId], api.fetch)
    expect(result.stdout).toBe(`Stopped ${runId} and 1 run(s) it started\n`)
    expect(api.sent).toEqual([{ method: 'POST', path: `/api/agent-run/${runId}/cancel` }])
    const done = server(() => Response.json({ cancelled: 0 }))
    expect((await cli(['agent', 'run-cancel', runId], done.fetch)).stdout).toBe(
      `${runId} had already finished; nothing to stop\n`
    )
  })

  it('posts a finished run as a private post', async () => {
    const postId = `post_${suffix}`
    const api = server(() => Response.json({ id: postId, title: 'Weekly check' }, { status: 201 }))
    const result = await cli(['agent', 'run-post', runId], api.fetch)
    expect(result.stdout).toBe(
      `Posted ${runId} as ${postId} (private). Read it: teler post get ${postId}\n`
    )
    expect(api.sent).toEqual([{ method: 'POST', path: `/api/agent-run/${runId}/post` }])
  })

  it('reads and retries an Agent’s result emails in the organization it names', async () => {
    const api = server((sent) =>
      sent.method === 'POST'
        ? Response.json({ requeued: 3 })
        : Response.json({ recipients: 2, failed: 3 })
    )
    const read = await cli(['agent', 'delivery', agentId, '--org', orgId], api.fetch)
    expect(JSON.parse(read.stdout)).toEqual({ recipients: 2, failed: 3 })
    const retry = await cli(['agent', 'delivery', agentId, '--retry', '--org', orgId], api.fetch)
    expect(retry.stdout).toBe('Sending 3 failed email(s) again\n')
    expect(api.sent).toEqual([
      { method: 'GET', path: `/api/agent/${agentId}/result-delivery?organizationId=${orgId}` },
      {
        method: 'POST',
        path: `/api/agent/${agentId}/result-delivery/retry?organizationId=${orgId}`,
      },
    ])
  })
})

describe('teler asks', () => {
  const waiting = {
    id: askId,
    webPath: `/dashboards/dash_${suffix}`,
    chatId: null,
    state: 'open',
    expiresAt: null,
    needs: [{ kind: 'refresh_grant', subject: { type: 'dashboard', id: 'd', name: 'Sales' } }],
  }

  it('lists the approvals waiting outside chats, with where to answer each', async () => {
    const api = server(() => Response.json({ asks: [waiting] }))
    const result = await cli(['asks', '--org', orgId], api.fetch)
    expect(result.stdout).toBe(
      `${askId}\topen\trefresh_grant for Sales\n` +
        `  Answer in the Teler app: ${origin}/dashboards/dash_${suffix}\n`
    )
    expect(api.sent).toEqual([{ method: 'GET', path: `/api/asks/waiting?organizationId=${orgId}` }])
  })

  it('lists one chat’s asks, falling back to the chat when the server names no page', async () => {
    const api = server(() =>
      Response.json({ asks: [{ ...waiting, webPath: '//elsewhere.example/x', chatId }] })
    )
    const result = await cli(['asks', '--chat', chatId, '--org', orgId, '--json'], api.fetch)
    expect(JSON.parse(result.stdout).asks[0].answerUrl).toBe(`${origin}/chat/${chatId}`)
    expect(api.sent).toEqual([
      { method: 'GET', path: `/api/asks?organizationId=${orgId}&chatId=${chatId}` },
    ])
  })

  it('shows one ask, and says when nothing waits', async () => {
    const api = server((sent) =>
      sent.path.startsWith(`/api/asks/${askId}`)
        ? Response.json(waiting)
        : Response.json({ asks: [] })
    )
    const shown = await cli(['asks', 'show', askId, '--org', orgId], api.fetch)
    expect(shown.stdout).toContain(`${askId}\topen`)
    const none = await cli(['asks', '--org', orgId], api.fetch)
    expect(none.stdout).toBe('Nothing waits for your answer.\n')
  })
})

import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, suffix, type Sent } from './housekeeping.test-support'

const me = `user_${suffix}`
const colleague = 'user_01m2k72d22fqe8ww472ycs3px4'
const requestId = `access_req_${suffix}`
const chatId = `chat_${suffix}`
const one = `/api/access/requests/${requestId}`
const org = `?organizationId=${orgId}`

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: requestId,
    organizationId: orgId,
    projectId: `prj_${suffix}`,
    group: { kind: 'chat', id: chatId, owner: { userId: me, name: 'Me' }, connectionName: null },
    requester: { userId: colleague, membershipId: null, name: 'Ana' },
    origin: { kind: 'chat_link', id: null, messageId: null, title: 'Q3 sales' },
    reason: 'For the review',
    status: 'pending',
    createdAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
  }
}

const tables = {
  group: { kind: 'connector', id: `conn_${suffix}`, connectionName: 'Warehouse' },
  origin: { kind: 'setup', id: null, messageId: null },
}
const review = (overrides: Record<string, unknown> = {}) => ({
  ...request(overrides),
  items: [{ id: chatId, kind: 'chat', name: 'Q3 sales', rowCount: null }],
})

/** A Teler that knows who is signed in, records each other request and answers it. */
function teler(answer: (sent: Sent) => unknown) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const path = parsed.pathname + parsed.search
    if (path === '/api/teler-cli/me')
      return Response.json({ user: { id: me, name: 'Me' }, activeOrganizationId: orgId })
    const text = typeof init?.body === 'string' ? init.body : undefined
    const request = {
      method: init?.method ?? 'GET',
      path,
      body: text === undefined ? undefined : (JSON.parse(text) as unknown),
    }
    sent.push(request)
    const answered = answer(request)
    return answered instanceof Response ? answered : Response.json(answered)
  }
  return { fetch, sent }
}

describe('teler access-requests', () => {
  it('lists the requests waiting for you apart from your own', async () => {
    const mine = request({
      id: 'access_req_01m2k72d22fqe8ww472ycs3px5',
      requester: { userId: me, name: 'Me' },
      ...tables,
    })
    const server = teler(() => ({
      pending: [request(), mine],
      latestDecision: null,
      answered: [],
    }))
    const human = await cli(['access-requests'], server.fetch)
    expect(human.stdout).toBe(
      'Waiting for your answer:\n' +
        `${requestId}\tpending\tAna\tthe chat "Q3 sales"\t2026-01-02T03:04:05.000Z\n` +
        'Your requests:\n' +
        `${mine.id}\tpending\tyou asked\ttables of Warehouse\t2026-01-02T03:04:05.000Z\n` +
        '`teler access-requests show <request-id>` shows one and how to answer it.\n'
    )
    const json = await cli(['access-requests', 'list', '--org', orgId, '--json'], server.fetch)
    const parsed = JSON.parse(json.stdout) as { waiting: { id: string }[]; asked: { id: string }[] }
    expect([parsed.waiting.map((r) => r.id), parsed.asked.map((r) => r.id)]).toEqual([
      [requestId],
      [mine.id],
    ])
    expect(server.sent.map((s) => `${s.method} ${s.path}`)).toEqual([
      `GET /api/access/activity${org}`,
      `GET /api/access/activity${org}`,
    ])
  })

  it('shows a chat request with who asks, why, and how to answer', async () => {
    const server = teler(() => review())
    const result = await cli(['access-requests', 'show', requestId], server.fetch)
    expect(result.stdout).toBe(
      `${requestId}\tpending\nFrom: Ana\nFor: the chat "Q3 sales"\nReason: For the review\n` +
        `Asked: 2026-01-02T03:04:05.000Z\n  ${chatId}\tchat\tQ3 sales\n` +
        `Give: teler access-requests give ${requestId} (they can view it; --edit lets them write too)\n` +
        `Decline: teler access-requests decline ${requestId}\n`
    )
    const json = JSON.parse(
      (await cli(['access-requests', 'show', requestId, '--json'], server.fetch)).stdout
    )
    expect(json).toMatchObject({
      cliRoles: ['view', 'collaborate'],
      answerUrl: 'https://app.teler.example/home',
    })
  })

  it('sends tables to the app and shows the person who asked their own request', async () => {
    const forTables = teler(() => ({ ...review(tables), items: [] }))
    const shown = await cli(['access-requests', 'show', requestId, '--json'], forTables.fetch)
    expect(JSON.parse(shown.stdout)).toMatchObject({ cliRoles: [] })
    const human = await cli(['access-requests', 'show', requestId], forTables.fetch)
    expect(human.stdout).toContain(
      'Give in the Teler app, where you pick what to give: https://app.teler.example/home\n'
    )

    const asker = teler(({ path }) =>
      path.includes('/review')
        ? refusal(403, 'ACCESS_DENIED')
        : request({ requester: { userId: me } })
    )
    const own = await cli(['access-requests', 'show', requestId], asker.fetch)
    expect(own.stdout).toContain('From: you\n')
    expect(own.stdout).not.toContain('Decline:')
    expect(asker.sent.map((s) => s.path)).toEqual([`${one}/review${org}`, `${one}${org}`])
  })

  it('gives a chat as Viewer by default, or as Editor with --edit', async () => {
    const server = teler(({ method }) =>
      method === 'GET' ? review() : request({ status: 'given' })
    )
    const viewer = await cli(['access-requests', 'give', requestId], server.fetch)
    expect(viewer.stdout).toBe('Gave Ana the chat "Q3 sales": they can view it.\n')
    const editor = await cli(
      ['access-requests', 'give', requestId, '--edit', '--json'],
      server.fetch
    )
    expect(JSON.parse(editor.stdout)).toMatchObject({ status: 'given', permission: 'collaborate' })
    expect(server.sent.filter((s) => s.method === 'POST')).toEqual([
      {
        method: 'POST',
        path: `${one}/decide${org}`,
        body: { decision: 'given', itemIds: [chatId], permission: 'view' },
      },
      {
        method: 'POST',
        path: `${one}/decide${org}`,
        body: { decision: 'given', itemIds: [chatId], permission: 'collaborate' },
      },
    ])
  })

  it('never sends a give for tables or Files, and words the server refusals', async () => {
    const server = teler(() => review(tables))
    const result = await cli(['access-requests', 'give', requestId], server.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Tables and Files are given in the Teler app')
    expect(server.sent.map((s) => s.method)).toEqual(['GET'])

    const decided = teler(({ method }) =>
      method === 'GET' ? review() : refusal(409, 'ALREADY_DECIDED')
    )
    const late = await cli(['access-requests', 'give', requestId], decided.fetch)
    expect(late.stderr).toContain('This request was already answered.')
    expect(late.stderr).not.toContain('Server words')
  })

  it('declines with an optional reason', async () => {
    const server = teler(() => request({ status: 'declined', ...tables }))
    const plain = await cli(['access-requests', 'decline', requestId], server.fetch)
    expect(plain.stdout).toBe("Declined Ana's request for tables of Warehouse.\n")
    await cli(['access-requests', 'decline', requestId, '--reason', 'not-now'], server.fetch)
    expect(server.sent.map((s) => s.body)).toEqual([
      { decision: 'declined', reason: null },
      { decision: 'declined', reason: 'not_now' },
    ])
  })

  it('says a request was already answered instead of sending a give', async () => {
    for (const [status, items] of [
      ['given', []],
      ['declined', review().items],
    ] as const) {
      const server = teler(() => ({ ...review({ status }), items }))
      const result = await cli(['access-requests', 'give', requestId], server.fetch)
      expect([status, result.exitCode, result.stdout]).toEqual([status, 1, ''])
      expect(result.stderr).toContain('This request was already answered.')
      expect(server.sent.map((s) => s.method)).toEqual(['GET'])
    }
  })

  describe('when they got access another way first', () => {
    const settled = (overrides: Record<string, unknown> = {}) =>
      request({ status: 'given', decidedBy: null, decisionSource: 'system', ...overrides })
    const why = 'Ana got access to the chat "Q3 sales" another way, which closed the request.'
    const hint = `\`teler chat shares ${chatId}\` lists the people it is shared with by name`

    it('gives nothing, whether the review or the give finds it settled', async () => {
      const onReview = teler(() => ({ ...settled(), items: [] }))
      const onGive = teler(({ method }) => (method === 'GET' ? review() : settled()))
      for (const server of [onReview, onGive]) {
        const given = await cli(['access-requests', 'give', requestId, '--edit'], server.fetch)
        expect([given.exitCode, given.stdout]).toEqual([1, ''])
        expect(given.stderr).toContain(`Nothing was given: ${why}`)
        expect(given.stderr).toContain(hint)
      }
      expect(onReview.sent.map((s) => s.method)).toEqual(['GET'])
    })

    it('declines nothing, whether the decline or an earlier read settled it', async () => {
      const onDecline = teler(() => settled())
      const earlier = teler(({ method }) =>
        method === 'GET' ? settled() : refusal(409, 'ALREADY_DECIDED')
      )
      for (const server of [onDecline, earlier]) {
        const declined = await cli(['access-requests', 'decline', requestId], server.fetch)
        expect([declined.exitCode, declined.stdout]).toEqual([1, ''])
        expect(declined.stderr).toContain(`Nothing was declined: ${why}`)
        expect(declined.stderr).toContain(hint)
      }
      expect(earlier.sent.map((s) => `${s.method} ${s.path}`)).toEqual([
        `POST ${one}/decide${org}`,
        `GET ${one}${org}`,
      ])
    })

    it('says so for tables too, without the chat hint', async () => {
      const server = teler(({ method }) =>
        method === 'GET' ? { ...settled(tables), items: [] } : refusal(409, 'ALREADY_DECIDED')
      )
      for (const [verb, answer] of [
        ['give', 'given'],
        ['decline', 'declined'],
      ] as const) {
        const result = await cli(['access-requests', verb, requestId], server.fetch)
        expect([verb, result.exitCode]).toEqual([verb, 1])
        expect(result.stderr).toContain(
          `Nothing was ${answer}: Ana got access to tables of Warehouse another way`
        )
        expect(result.stderr).not.toContain('teler chat shares')
      }
    })

    it('says it was answered when a person answered it', async () => {
      const server = teler(({ method }) =>
        method === 'GET'
          ? { ...request({ status: 'given', decisionSource: 'person' }), items: [] }
          : refusal(409, 'ALREADY_DECIDED')
      )
      for (const verb of ['give', 'decline']) {
        const result = await cli(['access-requests', verb, requestId], server.fetch)
        expect([verb, result.exitCode, result.stdout]).toEqual([verb, 1, ''])
        expect(result.stderr).toContain('This request was already answered.')
        expect(result.stderr).not.toContain('another way')
      }
    })

    it('keeps the refusal of a decline when the request cannot be read again', async () => {
      const server = teler(({ method }) =>
        method === 'GET' ? refusal(403, 'ACCESS_DENIED') : refusal(409, 'ALREADY_DECIDED')
      )
      const result = await cli(['access-requests', 'decline', requestId], server.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('This request was already answered.')
    })
  })

  it('refuses a malformed ID, a bad reason or both roles before asking Teler', async () => {
    const server = teler(() => review())
    for (const argv of [
      ['access-requests', 'show', '../../chat'],
      ['access-requests', 'decline', requestId, '--reason', 'because'],
      ['access-requests', 'give', requestId, '--view', '--edit'],
      ['access-requests', 'give'],
      ['access-requests', 'approve', requestId],
      ['access-requests', 'decline', requestId, '--edit'],
    ]) {
      expect([argv.join(' '), (await cli(argv, server.fetch)).exitCode]).toEqual([
        argv.join(' '),
        2,
      ])
    }
    expect(server.sent).toEqual([])
  })
})

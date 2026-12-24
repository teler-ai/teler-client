import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const chatId = `chat_${suffix}`
const projectId = `prj_${suffix}`
const one = `/api/chat/${chatId}`
const NOW = '2026-01-05T08:00:00.000Z'
const LATER = '2026-01-05T11:00:00.000Z'
const OPEN = { needsYou: null, snoozedUntil: null, settledAt: null }
const answer = (inbox: object) => ({ chatId, inbox: { ...OPEN, ...inbox } })

beforeEach(() => void setSystemTime(new Date(NOW)))
afterEach(() => void setSystemTime())

describe('teler chat snooze', () => {
  it('snoozes a chat for a while or until a time, and prints the time Teler answers', async () => {
    const teler = server(() => answer({ snoozedUntil: LATER }))
    const result = await cli(['chat', 'snooze', chatId, '--for', '3h'], teler.fetch)
    expect([result.exitCode, result.stdout]).toEqual([
      0,
      `${chatId} is snoozed until ${LATER}; a new message or \`teler chat wake\` wakes it earlier.\n`,
    ])
    for (const until of [LATER, '2026-01-05T12:00:00+01:00', '2026-01-05T12:00+01:00'])
      await cli(['chat', 'snooze', chatId, '--until', until], teler.fetch)
    expect(teler.sent).toEqual(
      Array.from({ length: 4 }, () => ({
        method: 'PUT',
        path: `${one}/snooze`,
        body: { until: LATER },
      }))
    )
  })

  it('takes minutes, hours and days, up to 366 days', async () => {
    const teler = server(() => answer({ snoozedUntil: LATER }))
    for (const duration of ['90m', '2d', '366d'])
      await cli(['chat', 'snooze', chatId, '--for', duration], teler.fetch)
    expect(teler.sent.map(({ body }) => body)).toEqual([
      { until: '2026-01-05T09:30:00.000Z' },
      { until: '2026-01-07T08:00:00.000Z' },
      { until: '2027-01-06T08:00:00.000Z' },
    ])
  })

  it('refuses a time it cannot use before any request', async () => {
    const teler = server(() => answer({ snoozedUntil: LATER }))
    for (const [options, words] of [
      [[], 'exactly one of --until or --for'],
      [['--for', '3h', '--until', LATER], 'exactly one of --until or --for'],
      [['--for', '3'], '--for takes'],
      [['--for', '3w'], '--for takes'],
      [['--for', '-3h'], '--for takes'],
      [['--for', '1.5h'], '--for takes'],
      [['--for', '0h'], 'in the future'],
      [['--for', '367d'], '366 days'],
      [['--until', 'tomorrow'], '--until takes'],
      [['--until', '2026-01-05T11:00:00'], '--until takes'],
      [['--until', '2026-02-30T11:00:00Z'], '--until takes'],
      [['--until', NOW], 'in the future'],
      [['--until', '2027-01-07T08:00:00Z'], '366 days'],
    ] as const) {
      const result = await cli(['chat', 'snooze', chatId, ...options], teler.fetch)
      expect([options, result.exitCode]).toEqual([options, 2])
      expect(result.stderr).toContain(words)
    }
    expect(teler.sent).toHaveLength(0)
  })
})

describe('teler chat wake, close and reopen', () => {
  it('sends each change to its own route, without a body', async () => {
    const teler = server(() => answer({}))
    for (const action of ['wake', 'close', 'reopen'])
      expect((await cli(['chat', action, chatId], teler.fetch)).exitCode).toBe(0)
    expect(teler.sent).toEqual([
      { method: 'DELETE', path: `${one}/snooze`, body: undefined },
      { method: 'PUT', path: `${one}/settle`, body: undefined },
      { method: 'DELETE', path: `${one}/settle`, body: undefined },
    ])
  })

  it('says a closed chat can come back, and that teler status may still list its answer', async () => {
    const teler = server(() => answer({ settledAt: NOW }))
    const result = await cli(['chat', 'close', chatId], teler.fetch)
    expect(result.stdout).toBe(
      `${chatId} is closed; a new message or \`teler chat reopen\` brings it back.\n` +
        '`teler status` may still list its unseen answer until `teler chat seen`.\n'
    )
  })

  it('prints the state Teler answers, not the one it asked for', async () => {
    const open = `${chatId} is open: neither snoozed nor closed.\n`
    const snoozed = `${chatId} is snoozed until ${LATER}; a new message or \`teler chat wake\` wakes it earlier.\n`
    for (const [argv, inbox, words] of [
      [['wake', chatId], {}, open],
      [['reopen', chatId], {}, open],
      [['reopen', chatId], { snoozedUntil: LATER }, snoozed],
      // Something new happened in the chat before Teler answered.
      [['close', chatId], {}, open],
      [['snooze', chatId, '--for', '3h'], {}, open],
    ] as const) {
      const teler = server(() => answer(inbox))
      const result = await cli(['chat', ...argv], teler.fetch)
      expect([argv, result.exitCode, result.stdout]).toEqual([argv, 0, words])
    }
  })

  it('takes a chat URL and prints the answer with --json', async () => {
    const state = answer({ needsYou: 'approval', settledAt: NOW })
    const teler = server(() => state)
    const url = `https://app.teler.example/chat/${chatId}`
    const result = await cli(['chat', 'close', url, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual(state)
    expect(teler.sent[0]?.path).toBe(`${one}/settle`)
  })

  it('needs one chat and takes no other option', async () => {
    const teler = server(() => answer({}))
    for (const argv of [
      ['wake'],
      ['close', chatId, chatId],
      ['reopen', 'sales'],
      ['close', chatId, '--for', '3h'],
      ['snooze', '--for', '3h'],
    ])
      expect([argv, (await cli(['chat', ...argv], teler.fetch)).exitCode]).toEqual([argv, 2])
    expect(teler.sent).toHaveLength(0)
  })

  it('says why Teler refused, in its own words', async () => {
    for (const [status, code, words] of [
      [409, 'CHAT_RUNNING', 'This chat is still running; try again when it finishes.'],
      [409, 'CHAT_RUNNING', '`teler chat stop` stops it'],
      [403, 'ACCESS_DENIED', 'Only the owner of a chat can snooze, wake, close or reopen it.'],
      [400, 'SNOOZE_OUT_OF_RANGE', 'within 366 days'],
      [404, 'CHAT_NOT_FOUND', 'This chat was not found.'],
      [404, 'RESOURCE_NOT_FOUND', 'This chat was not found.'],
      [404, 'NOT_FOUND', 'This chat was not found.'],
    ] as const) {
      const teler = server(() => refusal(status, code))
      const result = await cli(['chat', 'snooze', chatId, '--for', '3h'], teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })
})

describe('teler chat inbox', () => {
  const listed = (title: string, inbox: object = {}) => ({
    id: chatId,
    title,
    lastActivityAt: NOW,
    inbox: { ...OPEN, ...inbox },
  })
  const page = (chats: object[], total = chats.length) => ({
    chats,
    total,
    hasMore: total > chats.length,
  })
  const inbox = {
    open: page([
      listed('Costs', { needsYou: 'question' }),
      listed('Stock', { needsYou: 'approval' }),
      listed('Plan\u001b[31m'),
    ]),
    snoozed: page([listed('Budget', { snoozedUntil: LATER })]),
    settled: page([listed('Sales', { settledAt: NOW })], 30),
    shared: page([listed('Team')]),
  }

  it('lists the chats of every section with their state', async () => {
    const teler = server(() => inbox)
    const result = await cli(['chat', 'inbox'], teler.fetch)
    expect([result.exitCode, result.stdout]).toEqual([
      0,
      [
        `${chatId}\topen\tasks you a question\tCosts`,
        `${chatId}\topen\twaits for your approval\tStock`,
        `${chatId}\topen\t\tPlan\\x1b[31m`,
        `${chatId}\tsnoozed\tuntil ${LATER}\tBudget`,
        `${chatId}\tclosed\tsince ${NOW}\tSales`,
        '30 chats are closed; --section closed --offset 1 shows the next ones.',
        `${chatId}\tshared\t\tTeam`,
        '',
      ].join('\n'),
    ])
    expect(teler.sent.map(({ path }) => path)).toEqual([`/api/chat-inbox?organizationId=${orgId}`])
    const json = await cli(['chat', 'inbox', '--json'], teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual(inbox)
  })

  it('lists one section; only closed and shared page', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/chat-inbox?') ? inbox : page([listed('Sales', { settledAt: NOW })], 30)
    )
    const snoozed = await cli(['chat', 'inbox', '--section', 'snoozed', '--json'], teler.fetch)
    expect(JSON.parse(snoozed.stdout)).toEqual(inbox.snoozed)
    const closed = await cli(
      ['chat', 'inbox', '--section', 'closed', '--offset', '25', '--org', orgId],
      teler.fetch
    )
    expect(closed.stdout).toBe(
      `${chatId}\tclosed\tsince ${NOW}\tSales\n` +
        '30 chats are closed; --section closed --offset 26 with the same --org shows the next ones.\n'
    )
    await cli(['chat', 'inbox', '--section', 'shared', '--project', projectId], teler.fetch)
    expect(teler.sent.map(({ path }) => path)).toEqual([
      `/api/chat-inbox?organizationId=${orgId}`,
      `/api/chat-inbox/settled?organizationId=${orgId}&offset=25`,
      `/api/chat-inbox/shared?organizationId=${orgId}&projectId=${projectId}&inside=include`,
    ])
  })

  it('finds a project by its slug', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/projects')
        ? {
            projects: [
              {
                id: projectId,
                slug: 'reports',
                name: 'Reports',
                description: null,
                scope: 'organization',
                isDefault: false,
                isArchived: false,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          }
        : inbox
    )
    await cli(['chat', 'inbox', '--project', 'reports'], teler.fetch)
    expect(teler.sent.map(({ path }) => path)).toEqual([
      `/api/projects?organizationId=${orgId}`,
      `/api/chat-inbox?organizationId=${orgId}&projectId=${projectId}&inside=include`,
    ])
  })

  it('names the options the next page needs again', async () => {
    const teler = server(({ path }) =>
      path.includes('/shared?') ? page([listed('Team')], 9) : inbox
    )
    const project = ['chat', 'inbox', '--project', projectId]
    const both = await cli([...project, '--org', orgId], teler.fetch)
    expect(both.stdout).toContain(
      '--section closed --offset 1 with the same --org and --project shows the next ones.\n'
    )
    const shared = await cli([...project, '--section', 'shared'], teler.fetch)
    expect(shared.stdout).toContain(
      '--section shared --offset 1 with the same --project shows the next ones.\n'
    )
  })

  it('says when there is nothing, and when open chats are more than Teler lists', async () => {
    const empty = { open: page([]), snoozed: page([]), settled: page([]), shared: page([]) }
    const none = server(() => empty)
    expect((await cli(['chat', 'inbox'], none.fetch)).stdout).toBe('No chats in your inbox.\n')
    expect((await cli(['chat', 'inbox', '--section', 'open'], none.fetch)).stdout).toBe(
      'No open chats.\n'
    )
    const project = ['chat', 'inbox', '--project', projectId]
    expect((await cli(project, none.fetch)).stdout).toBe(
      'No chats in your inbox for this project.\n'
    )
    expect((await cli([...project, '--section', 'open'], none.fetch)).stdout).toBe(
      'No open chats for this project.\n'
    )
    const many = server(() => ({ ...empty, open: page([listed('Plan')], 140) }))
    expect((await cli(['chat', 'inbox', '--section', 'open'], many.fetch)).stdout).toBe(
      `${chatId}\topen\t\tPlan\n140 chats are open; only the first 1 are listed.\n`
    )
  })

  it('refuses a section or an offset it cannot ask for, before any request', async () => {
    const teler = server(() => inbox)
    for (const options of [
      ['--section', 'settled'],
      ['--section', 'open', '--offset', '25'],
      ['--offset', '25'],
      ['--section', 'closed', '--offset', '-1'],
      ['--section', 'closed', '--offset', '10001'],
      ['--limit', '5'],
      ['sales'],
    ])
      expect([options, (await cli(['chat', 'inbox', ...options], teler.fetch)).exitCode]).toEqual([
        options,
        2,
      ])
    expect(teler.sent).toHaveLength(0)
  })

  it('says why Teler refused the list', async () => {
    for (const [status, code, words] of [
      [403, 'ACCESS_DENIED', 'You do not have access to this organization.'],
      [404, 'RESOURCE_NOT_FOUND', 'This organization was not found among those of your sign-in.'],
      [404, 'PROJECT_NOT_FOUND', 'This project was not found'],
      [404, 'NOT_FOUND', 'This organization or project was not found'],
    ] as const) {
      const teler = server(() => refusal(status, code))
      const result = await cli(['chat', 'inbox', '--org', orgId], teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
    }
  })
})

describe('a Teler that does not open the chat inbox to the CLI', () => {
  const commands = [
    ['chat', 'inbox'],
    ['chat', 'inbox', '--section', 'closed'],
    ['chat', 'snooze', chatId, '--for', '3h'],
    ['chat', 'wake', chatId],
    ['chat', 'close', chatId],
    ['chat', 'reopen', chatId],
  ]
  const forbidden = (body: object) => () =>
    Response.json({ error: 'Forbidden', ...body }, { status: 403 })

  it('says so and names the app, with or without a code in the refusal', async () => {
    for (const argv of commands)
      for (const body of [{}, { code: 'FORBIDDEN' }]) {
        const result = await cli(argv, server(forbidden(body)).fetch)
        expect([argv, result.exitCode]).toEqual([argv, 1])
        expect(result.stderr).toContain('This Teler server does not let the CLI do this yet.')
        expect(result.stderr).toContain('hint: Use the Teler app.')
      }
    const json = await cli(['chat', 'wake', chatId, '--json'], server(forbidden({})).fetch)
    expect(JSON.parse(json.stderr)).toMatchObject({
      error: { code: 'CLI_NOT_ALLOWED', status: 403, retryable: false, hint: 'Use the Teler app.' },
    })
  })

  it('does not blame the server when the refusal gives a reason', async () => {
    const managed = { code: 'FORBIDDEN', details: { reason: 'POLICY_BLOCKED' } }
    const result = await cli(['chat', 'close', chatId, '--json'], server(forbidden(managed)).fetch)
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'FORBIDDEN', reason: 'POLICY_BLOCKED' },
    })
  })
})

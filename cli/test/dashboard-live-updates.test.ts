import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const dashboardId = `dash_${suffix}`
const widgetId = `dwgt_${suffix}`
const organizationId = `org_${suffix}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }

interface Sent {
  method: string
  path: string
  body: unknown
}

/** A dashboard with one widget whose config is `config`; a PATCH merges into it like Teler does. */
async function run(argv: string[], config: Record<string, unknown> | null, readsDirect?: true) {
  const sent: Sent[] = []
  let stored = { ...config }
  let stdout = ''
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    fetch: async (url: string, init?: RequestInit) => {
      const { pathname, search } = new URL(url)
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      sent.push({ method: init?.method ?? 'GET', path: pathname + search, body })
      const widgets =
        config === null ? [] : [{ id: widgetId, dashboardId, config: stored, readsDirect }]
      if ((init?.method ?? 'GET') === 'GET') return Response.json({ id: dashboardId, widgets })
      const changes = (body as { config: Record<string, unknown> }).config
      stored = { ...stored, ...changes }
      for (const [key, value] of Object.entries(changes)) if (value === null) delete stored[key]
      return Response.json({ id: widgetId, dashboardId, config: stored })
    },
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, sent, stdout, stderr }
}

const command = (choice: string, ...rest: string[]) => [
  'dashboard',
  'live-updates',
  dashboardId,
  widgetId,
  choice,
  '--org',
  organizationId,
  ...rest,
]

describe('dashboard live-updates', () => {
  it("reads the widget, then saves the choice in its config as the app's menu does", async () => {
    const result = await run(command('15m', '--json'), { live: true })

    expect(result.exitCode).toBe(0)
    expect(result.sent).toEqual([
      {
        method: 'GET',
        path: `/api/dashboard/${dashboardId}?organizationId=${organizationId}&include=metadata`,
        body: undefined,
      },
      {
        method: 'PATCH',
        path: `/api/dashboard/${dashboardId}/widget/${widgetId}?organizationId=${organizationId}`,
        body: { config: { liveEvery: '15m' } },
      },
    ])
    expect(JSON.parse(result.stdout)).toEqual({ dashboardId, widgetId, liveUpdates: '15m' })
  })

  it('sends every choice the app offers, every few seconds as no choice at all', async () => {
    for (const [choice, liveEvery] of [
      ['seconds', null],
      ['1m', '1m'],
      ['5m', '5m'],
      ['15m', '15m'],
      ['1h', '1h'],
      ['off', 'off'],
    ] as const) {
      const result = await run(command(choice, '--json'), { live: true, liveEvery: '1h' })
      expect(result.exitCode).toBe(0)
      expect(result.sent[1]?.body).toEqual({ config: { liveEvery } })
      expect(JSON.parse(result.stdout)).toMatchObject({ liveUpdates: choice })
    }
  })

  it('says in words how often the widget now updates', async () => {
    const said = async (choice: string) => (await run(command(choice), { live: true })).stdout
    expect(await said('seconds')).toBe(
      `${widgetId} on ${dashboardId} updates every few seconds while the dashboard is open, when its data has new rows\n`
    )
    expect(await said('5m')).toBe(
      `${widgetId} on ${dashboardId} updates at most every 5 minutes while the dashboard is open, when its data has new rows\n`
    )
    expect(await said('1h')).toBe(
      `${widgetId} on ${dashboardId} updates at most every hour while the dashboard is open, when its data has new rows\n`
    )
    expect(await said('off')).toBe(
      `${widgetId} on ${dashboardId} has live updates off: it updates when the dashboard refreshes\n`
    )
  })

  it('says a widget that reads a database directly updates by the clock', async () => {
    const said = async (choice: string) => (await run(command(choice), { live: true }, true)).stdout
    const every = (pace: string) =>
      `${widgetId} on ${dashboardId} updates every ${pace} while the dashboard is open, using credits each time; it reads a database directly, so Teler can't see when it has new rows\n`
    for (const soonest of ['seconds', '1m', '5m'])
      expect(await said(soonest)).toBe(every('5 minutes'))
    expect(await said('15m')).toBe(every('15 minutes'))
    expect(await said('off')).toContain('has live updates off')
  })

  it('refuses a choice the app does not offer before any request, naming the choices', async () => {
    for (const choice of ['2m', '10s', 'fast', 'rows']) {
      const result = await run(command(choice), { live: true })
      expect(result.exitCode).toBe(2)
      expect(result.sent).toEqual([])
      expect(result.stderr).toContain('"seconds"|"1m"|"5m"|"15m"|"1h"|"off"')
    }
  })

  it('changes nothing on a widget that is not live, and says why', async () => {
    for (const config of [{}, { live: false }]) {
      const result = await run(command('15m', '--json'), config)
      expect(result.exitCode).toBe(1)
      expect(result.sent.map(({ method }) => method)).toEqual(['GET'])
      const { error } = JSON.parse(result.stdout || result.stderr) as {
        error: { code: string; message: string; hint: string }
      }
      expect(error.code).toBe('WIDGET_NOT_LIVE')
      expect(error.message).toContain(widgetId)
      expect(error.hint).toContain('teler send')
    }
  })

  it('changes nothing when the dashboard has no such widget', async () => {
    const result = await run(command('15m', '--json'), null)
    expect(result.exitCode).toBe(1)
    expect(result.sent.map(({ method }) => method)).toEqual(['GET'])
    const { error } = JSON.parse(result.stdout || result.stderr) as { error: { code: string } }
    expect(error.code).toBe('WIDGET_NOT_FOUND')
  })

  it('checks the IDs and the number of arguments', async () => {
    for (const argv of [
      ['dashboard', 'live-updates', dashboardId, widgetId],
      ['dashboard', 'live-updates', dashboardId, '15m'],
      ['dashboard', 'live-updates', 'dash_nope', widgetId, '15m'],
      ['dashboard', 'live-updates', dashboardId, 'dwgt_nope', '15m'],
      [...command('15m'), 'extra'],
    ]) {
      const result = await run(argv, { live: true })
      expect(result.exitCode).toBe(2)
      expect(result.sent).toEqual([])
    }
  })
})

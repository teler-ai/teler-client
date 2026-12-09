import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }
const argv = [
  'dashboard',
  'add-widget',
  `dash_${suffix}`,
  '--schedule',
  `sched_${suffix}`,
  '--slot',
  'result',
  '--chart',
  'bar',
  '--x',
  'month',
  '--y',
  'revenue',
  '--org',
  `org_${suffix}`,
  '--json',
]

async function refused(status: number, reason: string) {
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    fetch: async () =>
      Response.json({ error: reason, code: 'DASHBOARD_FOLLOW_REFUSED', reason }, { status }),
    writeOut: () => undefined,
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, error: JSON.parse(stderr).error as Record<string, unknown> }
}

describe('a refused widget that follows a schedule', () => {
  it('says the File needs a successful run first', async () => {
    const result = await refused(409, 'NO_RESULT')
    expect(result.exitCode).toBe(1)
    const hint = String(result.error.hint)
    expect(hint).toContain('successful run')
    expect(hint).toContain('teler files run')
    expect(result.error).toMatchObject({
      code: 'DASHBOARD_FOLLOW_REFUSED',
      reason: 'NO_RESULT',
      retryable: false,
    })
  })

  it('says the output does not fit the chart', async () => {
    const result = await refused(422, 'OUTPUT_UNFIT')
    expect(result.error).toMatchObject({
      reason: 'OUTPUT_UNFIT',
      hint: expect.stringContaining('teler schedule file latest'),
    })
  })
})

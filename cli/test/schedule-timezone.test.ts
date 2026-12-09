import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const id = `sched_${suffix}`
const agentId = `agent_${suffix}`
const org = `org_${suffix}`
const now = '2026-10-02T12:00:00.000Z'
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }
const schedule = {
  id,
  agentId,
  organizationId: org,
  frequency: 'daily',
  time: '06:00',
  timezone: 'Europe/Madrid',
  timeUtc: '05:00',
  dayOfWeek: null,
  dayOfMonth: null,
  deliveryMethod: 'chat',
  isPaused: false,
  lastRunAt: null,
  nextRunAt: now,
  lastRunStatus: null,
  createdAt: now,
  updatedAt: now,
}

async function run(argv: string[]) {
  const bodies: unknown[] = []
  let stdout = ''
  let stderr = ''
  const exitCode = await main([...argv, '--json'], {
    env,
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json(schedule)
    },
  })
  return { exitCode, bodies, stdout, stderr }
}

const create = ['schedule', 'create', '--org', org, '--agent', agentId, '--frequency', 'daily']

describe('Agent schedules at a local time', () => {
  it('creates one at a wall-clock time in an IANA time zone', async () => {
    const result = await run([...create, '--time', '06:00', '--timezone', 'Europe/Madrid'])
    expect(result.exitCode).toBe(0)
    expect(result.bodies).toEqual([
      {
        organizationId: org,
        agentId,
        frequency: 'daily',
        time: '06:00',
        timezone: 'Europe/Madrid',
      },
    ])
    expect(JSON.parse(result.stdout)).toMatchObject({ time: '06:00', timezone: 'Europe/Madrid' })
  })

  it('still takes --time-utc', async () => {
    const result = await run([...create, '--time-utc', '05:00'])
    expect(result.bodies).toEqual([
      { organizationId: org, agentId, frequency: 'daily', timeUtc: '05:00' },
    ])
  })

  it('moves a schedule to another time or zone', async () => {
    const both = await run([
      'schedule',
      'update',
      id,
      '--time',
      '07:30',
      '--timezone',
      'Asia/Tokyo',
    ])
    expect(both.bodies).toEqual([{ time: '07:30', timezone: 'Asia/Tokyo' }])
    const zone = await run(['schedule', 'update', id, '--timezone', 'America/New_York'])
    expect(zone.bodies).toEqual([{ timezone: 'America/New_York' }])
  })

  it('refuses a time without its zone on create, and --time-utc mixed with either', async () => {
    for (const argv of [
      [...create, '--time', '06:00'],
      [...create, '--timezone', 'Europe/Madrid'],
      [...create, '--time-utc', '05:00', '--timezone', 'Europe/Madrid'],
      ['schedule', 'update', id, '--time-utc', '05:00', '--time', '06:00'],
      [...create, '--time', '6am', '--timezone', 'Europe/Madrid'],
    ]) {
      const result = await run(argv)
      expect(result.exitCode).toBe(2)
      expect(result.bodies).toEqual([])
    }
  })
})

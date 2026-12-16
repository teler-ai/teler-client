import { describe, expect, it } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const noticeId = `notif_${suffix}`
const skillId = `skll_${suffix}`
const dashboardId = `dash_${suffix}`
const widgetId = `dwgt_${suffix}`
const inOrg = `?organizationId=${orgId}`

describe('teler notifications read and read-all', () => {
  it('marks one notification read in the active organization, or in the one named', async () => {
    const teler = server(() => ({ notification: { id: noticeId, read: true } }))
    const result = await cli(['notifications', 'read', noticeId], teler.fetch)
    expect(result.stdout).toBe(`Marked ${noticeId} read.\n`)
    const other = `org_${'0'.repeat(26)}`
    await cli(['notifications', 'read', noticeId, '--org', other], teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'POST', path: `/api/notifications/${noticeId}/read${inOrg}`, body: undefined },
      {
        method: 'POST',
        path: `/api/notifications/${noticeId}/read?organizationId=${other}`,
        body: undefined,
      },
    ])
  })

  it('marks every notification read and says how many', async () => {
    const teler = server(() => ({ updated: 3 }))
    const result = await cli(['notifications', 'read-all'], teler.fetch)
    expect(result.stdout).toBe('Marked 3 read.\n')
    expect(teler.sent[0]?.path).toBe(`/api/notifications/read-all${inOrg}`)
    const none = server(() => ({ updated: 0 }))
    const empty = await cli(['notifications', 'read-all', '--json'], none.fetch)
    expect(JSON.parse(empty.stdout)).toEqual({ organizationId: orgId, updated: 0 })
  })

  it('refuses what is not a notification ID, and says where a missing one may be', async () => {
    const teler = server(() => Response.json({ error: 'Notification not found' }, { status: 404 }))
    expect((await cli(['notifications', 'read', 'latest'], teler.fetch)).exitCode).toBe(2)
    expect((await cli(['notifications', 'read'], teler.fetch)).exitCode).toBe(2)
    expect((await cli(['notifications', 'read-all', noticeId], teler.fetch)).exitCode).toBe(2)
    expect(teler.sent).toHaveLength(0)
    const missing = await cli(['notifications', 'read', noticeId], teler.fetch)
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain('This notification was not found among yours')
    expect(missing.stderr).toContain('Pass --org <id> for another organization')
  })

  it('still lists notifications', async () => {
    const teler = server(() => ({ notifications: [] }))
    const result = await cli(['notifications'], teler.fetch)
    expect(result.stdout).toBe('No unread notifications.\n')
  })
})

describe('teler skill submit, disable and enable', () => {
  it('sends a personal entry for review', async () => {
    const teler = server(() => ({ id: `skll_${'0'.repeat(26)}`, label: 'Month close' }))
    const result = await cli(['skill', 'submit', skillId], teler.fetch)
    expect(result.stdout).toBe(
      `Sent Month close for review as skll_${'0'.repeat(26)}. An owner or admin approves it in the Teler app; your own entry stays as it is.\n`
    )
    expect(teler.sent).toEqual([
      { method: 'POST', path: `/api/skills/${skillId}/copy-to-org`, body: undefined },
    ])
  })

  it('says why an entry cannot be sent', async () => {
    for (const [status, code, words] of [
      [400, 'INVALID_SCOPE', 'Only a personal entry that belongs to no project'],
      [409, 'SKILL_EXISTS', 'The organization already has a Knowledge entry with this name.'],
      [403, 'ACCESS_DENIED', 'Only the owner of a personal Knowledge entry can send it'],
      [404, 'SKILL_NOT_FOUND', 'This Knowledge entry was not found'],
      [409, 'KNOWLEDGE_RUN_CEILING_REACHED', 'as many Knowledge entries as one run can carry'],
    ] as const) {
      const teler = server(() => refusal(status, code))
      const result = await cli(['skill', 'submit', skillId], teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })

  it('turns an entry off and on for the person', async () => {
    const teler = server(({ method }) => ({ disabled: method === 'POST' }))
    const off = await cli(['skill', 'disable', skillId], teler.fetch)
    expect(off.stdout).toBe(`Turned ${skillId} off for you.\n`)
    const on = await cli(['skill', 'enable', skillId, '--json'], teler.fetch)
    expect(JSON.parse(on.stdout)).toEqual({ id: skillId, change: 'on', scope: 'personal' })
    expect(teler.sent).toEqual([
      { method: 'POST', path: `/api/skills/${skillId}/disable`, body: { orgWide: false } },
      { method: 'DELETE', path: `/api/skills/${skillId}/disable`, body: undefined },
    ])
  })

  it('asks before turning an entry off or on for everyone', async () => {
    const teler = server(() => ({}))
    const asked = await cli(['skill', 'disable', skillId, '--everyone'], teler.fetch)
    expect([asked.exitCode, asked.stderr]).toEqual([
      2,
      'teler: --everyone turns this entry off for the whole organization; pass --yes to confirm.\n',
    ])
    expect(teler.sent).toHaveLength(0)
    const off = await cli(['skill', 'disable', skillId, '--everyone', '--yes'], teler.fetch)
    expect(off.stdout).toBe(`Turned ${skillId} off for everyone in the organization.\n`)
    await cli(['skill', 'enable', skillId, '--everyone', '--yes'], teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'POST', path: `/api/skills/${skillId}/disable`, body: { orgWide: true } },
      { method: 'DELETE', path: `/api/skills/${skillId}/disable?orgWide=true`, body: undefined },
    ])
  })

  it('says which switch-off it removed, since the other one may still apply', async () => {
    const teler = server(() => ({}))
    const own = await cli(['skill', 'enable', skillId], teler.fetch)
    expect(own.stdout).toBe(
      `Removed your own switch-off for ${skillId}. If an owner or admin turned it off for everyone, it stays off.\n`
    )
    const everyone = await cli(['skill', 'enable', skillId, '--everyone', '--yes'], teler.fetch)
    expect(everyone.stdout).toBe(
      `Removed the organization-wide switch-off for ${skillId}. Someone who turned it off for themselves still has it off.\n`
    )
  })

  it('says who may change an entry for everyone, and refuses what is not an entry ID', async () => {
    const teler = server(() => refusal(403, 'ADMIN_REQUIRED'))
    const result = await cli(['skill', 'disable', skillId, '--everyone', '--yes'], teler.fetch)
    expect(result.stderr).toContain('Only an owner or admin can turn a Knowledge entry off or on')
    expect((await cli(['skill', 'enable', 'month-close'], teler.fetch)).exitCode).toBe(2)
    expect(teler.sent).toHaveLength(1)
  })
})

describe('teler dashboard duplicate, update-widget and remove-widget', () => {
  const copyPath = `/api/dashboard/${dashboardId}/duplicate${inOrg}`
  const widgetPath = `/api/dashboard/${dashboardId}/widget/${widgetId}${inOrg}`

  it('copies a dashboard, with a name when one is given', async () => {
    const teler = server(() => ({ id: `dash_${'0'.repeat(26)}`, name: 'Weekly copy' }))
    const result = await cli(['dashboard', 'duplicate', dashboardId, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual({ id: `dash_${'0'.repeat(26)}`, name: 'Weekly copy' })
    await cli(['dashboard', 'duplicate', dashboardId, '--name', 'Board review'], teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'POST', path: copyPath, body: {} },
      { method: 'POST', path: copyPath, body: { name: 'Board review' } },
    ])
  })

  it('changes a widget from a JSON file and removes one only with --yes', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'teler-widget-')), 'widget.json')
    const change = { position: { x: 0, y: 0, w: 3, h: 2 } }
    await writeFile(file, JSON.stringify(change))
    const teler = server(({ method }) =>
      method === 'DELETE' ? new Response(null, { status: 204 }) : { id: widgetId, ...change }
    )
    const updated = await cli(
      ['dashboard', 'update-widget', dashboardId, widgetId, '--file', file, '--json'],
      teler.fetch
    )
    expect(JSON.parse(updated.stdout)).toEqual({ id: widgetId, ...change })
    const asked = await cli(['dashboard', 'remove-widget', dashboardId, widgetId], teler.fetch)
    expect(asked.exitCode).toBe(2)
    const removed = await cli(
      ['dashboard', 'remove-widget', dashboardId, widgetId, '--yes', '--json'],
      teler.fetch
    )
    expect(JSON.parse(removed.stdout)).toEqual({ success: true })
    expect(teler.sent).toEqual([
      { method: 'PATCH', path: widgetPath, body: change },
      { method: 'DELETE', path: widgetPath, body: undefined },
    ])
  })

  it('needs the file for a widget change and takes no name anywhere else', async () => {
    const teler = server(() => ({}))
    for (const argv of [
      ['dashboard', 'update-widget', dashboardId, widgetId],
      ['dashboard', 'update-widget', dashboardId],
      ['dashboard', 'remove-widget', dashboardId, 'first', '--yes'],
      ['dashboard', 'remove-widget', dashboardId, dashboardId, '--yes'],
      ['dashboard', 'update-widget', dashboardId, skillId, '--file', 'widget.json'],
      ['dashboard', 'activity', dashboardId, '--name', 'x'],
    ]) {
      expect([argv, (await cli(argv, teler.fetch)).exitCode]).toEqual([argv, 2])
    }
    expect(teler.sent).toHaveLength(0)
  })
})

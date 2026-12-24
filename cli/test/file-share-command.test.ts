import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix, type Sent } from './housekeeping.test-support'

const fileId = `doc_${suffix}`
const ana = `user_${suffix}`
const bea = `user_${suffix.slice(0, -1)}1`
const projectId = `prj_${suffix}`
const permissions = `/api/documents/${fileId}/permissions`
const membersPath = '/api/auth/organization/list-members'
const member = (userId: string, email: string, name: string | null) => ({
  id: `member_${userId.slice(5)}`,
  userId,
  role: 'member',
  user: { name, email },
})
const everyone = [
  member(ana, 'Ana@acme.example', 'Ana\u001b[31m'),
  member(bea, 'bea@acme.example', null),
]

/** A Teler with these members that answers the permissions routes with `answer`. */
const teler = (answer: (sent: Sent) => unknown, members: () => unknown = () => page(everyone)) =>
  server((sent) => (sent.path.startsWith(membersPath) ? members() : answer(sent)))
const page = (members: object[], total = members.length) => ({ members, total })
const others = (sent: Sent[]) => sent.filter(({ path }) => !path.startsWith(membersPath))

describe('teler files shares', () => {
  const grants = [
    { documentId: fileId, userId: ana, role: 'viewer', grantedBy: bea, grantedAt: null },
    { documentId: fileId, userId: `user_${'0'.repeat(26)}`, role: 'uploader' },
  ]

  it('lists who a File is shared with, with the names the members list gives', async () => {
    const h = teler(() => grants)
    const result = await cli(['files', 'shares', fileId], h.fetch)
    expect(result.stdout).toBe(
      `${ana}\tviewer\tAna@acme.example\tAna\\x1b[31m\n` + `user_${'0'.repeat(26)}\tuploader\t\t\n`
    )
    const json = await cli(['files', 'shares', fileId, '--json'], h.fetch)
    expect(JSON.parse(json.stdout)).toEqual({
      id: fileId,
      sharedWith: [{ ...grants[0], email: 'Ana@acme.example', name: 'Ana\u001b[31m' }, grants[1]],
    })
  })

  it('gives the bare IDs when the person cannot list the members', async () => {
    const h = teler(
      () => grants.slice(0, 1),
      () => refusal(403, 'FORBIDDEN')
    )
    const result = await cli(['files', 'shares', fileId], h.fetch)
    expect([result.exitCode, result.stdout]).toEqual([0, `${ana}\tviewer\t\t\n`])
  })

  it('says when nobody was given the File, without asking for the members', async () => {
    const h = teler(() => [])
    expect((await cli(['files', 'shares', fileId], h.fetch)).stdout).toBe(
      'Not shared with anyone by name.\n'
    )
    expect(h.sent.map(({ path }) => path)).toEqual([permissions])
  })
})

describe('teler files share', () => {
  const shared = { success: true, role: 'viewer', alreadyShared: false }

  it('gives one colleague read access by their email address', async () => {
    const h = teler(() => Response.json(shared, { status: 201 }))
    const result = await cli(['files', 'share', fileId, 'ana@ACME.example'], h.fetch)
    expect(result.stdout).toBe(
      `Shared ${fileId} with ${ana}, who can read it now. Teler does not notify them.\n`
    )
    expect(others(h.sent)).toEqual([
      { method: 'POST', path: permissions, body: { userId: ana, role: 'viewer' } },
    ])
    expect(new URLSearchParams(h.sent[0]?.path.split('?')[1]).get('organizationId')).toBe(orgId)
  })

  it('takes a user ID without reading the members, and the project where one is needed', async () => {
    const h = teler(() => shared)
    const result = await cli(
      ['files', 'share', fileId, ana, '--project', projectId, '--json'],
      h.fetch
    )
    expect(JSON.parse(result.stdout)).toEqual({
      id: fileId,
      userId: ana,
      shared: true,
      role: 'viewer',
      alreadyShared: false,
    })
    expect(h.sent.map(({ path }) => path)).toEqual([`${permissions}?projectId=${projectId}`])
  })

  it('says what the person keeps when the File was already shared with them', async () => {
    const h = teler(() => ({ success: true, role: 'admin', alreadyShared: true }))
    expect((await cli(['files', 'share', fileId, ana], h.fetch)).stdout).toBe(
      `${ana} already had ${fileId} shared with them (admin); nothing changed.\n`
    )
  })

  it('looks for the address on every page of members', async () => {
    let asked = 0
    const h = teler(
      () => shared,
      () => page([everyone[asked++] ?? {}], 2)
    )
    expect((await cli(['files', 'share', fileId, 'bea@acme.example'], h.fetch)).exitCode).toBe(0)
    expect(h.sent[1]?.path).toContain('offset=1')
    expect(others(h.sent)[0]?.body).toEqual({ userId: bea, role: 'viewer' })
  })

  it('shares nothing when nobody has the address, or it cannot be looked up', async () => {
    const h = teler(() => shared)
    const unknown = await cli(['files', 'share', fileId, 'eva@acme.example'], h.fetch)
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain('No member of this organization has this email address.')
    expect(unknown.stderr).not.toContain('eva@')
    const managed = teler(
      () => shared,
      () =>
        Response.json(
          { code: 'FORBIDDEN', message: 'x', details: { reason: 'ROLE_MISSING' } },
          { status: 403 }
        )
    )
    const refused = await cli(['files', 'share', fileId, 'ana@acme.example'], managed.fetch)
    expect(refused.stderr).toContain('You cannot look members up by email address')
    expect(refused.stderr).toContain('user_…')
    expect([...others(h.sent), ...others(managed.sent)]).toEqual([])
  })

  it('explains each refusal in its own words', async () => {
    for (const [status, code, words] of [
      [403, 'FILE_SHARE_IN_APP', 'only your own personal Files'],
      [403, 'ACCESS_DENIED', 'only active members of its organization can be given one'],
      [404, 'DOCUMENT_NOT_FOUND', 'This File was not found among those you can read.'],
      [403, 'FORBIDDEN', 'This Teler server does not let the CLI do this yet.'],
    ] as const) {
      const h = teler(() => refusal(status, code))
      const result = await cli(['files', 'share', fileId, ana], h.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })
})

describe('teler files unshare', () => {
  it('takes the access back from one person', async () => {
    const h = teler(() => new Response(null, { status: 204 }))
    expect((await cli(['files', 'unshare', fileId, ana], h.fetch)).stdout).toBe(
      `${ana} no longer has ${fileId} shared with them.\n`
    )
    const json = await cli(['files', 'unshare', fileId, ana, '--json'], h.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ id: fileId, userId: ana, shared: false })
    expect(h.sent[0]).toEqual({
      method: 'DELETE',
      path: `${permissions}/${ana}`,
      body: undefined,
    })
  })

  it('says when the File was not shared with them, or is not the person’s to change', async () => {
    for (const [status, code, words] of [
      [404, 'GRANT_NOT_FOUND', 'This File is not shared with that person.'],
      [403, 'ACCESS_DENIED', 'You cannot change who this File is shared with.'],
    ] as const) {
      const h = teler(() => refusal(status, code))
      const result = await cli(['files', 'unshare', fileId, ana], h.fetch)
      expect([result.exitCode, result.stderr.includes(words)]).toEqual([1, true])
    }
  })

  it('names both reasons to change it in the app: not such a File, or a higher role', async () => {
    const h = teler(() => refusal(403, 'FILE_SHARE_IN_APP'))
    const result = await cli(['files', 'unshare', fileId, ana], h.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toStartWith(
      'teler: The CLI takes back only read access to a personal File of your own: this is not one, or the person can do more than read it.\n' +
        'hint: `teler files shares` shows the role each person has; change it in the Teler app.\n'
    )
  })
})

it('refuses unusable input before any request', async () => {
  const h = teler(() => [])
  for (const argv of [
    ['files', 'shares'],
    ['files', 'share', fileId],
    ['files', 'share', fileId, 'ana'],
    ['files', 'share', fileId, ana, '--role', 'admin'],
    ['files', 'unshare', fileId, 'ana@acme.example'],
    ['files', 'share', 'q3.csv', ana],
  ])
    expect([argv, (await cli(argv, h.fetch)).exitCode]).toEqual([argv, 2])
  expect(h.sent).toEqual([])
})

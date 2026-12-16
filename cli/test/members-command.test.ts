import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const orgId = `org_${suffix}`
const invitationId = `invite_${suffix}`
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

const invitation = (status: string, email = 'alex@acme.example') => ({
  id: invitationId,
  email,
  role: 'member',
  status,
  expiresAt: '2027-01-01T00:00:00.000Z',
  organizationId: orgId,
})

describe('teler members', () => {
  it("lists one organization's members and pending invitations", async () => {
    const api = server((sent) =>
      sent.path.includes('list-members')
        ? Response.json({
            members: [
              {
                id: `member_${suffix}`,
                role: 'owner',
                user: { name: 'Alex\tB', email: 'alex@acme.example' },
              },
            ],
            total: 2,
          })
        : Response.json([invitation('pending'), invitation('canceled', 'gone@acme.example')])
    )
    const members = await cli(['members', '--org', orgId], api.fetch)
    expect(members.stdout).toBe(
      `member_${suffix}\towner\tAlex\\x09B\talex@acme.example\nShowing 1 of 2; the Teler app lists all.\n`
    )
    const invitations = await cli(['members', 'invitations', '--org', orgId, '--json'], api.fetch)
    expect(JSON.parse(invitations.stdout)).toEqual({ invitations: [invitation('pending')] })
    expect(api.sent.map((sent) => sent.path)).toEqual([
      `/api/auth/organization/list-members?organizationId=${orgId}`,
      `/api/auth/organization/list-invitations?organizationId=${orgId}`,
    ])
  })

  it('invites as a member and cancels by invitation ID', async () => {
    const api = server((sent) =>
      Response.json(invitation(sent.path.endsWith('cancel-invitation') ? 'canceled' : 'pending'))
    )
    const invited = await cli(['members', 'invite', 'alex@acme.example', '--org', orgId], api.fetch)
    expect(invited.stdout).toBe(`Invited alex@acme.example as a member (${invitationId})\n`)
    const cancelled = await cli(['members', 'cancel-invite', invitationId], api.fetch)
    expect(cancelled.stdout).toBe('Cancelled the invitation for alex@acme.example\n')
    expect(api.sent).toEqual([
      {
        method: 'POST',
        path: '/api/auth/organization/invite-member',
        body: { organizationId: orgId, email: 'alex@acme.example', role: 'member' },
      },
      {
        method: 'POST',
        path: '/api/auth/organization/cancel-invitation',
        body: { invitationId },
      },
    ])
  })

  it('sends an address outside the organization to the Members page', async () => {
    const api = server((sent) =>
      sent.path.startsWith('/api/teler-cli/me')
        ? Response.json({
            activeOrganizationId: orgId,
            organizations: [{ id: orgId, name: 'Acme', slug: 'acme', role: 'admin' }],
          })
        : Response.json(
            { code: 'TELER_CLI_INVITE_OUTSIDE', message: 'server words' },
            { status: 403 }
          )
    )
    const refused = await cli(
      ['members', 'invite', 'someone@else.example', '--org', orgId],
      api.fetch
    )
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('own email domains only')
    expect(refused.stderr).toContain(`${origin}/organizations/acme/members`)
    expect(refused.stderr).not.toContain('server words')
  })

  it("says Teler's own refusal of an invitation in its own words", async () => {
    const api = server((sent) =>
      sent.path.startsWith('/api/teler-cli/me')
        ? Response.json({ activeOrganizationId: orgId, organizations: [] })
        : Response.json({ message: 'All 5 seats are in use.' }, { status: 403 })
    )
    const refused = await cli(['members', 'invite', 'alex@acme.example', '--org', orgId], api.fetch)
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('no free seat')
    expect(refused.stderr).toContain(`Members in the Teler app shows why: ${origin}\n`)
    expect(refused.stderr).not.toContain('All 5 seats')
  })

  it('keeps a coded refusal, and says when the invitation is not there', async () => {
    const api = server(() =>
      Response.json(
        { code: 'TELER_CLI_ORGANIZATION_DENIED', message: 'server words' },
        { status: 403 }
      )
    )
    const invited = await cli(['members', 'invite', 'alex@acme.example', '--org', orgId], api.fetch)
    expect(invited.stderr).toContain('TELER_CLI_ORGANIZATION_DENIED')
    expect(invited.stderr).not.toContain('no free seat')
    const cancelled = await cli(['members', 'cancel-invite', invitationId], api.fetch)
    expect(cancelled.exitCode).toBe(1)
    expect(cancelled.stderr).toContain('No invitation with that ID')
  })

  it('lists only invitations that can still be accepted, with their expiry', async () => {
    const api = server(() =>
      Response.json([
        invitation('pending'),
        { ...invitation('pending', 'late@acme.example'), expiresAt: '2020-01-01T00:00:00.000Z' },
      ])
    )
    const listed = await cli(['members', 'invitations', '--org', orgId], api.fetch)
    expect(listed.stdout).toBe(
      `${invitationId}\tmember\talex@acme.example\texpires 2027-01-01T00:00:00.000Z\n`
    )
  })

  it('refuses a malformed address or invitation ID before calling Teler', async () => {
    const api = server(() => Response.json({}))
    expect(
      (await cli(['members', 'invite', 'not-an-email', '--org', orgId], api.fetch)).exitCode
    ).toBe(2)
    expect((await cli(['members', 'cancel-invite', 'invite_x'], api.fetch)).exitCode).toBe(2)
    expect((await cli(['members', 'remove', 'x'], api.fetch)).exitCode).toBe(2)
    expect(api.sent).toEqual([])
  })
})

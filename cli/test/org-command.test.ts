import { describe, expect, it } from 'bun:test'
import { authStatus } from '../src/auth'
import type { CredentialStore } from '../src/credentials'
import { main } from '../src/index'

const store: CredentialStore = {
  get: async () => 'token-secret',
  set: async () => undefined,
  delete: async () => undefined,
}

const organizations = [
  { id: 'org_123', name: 'Acme', slug: 'acme', role: 'owner' },
  { id: 'org_456', name: 'Acme\tLabs\u001b[31m', slug: null, role: 'member' },
]

interface Run {
  code: number
  out: string
  err: string
  requests: string[]
}

async function run(args: string[], me: unknown): Promise<Run> {
  const requests: string[] = []
  let out = ''
  let err = ''
  const code = await main(args, {
    store,
    writeOut: (text) => {
      out += text
    },
    writeErr: (text) => {
      err += text
    },
    fetch: async (url) => {
      const parsed = new URL(url)
      requests.push(parsed.pathname + parsed.search)
      return Response.json(me)
    },
  })
  return { code, out, err, requests }
}

const account = { user: { id: 'user_1', name: 'Ana' }, activeOrganizationId: 'org_123' }

describe('auth status with organization names', () => {
  it('asks for organizations and shows the active organization next to its id', async () => {
    const result = await run(['auth', 'status'], { ...account, organizations })
    expect(result.requests).toEqual(['/api/teler-cli/me?include=organizations'])
    expect(result.out).toBe(
      'Authenticated as Ana on https://app.teler.ai.\nOrganization: Acme (org_123)\n'
    )
  })

  it('keeps the output unchanged when the server sends no organizations', async () => {
    const result = await run(['auth', 'status'], account)
    expect(result.out).toBe('Authenticated as Ana on https://app.teler.ai.\n')
  })

  it('shows no organization line when the active one is not in the list or absent', async () => {
    const other = await run(['auth', 'status'], { ...account, organizations: [organizations[1]] })
    expect(other.out).toBe('Authenticated as Ana on https://app.teler.ai.\n')
    const none = await run(['auth', 'status'], {
      ...account,
      activeOrganizationId: null,
      organizations,
    })
    expect(none.out).toBe('Authenticated as Ana on https://app.teler.ai.\n')
  })

  it('reports the organizations in JSON as the server sent them', async () => {
    const result = await run(['auth', 'status', '--json'], { ...account, organizations })
    expect(JSON.parse(result.out)).toEqual({ ...account, organizations })
  })

  it('sends the include parameter only for auth status and org list', async () => {
    const searches: string[] = []
    const fetch = async (url: string) => {
      searches.push(new URL(url).search)
      return Response.json(account)
    }
    const origin = new URL('https://teler.example')
    expect(await authStatus(origin, 'token', fetch)).toEqual(account)
    expect(await authStatus(origin, 'token', fetch, { includeOrganizations: true })).toEqual(
      account
    )
    expect(searches).toEqual(['', '?include=organizations'])

    const data = await run(['data', 'list', '--project', 'prj_01m2k72d22fqe8ww472ycs3px3'], {
      activeOrganizationId: 'org_123',
    })
    expect(data.requests[0]).toBe('/api/teler-cli/me')
  })
})

describe('org list', () => {
  it('prints id, name and role, marking the active organization', async () => {
    const result = await run(['org', 'list'], { ...account, organizations })
    expect(result.code).toBe(0)
    expect(result.requests).toEqual(['/api/teler-cli/me?include=organizations'])
    expect(result.out).toBe(
      '* org_123\tAcme\towner\n' + '  org_456\tAcme\\x09Labs\\x1b[31m\tmember\n'
    )
  })

  it('emits JSON with the active organization ID', async () => {
    const result = await run(['org', 'list', '--json'], { ...account, organizations })
    expect(JSON.parse(result.out)).toEqual({ organizations, activeOrganizationId: 'org_123' })
  })

  it('emits a null active organization when there is none', async () => {
    const result = await run(['org', 'list', '--json'], {
      activeOrganizationId: null,
      organizations: [],
    })
    expect(JSON.parse(result.out)).toEqual({ organizations: [], activeOrganizationId: null })
  })

  it('says so when there are no organizations', async () => {
    const result = await run(['org', 'list'], { activeOrganizationId: null, organizations: [] })
    expect(result.out).toBe('No organizations.\n')
  })

  it('fails clearly, without crashing, when the server is too old', async () => {
    const human = await run(['org', 'list'], account)
    expect(human.code).toBe(1)
    expect(human.out).toBe('')
    expect(human.err).toContain('too old to list organizations')

    const json = await run(['org', 'list', '--json'], account)
    expect(json.code).toBe(1)
    expect(JSON.parse(json.err).error.code).toBe('ORGANIZATIONS_UNSUPPORTED')
  })

  it('rejects extra arguments and unknown actions with a usage error', async () => {
    expect((await run(['org', 'list', 'extra'], account)).code).toBe(2)
    expect((await run(['org', 'list', '--bogus'], account)).code).toBe(2)
    expect((await run(['org', 'show'], account)).code).toBe(2)
  })
})

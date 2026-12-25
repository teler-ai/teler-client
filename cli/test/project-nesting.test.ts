import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, type Sent, server, suffix } from './housekeeping.test-support'

const clientId = `prj_${'1'.repeat(26)}`
const otherId = `prj_${'2'.repeat(26)}`
const innerId = `prj_${suffix}`
const list = `/api/projects?organizationId=${orgId}`

function project(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    name,
    description: null,
    scope: 'organization',
    isDefault: false,
    isArchived: false,
    parentProjectId: null,
    archivedWithParent: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  }
}
const aurora = project(clientId, 'Aurora Labs')
const nimbus = project(otherId, 'Nimbus')
const dayCream = project(innerId, 'Day cream')
const inside = { ...dayCream, parentProjectId: clientId }

/** An organization's projects, and what every other request answers. */
function projects(
  listed: unknown[],
  answer: (sent: Sent) => unknown = () => ({}),
  nesting: string | undefined = 'available'
) {
  return server((sent) =>
    sent.method === 'GET' && sent.path.startsWith('/api/projects?')
      ? { projects: listed, levels: true, ...(nesting ? { nesting } : {}) }
      : answer(sent)
  )
}
/** The list of a server from before projects could be inside projects. */
const olderList = () =>
  server(() => ({
    projects: [aurora, dayCream].map(
      ({ parentProjectId: _parent, archivedWithParent: _archived, ...rest }) => rest
    ),
  }))
const requests = (sent: Sent[]) => sent.map(({ method, path }) => `${method} ${path}`)
const errorOf = (stderr: string) => JSON.parse(stderr).error as Record<string, unknown>

describe('teler project list', () => {
  it('shows the project each one is inside, and keeps it in the JSON', async () => {
    const hostile = { ...aurora, name: 'Aurora\u001b[2J' }
    const teler = projects([
      hostile,
      inside,
      { ...nimbus, parentProjectId: `prj_${'9'.repeat(26)}` },
    ])
    const human = await cli(['project', 'list'], teler.fetch)
    expect(human.stdout).toBe(
      [
        `${clientId}\tAurora\\x1b[2J`,
        `${innerId}\tDay cream\tinside Aurora\\x1b[2J`,
        `${otherId}\tNimbus\tinside prj_${'9'.repeat(26)}`,
        '',
      ].join('\n')
    )
    const json = JSON.parse((await cli(['project', 'list', '--json'], teler.fetch)).stdout)
    expect(json).toMatchObject({
      nesting: 'available',
      projects: [{}, { parentProjectId: clientId, archivedWithParent: false }, {}],
    })
  })

  it('is as before on an older server', async () => {
    const human = await cli(['project', 'list'], olderList().fetch)
    expect(human.stdout).toBe(`${clientId}\tAurora Labs\n${innerId}\tDay cream\n`)
    const json = JSON.parse((await cli(['project', 'list', '--json'], olderList().fetch)).stdout)
    expect(json).not.toHaveProperty('nesting')
  })
})

describe('teler project create --inside', () => {
  const create = (...args: string[]) => ['project', 'create', 'Day cream', '--inside', ...args]

  it('creates the project inside the other one, with the same visibility', async () => {
    const personal = { ...aurora, scope: 'personal' }
    const teler = projects([personal], ({ body }) => ({
      project: { ...inside, ...(body as object) },
    }))
    const result = await cli(create('aurora-labs'), teler.fetch)
    expect(result.stdout).toBe(`${innerId}\tDay cream\tinside Aurora Labs\n`)
    expect(teler.sent).toEqual([
      { method: 'GET', path: list, body: undefined },
      {
        method: 'POST',
        path: '/api/projects',
        body: {
          organizationId: orgId,
          name: 'Day cream',
          scope: 'personal',
          parentProjectId: clientId,
        },
      },
    ])
    const json = await cli(create(clientId, '--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toMatchObject({ project: { parentProjectId: clientId } })
  })

  it('creates nothing where projects cannot be inside projects', async () => {
    for (const [teler, code] of [
      [olderList(), 'PROJECT_NESTING_UNSUPPORTED'],
      [projects([aurora], undefined, 'plan'), 'PLAN_REQUIRED'],
      [projects([aurora], undefined, 'off'), 'PROJECT_NESTING_OFF'],
    ] as const) {
      const result = await cli(create(clientId, '--json'), teler.fetch)
      expect([result.exitCode, errorOf(result.stderr).code]).toEqual([1, code])
      expect(errorOf(result.stderr).hint).toBeString()
      expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
    }
  })

  it('needs a project the person can see, as an ID or slug', async () => {
    const teler = projects([aurora])
    const missing = await cli(create('nope', '--json'), teler.fetch)
    expect(errorOf(missing.stderr)).toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      message: 'No project you can see is nope.',
    })
    const malformed = await cli(create('Not A Slug'), teler.fetch)
    expect([malformed.exitCode, malformed.stderr]).toEqual([
      2,
      expect.stringContaining('--inside: must be a project ID (prj_…) or slug'),
    ])
    expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
  })

  it('refuses --personal inside a project shared with the organization', async () => {
    const teler = projects([aurora])
    const result = await cli(create(clientId, '--personal'), teler.fetch)
    expect([result.exitCode, result.stderr]).toEqual([
      2,
      expect.stringContaining('leave out --personal'),
    ])
    expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
  })

  it('says so when the server created it somewhere else', async () => {
    const teler = projects([aurora], () => ({ project: dayCream }))
    const result = await cli(create(clientId, '--json'), teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'PROJECT_NOT_INSIDE',
      hint: expect.stringContaining(`teler project put-inside ${innerId} ${clientId} --yes`),
    })
  })

  it('with --if-missing returns only a project that is inside the same one', async () => {
    const teler = projects([aurora, dayCream, { ...inside, id: otherId }])
    const found = await cli(create(clientId, '--if-missing', '--json'), teler.fetch)
    expect(JSON.parse(found.stdout)).toMatchObject({ project: { id: otherId }, created: false })
    expect(requests(teler.sent)).toEqual([`GET ${list}`])

    const outside = projects(
      [aurora, nimbus, dayCream, { ...inside, parentProjectId: otherId }],
      () => ({
        project: inside,
      })
    )
    const made = await cli(create(clientId, '--if-missing', '--json'), outside.fetch)
    expect(JSON.parse(made.stdout)).toMatchObject({ project: { id: innerId }, created: true })
    expect(requests(outside.sent)).toEqual([`GET ${list}`, 'POST /api/projects'])
  })

  it('without --inside, --if-missing prefers the project that is inside no other', async () => {
    const teler = projects([aurora, { ...inside, id: otherId }, dayCream])
    const result = await cli(['project', 'create', 'Day cream', '--if-missing'], teler.fetch)
    expect(result.stdout).toStartWith(`${innerId}\tDay cream\n`)
    const only = projects([aurora, inside])
    const nested = await cli(['project', 'create', 'Day cream', '--if-missing'], only.fetch)
    expect(nested.stdout).toBe(`${innerId}\tDay cream\tinside Aurora Labs\n`)
  })
})

const preview = {
  gains: { files: 3, connections: 1, folders: 1, memories: 2, knowledge: 1 },
  gives: { files: 0, connections: 0, folders: 0 },
}
const previewPath = `/api/projects/${innerId}/inside-preview?parentProjectId=${clientId}`

describe('teler project put-inside', () => {
  const put = (...args: string[]) => ['project', 'put-inside', 'day-cream', 'aurora-labs', ...args]

  it('shows what each will read and changes nothing without --yes', async () => {
    const teler = projects([aurora, dayCream], () => preview)
    const result = await cli(put(), teler.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(
      [
        'Put Day cream inside Aurora Labs?',
        'Its chats will also read 3 Files, 1 folder, 1 connection, 2 of your memories and 1 Knowledge entry from Aurora Labs, and what is added there later.',
        'Chats in Aurora Labs will also read what is added to Day cream later.',
        `Nothing has changed. To do it: teler project put-inside ${innerId} ${clientId} --yes`,
        '',
      ].join('\n')
    )
    expect(requests(teler.sent)).toEqual([`GET ${list}`, `GET ${previewPath}`])
    const json = await cli(put('--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({
      project: { id: innerId, name: 'Day cream' },
      client: { id: clientId, name: 'Aurora Labs' },
      leaves: null,
      preview,
      changed: false,
    })
  })

  it('names the project it would leave, and repeats --org in the command it suggests', async () => {
    const teler = projects(
      [aurora, nimbus, { ...dayCream, parentProjectId: otherId }],
      () => preview
    )
    const result = await cli(put('--org', orgId), teler.fetch)
    expect(result.stdout).toContain(
      'It leaves Nimbus: neither reads what is in the other any more.\n'
    )
    expect(result.stdout).toEndWith(`${innerId} ${clientId} --yes --org ${orgId}\n`)
    const json = await cli(put('--json'), teler.fetch)
    expect(JSON.parse(json.stdout).leaves).toEqual({ id: otherId, name: 'Nimbus' })
  })

  it('explains it in general words when an older server keeps the preview from the CLI', async () => {
    for (const refused of [{ error: 'Forbidden' }, { error: 'Forbidden', code: 'FORBIDDEN' }]) {
      const teler = projects([aurora, dayCream], () => Response.json(refused, { status: 403 }))
      const result = await cli(put(), teler.fetch)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        'Its chats will also read the Files, connections, Knowledge and your memories in Aurora Labs.\n'
      )
      expect(result.stdout).toContain(
        'Chats in Aurora Labs will also read the Files and connections in Day cream.\n'
      )
      expect(result.stdout).toContain('Nothing has changed.')
      const json = await cli(put('--json'), teler.fetch)
      expect(JSON.parse(json.stdout)).toMatchObject({ preview: null, changed: false })
      expect(teler.sent.every(({ method }) => method === 'GET')).toBe(true)
    }
  })

  it('puts it inside with --yes and says so from the answer', async () => {
    const teler = projects([aurora, dayCream], () => ({ project: inside }))
    const result = await cli(put('--yes'), teler.fetch)
    expect(result.stdout).toBe(
      `${innerId} is now inside Aurora Labs. \`teler project take-out ${innerId}\` takes it out again.\n`
    )
    expect(teler.sent.at(-1)).toEqual({
      method: 'PATCH',
      path: `/api/projects/${innerId}`,
      body: { parentProjectId: clientId },
    })
    const json = await cli(put('--yes', '--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ project: inside, changed: true })

    const ignored = projects([aurora, dayCream], () => ({ project: dayCream }))
    const failed = await cli(put('--yes', '--json'), ignored.fetch)
    expect(errorOf(failed.stderr)).toMatchObject({ code: 'PROJECT_NOT_INSIDE' })
  })

  it('changes nothing when it is already there', async () => {
    const teler = projects([aurora, inside])
    for (const flags of [[], ['--yes']]) {
      const result = await cli(put(...flags), teler.fetch)
      expect(result.stdout).toBe(`${innerId} is already inside Aurora Labs.\n`)
    }
    const json = await cli(put('--yes', '--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ project: inside, changed: false })
    expect(teler.sent.every(({ path }) => path === list)).toBe(true)
  })

  it('says which of the two projects is not there, and never puts one inside itself', async () => {
    const teler = projects([aurora])
    const missing = await cli(put('--yes', '--json'), teler.fetch)
    expect(errorOf(missing.stderr)).toMatchObject({
      code: 'PROJECT_NOT_FOUND',
      message: 'No project you can see is day-cream.',
    })
    const itself = await cli(
      ['project', 'put-inside', clientId, 'aurora-labs', '--yes'],
      teler.fetch
    )
    expect(itself.exitCode).toBe(2)
    for (const args of [
      ['put-inside', clientId],
      ['put-inside', 'Not A Slug', clientId],
    ])
      expect((await cli(['project', ...args], teler.fetch)).exitCode).toBe(2)
    expect(requests(teler.sent)).toEqual([`GET ${list}`, `GET ${list}`])
  })

  it('asks for nothing where projects cannot be inside projects', async () => {
    for (const teler of [olderList(), projects([aurora, dayCream], undefined, 'off')]) {
      const result = await cli(put('--yes'), teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
    }
  })

  it('says why a project cannot go there, before and after --yes', async () => {
    for (const [status, code, words] of [
      [
        409,
        'PROJECT_NESTING_OFF',
        'Projects inside projects are not available in this organization',
      ],
      [403, 'PLAN_REQUIRED', 'plan does not include projects inside projects'],
      [403, 'ADMIN_REQUIRED', 'Only an owner or admin'],
      [404, 'PROJECT_NOT_FOUND', 'no longer among those you can see'],
      [409, 'PROJECT_IMMUTABLE', 'General and the sample project stay on their own.'],
      [409, 'PROJECT_CANNOT_HOLD', 'cannot hold others'],
      [409, 'PROJECT_HAS_INSIDE', 'has projects inside it, archived ones included'],
      [409, 'PROJECT_HAS_PEOPLE', 'People from outside the organization are invited'],
      [409, 'PROJECT_OWNERS_DIFFER', 'only yours, or both shared with the organization'],
      [409, 'KNOWLEDGE_RUN_CEILING_REACHED', 'more Knowledge entries than one chat can use'],
    ] as const) {
      const teler = projects([aurora, dayCream], () => refusal(status, code))
      for (const flags of [[], ['--yes']]) {
        const result = await cli(put(...flags), teler.fetch)
        expect([code, result.exitCode]).toEqual([code, 1])
        expect(result.stderr).toContain(words)
        expect(result.stderr).not.toContain('Server words')
      }
    }
  })
})

describe('teler project take-out', () => {
  it('takes a project out and says what stops being read', async () => {
    const teler = projects([aurora, inside], () => ({ project: dayCream }), 'plan')
    const result = await cli(['project', 'take-out', 'day-cream'], teler.fetch)
    expect(result.stdout).toBe(
      `${innerId} is no longer inside Aurora Labs. Its chats stop reading what is in Aurora Labs, and chats there stop reading it.\n`
    )
    expect(teler.sent.at(-1)).toEqual({
      method: 'PATCH',
      path: `/api/projects/${innerId}`,
      body: { parentProjectId: null },
    })
    const json = await cli(['project', 'take-out', innerId, '--json'], teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ project: dayCream, changed: true })
  })

  it('changes nothing for a project that is inside no other, or on an older server', async () => {
    const teler = projects([aurora, dayCream])
    const result = await cli(['project', 'take-out', innerId], teler.fetch)
    expect(result.stdout).toBe(`${innerId} is not inside another project.\n`)
    expect(requests(teler.sent)).toEqual([`GET ${list}`])
    const old = olderList()
    const refused = await cli(['project', 'take-out', innerId, '--json'], old.fetch)
    expect(errorOf(refused.stderr)).toMatchObject({ code: 'PROJECT_NESTING_UNSUPPORTED' })
  })

  it('does not say it is out when the answer says otherwise', async () => {
    const teler = projects([aurora, inside], () => ({ project: inside }))
    const result = await cli(['project', 'take-out', innerId, '--json'], teler.fetch)
    expect(errorOf(result.stderr)).toMatchObject({ code: 'PROJECT_NOT_TAKEN_OUT' })
  })
})

describe('teler project reads', () => {
  const reads = {
    own: { files: 3, connections: 1 },
    client: { id: clientId, name: 'Aurora Labs', files: 1, connections: 0 },
    inside: [],
    everyProject: { files: 0, connections: 2 },
  }

  it('counts what a chat there reads, by where it comes from', async () => {
    const teler = server(() => reads)
    const result = await cli(['project', 'reads', innerId], teler.fetch)
    expect(result.stdout).toBe(
      [
        '3 Files\t1 connection\tin this project',
        `1 File\t0 connections\tin Aurora Labs (${clientId}), which it is inside`,
        '0 Files\t2 connections\tused in every project',
        '',
      ].join('\n')
    )
    expect(requests(teler.sent)).toEqual([`GET /api/projects/${innerId}/reads`])
    const json = await cli(['project', 'reads', innerId, '--json'], teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual(reads)

    const holder = {
      ...reads,
      client: null,
      inside: [{ ...reads.client, id: innerId, name: 'A\nB' }],
    }
    const held = await cli(['project', 'reads', clientId], server(() => holder).fetch)
    expect(held.stdout).toContain(`1 File\t0 connections\tin A\\x0aB (${innerId}), inside it\n`)
  })

  it('says when an older server keeps it from the CLI, and only then', async () => {
    const older = server(() => Response.json({ error: 'Forbidden' }, { status: 403 }))
    const refused = await cli(['project', 'reads', innerId], older.fetch)
    expect(refused.stderr).toContain('This Teler server does not let the CLI do this yet.')
    expect(refused.stderr).toContain('Use the Teler app.')
    const managed = server(() =>
      Response.json(
        { error: 'Blocked', code: 'FORBIDDEN', details: { reason: 'POLICY_BLOCKED' } },
        { status: 403 }
      )
    )
    const blocked = await cli(['project', 'reads', innerId], managed.fetch)
    expect(blocked.stderr).not.toContain('does not let the CLI')
    expect(blocked.stderr).toContain('POLICY_BLOCKED')
  })
})

describe('archiving and restoring a project with others inside', () => {
  const along = [
    { id: innerId, name: 'Day cream' },
    { id: otherId, name: 'Night\tcream' },
  ]

  it('names the projects that went along', async () => {
    const teler = server(() => ({ project: aurora, inside: along }))
    const archived = await cli(['project', 'archive', clientId], teler.fetch)
    expect(archived.stdout).toBe(
      `Archived ${clientId}; its chats and Files are kept. \`teler project restore ${clientId}\` brings it back.\n` +
        `Archived with it: Day cream, Night\\x09cream.\n`
    )
    const restored = await cli(['project', 'restore', clientId], teler.fetch)
    expect(restored.stdout).toBe(
      `Restored ${clientId}.\nRestored with it: Day cream, Night\\x09cream.\n`
    )
  })

  it('says to restore the project it is inside first', async () => {
    const teler = server(() => refusal(409, 'PROJECT_CLIENT_ARCHIVED'))
    const result = await cli(['project', 'restore', innerId], teler.fetch)
    expect(result.stderr).toContain(
      'The project it is inside is archived too; restore that one first.'
    )
    expect(result.stderr).toContain('teler project list --archived')
  })
})

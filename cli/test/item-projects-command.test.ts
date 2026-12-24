import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix, type Sent } from './housekeeping.test-support'

const id = (prefix: string, last = '3') => `${prefix}_${suffix.slice(0, -1)}${last}`
const fileId = id('doc')
const folderId = id('doc', '4')
const connectorId = id('conn')
const sales = id('prj', '1')
const ops = id('prj', '2')
const site = id('prj', '5')
const fileProjects = `/api/documents/${fileId}/projects`
const folderProjects = '/api/documents/folders/projects'

const placed = (project: string, name: string, over: object = {}) => ({
  id: project,
  name,
  scope: 'organization',
  isDefault: false,
  direct: true,
  inherited: false,
  throughConnection: false,
  mayRemove: true,
  ...over,
})
const reach = (over: object = {}) => ({
  projects: [placed(sales, 'Sales'), placed(ops, 'Ops')],
  everyProject: false,
  everyProjectRefusal: null,
  mayClear: true,
  mayChooseProjects: true,
  decidingFolder: null,
  decidedByConnection: false,
  ...over,
})
const leaf = {
  name: 'q3.csv',
  kind: 'table',
  type: 'tabular-csv',
  fileId,
  documentId: fileId,
  version: 1,
  scope: 'organization',
}
const folder = { name: 'reports', kind: 'folder', children: [] }
const calls = (sent: Sent[]) => sent.map(({ method, path }) => `${method} ${path.split('?')[0]}`)
const puts = (sent: Sent[]) => sent.filter(({ method }) => method === 'PUT')
const forbidden = (body: object) =>
  Response.json({ error: 'Server words', ...body }, { status: 403 })

describe('teler files projects', () => {
  it('lists the projects a File is in and how, by its ID', async () => {
    const teler = server(() =>
      reach({
        projects: [
          placed(sales, 'Sales\u001b[31m', { mayRemove: false }),
          placed(ops, 'Ops', { direct: false, inherited: true, mayRemove: false }),
          placed(site, 'Site', { inherited: true, throughConnection: true }),
        ],
      })
    )
    const result = await cli(['files', 'projects', fileId], teler.fetch)
    expect(result.stdout).toBe(
      'Used in 3 projects you can see:\n' +
        `${sales}\tSales\\x1b[31m\tput there\tyou cannot take it out\n` +
        `${ops}\tOps\tthrough its folder\n` +
        `${site}\tSite\tput there, and through its connection\n`
    )
    expect(teler.sent).toEqual([{ method: 'GET', path: fileProjects, body: undefined }])
  })

  it('says when every project uses it, and what decides that', async () => {
    for (const [answer, words] of [
      [reach({ everyProject: true, projects: [] }), 'Used in every project, now and later.\n'],
      [
        reach({ everyProject: true, projects: [placed(sales, 'Sales')] }),
        `Used in every project, now and later.\nAlso put in 1 project you can see:\n${sales}\tSales\tput there\n`,
      ],
      [
        reach({ projects: [], decidingFolder: { id: folderId, name: 'Shared\u0007' } }),
        `Used in every project, through its folder Shared\\x07 (${folderId}).\n`,
      ],
      [
        reach({ projects: [], decidedByConnection: true }),
        'Used in every project, through the connection that imported it.\n',
      ],
      [reach({ projects: [] }), 'Not in any project you can see.\n'],
    ] as const) {
      const teler = server(() => answer)
      expect((await cli(['files', 'projects', fileId], teler.fetch)).stdout).toBe(words)
    }
  })

  it('names a File by its path, and a folder by its place', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/files/tree')
        ? { path: '/organization/2026', children: [leaf, folder] }
        : reach()
    )
    await cli(['files', 'projects', '/organization/2026/q3.csv'], teler.fetch)
    await cli(['files', 'projects', '/organization/2026/reports/', '--json'], teler.fetch)
    expect(calls(teler.sent)).toEqual([
      'GET /api/files/tree',
      `GET ${fileProjects}`,
      'GET /api/files/tree',
      `GET ${folderProjects}`,
    ])
    const query = new URLSearchParams(teler.sent[3]?.path.split('?')[1])
    expect(Object.fromEntries(query)).toEqual({
      organizationId: orgId,
      scope: 'organization',
      path: '2026/reports',
    })
  })

  it("prints the server's answer with --json, and the project a managed organization needs", async () => {
    const teler = server(() => reach({ later: 1 }))
    const result = await cli(
      ['files', 'projects', fileId, '--project', sales, '--json'],
      teler.fetch
    )
    expect(JSON.parse(result.stdout)).toEqual({ id: fileId, ...reach({ later: 1 }) })
    expect(teler.sent[0]?.path).toBe(`${fileProjects}?projectId=${sales}`)
  })

  it('asks for --yes before every project may read an item, and sends nothing', async () => {
    const teler = server(() => reach({ everyProject: true }))
    const result = await cli(['files', 'projects', fileId, '--every-project'], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe(
      `teler: Chats, Agents and pages in every project, and in ones created later, will be able to read ${fileId} (for a folder, everything in it, now and later). Who can open it does not change.\n` +
        'hint: Run it again with --yes to confirm.\n'
    )
    expect(teler.sent).toEqual([])
  })

  it('uses an item in every project with --yes, and says so from the answer', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/files/tree')
        ? { path: '/personal', children: [folder] }
        : reach({ everyProject: true, projects: [] })
    )
    const byId = await cli(['files', 'projects', fileId, '--every-project', '--yes'], teler.fetch)
    expect(byId.stdout).toBe('Used in every project, now and later.\n')
    await cli(['files', 'projects', '/personal/reports', '--every-project', '--yes'], teler.fetch)
    expect(puts(teler.sent)).toEqual([
      { method: 'PUT', path: fileProjects, body: { everyProject: true } },
      {
        method: 'PUT',
        path: folderProjects,
        body: { organizationId: orgId, scope: 'personal', path: 'reports', everyProject: true },
      },
    ])
  })

  it('does not claim every project when the answer does not say so', async () => {
    const teler = server(() => reach({ projects: [] }))
    const result = await cli(['files', 'projects', fileId, '--every-project', '--yes'], teler.fetch)
    expect(result.stdout).toBe('Not in any project you can see.\n')
  })

  it('sends the project of --project with the change too, beside the same body', async () => {
    const path = `/api/connector/${connectorId}/projects`
    for (const [argv, route, place] of [
      [['files', 'projects', fileId], fileProjects, {}],
      [['connector', 'projects', connectorId], path, {}],
      [
        ['files', 'projects', '/personal/reports'],
        folderProjects,
        { organizationId: orgId, scope: 'personal', path: 'reports' },
      ],
    ] as const) {
      const teler = server((sent) =>
        sent.path.startsWith('/api/files/tree')
          ? { path: '/personal', children: [folder] }
          : reach()
      )
      for (const project of [[], ['--project', sales]]) {
        await cli([...argv, ...project, '--only', `${sales},${ops}`], teler.fetch)
        await cli([...argv, ...project, '--every-project', '--yes'], teler.fetch)
      }
      const only = { ...place, projectIds: [sales, ops] }
      const every = { ...place, everyProject: true }
      expect(puts(teler.sent)).toEqual([
        { method: 'PUT', path: route, body: only },
        { method: 'PUT', path: route, body: every },
        { method: 'PUT', path: `${route}?projectId=${sales}`, body: only },
        { method: 'PUT', path: `${route}?projectId=${sales}`, body: every },
      ])
    }
  })

  it("says who chooses in a managed organization, before asking to confirm a member's change", async () => {
    const teler = server(({ path, method }) =>
      path.startsWith('/api/files/tree')
        ? { path: '/organization', children: [folder] }
        : method === 'PUT'
          ? refusal(404, 'NOT_FOUND')
          : reach({ mayChooseProjects: false, everyProjectRefusal: 'owner_or_admin' })
    )
    for (const item of [
      ['files', 'projects', fileId],
      ['files', 'projects', '/organization/reports'],
      ['connector', 'projects', connectorId],
    ])
      for (const change of [
        ['--only', sales],
        ['--every-project', '--yes'],
      ]) {
        const result = await cli([...item, '--project', sales, ...change], teler.fetch)
        expect(result.exitCode).toBe(1)
        expect(result.stderr).toBe(
          'teler: Your organization manages who works in each project, so only its owners and admins choose in which projects an item is used.\n'
        )
      }
    expect(puts(teler.sent)).toEqual([])
    const read = await cli(['files', 'projects', fileId, '--project', sales], teler.fetch)
    expect(read.stdout).toStartWith('Used in 2 projects you can see:\n')
  })

  it('leaves the choice to a server that does not say who may choose', async () => {
    const { mayChooseProjects: _, ...silent } = reach()
    const teler = server(() => silent)
    const argv = ['files', 'projects', fileId, '--only', `${sales},${ops}`, '--json']
    const result = await cli(argv, teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual({
      id: fileId,
      ...silent,
      noLongerIn: [],
      stillIn: [],
    })
    expect(puts(teler.sent)).toHaveLength(1)
  })

  it('only adds a project without asking, by ID or slug', async () => {
    const teler = server(({ method, path }) =>
      path.startsWith('/api/projects?')
        ? {
            projects: [
              {
                id: site,
                slug: 'site',
                name: 'Site',
                description: null,
                scope: 'organization',
                isDefault: false,
                isArchived: false,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }
        : method === 'PUT'
          ? reach({ projects: [placed(sales, 'Sales'), placed(ops, 'Ops'), placed(site, 'Site')] })
          : reach()
    )
    const result = await cli(
      ['files', 'projects', fileId, '--only', `${sales}, ${ops},site,${sales}`],
      teler.fetch
    )
    expect(result.stdout).toStartWith('Used in 3 projects you can see:\n')
    expect(result.stdout).not.toContain('Still in')
    expect(calls(teler.sent)).toEqual([
      'GET /api/projects',
      `GET ${fileProjects}`,
      `PUT ${fileProjects}`,
    ])
    expect(teler.sent[2]?.body).toEqual({ projectIds: [sales, ops, site] })
  })

  it('names what an item would leave, and changes nothing without --yes', async () => {
    const teler = server(() =>
      reach({
        everyProject: true,
        projects: [
          placed(sales, 'Sales'),
          placed(ops, 'Ops\u0007'),
          placed(site, 'Site', { mayRemove: false }),
        ],
      })
    )
    const result = await cli(['files', 'projects', fileId, '--only', sales], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe(
      `teler: This takes ${fileId} out of Ops\\x07 (${ops}), and stops using it in every project.\n` +
        'hint: Run it again with --yes to confirm.\n'
    )
    expect(puts(teler.sent)).toEqual([])
    const cleared = server(() => reach({ everyProject: true, projects: [] }))
    const onlyMark = await cli(['files', 'projects', fileId, '--only', sales], cleared.fetch)
    expect(onlyMark.stderr).toContain(`This stops using ${fileId} in every project.`)
    expect(puts(cleared.sent)).toEqual([])
  })

  it('does not say an item leaves a project that keeps it through its folder or connection', async () => {
    const held = [
      placed(ops, 'Ops', { inherited: true }),
      placed(site, 'Site\u0007', { inherited: true, throughConnection: true }),
    ]
    const stays =
      `${fileId} stays in Ops (${ops}), through its folder, and Site\\x07 (${site}), through its connection: ` +
      'this takes back only that it was also put there itself.\n' +
      'hint: Run it again with --yes to confirm.\n'
    for (const [over, words] of [
      [{ projects: held }, stays],
      [
        { projects: [placed(sales, 'Sales'), ...held] },
        `This takes ${fileId} out of Sales (${sales}). ${stays}`,
      ],
      [
        { projects: held, everyProject: true },
        `This stops using ${fileId} in every project. ${stays}`,
      ],
    ] as const) {
      const teler = server(() => reach(over))
      const added = id('prj', '6')
      const result = await cli(['files', 'projects', fileId, '--only', added], teler.fetch)
      expect([result.exitCode, result.stderr]).toEqual([1, `teler: ${words}`])
      expect(puts(teler.sent)).toEqual([])
    }
  })

  it('names the projects that still hold the item afterwards', async () => {
    const kept = reach({
      projects: [
        placed(sales, 'Sales'),
        placed(ops, 'Ops', { mayRemove: false }),
        placed(site, 'Site', { direct: false, inherited: true, mayRemove: false }),
      ],
    })
    const teler = server(({ method }) => (method === 'PUT' ? kept : reach()))
    const argv = ['files', 'projects', fileId, '--only', sales, '--yes']
    const result = await cli(argv, teler.fetch)
    expect(result.stdout).toEndWith(
      `Still in Ops (${ops}): you cannot take it out of that one.\n` +
        `Still in Site (${site}), through its folder.\n`
    )
    const json = JSON.parse((await cli([...argv, '--json'], teler.fetch)).stdout)
    expect(json).toEqual({
      id: fileId,
      ...kept,
      noLongerIn: [],
      stillIn: [
        { id: ops, name: 'Ops' },
        { id: site, name: 'Site' },
      ],
    })
  })

  it('says which folder decides, before asking to confirm anything', async () => {
    const teler = server(() => reach({ decidingFolder: { id: folderId, name: 'Shared' } }))
    const result = await cli(['files', 'projects', fileId, '--only', sales, '--yes'], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      `Its folder Shared (${folderId}) is used in every project, so this is too.`
    )
    expect(result.stderr).toContain(`teler files projects ${folderId} --only`)
    expect(puts(teler.sent)).toEqual([])
    const every = server(({ method }) =>
      method === 'PUT'
        ? refusal(409, 'DECIDED_BY_FOLDER')
        : reach({ decidingFolder: { id: folderId, name: 'Shared' } })
    )
    const argv = ['files', 'projects', fileId, '--every-project', '--yes']
    expect((await cli(argv, every.fetch)).stderr).toContain(`Its folder Shared (${folderId}) is`)
  })

  it('explains each refusal in its own words', async () => {
    for (const [response, words] of [
      [
        () => forbidden({ code: 'EVERY_PROJECT_FORBIDDEN', reason: 'owner_or_admin' }),
        'Only an owner or admin of the organization can change this for an item shared with it.',
      ],
      [
        () => forbidden({ code: 'EVERY_PROJECT_FORBIDDEN', reason: 'not_item_owner' }),
        'Only the owner of a private item can change this for it.',
      ],
      [
        () => forbidden({ code: 'EVERY_PROJECT_FORBIDDEN', reason: 'private_item_managed' }),
        'a private item cannot be used in every project',
      ],
      [
        () => forbidden({ code: 'EVERY_PROJECT_FORBIDDEN', reason: 'sample' }),
        "Teler's sample data stays in its sample project.",
      ],
      [
        () => forbidden({ code: 'EVERY_PROJECT_FORBIDDEN', reason: 'something_new' }),
        'You cannot change in which projects this is used.',
      ],
      [() => refusal(409, 'DECIDED_BY_FOLDER'), 'A folder it is in is used in every project'],
      [() => refusal(409, 'DECIDED_BY_CONNECTION'), 'The connection that imported it is used in'],
      [() => refusal(409, 'BEING_DELETED'), 'This is being deleted'],
      [() => refusal(404, 'FILE_NOT_FOUND'), 'This File was not found among those you can see.'],
      [() => refusal(404, 'PROJECT_NOT_FOUND'), 'One of these projects was not found'],
      [
        () => forbidden({ code: 'FORBIDDEN', details: { reason: 'ROLE_MISSING' } }),
        "Your organization's access rules do not let you do this.",
      ],
    ] as const) {
      const teler = server(({ method }) => (method === 'PUT' ? response() : reach()))
      const result = await cli(
        ['files', 'projects', fileId, '--every-project', '--yes'],
        teler.fetch
      )
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })

  it('says when an older server keeps this from the CLI', async () => {
    for (const body of [{}, { code: 'FORBIDDEN', requestId: 'req-1' }]) {
      const teler = server(() => forbidden(body))
      const result = await cli(['files', 'projects', fileId], teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        'teler: This Teler server does not let the CLI do this yet.\nhint: Use the Teler app.\n'
      )
    }
  })

  it('refuses unusable input before any request', async () => {
    const teler = server(() => reach())
    for (const argv of [
      ['files', 'projects'],
      ['files', 'projects', 'q3.csv'],
      ['files', 'projects', '/organization'],
      ['files', 'projects', fileId, '--every-project', '--only', sales],
      ['files', 'projects', fileId, '--only', ','],
      ['files', 'projects', fileId, '--only', 'Not A Slug'],
      ['files', 'projects', fileId, '--every-project=false'],
      ['connector', 'projects', fileId],
      ['connector', 'projects'],
    ])
      expect([argv, (await cli(argv, teler.fetch)).exitCode]).toEqual([argv, 2])
    expect(teler.sent).toEqual([])
  })
})

describe('teler connector projects', () => {
  const path = `/api/connector/${connectorId}/projects`

  it('reads and changes where a connection is used', async () => {
    const teler = server(({ method }) =>
      method === 'PUT' ? reach({ projects: [placed(sales, 'Sales')] }) : reach()
    )
    const read = await cli(['connector', 'projects', connectorId], teler.fetch)
    expect(read.stdout).toStartWith('Used in 2 projects you can see:\n')
    const only = ['connector', 'projects', connectorId, '--only', sales]
    expect((await cli(only, teler.fetch)).stderr).toContain(
      `This takes ${connectorId} out of Ops (${ops}).`
    )
    expect((await cli([...only, '--yes'], teler.fetch)).stdout).toBe(
      `Used in 1 project you can see:\n${sales}\tSales\tput there\nNo longer in Ops (${ops}).\n`
    )
    await cli(['connector', 'projects', connectorId, '--every-project', '--yes'], teler.fetch)
    expect(puts(teler.sent)).toEqual([
      { method: 'PUT', path, body: { projectIds: [sales] } },
      { method: 'PUT', path, body: { everyProject: true } },
    ])
  })

  it('says when the connection is not one the person can use', async () => {
    const teler = server(() => refusal(404, 'PROJECT_CONNECTOR_NOT_FOUND'))
    const result = await cli(['connector', 'projects', connectorId], teler.fetch)
    expect(result.stderr).toContain('This connection was not found among those you can use.')
  })
})

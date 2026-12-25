import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const projectId = `prj_${suffix}`
const fileId = `doc_${suffix}`
const connectorId = `conn_${suffix}`
const one = `/api/projects/${projectId}`
const project = {
  id: projectId,
  slug: 'reports',
  name: 'Reports',
  description: null,
  scope: 'organization',
  isDefault: false,
  isArchived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}
const list = `/api/projects?organizationId=${orgId}`

describe('teler project edit, archive and restore', () => {
  it('renames and describes a project named by ID or by slug', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/projects?') ? { projects: [project] } : { project }
    )
    const byId = await cli(['project', 'edit', projectId, '--name', 'Reports'], teler.fetch)
    expect(byId.stdout).toBe(`${projectId}\tReports\n`)
    await cli(['project', 'edit', 'reports', '--description', 'Monthly'], teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'PATCH', path: one, body: { name: 'Reports' } },
      { method: 'GET', path: list, body: undefined },
      { method: 'PATCH', path: one, body: { description: 'Monthly' } },
    ])
  })

  it('needs something to change and a project ID or slug', async () => {
    const teler = server(() => ({ project }))
    expect((await cli(['project', 'edit', projectId], teler.fetch)).exitCode).toBe(2)
    expect((await cli(['project', 'edit', 'reports'], teler.fetch)).exitCode).toBe(2)
    const bad = await cli(['project', 'edit', 'Not A Slug', '--name', 'x'], teler.fetch)
    expect([bad.exitCode, bad.stderr]).toEqual([
      2,
      'teler: Expected a project ID (prj_…) or slug; `teler project list` shows them\n',
    ])
    expect(teler.sent).toHaveLength(0)
  })

  it('says why a project cannot be changed', async () => {
    for (const [code, words] of [
      ['ADMIN_REQUIRED', 'Only an owner or admin of the organization can change a project'],
      ['PROJECT_IMMUTABLE', 'The General project cannot be changed or archived.'],
      ['PROJECT_NOT_FOUND', 'an archived one must be restored first'],
    ] as const) {
      const teler = server(() => refusal(code === 'PROJECT_NOT_FOUND' ? 404 : 403, code))
      const result = await cli(['project', 'archive', projectId], teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })

  it('archives a project and tells how to bring it back', async () => {
    const teler = server(() => ({ project: { ...project, isArchived: true } }))
    const result = await cli(['project', 'archive', projectId], teler.fetch)
    expect(result.stdout).toBe(
      `Archived ${projectId}; its chats and Files are kept. \`teler project restore ${projectId}\` brings it back.\n`
    )
    expect(teler.sent).toEqual([{ method: 'POST', path: `${one}/archive`, body: {} }])
  })

  it('lists archived projects and restores one by its ID only', async () => {
    const teler = server(({ path }) =>
      path.startsWith('/api/projects?')
        ? { projects: [{ ...project, isArchived: true }] }
        : { project }
    )
    const archived = await cli(['project', 'list', '--archived'], teler.fetch)
    expect(archived.stdout).toBe(`${projectId}\tReports\n`)
    const restored = await cli(['project', 'restore', projectId], teler.fetch)
    expect(restored.stdout).toBe(`Restored ${projectId}.\n`)
    const bySlug = await cli(['project', 'restore', 'reports'], teler.fetch)
    expect([bySlug.exitCode, bySlug.stderr]).toEqual([
      2,
      'teler: Expected a project ID (prj_…); `teler project list --archived` shows archived projects\n',
    ])
    expect(teler.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${list}&status=archived`,
      `POST ${one}/restore`,
    ])
  })

  it('says where to look when nothing archived has the ID to restore', async () => {
    const teler = server(() => refusal(404, 'PROJECT_NOT_FOUND'))
    const result = await cli(['project', 'restore', projectId], teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      'No archived project you can restore has this ID; `teler project list --archived` shows them.'
    )
  })

  it('says when no project is archived', async () => {
    const teler = server(() => ({ projects: [] }))
    const result = await cli(['project', 'list', '--archived'], teler.fetch)
    expect(result.stdout).toBe('No archived projects.\n')
  })
})

describe('teler project files and connectors', () => {
  it('lists the Files of a project and says when there are more', async () => {
    const teler = server(() => ({
      items: [
        { id: fileId, type: 'tabular-csv', path: 'sales/2026.csv' },
        { id: `doc_${'0'.repeat(26)}`, type: 'folder', path: 'sales' },
      ],
      total: 7,
    }))
    const result = await cli(['project', 'files', projectId, '--limit', '2'], teler.fetch)
    expect(result.stdout).toBe(
      `${fileId}\ttabular-csv\tsales/2026.csv\ndoc_${'0'.repeat(26)}\tfolder\tsales\n7 in all; raise --limit to see more.\n`
    )
    expect(teler.sent[0]?.path).toBe(`${one}/files?limit=2`)
    const none = server(() => ({ items: [], total: 0 }))
    expect((await cli(['project', 'files', projectId], none.fetch)).stdout).toBe(
      'No Files in this project.\n'
    )
  })

  it('lists the connections of a project', async () => {
    const teler = server(() => ({
      items: [{ id: connectorId, name: 'Warehouse', type: 'postgres', status: 'ready' }],
      total: 1,
    }))
    const result = await cli(['project', 'connectors', projectId], teler.fetch)
    expect(result.stdout).toBe(`${connectorId}\tpostgres\tready\tWarehouse\n`)
    expect(teler.sent[0]?.path).toBe(`${one}/connectors?limit=50`)
    const more = server(() => ({
      items: [{ id: connectorId, name: 'Warehouse', type: 'postgres', status: 'ready' }],
      total: 3,
    }))
    const first = await cli(['project', 'connectors', projectId, '--limit', '1'], more.fetch)
    expect(first.stdout).toContain('3 in all; raise --limit to see more.\n')
    const none = server(() => ({ items: [], total: 0 }))
    expect((await cli(['project', 'connectors', projectId], none.fetch)).stdout).toBe(
      'No connections in this project.\n'
    )
  })

  it('puts a File and a connection in a project and takes them out', async () => {
    const teler = server(({ method }) =>
      method === 'DELETE'
        ? new Response(null, { status: 204 })
        : method === 'GET'
          ? { items: [], total: 0 }
          : { associated: true }
    )
    const added = await cli(['project', 'add-file', projectId, fileId], teler.fetch)
    expect(added.stdout).toBe(`${fileId} is in project ${projectId}.\n`)
    const removed = await cli(['project', 'remove-file', projectId, fileId], teler.fetch)
    expect(removed.stdout).toBe(
      `${fileId} is no longer in project ${projectId}; it was not deleted.\n`
    )
    const json = await cli(
      ['project', 'add-connector', projectId, connectorId, '--json'],
      teler.fetch
    )
    expect(JSON.parse(json.stdout)).toEqual({ projectId, id: connectorId, inProject: true })
    await cli(['project', 'remove-connector', projectId, connectorId], teler.fetch)
    expect(teler.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST ${one}/files/${fileId}`,
      `DELETE ${one}/files/${fileId}`,
      `GET ${one}/files?limit=200&offset=0`,
      `POST ${one}/connectors/${connectorId}`,
      `DELETE ${one}/connectors/${connectorId}`,
      `GET ${one}/connectors?limit=200&offset=0`,
    ])
  })

  it('refuses the wrong kind of ID before any request, and explains a refusal', async () => {
    const teler = server(() => refusal(404, 'PROJECT_CONNECTOR_NOT_FOUND'))
    expect((await cli(['project', 'add-file', projectId, connectorId], teler.fetch)).exitCode).toBe(
      2
    )
    expect(
      (await cli(['project', 'remove-connector', projectId, fileId], teler.fetch)).exitCode
    ).toBe(2)
    expect(teler.sent).toHaveLength(0)
    const refused = await cli(['project', 'add-connector', projectId, connectorId], teler.fetch)
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain(
      'The project or the connection was not found among those you can use.'
    )
  })

  it('puts a folder in a project by its path, in the organization or in the person’s own Files', async () => {
    const teler = server(() => ({ associated: true, documentId: fileId }))
    const result = await cli(['project', 'add-folder', projectId, 'sales/2026'], teler.fetch)
    expect(result.stdout).toBe(`Folder ${fileId} is in project ${projectId}.\n`)
    await cli(['project', 'add-folder', projectId, 'notes', '--personal'], teler.fetch)
    expect(teler.sent.map(({ body }) => body)).toEqual([
      { scope: 'organization', path: 'sales/2026' },
      { scope: 'personal', path: 'notes' },
    ])
  })

  it('keeps an unknown project command a usage error', async () => {
    const teler = server(() => ({}))
    const result = await cli(['project', 'promote', projectId], teler.fetch)
    expect([result.exitCode, result.stderr]).toEqual([
      2,
      'teler: Unknown project command; `teler help` lists them.\n',
    ])
  })
})

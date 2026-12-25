import { describe, expect, it } from 'bun:test'
import { cli, refusal, server, suffix } from './housekeeping.test-support'

const projectId = `prj_${suffix}`
const clientId = `prj_${suffix.slice(0, -1)}1`
const siteId = `prj_${suffix.slice(0, -1)}2`
const fileId = `doc_${suffix}`
const connectorId = `conn_${suffix}`
const one = `/api/projects/${projectId}`
const parent = { kind: 'parent', project: { id: clientId, name: 'Acme\u0007' } }
const inside = {
  kind: 'inside',
  projects: [
    { id: siteId, name: 'Site A' },
    { id: clientId, name: 'Site B' },
  ],
}

/** A Teler that takes an item out and then lists what the project still has. */
function afterRemoval(kind: 'files' | 'connectors', pages: object[]) {
  let page = 0
  return server(({ method, path }) =>
    method === 'DELETE'
      ? new Response(null, { status: 204 })
      : path.startsWith(`${one}/${kind}?`)
        ? pages[page++]
        : refusal(500, 'UNEXPECTED')
  )
}
const item = (reach?: object) => ({ id: fileId, type: 'tabular-csv', path: 'a.csv', reach })
const remove = ['project', 'remove-file', projectId, fileId]

describe('teler project files and connectors: why an item is there', () => {
  it('says it for what nobody put in this project, and keeps it in --json', async () => {
    const items = [
      item({ kind: 'own' }),
      item({ kind: 'every_project' }),
      item(parent),
      item(inside),
      item({ kind: 'inside', projects: [{ id: siteId, name: 'Site A' }] }),
      item({ kind: 'later' }),
      item(),
    ]
    const teler = server(() => ({ items, total: items.length }))
    const line = `${fileId}\ttabular-csv\ta.csv`
    expect((await cli(['project', 'files', projectId], teler.fetch)).stdout).toBe(
      `${line}\n${line}\tused in every project\n${line}\tfrom Acme\\x07\n` +
        `${line}\tin Site A and 1 more\n${line}\tin Site A\n${line}\n${line}\n`
    )
    const json = await cli(['project', 'files', projectId, '--json'], teler.fetch)
    expect(JSON.parse(json.stdout).items).toEqual(JSON.parse(JSON.stringify(items)))
  })

  it('says it for a connection too', async () => {
    const connector = { id: connectorId, name: 'Warehouse', type: 'postgres', status: 'ready' }
    const teler = server(() => ({
      items: [{ ...connector, reach: { kind: 'every_project' } }],
      total: 1,
    }))
    expect((await cli(['project', 'connectors', projectId], teler.fetch)).stdout).toBe(
      `${connectorId}\tpostgres\tready\tWarehouse\tused in every project\n`
    )
  })
})

describe('teler project remove-file and remove-connector: what still holds an item', () => {
  it('says an item left only when the project no longer lists it', async () => {
    const teler = afterRemoval('files', [
      { items: [{ id: `doc_${'0'.repeat(26)}` }], total: 2 },
      { items: [{ id: `doc_${'1'.repeat(26)}` }], total: 2 },
    ])
    const result = await cli(remove, teler.fetch)
    expect(result.stdout).toBe(
      `${fileId} is no longer in project ${projectId}; it was not deleted.\n`
    )
    expect(teler.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `DELETE ${one}/files/${fileId}`,
      `GET ${one}/files?limit=200&offset=0`,
      `GET ${one}/files?limit=200&offset=1`,
    ])
  })

  it('says what still holds it', async () => {
    for (const [reach, words] of [
      [{ kind: 'every_project' }, 'it is used in every project'],
      [parent, `it is in Acme\\x07 (${clientId}), the client this project is inside`],
      [inside, `it is in Site A (${siteId}), Site B (${clientId}), inside this project`],
      [{ kind: 'own' }, 'a folder or a connection it belongs to is in this project'],
    ] as const) {
      const teler = afterRemoval('files', [{ items: [item(reach)], total: 1 }])
      const result = await cli(remove, teler.fetch)
      expect(result.stdout).toBe(`${fileId} is still in project ${projectId}: ${words}.\n`)
      const again = afterRemoval('files', [{ items: [item(reach)], total: 1 }])
      expect(JSON.parse((await cli([...remove, '--json'], again.fetch)).stdout)).toEqual({
        projectId,
        id: fileId,
        inProject: true,
        reach,
      })
    }
  })

  it('claims nothing when the project cannot be read again', async () => {
    const teler = server(({ method }) =>
      method === 'DELETE' ? new Response(null, { status: 204 }) : refusal(503, 'UNAVAILABLE')
    )
    const result = await cli(remove, teler.fetch)
    expect([result.exitCode, result.stdout]).toEqual([
      0,
      `Nobody has put ${fileId} in project ${projectId} itself any more; it was not deleted. \`teler project files ${projectId}\` shows whether something else keeps it there.\n`,
    ])
    const json = await cli([...remove, '--json'], teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ projectId, id: fileId, inProject: null })
  })

  it('stops reading a very large project after 10 pages', async () => {
    const page = { items: [{ id: `doc_${'0'.repeat(26)}` }], total: 90_000 }
    const teler = afterRemoval('files', Array<object>(20).fill(page))
    const result = await cli([...remove, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout).inProject).toBeNull()
    expect(teler.sent).toHaveLength(11)
  })

  it('explains a removal refused because every project uses the item', async () => {
    const teler = server(() => refusal(409, 'USED_IN_EVERY_PROJECT'))
    const file = await cli(remove, teler.fetch)
    expect(file.exitCode).toBe(1)
    expect(file.stderr).toContain(
      `${fileId} is in this project because it is used in every project; nobody put it in this one.`
    )
    expect(file.stderr).toContain(`teler files projects ${fileId}`)
    const connector = await cli(
      ['project', 'remove-connector', projectId, connectorId],
      teler.fetch
    )
    expect(connector.stderr).toContain(`teler connector projects ${connectorId}`)
  })

  it('names the project a refused item comes from', async () => {
    const teler = server(({ method }) =>
      method === 'DELETE'
        ? refusal(409, 'FROM_ANOTHER_PROJECT')
        : { items: [item(parent)], total: 1 }
    )
    const result = await cli(remove, teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(
      `${fileId} is in this project because it is in Acme\\x07 (${clientId}), the client this project is inside.`
    )
    expect(result.stderr).toContain(
      `hint: Take it out there: \`teler project remove-file ${clientId} ${fileId}\`.`
    )
    expect(result.stderr).toContain('code: FROM_ANOTHER_PROJECT')
    const unread = server(({ method }) =>
      method === 'DELETE' ? refusal(409, 'FROM_ANOTHER_PROJECT') : refusal(503, 'UNAVAILABLE')
    )
    expect((await cli(remove, unread.fetch)).stderr).toContain(
      'because the client it is inside, or a project inside it, has it'
    )
  })

  it("says an organization's access rules decide what is in a project", async () => {
    const teler = server(() =>
      Response.json(
        { error: 'Server words', code: 'FORBIDDEN', details: { reason: 'ROLE_MISSING' } },
        { status: 403 }
      )
    )
    const result = await cli(['project', 'add-file', projectId, fileId], teler.fetch)
    expect(result.stderr).toContain('only an owner or admin can do this')
  })
})

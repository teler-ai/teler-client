import { describe, expect, it } from 'bun:test'
import { TelerApiClient } from '../src/api'
import type { Output } from '../src/chats'
import { runDataCommand } from '../src/data-command'
import { UsageError } from '../src/errors'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const organizationId = `org_${suffix}`

function projectId(letter: string): string {
  return `prj_${suffix.slice(0, -1)}${letter}`
}

function project(id: string, name: string, scope: 'organization' | 'personal' = 'organization') {
  return {
    id,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    name,
    description: null,
    scope,
    isDefault: false,
    isArchived: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  }
}

function mockClient(responses: unknown[]) {
  const requests: { path: string; method: string; body: string | null }[] = []
  const client = new TelerApiClient(
    new URL('https://app.teler.example'),
    undefined,
    async (url, init) => {
      requests.push({
        path: new URL(url).pathname + new URL(url).search,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : null,
      })
      return Response.json(responses.shift())
    }
  )
  return { client, requests }
}

function output(json = true) {
  let text = ''
  const target: Output = {
    json,
    metadataOnly: false,
    write: (value) => {
      text += value
    },
  }
  return { target, text: () => text }
}

describe('project create --if-missing', () => {
  it('returns the existing project of the same name and scope without creating one', async () => {
    const existing = project(projectId('a'), 'Acme sales')
    const { client, requests } = mockClient([
      {
        projects: [
          project(projectId('b'), 'Acme sales', 'personal'),
          project(projectId('c'), 'Acme sales team'),
          existing,
        ],
      },
    ])
    const sink = output()

    await runDataCommand(
      'project',
      'create',
      ['  Acme sales ', '--if-missing', '--org', organizationId],
      client,
      sink.target
    )

    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET /api/projects?organizationId=${organizationId}`,
    ])
    expect(JSON.parse(sink.text())).toEqual({ project: existing, created: false })
  })

  it('creates the project and reports created when none matches', async () => {
    const created = project(projectId('d'), 'Acme sales', 'personal')
    const { client, requests } = mockClient([
      { projects: [project(projectId('a'), 'Acme sales')] },
      { project: created },
    ])
    const sink = output()

    await runDataCommand(
      'project',
      'create',
      ['Acme sales', '--personal', '--if-missing', '--org', organizationId],
      client,
      sink.target
    )

    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET /api/projects?organizationId=${organizationId}`,
      'POST /api/projects',
    ])
    expect(JSON.parse(requests[1]?.body ?? '{}')).toEqual({
      organizationId,
      name: 'Acme sales',
      scope: 'personal',
    })
    expect(JSON.parse(sink.text())).toEqual({ project: created, created: true })
  })

  it('does not match an archived project or a name that differs in case', async () => {
    const created = project(projectId('d'), 'Acme sales')
    const { client, requests } = mockClient([
      {
        projects: [
          { ...project(projectId('a'), 'Acme sales'), isArchived: true },
          project(projectId('b'), 'acme sales'),
        ],
      },
      { project: created },
    ])

    await runDataCommand(
      'project',
      'create',
      ['Acme sales', '--if-missing', '--org', organizationId],
      client,
      output().target
    )

    expect(requests.map((request) => request.method)).toEqual(['GET', 'POST'])
  })

  it('names the first of several matches in human output only', async () => {
    const first = project(projectId('a'), 'Acme sales')
    const { client } = mockClient([
      { projects: [first, project(projectId('b'), 'Acme sales')] },
      { projects: [first, project(projectId('b'), 'Acme sales')] },
    ])
    const human = output(false)
    const json = output(true)
    const args = ['Acme sales', '--if-missing', '--org', organizationId]

    await runDataCommand('project', 'create', [...args], client, human.target)
    await runDataCommand('project', 'create', [...args], client, json.target)

    expect(human.text()).toBe(
      `${first.id}\tAcme sales\n2 projects have this name; showing the first.\n`
    )
    expect(JSON.parse(json.text())).toEqual({ project: first, created: false })
  })

  it('prints the created project line as before when it creates', async () => {
    const created = project(projectId('d'), 'Acme sales')
    const { client } = mockClient([{ projects: [] }, { project: created }])
    const sink = output(false)

    await runDataCommand(
      'project',
      'create',
      ['Acme sales', '--if-missing', '--org', organizationId],
      client,
      sink.target
    )

    expect(sink.text()).toBe(`${created.id}\tAcme sales\n`)
  })

  it('leaves create without the flag unchanged: no list request and no created field', async () => {
    const created = project(projectId('d'), 'Acme sales')
    const { client, requests } = mockClient([{ project: created }])
    const sink = output()

    await runDataCommand(
      'project',
      'create',
      ['Acme sales', '--org', organizationId],
      client,
      sink.target
    )

    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /api/projects',
    ])
    expect(JSON.parse(sink.text())).toEqual({ project: created })
  })

  it('rejects unknown options', async () => {
    const { client } = mockClient([])
    await expect(
      runDataCommand('project', 'create', ['Acme', '--if-absent'], client, output().target)
    ).rejects.toThrow(UsageError)
  })
})

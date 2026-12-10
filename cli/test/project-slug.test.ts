import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const org = `org_${suffix}`
const projectId = `prj_${suffix}`
const otherProjectId = `prj_01m2k72d22fqe8ww472ycs3px4`
const agentId = `agent_${suffix}`
const scheduleId = `sched_${suffix}`
const fileId = `doc_${suffix}`
const key = 'key-0123456789-abcdef'
const slug = 'business-logic'
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }
const now = '2026-10-02T12:00:00.000Z'

const project = (id: string, projectSlug: string) => ({
  id,
  slug: projectSlug,
  name: 'Business logic',
  description: null,
  scope: 'organization',
  isDefault: false,
  isArchived: false,
  createdAt: now,
  updatedAt: now,
})

interface Sent {
  method: string
  path: string
  query: URLSearchParams
  body: unknown
}

/** A fake Teler API: the active organization, the visible projects, and any route a test adds. */
function api(
  projects: unknown[] = [project(projectId, slug)],
  routes: Record<string, () => Response> = {}
) {
  const sent: Sent[] = []
  const handlers: Record<string, () => Response> = {
    'GET /api/teler-cli/me': () => Response.json({ activeOrganizationId: org }),
    'GET /api/projects': () => Response.json({ projects }),
    ...routes,
  }
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const method = init?.method ?? 'GET'
    sent.push({
      method,
      path: parsed.pathname,
      query: parsed.searchParams,
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    })
    const route = handlers[`${method} ${parsed.pathname}`]
    return route ? route() : Response.json({ code: 'NOT_FOUND' }, { status: 404 })
  }
  const find = (method: string, path: string) =>
    sent.find((request) => request.method === method && request.path === path)
  return { fetch, sent, find }
}

async function run(args: string[], fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  let stderr = ''
  const exitCode = await main(args, {
    env,
    fetch,
    writeOut: () => undefined,
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, stderr }
}

describe('--project takes a project slug as well as an ID', () => {
  it('resolves it for data list and data describe, asking only for the organization’s projects', async () => {
    const list = api()
    await run(['data', 'list', '--project', slug], list.fetch)
    expect(list.find('GET', '/api/projects')?.query.get('organizationId')).toBe(org)
    expect(list.find('GET', '/api/data/tables')?.query.get('projectId')).toBe(projectId)

    const describeTable = api()
    await run(['data', 'describe', 'sales', '--project', slug, '--org', org], describeTable.fetch)
    expect(describeTable.sent.map((request) => request.path)).not.toContain('/api/teler-cli/me')
    expect(describeTable.find('GET', '/api/data/describe')?.query.get('projectId')).toBe(projectId)
  })

  it('lets an ID through without looking anything up', async () => {
    const server = api()
    await run(['data', 'list', '--project', projectId], server.fetch)
    expect(server.find('GET', '/api/projects')).toBeUndefined()
    expect(server.find('GET', '/api/data/tables')?.query.get('projectId')).toBe(projectId)
  })

  it('names the slug when no visible project has it, and sends no data request', async () => {
    const server = api([project(otherProjectId, 'sales')])
    const result = await run(['data', 'list', '--project', slug], server.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(`No project you can see has the slug ${slug}.`)
    expect(server.find('GET', '/api/data/tables')).toBeUndefined()
  })

  it('asks for the ID when two projects share the slug', async () => {
    const server = api([project(projectId, slug), project(otherProjectId, slug)])
    const result = await run(['data', 'list', '--project', slug], server.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(`More than one project has the slug ${slug}.`)
    expect(server.find('GET', '/api/data/tables')).toBeUndefined()
  })

  it('refuses a value that is neither an ID nor a slug before any request', async () => {
    const server = api()
    const result = await run(['data', 'list', '--project', 'Not A Slug'], server.fetch)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('--project must be a project ID (prj_…) or slug')
    expect(server.sent).toEqual([])
  })

  it('resolves it for run python', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teler-slug-'))
    try {
      const file = join(directory, 'task.py')
      await writeFile(file, 'print(1)\n')
      const server = api()
      await run(
        [
          ...['run', 'python', '--file', file, '--project', slug, '--max-credits', '1'],
          ...['--idempotency-key', key],
        ],
        server.fetch
      )
      expect(server.find('POST', '/api/runs/preflight')?.body).toMatchObject({ projectId })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('resolves it for dashboard create and for dashboard and post lists', async () => {
    const create = api()
    await run(['dashboard', 'create', '--name', 'Sales', '--project', slug], create.fetch)
    expect(create.find('POST', '/api/dashboard')?.body).toMatchObject({ projectId })

    for (const group of ['dashboard', 'post']) {
      const list = api()
      await run([group, 'list', '--project', slug], list.fetch)
      expect(list.find('GET', `/api/${group}`)?.query.get('projectIds')).toBe(projectId)
    }
  })

  it('resolves it for dashboard templates', async () => {
    const server = api()
    await run(['dashboard', 'templates', '--project', slug], server.fetch)
    const request = server.sent.find((sent) => sent.path.endsWith('/templates'))
    expect(request?.query.get('projectId')).toBe(projectId)
  })

  it('resolves it for schedule create and update', async () => {
    const create = api()
    await run(
      [
        ...['schedule', 'create', '--org', org, '--agent', agentId, '--frequency', 'daily'],
        ...['--time-utc', '12:00', '--project', slug],
      ],
      create.fetch
    )
    expect(create.find('POST', '/api/schedule')?.body).toMatchObject({ projectId })

    const update = api()
    await run(['schedule', 'update', scheduleId, '--project', slug], update.fetch)
    expect(update.find('PATCH', `/api/schedule/${scheduleId}`)?.body).toEqual({ projectId })
  })

  it('resolves it for agent run, send --new and upload', async () => {
    const agent = api()
    await run(['agent', 'run', agentId, '--idempotency-key', key, '--project', slug], agent.fetch)
    expect(agent.find('POST', `/api/agent/${agentId}/run`)?.body).toMatchObject({ projectId })

    const send = api()
    await run(['send', '--new', '--org', org, '--project', slug, 'Hello'], send.fetch)
    expect(send.find('POST', '/api/chat')?.body).toMatchObject({ projectId })

    const directory = await mkdtemp(join(tmpdir(), 'teler-slug-'))
    try {
      const file = join(directory, 'sample.csv')
      await writeFile(file, 'a\n1\n')
      const upload = api()
      await run(['upload', file, '--org', org, '--project', slug], upload.fetch)
      expect(upload.find('POST', '/api/uploads')?.body).toMatchObject({ projectId })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('resolves it for files save-code, files run and schedule file create', async () => {
    const descriptor = {
      [`GET /api/files/${fileId}/content-descriptor`]: () =>
        Response.json({ revisionId: `frev_${suffix}`, version: 1, securityVersion: 1 }),
    }
    const directory = await mkdtemp(join(tmpdir(), 'teler-slug-'))
    try {
      const script = join(directory, 'model.py')
      await writeFile(script, 'print(1)\n')
      const save = api()
      await run(
        [
          'files',
          'save-code',
          script,
          '--to',
          '/personal/model.py',
          '--input',
          'data=sales',
          '--project',
          slug,
        ],
        save.fetch
      )
      expect(save.find('POST', '/api/schedule/files/inputs')?.body).toMatchObject({ projectId })

      const files = api(undefined, descriptor)
      await run(
        ['files', 'run', fileId, '--max-credits', '1', '--idempotency-key', key, '--project', slug],
        files.fetch
      )
      expect(files.find('GET', '/api/schedule/files/run-declaration')?.query.get('projectId')).toBe(
        projectId
      )

      const schedule = api(undefined, descriptor)
      await run(
        [
          ...['schedule', 'file', 'create', fileId, '--frequency', 'daily', '--time-utc', '12:00'],
          ...['--idempotency-key', key, '--project', slug],
        ],
        schedule.fetch
      )
      expect(
        schedule.find('GET', '/api/schedule/files/run-declaration')?.query.get('projectId')
      ).toBe(projectId)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('resolves it for sync, which registers the project ID, and not for a preview offline', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teler-slug-'))
    try {
      const source = join(directory, 'source')
      await Bun.write(join(source, 'data.csv'), 'a\n1\n')
      const state = { ...env, XDG_STATE_HOME: directory }
      const server = api(undefined, {
        'GET /api/teler-cli/me': () =>
          Response.json({ user: { id: 'user', name: null }, activeOrganizationId: org }),
        'POST /api/uploads/sync': () => Response.json({ jobId: 'job', status: 'processing' }),
        'GET /api/uploads/job': () => Response.json({ status: 'completed' }),
        'POST /api/uploads/sync/job/commit': () =>
          Response.json({ revision: 'revision', documentIds: ['document'] }),
      })
      let output = ''
      const code = await main(
        ['sync', source, '--to', '/personal/reports', '--project', slug, '--once', '--json'],
        {
          env: state,
          fetch: server.fetch,
          writeOut: (text) => void (output += text),
          writeErr: () => undefined,
        }
      )
      expect(code).toBe(0)
      expect(JSON.parse(output)).toMatchObject({ projectId })
      expect(server.find('POST', '/api/uploads/sync')?.body).toMatchObject({ projectId })

      const offline = api()
      const preview = await run(
        ['sync', source, '--to', '/personal/reports', '--project', slug, '--dry-run'],
        offline.fetch
      )
      expect(preview.exitCode).toBe(2)
      expect(preview.stderr).toContain('--dry-run needs the project ID')
      expect(offline.sent).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

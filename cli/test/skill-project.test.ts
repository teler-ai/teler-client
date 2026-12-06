import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'

const ORG = 'org_01m2mgs69ge8nvmkdg6924cgg9'
const PROJECT = 'prj_01m2mgs69ge8nvmkdg6924cgg9'
const OTHER_PROJECT = 'prj_01m2mgs69ge8nvmkdg6924cgg8'
const SKILL = 'skll_01m2mgs69ge8nvmkdg6924cgg9'
const ENV = {
  TELER_URL: 'https://app.teler.example',
  TELER_TOKEN: 'token',
  TELER_NO_SKILL_SYNC: '1',
  TELER_NO_UPDATE_CHECK: '1',
}
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function contentFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-skill-project-'))
  directories.push(directory)
  const path = join(directory, 'content.md')
  await writeFile(path, 'Use the fiscal calendar.')
  return path
}

function project(id: string, slug: string) {
  return {
    id,
    slug,
    name: slug,
    description: null,
    scope: 'organization',
    isDefault: false,
    isArchived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function skill(projectId: string | null | undefined, extra: Record<string, unknown> = {}) {
  return {
    id: SKILL,
    name: 'fiscal-calendar',
    label: 'Fiscal calendar',
    scope: 'organization',
    ...(projectId === undefined ? {} : { projectId }),
    ...extra,
  }
}

interface Request {
  method: string
  path: string
  query: Record<string, string>
  body?: Record<string, unknown>
}

/** Runs one command against a fake server; `answer` returns each response body. */
async function run(args: string[], answer: (request: Request) => unknown) {
  const requests: Request[] = []
  let stdout = ''
  let stderr = ''
  const code = await main(args, {
    env: ENV,
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
    fetch: async (url, init) => {
      const parsed = new URL(String(url))
      const request: Request = {
        method: init?.method ?? 'GET',
        path: parsed.pathname,
        query: Object.fromEntries(parsed.searchParams),
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}),
      }
      requests.push(request)
      if (request.method === 'DELETE') return new Response(null, { status: 204 })
      return Response.json(answer(request))
    },
  })
  return { code, stdout, stderr, requests }
}

const projects = { projects: [project(PROJECT, 'sales'), project(OTHER_PROJECT, 'ops')] }

describe('skill commands with --project', () => {
  it('resolves a slug and lists the project set, accepting an empty list', async () => {
    const result = await run(['skill', 'list', '--project', 'sales', '--org', ORG], (request) =>
      request.path === '/api/projects' ? projects : { skills: [], projectId: PROJECT }
    )
    expect(result.code).toBe(0)
    expect(result.requests.map(({ path, query }) => [path, query])).toEqual([
      ['/api/projects', { organizationId: ORG }],
      ['/api/skills', { organizationId: ORG, projectId: PROJECT }],
    ])
    expect(result.stdout).toContain('No skills found.')
  })

  it('uses a project ID as given, without listing projects', async () => {
    const result = await run(['skill', 'list', '--project', PROJECT, '--org', ORG], () => ({
      skills: [skill(PROJECT)],
      projectId: PROJECT,
    }))
    expect(result.code).toBe(0)
    expect(result.requests.map(({ path }) => path)).toEqual(['/api/skills'])
    expect(result.stdout).toContain(SKILL)
  })

  it('says an older server does not support project skills, even for an empty list', async () => {
    for (const answer of [
      { skills: [] },
      { skills: [skill(undefined)] },
      { skills: [], projectId: null },
    ]) {
      const result = await run(['skill', 'list', '--project', PROJECT, '--org', ORG], () => answer)
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain("doesn't support project skills yet")
    }
  })

  it('refuses an unknown or ambiguous slug and a malformed reference', async () => {
    const missing = await run(['skill', 'list', '--project', 'nope', '--org', ORG], () => projects)
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain('No project you can see has the slug nope')
    const twice = { projects: [project(PROJECT, 'sales'), project(OTHER_PROJECT, 'sales')] }
    const ambiguous = await run(['skill', 'list', '--project', 'sales', '--org', ORG], () => twice)
    expect(ambiguous.stderr).toContain('More than one project has the slug sales')
    const malformed = await run(
      ['skill', 'list', '--project', '../x', '--org', ORG],
      () => projects
    )
    expect(malformed.code).toBe(2)
    expect(malformed.requests).toHaveLength(0)
  })

  it('creates a shared project entry by default and a personal one with --scope personal', async () => {
    const path = await contentFile()
    const base = ['skill', 'create', '--name', 'fiscal-calendar', '--label', 'Fiscal calendar']
    const rest = ['--description', 'Fiscal weeks', '--content-file', path, '--org', ORG]
    for (const [scope, extra] of [
      ['organization', []],
      ['personal', ['--scope', 'personal']],
    ] as const) {
      const result = await run([...base, ...rest, '--project', PROJECT, ...extra], (request) =>
        request.method === 'GET' ? { skills: [], projectId: PROJECT } : skill(PROJECT, { scope })
      )
      expect(result.code).toBe(0)
      const post = result.requests.find(({ method }) => method === 'POST')
      expect(post?.query).toEqual({ projectId: PROJECT })
      expect(post?.body).toMatchObject({ scope, projectId: PROJECT, organizationId: ORG })
    }
  })

  it('never creates an entry on an older server, and checks the created one', async () => {
    const path = await contentFile()
    const args = ['skill', 'create', '--name', 'x', '--label', 'X', '--description', 'X']
    const old = await run(
      [...args, '--content-file', path, '--project', PROJECT, '--org', ORG],
      () => ({
        skills: [],
      })
    )
    expect(old.code).not.toBe(0)
    expect(old.requests.map(({ method }) => method)).toEqual(['GET'])
    expect(old.stderr).toContain("doesn't support project skills yet")

    const dropped = await run(
      [...args, '--content-file', path, '--project', PROJECT, '--org', ORG],
      (request) =>
        request.path === '/api/skills' && request.method === 'GET'
          ? { skills: [], projectId: PROJECT }
          : skill(undefined)
    )
    // The entry was made, outside the project: say so, and how to delete it.
    expect(dropped.code).not.toBe(0)
    expect(dropped.stderr).toContain('was saved outside project')
  })

  it('still refuses organization scope without a project', async () => {
    const path = await contentFile()
    const result = await run(
      ['skill', 'create', '--name', 'x', '--label', 'X', '--description', 'X'].concat([
        '--content-file',
        path,
        '--scope',
        'organization',
        '--org',
        ORG,
      ]),
      () => ({})
    )
    expect(result.code).toBe(2)
    expect(result.requests).toHaveLength(0)
  })

  it('gets an entry only from its project', async () => {
    const ok = await run(['skill', 'get', SKILL, '--project', PROJECT], () => skill(PROJECT))
    expect(ok.code).toBe(0)
    expect(ok.requests[0]).toMatchObject({
      path: `/api/skills/${SKILL}`,
      query: { projectId: PROJECT },
    })
    const old = await run(['skill', 'get', SKILL, '--project', PROJECT], () => skill(undefined))
    expect(old.stderr).toContain("doesn't support project skills yet")
    const elsewhere = await run(['skill', 'get', SKILL, '--project', PROJECT], () => skill(null))
    expect(elsewhere.code).not.toBe(0)
    expect(elsewhere.stderr).toContain('is not in project')
  })

  it('checks the project before it updates or deletes an entry', async () => {
    const update = await run(
      ['skill', 'update', SKILL, '--label', 'New', '--project', PROJECT],
      () => skill(PROJECT)
    )
    expect(update.code).toBe(0)
    expect(update.requests.map(({ method, query }) => [method, query])).toEqual([
      ['GET', { projectId: PROJECT }],
      ['PUT', { projectId: PROJECT }],
    ])
    const remove = await run(['skill', 'delete', SKILL, '--yes', '--project', PROJECT], () =>
      skill(PROJECT)
    )
    expect(remove.requests.map(({ method }) => method)).toEqual(['GET', 'DELETE'])
    for (const action of [
      ['update', SKILL, '--label', 'New'],
      ['delete', SKILL, '--yes'],
    ]) {
      const old = await run(['skill', ...action, '--project', PROJECT], () => skill(undefined))
      expect(old.code).not.toBe(0)
      expect(old.requests.map(({ method }) => method)).toEqual(['GET'])
    }
  })

  it('keeps --project off memories and leaves requests without it unchanged', async () => {
    const memory = await run(['memory', 'list', '--project', PROJECT], () => ({}))
    expect(memory.code).toBe(2)
    const plain = await run(['skill', 'get', SKILL], () => skill(undefined))
    expect(plain.code).toBe(0)
    expect(plain.requests[0]).toMatchObject({ path: `/api/skills/${SKILL}`, query: {} })
  })

  it('confirms a saved entry by reading it back when the response has no projectId', async () => {
    const path = await contentFile()
    const create = ['skill', 'create', '--name', 'x', '--label', 'X', '--description', 'X']
    const args = [...create, '--content-file', path, '--project', PROJECT, '--org', ORG]
    const confirmed = await run(args, (request) =>
      request.method === 'POST'
        ? skill(undefined)
        : request.path === '/api/skills'
          ? { skills: [], projectId: PROJECT }
          : skill(PROJECT)
    )
    expect(confirmed.code).toBe(0)
    expect(confirmed.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /api/skills',
      'POST /api/skills',
      `GET /api/skills/${SKILL}`,
    ])
    expect(JSON.parse(confirmed.stdout)).toMatchObject({ id: SKILL, projectId: PROJECT })

    const outside = await run(
      ['skill', 'update', SKILL, '--label', 'Y', '--project', PROJECT],
      (request) => (request.method === 'PUT' ? skill(null) : skill(PROJECT))
    )
    expect(outside.code).not.toBe(0)
    expect(outside.stderr).toContain('was saved outside project')
    expect(outside.stderr).toContain(`teler skill delete ${SKILL} --yes`)
  })
})

import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, type Sent, server, suffix } from './housekeeping.test-support'

const projectId = `prj_${suffix}`
const clientId = `prj_${'1'.repeat(26)}`
const generalId = `prj_${'0'.repeat(26)}`
const memoryId = `umem_${suffix}`
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function createArgs(...extra: string[]): Promise<string[]> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-memory-project-'))
  directories.push(directory)
  const path = join(directory, 'content.md')
  await writeFile(path, 'Fiscal years start in July.')
  const named = [
    '--name',
    'fiscal-year',
    '--label',
    'Fiscal year',
    '--description',
    'When it starts',
  ]
  return ['memory', 'create', ...named, '--type', 'domain', '--content-file', path, ...extra]
}

const project = (id: string, slug: string, isDefault = false) => ({
  id,
  slug,
  name: slug,
  description: null,
  scope: 'organization',
  isDefault,
  isArchived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})
const projects = { projects: [project(generalId, 'general', true), project(projectId, 'sales')] }

const memory = (at: string | null | undefined, extra: Record<string, unknown> = {}) => ({
  id: memoryId,
  name: 'fiscal-year',
  label: 'Fiscal year',
  type: 'domain',
  active: true,
  ...(at === undefined ? {} : { projectId: at }),
  ...extra,
})

/** A server that keeps memories per project: its list says whose entries it read. */
function memories(
  read: string | null,
  entries: unknown[],
  write: (sent: Sent) => unknown = () => ({ success: true })
) {
  return server((sent) => {
    if (sent.path.startsWith('/api/projects?')) return projects
    return sent.method === 'GET' ? { memories: entries, projectId: read } : write(sent)
  })
}

const requests = (sent: Sent[]) => sent.map(({ method, path }) => `${method} ${path}`)
const inProject = `/api/memory?projectId=${projectId}`

describe('teler memory list', () => {
  it('lists what applies in a project and where each entry comes from', async () => {
    const client = { id: clientId, name: 'Aurora\u001b[31m', isArchived: false }
    const teler = memories(projectId, [
      memory(projectId, { project: { id: projectId, name: 'Sales', isArchived: false } }),
      memory(clientId, { project: client, active: false }),
      memory(null, { project: null }),
    ])
    const result = await cli(['memory', 'list', '--project', 'sales'], teler.fetch)
    expect(result.stdout).toBe(
      [
        `${memoryId}\tFiscal year\tactive\tSales`,
        `${memoryId}\tFiscal year\tinactive\tAurora\\x1b[31m`,
        `${memoryId}\tFiscal year\tactive\tevery project`,
        '',
      ].join('\n')
    )
    expect(requests(teler.sent)).toEqual([
      `GET /api/projects?organizationId=${orgId}`,
      `GET ${inProject}`,
    ])
    const json = await cli(
      ['memory', 'list', '--project', projectId, '--org', orgId, '--json'],
      teler.fetch
    )
    expect(JSON.parse(json.stdout)).toMatchObject({
      projectId,
      memories: [{ projectId }, { projectId: clientId }, { projectId: null }],
    })
    expect(teler.sent.at(-1)?.path).toBe(
      `/api/memory?organizationId=${orgId}&projectId=${projectId}`
    )
  })

  it('names the project by its ID when the server does not name places', async () => {
    const teler = memories(projectId, [memory(projectId)])
    const result = await cli(['memory', 'list', '--project', projectId], teler.fetch)
    expect(result.stdout).toBe(`${memoryId}\tFiscal year\tactive\t${projectId}\n`)
  })

  it('lists the memories of every project, archived ones marked', async () => {
    const teler = memories(null, [
      memory(projectId, { project: { id: projectId, name: 'Sales', isArchived: true } }),
      memory(null, { project: null }),
    ])
    const result = await cli(['memory', 'list', '--all-projects'], teler.fetch)
    expect(result.stdout).toBe(
      `${memoryId}\tFiscal year\tactive\tSales (archived)\n${memoryId}\tFiscal year\tactive\tevery project\n`
    )
    expect(requests(teler.sent)).toEqual(['GET /api/memory?places=all'])
  })

  it('stays as it was without a project', async () => {
    const teler = memories(null, [memory(null)])
    const human = await cli(['memory', 'list'], teler.fetch)
    expect(human.stdout).toBe(`${memoryId}\tFiscal year\tactive\n`)
    const json = await cli(['memory', 'list', '--json'], teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ memories: [memory(null)] })
    expect(requests(teler.sent)).toEqual(['GET /api/memory', 'GET /api/memory'])
  })

  it('takes one of --project and --all-projects, on list only', async () => {
    const teler = memories(projectId, [])
    for (const args of [
      ['list', '--project', projectId, '--all-projects'],
      ['get', memoryId, '--all-projects'],
      ['list', '--project', '../x'],
    ])
      expect([args, (await cli(['memory', ...args], teler.fetch)).exitCode]).toEqual([args, 2])
    expect(teler.sent).toHaveLength(0)
  })

  it('tells General from a project the person cannot open', async () => {
    const teler = memories(null, [memory(null)])
    const general = await cli(['memory', 'list', '--project', generalId, '--json'], teler.fetch)
    expect(JSON.parse(general.stdout)).toMatchObject({ projectId: null, memories: [{}] })
    const unseen = await cli(['memory', 'list', '--project', clientId, '--json'], teler.fetch)
    expect(unseen.exitCode).toBe(1)
    expect(unseen.stdout).toBe('')
    expect(JSON.parse(unseen.stderr).error).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
  })

  it('says when a managed organization needs the project, or memory is switched off', async () => {
    const managed = server(() => refusal(404, 'NOT_FOUND'))
    const needed = await cli(['memory', 'list'], managed.fetch)
    expect(needed.stderr).toContain('--project <id|slug>')
    const off = server(() => refusal(409, 'MEMORY_DISABLED'))
    const disabled = await cli(['memory', 'list'], off.fetch)
    expect(disabled.stderr).toContain('Your personal memory is switched off')
    expect(disabled.stderr).not.toContain('Server words')
  })
})

describe('teler memory get', () => {
  it('finds an entry of any project', async () => {
    const teler = memories(null, [memory(projectId)])
    const result = await cli(['memory', 'get', memoryId, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual(memory(projectId))
    expect(requests(teler.sent)).toEqual(['GET /api/memory?places=all'])
  })

  it('works as before on a server that ignores the question', async () => {
    const teler = server(() => ({ memories: [memory(undefined)] }))
    const result = await cli(['memory', 'get', memoryId, '--json'], teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual(memory(undefined))
  })

  it('reads one project when it is named', async () => {
    const teler = memories(projectId, [memory(null)])
    const found = await cli(['memory', 'get', memoryId, '--project', projectId], teler.fetch)
    expect(found.exitCode).toBe(0)
    expect(requests(teler.sent)).toEqual([`GET ${inProject}`])
    const other = memories(projectId, [])
    const missing = await cli(['memory', 'get', memoryId, '--project', projectId], other.fetch)
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain(`${memoryId} does not apply in project ${projectId}`)
  })
})

describe('teler memory create --project', () => {
  it('checks the server first, then sends the place in the body', async () => {
    const teler = memories(projectId, [], () => ({ memory: memory(projectId) }))
    const result = await cli(await createArgs('--project', 'sales', '--org', orgId), teler.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain(`"projectId": "${projectId}"`)
    expect(result.stdout).toEndWith(`It applies in project ${projectId}.\n`)
    expect(requests(teler.sent)).toEqual([
      `GET /api/projects?organizationId=${orgId}`,
      `GET /api/memory?organizationId=${orgId}&projectId=${projectId}`,
      `POST /api/memory?organizationId=${orgId}`,
    ])
    expect(teler.sent.at(-1)?.body).toMatchObject({ name: 'fiscal-year', projectId })
    const json = await cli(await createArgs('--project', projectId, '--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual(memory(projectId))
  })

  it('saves nothing on a server that keeps no memories per project', async () => {
    const teler = server(() => ({ memories: [memory(undefined)] }))
    const result = await cli(await createArgs('--project', projectId, '--json'), teler.fetch)
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'PROJECT_MEMORIES_UNSUPPORTED' })
    expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
  })

  it('says an entry saved in General applies in every project', async () => {
    const teler = memories(null, [], () => ({ memory: memory(null) }))
    const result = await cli(await createArgs('--project', 'general'), teler.fetch)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEndWith(
      'It applies in every project: General keeps no memories of its own.\n'
    )
  })

  it('reports an entry the server saved somewhere else, and how to delete it', async () => {
    for (const at of [null, clientId, undefined]) {
      const teler = memories(projectId, [], () => ({ memory: memory(at) }))
      const result = await cli(await createArgs('--project', projectId, '--json'), teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'MEMORY_NOT_IN_PROJECT',
        hint: expect.stringContaining(`teler memory delete ${memoryId} --yes`),
      })
    }
  })

  it('is unchanged without a project', async () => {
    const teler = memories(null, [], () => ({ memory: memory(null) }))
    const result = await cli(await createArgs(), teler.fetch)
    expect(JSON.parse(result.stdout)).toEqual(memory(null))
    expect(requests(teler.sent)).toEqual(['POST /api/memory'])
    expect(teler.sent[0]?.body).not.toHaveProperty('projectId')
  })

  it('says why a memory cannot be saved there', async () => {
    for (const [status, code, words] of [
      [409, 'MEMORY_EXISTS', 'You already have a memory with this name there.'],
      [404, 'PROJECT_NOT_FOUND', 'an archived one must be restored first'],
    ] as const) {
      const teler = memories(projectId, [], () => refusal(status, code))
      const result = await cli(await createArgs('--project', projectId), teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })
})

describe('teler memory update and delete --project', () => {
  it('reads the entry in the project, then changes or deletes it there', async () => {
    const teler = memories(projectId, [memory(projectId)], ({ method }) =>
      method === 'DELETE' ? { success: true } : { memory: memory(projectId, { active: false }) }
    )
    const updated = await cli(
      ['memory', 'update', memoryId, '--inactive', '--project', projectId, '--json'],
      teler.fetch
    )
    expect(JSON.parse(updated.stdout)).toMatchObject({ active: false, projectId })
    // The place an entry is in is never sent as a place to move it to.
    expect(teler.sent.at(-1)?.body).toEqual({ active: false })
    const deleted = await cli(
      ['memory', 'delete', memoryId, '--yes', '--project', projectId],
      teler.fetch
    )
    expect(deleted.stdout).toBe(`Deleted memory ${memoryId}.\n`)
    const one = `/api/memory/${memoryId}?projectId=${projectId}`
    expect(requests(teler.sent)).toEqual([
      `GET ${inProject}`,
      `PATCH ${one}`,
      `GET ${inProject}`,
      `DELETE ${one}`,
    ])
  })

  it('changes nothing when the entry is not in that project', async () => {
    for (const entries of [[], [memory(null)], [memory(clientId)]]) {
      const teler = memories(projectId, entries)
      for (const args of [
        ['update', memoryId, '--inactive'],
        ['delete', memoryId, '--yes'],
      ]) {
        const result = await cli(['memory', ...args, '--project', projectId, '--json'], teler.fetch)
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'MEMORY_NOT_IN_PROJECT',
          hint: expect.stringContaining(`teler memory get ${memoryId}`),
        })
      }
      expect(teler.sent.map(({ method }) => method)).toEqual(['GET', 'GET'])
    }
  })

  it('says so when the entry was moved while it was changed', async () => {
    const teler = memories(projectId, [memory(projectId)], () => ({ memory: memory(clientId) }))
    const result = await cli(
      ['memory', 'update', memoryId, '--inactive', '--project', projectId],
      teler.fetch
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(`was changed, but is no longer in project ${projectId}`)
    expect(result.stderr).not.toContain('delete')
  })

  it('changes nothing on an older server, and never for an unseen project', async () => {
    const old = server(() => ({ memories: [memory(undefined)] }))
    const unseen = memories(null, [memory(null)])
    for (const [teler, target, code] of [
      [old, projectId, 'PROJECT_MEMORIES_UNSUPPORTED'],
      [unseen, clientId, 'PROJECT_NOT_FOUND'],
    ] as const) {
      const result = await cli(
        ['memory', 'delete', memoryId, '--yes', '--project', target, '--json'],
        teler.fetch
      )
      expect(JSON.parse(result.stderr).error).toMatchObject({ code })
      expect(teler.sent.every(({ method }) => method === 'GET')).toBe(true)
    }
  })

  it('works on an entry of every project named through General', async () => {
    const teler = memories(null, [memory(null)], () => ({ memory: memory(null) }))
    const result = await cli(
      ['memory', 'update', memoryId, '--label', 'New', '--project', 'general'],
      teler.fetch
    )
    expect(result.exitCode).toBe(0)
  })
})

describe('teler memory move', () => {
  const move = (...args: string[]) => ['memory', 'move', memoryId, ...args]

  it('moves an entry to a project with a request that carries nothing else', async () => {
    const teler = memories(null, [memory(null)], () => ({ memory: memory(projectId) }))
    const result = await cli(move('--project', projectId, '--org', orgId), teler.fetch)
    expect(result.stdout).toBe(`Moved ${memoryId} to project ${projectId}.\n`)
    expect(teler.sent).toEqual([
      {
        method: 'GET',
        path: `/api/memory?organizationId=${orgId}&places=all`,
        body: undefined,
      },
      {
        method: 'PATCH',
        path: `/api/memory/${memoryId}?organizationId=${orgId}`,
        body: { projectId },
      },
    ])
    const json = await cli(move('--project', projectId, '--json'), teler.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ id: memoryId, projectId, changed: true })
  })

  it('makes an entry apply in every project, General included', async () => {
    const teler = memories(null, [memory(projectId)], () => ({ memory: memory(null) }))
    const result = await cli(move('--every-project'), teler.fetch)
    expect(result.stdout).toBe(`${memoryId} now applies in every project.\n`)
    expect(teler.sent.at(-1)?.body).toEqual({ projectId: null })
    const general = await cli(move('--project', generalId), teler.fetch)
    expect(general.stdout).toBe(`${memoryId} now applies in every project.\n`)
    expect(teler.sent.at(-1)?.body).toEqual({ projectId: generalId })
  })

  it('says when the entry was already there', async () => {
    const here = memories(null, [memory(projectId)], () => ({ memory: memory(projectId) }))
    expect((await cli(move('--project', projectId), here.fetch)).stdout).toBe(
      `${memoryId} is already in project ${projectId}.\n`
    )
    const everywhere = memories(null, [memory(null)], () => ({ memory: memory(null) }))
    expect((await cli(move('--every-project'), everywhere.fetch)).stdout).toBe(
      `${memoryId} already applies in every project.\n`
    )
    const json = await cli(move('--every-project', '--json'), everywhere.fetch)
    expect(JSON.parse(json.stdout)).toEqual({ id: memoryId, projectId: null, changed: false })
  })

  it('needs exactly one place and a memory ID, before any request', async () => {
    const teler = memories(null, [memory(null)])
    for (const args of [
      move(),
      move('--project', projectId, '--every-project'),
      move('--project', projectId, '--label', 'New'),
      move('--project', 'Not A Slug'),
      ['memory', 'move', '--every-project'],
      ['memory', 'move', projectId, '--every-project'],
    ])
      expect([args, (await cli(args, teler.fetch)).exitCode]).toEqual([args, 2])
    expect(teler.sent).toHaveLength(0)
  })

  it('moves nothing on an older server or an entry that is not there', async () => {
    for (const [answer, code] of [
      [{ memories: [memory(undefined)] }, 'PROJECT_MEMORIES_UNSUPPORTED'],
      [{ memories: [], projectId: null }, 'API_ERROR'],
    ] as const) {
      const teler = server(() => answer)
      const result = await cli(move('--project', projectId, '--json'), teler.fetch)
      expect(JSON.parse(result.stderr).error).toMatchObject({ code })
      expect(teler.sent.map(({ method }) => method)).toEqual(['GET'])
    }
  })

  it('says so when the answer names another place', async () => {
    for (const [args, at] of [
      [move('--project', projectId, '--json'), clientId],
      [move('--every-project', '--json'), projectId],
      [move('--every-project', '--json'), undefined],
    ] as const) {
      const teler = memories(null, [memory(projectId)], () => ({ memory: memory(at) }))
      const result = await cli([...args], teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'MEMORY_NOT_MOVED' })
    }
  })

  it('says why an entry cannot move', async () => {
    for (const [status, code, words] of [
      [409, 'MEMORY_EXISTS', 'You already have a memory with this name there.'],
      [409, 'MEMORY_PLACE_FULL', 'holds as many memories as it can'],
      [409, 'MEMORY_ABOUT_YOU', 'about you, so it applies in every project'],
      [404, 'PROJECT_NOT_FOUND', 'an archived one must be restored first'],
    ] as const) {
      const teler = memories(null, [memory(null)], () => refusal(status, code))
      const result = await cli(move('--project', projectId), teler.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
    const managed = server(() => refusal(404, 'NOT_FOUND'))
    const stays = await cli(move('--every-project'), managed.fetch)
    expect(stays.stderr).toContain('a memory stays in its project')
  })
})

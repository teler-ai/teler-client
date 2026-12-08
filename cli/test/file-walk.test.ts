import { describe, expect, it } from 'bun:test'
import { TelerApiClient } from '../src/api'
import { runFileCommand } from '../src/file-command'
import { walkFiles } from '../src/file-walk'
import { CommandError, UsageError } from '../src/errors'

const output = (json = true) => {
  let value = ''
  return {
    target: { json, metadataOnly: false, write: (text: string) => (value += text) },
    read: () => value,
  }
}

function leaf(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    kind: 'text',
    type: 'txt',
    fileId: `file_${name}`,
    version: 1,
    scope: 'organization',
    sizeBytes: 10,
    ...extra,
  }
}

type Page = { path: string; children: unknown[]; truncated?: true }

/** A client whose tree answers come from `pages`, keyed by `<path>@<offset>`. */
function treeClient(pages: Record<string, Page>) {
  const requests: URLSearchParams[] = []
  const client = new TelerApiClient(new URL('https://app.teler.example'), 'token', async (url) => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/teler-cli/me') {
      return Response.json({ activeOrganizationId: 'org_123' })
    }
    requests.push(parsed.searchParams)
    const key = `${parsed.searchParams.get('path')}@${parsed.searchParams.get('offset')}`
    const page = pages[key]
    if (!page) return Response.json({ error: `no page ${key}` }, { status: 500 })
    return Response.json(page)
  })
  return { client, requests }
}

describe('files list --recursive', () => {
  it('flattens nested folders into files and pages truncated folders separately', async () => {
    const { client, requests } = treeClient({
      '/organization@0': {
        path: '/organization',
        truncated: true,
        children: [
          leaf('top.txt', { contentHash: 'abc123' }),
          {
            name: 'reports',
            kind: 'folder',
            children: [leaf('q1.txt', { scope: 'personal', sizeBytes: null })],
          },
          { name: 'big', kind: 'folder', children: [leaf('first.txt')], truncated: true },
        ],
      },
      '/organization@3': { path: '/organization', children: [leaf('last.txt')] },
      '/organization/big@0': {
        path: '/organization/big',
        truncated: true,
        children: [leaf('first.txt'), leaf('second.txt')],
      },
      '/organization/big@2': { path: '/organization/big', children: [leaf('third.txt')] },
    })
    const sink = output()

    await runFileCommand(client, sink.target, 'list', [
      '--recursive',
      '--path',
      '/organization',
      '--scope',
      'organization,personal',
    ])

    const result = JSON.parse(sink.read())
    expect(result.count).toBe(6)
    expect(result.files.map((file: { path: string }) => file.path)).toEqual([
      '/organization/top.txt',
      '/organization/reports/q1.txt',
      '/organization/last.txt',
      '/organization/big/first.txt',
      '/organization/big/second.txt',
      '/organization/big/third.txt',
    ])
    expect(result.files[0]).toEqual({
      path: '/organization/top.txt',
      scope: 'organization',
      size_bytes: 10,
      kind: 'text',
      type: 'txt',
      fileId: 'file_top.txt',
      version: 1,
      contentHash: 'abc123',
    })
    expect(result.files[1]).toMatchObject({ scope: 'personal', size_bytes: null })
    expect(requests.map((r) => `${r.get('path')}@${r.get('offset')}`)).toEqual([
      '/organization@0',
      '/organization@3',
      '/organization/big@0',
      '/organization/big@2',
    ])
    expect(requests.every((r) => r.get('limit') === '500')).toBe(true)
    expect(requests.every((r) => r.get('scope') === 'organization,personal')).toBe(true)
    expect(requests.every((r) => r.get('organizationId') === 'org_123')).toBe(true)
  })

  it('defaults to the root and prints one path per line for people', async () => {
    const { client, requests } = treeClient({
      '/@0': {
        path: '/',
        children: [
          { name: 'organization', kind: 'folder', children: [leaf('a.txt')] },
          { name: 'empty', kind: 'folder', children: [] },
          leaf('b.txt'),
        ],
      },
    })
    const sink = output(false)

    await runFileCommand(client, sink.target, 'list', ['--recursive'])

    expect(sink.read()).toBe('/organization/a.txt\n/b.txt\n')
    expect(requests).toHaveLength(1)
  })

  it('says so when there are no files', async () => {
    const { client } = treeClient({ '/@0': { path: '/', children: [] } })
    const sink = output(false)
    await runFileCommand(client, sink.target, 'list', ['--recursive'])
    expect(sink.read()).toBe('No files found.\n')
  })

  it('rejects --offset and --limit with --recursive', async () => {
    const { client } = treeClient({})
    for (const flag of ['--offset', '--limit']) {
      await expect(
        runFileCommand(client, output().target, 'list', ['--recursive', flag, '5'])
      ).rejects.toThrow(UsageError)
    }
  })

  it('lists a folder that appears on two pages only once', async () => {
    const folder = { name: 'big', kind: 'folder', children: [], truncated: true }
    const { client, requests } = treeClient({
      '/@0': { path: '/', truncated: true, children: [folder] },
      '/@1': { path: '/', children: [folder] },
      '/big@0': { path: '/big', children: [leaf('x.txt')] },
    })
    const sink = output()

    await walkFiles(client, sink.target, { organizationId: 'org_123' })

    expect(JSON.parse(sink.read()).count).toBe(1)
    expect(requests.filter((r) => r.get('path') === '/big')).toHaveLength(1)
  })

  it('stops with an error when a truncated page makes no progress', async () => {
    const { client } = treeClient({ '/@0': { path: '/', truncated: true, children: [] } })
    await expect(walkFiles(client, output().target, { organizationId: 'org_123' })).rejects.toThrow(
      CommandError
    )
  })

  it('fails clearly once the walk passes the entry cap', async () => {
    const { client } = treeClient({
      '/@0': { path: '/', children: [leaf('a.txt'), leaf('b.txt'), leaf('c.txt')] },
    })
    const error = await walkFiles(client, output().target, {
      organizationId: 'org_123',
      maxEntries: 2,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(CommandError)
    expect((error as CommandError).code).toBe('FILES_WALK_TOO_LARGE')
    expect((error as CommandError).message).toContain('2')
  })
})

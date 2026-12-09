import { describe, expect, it } from 'bun:test'
import { TelerApiClient } from '../src/api'
import { runDataCommand } from '../src/data-command'
import type { Output } from '../src/chats'
import { UsageError } from '../src/errors'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const organizationId = `org_${suffix}`
const projectId = `prj_${suffix}`

function table(n: number, sourceType: 'document' | 'connector') {
  return {
    id: `tbl_${n}`,
    ref: `t_${n}`,
    displayName: `Table ${n}`,
    source: sourceType === 'document' ? `upload-${n}.csv` : 'Warehouse',
    sourceType,
    scope: 'organization',
    queryable: true,
  }
}

function mockClient(pages: unknown[]) {
  const requests: string[] = []
  const client = new TelerApiClient(
    new URL('https://app.teler.example'),
    undefined,
    async (url) => {
      requests.push(new URL(url).search)
      return Response.json(pages.shift())
    }
  )
  return { client, requests }
}

function output(json = true) {
  let text = ''
  const target: Output = { json, metadataOnly: false, write: (value) => void (text += value) }
  return { target, text: () => text }
}

const base = ['--org', organizationId, '--project', projectId]

describe('teler data list --all and --source-type', () => {
  it('follows every page with --all', async () => {
    const { client, requests } = mockClient([
      { tables: [table(1, 'document'), table(2, 'connector')], truncated: true, nextOffset: 2 },
      { tables: [table(3, 'document')], truncated: false, nextOffset: null },
    ])
    const sink = output()
    await runDataCommand('data', 'list', [...base, '--all', '--limit', '2'], client, sink.target)
    expect(requests).toEqual([
      `?organizationId=${organizationId}&projectId=${projectId}&limit=2&offset=0`,
      `?organizationId=${organizationId}&projectId=${projectId}&limit=2&offset=2`,
    ])
    expect(JSON.parse(sink.text())).toEqual({
      tables: [table(1, 'document'), table(2, 'connector'), table(3, 'document')],
      truncated: false,
      nextOffset: null,
    })
  })

  it('pages by 100 with --all unless --limit says otherwise', async () => {
    const { client, requests } = mockClient([{ tables: [], truncated: false, nextOffset: null }])
    await runDataCommand('data', 'list', [...base, '--all'], client, output().target)
    expect(requests[0]).toContain('limit=100&offset=0')
  })

  it('keeps only uploaded or only synced tables with --source-type', async () => {
    const pages = () => [
      { tables: [table(1, 'document'), table(2, 'connector')], truncated: true, nextOffset: 2 },
      { tables: [table(3, 'connector')], truncated: false, nextOffset: null },
    ]
    const synced = mockClient(pages())
    const sink = output()
    await runDataCommand(
      'data',
      'list',
      [...base, '--all', '--source-type', 'connector'],
      synced.client,
      sink.target
    )
    expect(JSON.parse(sink.text()).tables).toEqual([table(2, 'connector'), table(3, 'connector')])

    // One page: the filter applies to that page, and the next page is still named.
    const uploaded = mockClient(pages())
    const plain = output(false)
    await runDataCommand(
      'data',
      'list',
      [...base, '--source-type', 'document'],
      uploaded.client,
      plain.target
    )
    expect(uploaded.requests).toHaveLength(1)
    expect(plain.text()).toContain('Table 1')
    expect(plain.text()).not.toContain('Table 2')
    expect(plain.text()).toContain('continue with --offset 2')
  })

  it('refuses an unknown source type and --all with --offset', async () => {
    for (const args of [
      [...base, '--source-type', 'synced'],
      [...base, '--all', '--offset', '5'],
    ]) {
      const { client, requests } = mockClient([])
      await expect(runDataCommand('data', 'list', args, client, output().target)).rejects.toThrow(
        UsageError
      )
      expect(requests).toEqual([])
    }
  })

  it('stops --all when a page does not move forward', async () => {
    const stuck = { tables: [table(1, 'document')], truncated: true, nextOffset: 0 }
    const { client, requests } = mockClient([stuck, stuck, stuck])
    const sink = output()
    await runDataCommand('data', 'list', [...base, '--all'], client, sink.target)
    expect(requests).toHaveLength(1)
    expect(JSON.parse(sink.text())).toMatchObject({ truncated: true, nextOffset: 0 })
  })
})

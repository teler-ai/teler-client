import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const fileId = `doc_${suffix}`
const revisionId = `frev_${suffix}`
const projectId = `prj_${suffix}`
const descriptorPath = `/api/files/${fileId}/content-descriptor?organizationId=${orgId}`
const contentPath = `/api/files/${fileId}/content?organizationId=${orgId}`
const nested = (status: number, code: string) =>
  Response.json({ error: { code, message: 'Server words', retryable: false } }, { status })

let directory = ''
let destination = ''
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'teler-file-download-'))
  destination = join(directory, 'mine.csv')
})
afterEach(() => rm(directory, { recursive: true, force: true }))

const uploaded = (roles: Record<string, number | null>) => ({
  fileId,
  revisionId: null,
  version: 0,
  state: 'legacy',
  representations: ['original', 'text', 'preview', 'artifact'].map((role) => ({
    role,
    byteLength: roles[role] ?? null,
    available: role in roles,
  })),
})
const saved = { fileId, revisionId, version: 3, state: 'ready', byteLength: 4 }
const bytes = (text: string, headers: Record<string, string> = {}) =>
  new Response(text, {
    headers: {
      'Content-Disposition': 'attachment; filename="../../evil.csv"',
      ...headers,
    },
  })
/** A Teler that describes a File, then answers its bytes. */
const teler = (descriptor: object, content: () => Response) =>
  server(({ path }) => (path.includes('/content-descriptor') ? descriptor : content()))
const download = ['files', 'download', fileId, '--output']

describe('teler files download', () => {
  it('saves the exact bytes of an uploaded File where the person says', async () => {
    const h = teler(uploaded({ original: 4, artifact: null }), () => bytes('a,b\n'))
    const result = await cli([...download, destination], h.fetch)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(`Saved ${fileId} to ${destination} (4 bytes).\n`)
    expect(await readFile(destination, 'utf8')).toBe('a,b\n')
    expect(await readdir(directory)).toEqual(['mine.csv'])
    expect((await stat(destination)).mode & 0o777).toBe(0o600)
    expect(h.sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${descriptorPath}`,
      `GET ${contentPath}&representation=original`,
    ])
  })

  it('saves a File Teler wrote, and says which version it is from the answer', async () => {
    const h = teler(saved, () => bytes('a,b\n', { 'X-Teler-File-Revision': revisionId }))
    const result = await cli([...download, destination, '--json'], h.fetch)
    expect(JSON.parse(result.stdout)).toEqual({
      id: fileId,
      revisionId,
      downloadedTo: destination,
      bytes: 4,
    })
    expect(h.sent.at(-1)?.path).toBe(contentPath)
  })

  it('saves an earlier version by its ID', async () => {
    const h = teler(saved, () => bytes('old\n', { 'X-Teler-File-Revision': revisionId }))
    const argv = [...download, destination, '--revision', revisionId, '--project', projectId]
    expect((await cli(argv, h.fetch)).stdout).toBe(
      `Saved ${fileId} (version ${revisionId}) to ${destination} (4 bytes).\n`
    )
    expect(h.sent.map(({ path }) => path)).toEqual([
      `${contentPath}&projectId=${projectId}&revisionId=${revisionId}`,
    ])
  })

  it('saves what Teler keeps when the original is an artifact, and says when it keeps nothing', async () => {
    const artifact = teler(uploaded({ artifact: null }), () => bytes('{}'))
    expect((await cli([...download, destination], artifact.fetch)).exitCode).toBe(0)
    expect(artifact.sent.at(-1)?.path).toBe(`${contentPath}&representation=artifact`)
    const none = teler(uploaded({ text: 10 }), () => bytes('never'))
    const result = await cli([...download, join(directory, 'other')], none.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Teler keeps no original of this File')
    expect(none.sent).toHaveLength(1)
  })

  it('never replaces a local file', async () => {
    await writeFile(destination, 'preserve')
    const h = teler(saved, () => bytes('a,b\n'))
    const result = await cli([...download, destination], h.fetch)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('choose a writable destination that does not already exist')
    expect(await readFile(destination, 'utf8')).toBe('preserve')
    expect(await readdir(directory)).toEqual(['mine.csv'])
  })

  it('refuses a File over 32 MiB before it downloads anything', async () => {
    const size = 33 * 1024 * 1024
    for (const descriptor of [{ ...saved, byteLength: size }, uploaded({ original: size })]) {
      const h = teler(descriptor, () => bytes('never'))
      const result = await cli([...download, destination], h.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        'The CLI downloads Files of up to 32 MiB; this one has 33 MiB.'
      )
      expect(h.sent).toHaveLength(1)
    }
  })

  it('leaves nothing behind when the download breaks off', async () => {
    const broken = () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode('a,')),
          pull: (controller) => controller.error(new Error('socket closed')),
        })
      )
    const h = teler(saved, broken)
    const result = await cli([...download, destination], h.fetch)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('The download broke off; nothing was saved.')
    expect(await readdir(directory)).toEqual([])
  })

  it('explains each refusal in its own words', async () => {
    for (const [status, code, revision, words] of [
      [403, 'ACCESS_DENIED', false, 'You cannot download this File.'],
      [
        403,
        'ACCESS_DENIED',
        true,
        'Only the person who created this File can download its earlier',
      ],
      [404, 'CONTENT_NOT_FOUND', false, 'This File was not found in this organization'],
      [404, 'CONTENT_NOT_FOUND', true, 'This File has no such version.'],
      [409, 'CONTENT_NOT_READY', false, 'Teler is still processing this File'],
    ] as const) {
      const h = teler(saved, () => nested(status, code))
      const argv = [...download, destination, ...(revision ? ['--revision', revisionId] : [])]
      const result = await cli(argv, h.fetch)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
      expect(await readdir(directory)).toEqual([])
    }
  })

  it('sends the person to the app when their Agent Access asks about or denies the read', async () => {
    for (const [code, words] of [
      ['CAPABILITY_DENIED', 'Your Agent Access does not let the CLI read this File.'],
      ['CAPABILITY_APPROVAL_REQUIRED', 'Your Agent Access asks you before this File is read'],
      ['POLICY_UNAVAILABLE', 'Teler could not read your Agent Access for this File'],
    ] as const) {
      const h = teler(saved, () => nested(403, code))
      const result = await cli([...download, destination, '--json'], h.fetch)
      expect(result.exitCode).toBe(1)
      const { error } = JSON.parse(result.stderr)
      expect(error).toMatchObject({ code, retryable: false })
      expect(error.message).toContain(words)
      // Not a run's next step: a download takes no --capabilities.
      expect(error.hint).toBe(
        'Download it in the Teler app; `teler agent-access show` shows your policy.'
      )
      expect(await readdir(directory)).toEqual([])
    }
  })

  it('says when an older server keeps downloads from the CLI', async () => {
    const h = teler(saved, () => Response.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await cli([...download, destination], h.fetch)).stderr).toContain(
      'This Teler server does not let the CLI do this yet.'
    )
  })

  it('needs one File, a destination and a well-formed version', async () => {
    const h = teler(saved, () => bytes(''))
    for (const argv of [
      ['files', 'download', fileId],
      ['files', 'download', '--output', destination],
      [...download, destination, '--revision', '3'],
      [...download, destination, '--force'],
    ])
      expect([argv, (await cli(argv, h.fetch)).exitCode]).toEqual([argv, 2])
    expect(h.sent).toEqual([])
  })

  it('does not take a folder for a File', async () => {
    const h = server(() => ({
      path: '/personal',
      children: [{ name: 'notes', kind: 'folder', children: [] }],
    }))
    const result = await cli(
      ['files', 'download', '/personal/notes', '--output', destination],
      h.fetch
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('This is a folder; name one File in it.')
  })
})

describe('teler files versions', () => {
  const path = `/api/files/${fileId}/revisions?organizationId=${orgId}`
  const versions = ['files', 'versions', fileId]
  const revision = {
    revisionId,
    version: 3,
    artifactId: 'a',
    createdAt: '2026-11-25T11:08:35.096Z',
  }

  it('lists the versions newest first, and how to see earlier ones', async () => {
    const h = server(() => ({ revisions: [revision], nextBeforeVersion: 3 }))
    const result = await cli([...versions, '--before', '9'], h.fetch)
    expect(result.stdout).toBe(
      `${revisionId}\t3\t2026-11-25 11:08 UTC\nMore: teler files versions ${fileId} --before 3\n`
    )
    expect(h.sent.map((call) => call.path)).toEqual([`${path}&beforeVersion=9`])
    const json = await cli([...versions, '--json'], h.fetch)
    expect(JSON.parse(json.stdout)).toEqual({
      id: fileId,
      revisions: [revision],
      nextBeforeVersion: 3,
    })
  })

  it('says when a File has none, and who can see them', async () => {
    const none = server(() => ({ revisions: [], nextBeforeVersion: null }))
    expect((await cli(versions, none.fetch)).stdout).toBe(
      'No versions: Teler keeps them for the Files it writes, not for uploaded ones.\n'
    )
    expect((await cli([...versions, '--before', '1'], none.fetch)).stdout).toBe(
      'No earlier versions.\n'
    )
    const denied = server(() => nested(403, 'ACCESS_DENIED'))
    expect((await cli(versions, denied.fetch)).stderr).toContain(
      'Only the person who created this File can see its versions.'
    )
    const old = server(() => refusal(403, 'FORBIDDEN'))
    expect((await cli(versions, old.fetch)).stderr).toContain(
      'This Teler server does not let the CLI do this yet.'
    )
  })

  it('needs one File and a whole version number', async () => {
    const h = server(() => ({ revisions: [], nextBeforeVersion: null }))
    for (const argv of [
      ['files', 'versions'],
      [...versions, '--before', 'x'],
      [...versions, '--before', '0'],
    ])
      expect([argv, (await cli(argv, h.fetch)).exitCode]).toEqual([argv, 2])
    expect(h.sent).toEqual([])
  })
})

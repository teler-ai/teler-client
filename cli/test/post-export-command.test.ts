import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const postId = `post_${suffix}`
const path = `/api/post/${postId}/server-pdf?organizationId=${orgId}`
const revision = '2026-12-24T10:00:00.000Z'
const pdf = '%PDF-1.7 example'
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((folder) => rm(folder, { recursive: true })))
})

async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-export-'))
  directories.push(directory)
  return directory
}

const printed = (headers: Record<string, string> = {}) =>
  new Response(pdf, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="../../server-name.pdf"',
      'X-Teler-Post-Revision': revision,
      ...headers,
    },
  })
const errorOf = (stderr: string) => JSON.parse(stderr).error as Record<string, unknown>

describe('post export without --file', () => {
  it('saves the PDF Teler makes, in the time zone of this computer', async () => {
    const directory = await temporary()
    const output = join(directory, 'post.pdf')
    const { fetch, sent } = server(() => printed())
    const json = await cli(['post', 'export', postId, '--output', output, '--json'], fetch)
    expect(json.stderr).toBe('')
    expect(sent).toEqual([{ method: 'POST', path, body: { timeZone: zone } }])
    expect(JSON.parse(json.stdout)).toEqual({ postId, path: output, bytes: pdf.length, revision })
    expect(await readFile(output, 'utf8')).toBe(pdf)
    expect(await readdir(directory)).toEqual(['post.pdf'])
    const second = join(directory, 'second.pdf')
    const plain = await cli(['post', 'export', postId, '--output', second], fetch)
    expect(plain.stdout).toBe(`Saved to ${second}\n`)
  })

  it('sends the language and the time zone it is given', async () => {
    const output = join(await temporary(), 'post.pdf')
    const { fetch, sent } = server(() => printed())
    const options = ['--language', 'CA', '--timezone', 'Europe/Madrid']
    await cli(['post', 'export', postId, '--output', output, ...options], fetch)
    expect(sent[0]?.body).toEqual({ language: 'ca', timeZone: 'Europe/Madrid' })
  })

  it('never replaces a file, and asks for no PDF it could not save', async () => {
    const directory = await temporary()
    const output = join(directory, 'post.pdf')
    await writeFile(output, 'mine')
    const { fetch, sent } = server(() => printed())
    for (const destination of [output, join(directory, 'missing', 'post.pdf'), directory]) {
      const result = await cli(['post', 'export', postId, '--output', destination], fetch)
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--output must name a new file')
    }
    expect(sent).toEqual([])
    expect(await readFile(output, 'utf8')).toBe('mine')
  })

  it('refuses bad arguments before it asks Teler anything', async () => {
    const output = join(await temporary(), 'post.pdf')
    const { fetch, sent } = server(() => printed())
    for (const args of [
      [postId],
      ['--output', output],
      ['post_1', '--output', output],
      [postId, '--output', output, '--language', 'xx'],
      [postId, '--output', output, '--timezone', '../zone'],
      [postId, '--output', output, '--timezone', 'Nowhere/City'],
      [postId, '--output', output, '--yes'],
    ])
      expect((await cli(['post', 'export', ...args], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })

  it('saves nothing when the answer is not a PDF', async () => {
    const directory = await temporary()
    const { fetch } = server(() => printed({ 'Content-Type': 'text/html' }))
    const args = ['post', 'export', postId, '--output', join(directory, 'post.pdf'), '--json']
    const result = await cli(args, fetch)
    expect(errorOf(result.stderr)).toMatchObject({ status: 502 })
    expect(await readdir(directory)).toEqual([])
  })

  it('leaves no file behind when the download breaks off', async () => {
    const directory = await temporary()
    const broken = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('%PDF'))
        controller.error(new Error('connection reset by private-host'))
      },
    })
    const { fetch } = server(
      () => new Response(broken, { headers: { 'Content-Type': 'application/pdf' } })
    )
    const args = ['post', 'export', postId, '--output', join(directory, 'post.pdf'), '--json']
    const result = await cli(args, fetch)
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'DOWNLOAD_INTERRUPTED',
      retryable: true,
      hint: 'Run the command again.',
    })
    expect(result.stderr).not.toContain('private-host')
    expect(await readdir(directory)).toEqual([])
  })

  it.each([
    ['POST_NOT_FOUND', 404, false, 'not found', 'teler post list'],
    ['ACCESS_DENIED', 403, false, 'cannot open it', 'teler post list'],
    ['POST_CHANGED', 409, false, 'changed', 'Try again'],
    ['FORMAT_UNSUPPORTED', 409, false, 'kind of post', undefined],
    ['PDF_RENDER_FAILED', 422, false, 'chart', 'Teler app'],
    ['PDF_RENDERER_NOT_CONFIGURED', 503, false, 'cannot make PDFs', 'administrator'],
    ['PDF_RENDERER_BUSY', 503, true, 'cannot make this PDF just now', 'half a minute'],
  ])('says what %s means', async (code, status, retryable, message, hint) => {
    const directory = await temporary()
    const args = ['post', 'export', postId, '--output', join(directory, 'post.pdf'), '--json']
    const result = await cli(args, server(() => refusal(status, code)).fetch)
    const error = errorOf(result.stderr)
    expect(result.exitCode).toBe(1)
    expect(error).toMatchObject({ code, status, retryable })
    expect(error.message).toContain(message)
    if (hint) expect(error.hint).toContain(hint)
    expect(String(error.hint)).not.toContain('--idempotency-key')
    expect(await readdir(directory)).toEqual([])
  })

  it('keeps how long to wait when Teler is busy', async () => {
    const output = join(await temporary(), 'post.pdf')
    const busy = () =>
      Response.json(
        { code: 'PDF_RENDERER_BUSY' },
        { status: 503, headers: { 'Retry-After': '30' } }
      )
    const args = ['post', 'export', postId, '--output', output, '--json']
    expect(errorOf((await cli(args, server(busy).fetch)).stderr).retryAfterMs).toBe(30_000)
  })

  it('says when an older server does not make PDFs for the CLI', async () => {
    const output = join(await temporary(), 'post.pdf')
    const { fetch } = server(() => Response.json({ code: 'FORBIDDEN' }, { status: 403 }))
    const args = ['post', 'export', postId, '--output', output, '--json']
    expect(errorOf((await cli(args, fetch)).stderr).code).toBe('CLI_NOT_ALLOWED')
  })
})

describe('post export with --file', () => {
  it('still makes the PDF of the HTML it is given, and replaces the output file', async () => {
    const directory = await temporary()
    const file = join(directory, 'request.json')
    const output = join(directory, 'post.pdf')
    await writeFile(file, JSON.stringify({ html: '<p>Hi</p>' }))
    await writeFile(output, 'an older PDF')
    const { fetch, sent } = server(() => printed())
    const args = ['post', 'export', postId, '--file', file, '--output', output]
    const result = await cli([...args, '--json'], fetch)
    expect(sent).toEqual([
      {
        method: 'POST',
        path: path.replace('/server-pdf', '/pdf'),
        body: { html: '<p>Hi</p>' },
      },
    ])
    expect(JSON.parse(result.stdout)).toEqual({ path: output })
    expect(await readFile(output, 'utf8')).toBe(pdf)
    expect((await cli([...args, '--language', 'ca'], fetch)).exitCode).toBe(2)
  })
})

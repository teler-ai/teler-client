import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix, type Sent } from './housekeeping.test-support'

const postId = `post_${suffix}`
const copyId = 'post_01m2mgs69ge8nvmkdg6924cgg9'
const query = `?organizationId=${orgId}`
const base = `/api/post/${postId}`
const revision = '2026-12-24T10:00:00.000Z'
const written = '<style>.pg-a{color:var(--primary)}</style>\n<p class="pg-a">Hi é</p>'
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })))
})

async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-page-'))
  directories.push(directory)
  return directory
}

/** The post as `post get` reads it, and any page version in its written form. */
const posts =
  (post: Record<string, unknown> = {}) =>
  ({ path }: Sent) =>
    path.startsWith(`${base}/pages/`)
      ? {
          page: { kind: 'report', version: Number(/pages\/(\d+)/.exec(path)?.[1]), html: 'x' },
          content: 'Hi',
          written,
        }
      : { id: postId, revision, page: { version: 4 }, ...post }

const errorOf = (stderr: string) => JSON.parse(stderr).error as Record<string, unknown>

/** What an older server answers a CLI sign-in on a route it does not open to it. */
const olderServers = [
  () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  () => Response.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 }),
]

describe('post duplicate', () => {
  const copy = {
    id: copyId,
    title: 'Q3 \u001b[31mcopy',
    visibility: 'private',
    revision,
    duplicate: { filesNotCopied: 0 },
  }

  /** Records the idempotency key of each request beside it. */
  function keyed(answer: (sent: Sent) => unknown) {
    const { fetch, sent } = server(answer)
    const keys: (string | null)[] = []
    return {
      sent,
      keys,
      fetch: async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') keys.push(new Headers(init.headers).get('Idempotency-Key'))
        return await fetch(url, init)
      },
    }
  }

  it('copies the post under a key of its own and says what the server made', async () => {
    const { fetch, sent, keys } = keyed(() => Response.json(copy, { status: 201 }))
    const result = await cli(['post', 'duplicate', postId], fetch)
    expect(result.stderr).toBe('')
    expect(sent).toEqual([{ method: 'POST', path: `${base}/duplicate${query}`, body: {} }])
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.stdout).toBe(
      `Copied ${postId} to ${copyId}, "Q3 \\x1b[31mcopy". Only you can see it.\n`
    )
  })

  it('sends the title and the key it is given, and reports the copy as JSON', async () => {
    const { fetch, sent, keys } = keyed(() => copy)
    const result = await cli(
      ['post', 'duplicate', postId, '--title', 'Q4', '--idempotency-key', 'copy-1', '--json'],
      fetch
    )
    expect(sent[0]?.body).toEqual({ title: 'Q4' })
    expect(keys).toEqual(['copy-1'])
    expect(JSON.parse(result.stdout)).toEqual({
      postId: copyId,
      copyOf: postId,
      title: copy.title,
      visibility: 'private',
      filesNotCopied: 0,
      revision,
      idempotencyKey: 'copy-1',
    })
  })

  it('says how many Files the copy does not have, and never that it is private when it is not', async () => {
    const { fetch } = keyed(() => ({
      ...copy,
      title: null,
      visibility: 'team',
      duplicate: { filesNotCopied: 2 },
    }))
    const result = await cli(['post', 'duplicate', postId], fetch)
    expect(result.stdout).toBe(
      `Copied ${postId} to ${copyId}.\n2 Files were not copied: you can no longer attach them.\n`
    )
  })

  it('names the key to retry with when the answer may be lost', async () => {
    const { fetch, keys } = keyed(() => refusal(503, 'PLAN_LOOKUP_UNAVAILABLE'))
    const result = await cli(['post', 'duplicate', postId, '--json'], fetch)
    expect(result.exitCode).toBe(1)
    const error = errorOf(result.stderr)
    expect(error.code).toBe('POST_COPY_UNCERTAIN')
    expect(error.hint).toBe(
      `Retry with --idempotency-key ${keys[0]}: if the copy was made, it is not made again.`
    )
  })

  it.each([
    ['POST_QUOTA_EXCEEDED', 402, 'this month'],
    ['IDEMPOTENCY_KEY_CONFLICT', 409, 'already used'],
    ['ACCESS_DENIED', 403, 'author'],
    ['POST_NOT_FOUND', 404, 'not found'],
    ['RESOURCE_NOT_FOUND', 404, 'not found'],
    ['PUBLICATION_SCOPE_DENIED', 404, 'not found'],
    ['RESOURCE_BUSY', 409, 'busy'],
  ])('says what %s means', async (code, status, message) => {
    const result = await cli(
      ['post', 'duplicate', postId, '--json'],
      keyed(() => refusal(status, code)).fetch
    )
    expect(errorOf(result.stderr)).toMatchObject({ code, status })
    expect(errorOf(result.stderr).message).toContain(message)
  })

  it('refuses bad arguments before it asks Teler anything', async () => {
    const { fetch, sent } = keyed(() => copy)
    for (const args of [
      [],
      ['post_1'],
      [postId, 'extra'],
      [postId, '--yes'],
      [postId, '--title', 'x'.repeat(201)],
      [postId, '--idempotency-key', 'x'.repeat(129)],
    ])
      expect((await cli(['post', 'duplicate', ...args], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

describe('post pages', () => {
  const versions = [
    { number: 4, kind: 'report', source: 'editor', createdAt: '2026-12-24T09:30:00.000Z' },
    { number: 2, kind: 'deck', source: 'agent', createdAt: '2026-12-22T08:00:00.000Z' },
  ]

  it('lists the versions Teler keeps, newest first', async () => {
    const { fetch, sent } = server(() => ({ versions }))
    const plain = await cli(['post', 'pages', postId], fetch)
    expect(sent).toEqual([{ method: 'GET', path: `${base}/pages${query}`, body: undefined }])
    expect(plain.stdout).toBe(
      '4\treport\teditor\t2026-12-24 09:30 UTC\n2\tdeck\tagent\t2026-12-22 08:00 UTC\n'
    )
    const json = await cli(['post', 'pages', postId, '--json'], fetch)
    expect(JSON.parse(json.stdout)).toEqual({ postId, versions })
  })

  it('says so when the post never had a page', async () => {
    const result = await cli(['post', 'pages', postId], server(() => ({ versions: [] })).fetch)
    expect(result.stdout).toBe('This post keeps no page versions: it is still plain Markdown.\n')
  })
})

describe('post page', () => {
  it('prints the page the post shows, and the revision an update needs', async () => {
    const { fetch, sent } = server(posts())
    const plain = await cli(['post', 'page', postId], fetch)
    expect(plain.stderr).toBe('')
    // The revision is read before the page: a change in between makes an update fail, never
    // overwrite what someone else saved.
    expect(sent.map(({ path }) => path)).toEqual([
      `${base}${query}&include=metadata`,
      `${base}/pages/4${query}&form=written`,
    ])
    expect(plain.stdout).toBe(
      `${written}\n\nVersion 4 (report). To change it, send the page with expectedRevision ${revision}.\n`
    )
    const json = await cli(['post', 'page', postId, '--json'], fetch)
    expect(JSON.parse(json.stdout)).toEqual({
      postId,
      version: 4,
      kind: 'report',
      revision,
      page: written,
    })
  })

  it('reads an earlier version by its number', async () => {
    const { fetch, sent } = server(posts())
    const result = await cli(['post', 'page', postId, '2', '--json'], fetch)
    expect(sent.at(-1)?.path).toBe(`${base}/pages/2${query}&form=written`)
    expect(JSON.parse(result.stdout)).toMatchObject({ version: 2, revision })
  })

  it('leaves the revision out when the server gives none', async () => {
    const { fetch } = server(posts({ revision: undefined }))
    expect((await cli(['post', 'page', postId], fetch)).stdout).toEndWith(
      '\n\nVersion 4 (report).\n'
    )
    const json = await cli(['post', 'page', postId, '--json'], fetch)
    expect(JSON.parse(json.stdout)).not.toHaveProperty('revision')
  })

  it('saves the page exactly, and never replaces a file', async () => {
    const directory = await temporary()
    const path = join(directory, 'page.html')
    const { fetch } = server(posts())
    const saved = await cli(['post', 'page', postId, '--output', path, '--json'], fetch)
    expect(await readFile(path, 'utf8')).toBe(written)
    expect(JSON.parse(saved.stdout)).toEqual({
      postId,
      version: 4,
      kind: 'report',
      revision,
      path,
      bytes: Buffer.byteLength(written),
    })
    await writeFile(path, 'mine')
    const refused = await cli(['post', 'page', postId, '--output', path], fetch)
    expect(refused.exitCode).toBe(2)
    expect(await readFile(path, 'utf8')).toBe('mine')
    expect(await readdir(directory)).toEqual(['page.html'])
    const other = join(directory, 'other.html')
    const plain = await cli(['post', 'page', postId, '--output', other], fetch)
    expect(plain.stdout).toBe(
      `Saved to ${other}\nVersion 4 (report). To change it, send the page with expectedRevision ${revision}.\n`
    )
  })

  it('keeps terminal control characters off the screen', async () => {
    const { fetch } = server(({ path }) =>
      path.includes('/pages/')
        ? { page: { kind: 'report', version: 4 }, written: '<p>\u001b[31m\n\tx</p>' }
        : { revision, page: { version: 4 } }
    )
    const { stdout } = await cli(['post', 'page', postId], fetch)
    expect(stdout).toStartWith('<p>[31m\n\tx</p>\n')
  })

  it('says why there is no page to show', async () => {
    const markdown = await cli(
      ['post', 'page', postId, '--json'],
      server(posts({ page: undefined })).fetch
    )
    expect(errorOf(markdown.stderr)).toMatchObject({
      code: 'POST_HAS_NO_PAGE',
      hint: expect.stringContaining('teler post get'),
    })
    const hidden = server(posts({ page: undefined, isPageHidden: true }))
    const off = await cli(['post', 'page', postId, '--json'], hidden.fetch)
    expect(errorOf(off.stderr).code).toBe('POST_PAGES_OFF')
    const named = await cli(
      ['post', 'page', postId, '2', '--json'],
      server(({ path }) => (path.includes('/pages/') ? { content: 'Hi' } : { revision })).fetch
    )
    expect(errorOf(named.stderr).code).toBe('POST_PAGES_OFF')
  })

  it('never passes the stored form off as the written one', async () => {
    const { fetch } = server(({ path }) =>
      path.includes('/pages/')
        ? { page: { kind: 'report', version: 4, html: '<p>stored</p>' }, content: 'Hi' }
        : { revision, page: { version: 4 } }
    )
    const result = await cli(['post', 'page', postId, '--json'], fetch)
    expect(errorOf(result.stderr).code).toBe('CLI_NOT_ALLOWED')
    expect(result.stdout).toBe('')
  })

  it('names the versions command when that version is gone', async () => {
    const { fetch } = server(({ path }) =>
      path.includes('/pages/') ? refusal(404, 'PAGE_VERSION_NOT_FOUND') : { revision }
    )
    const { stderr } = await cli(['post', 'page', postId, '2', '--json'], fetch)
    expect(errorOf(stderr).hint).toContain('teler post pages <post-id>')
  })
})

describe('post restore-page', () => {
  const restored = { id: postId, revision: '2026-12-24T11:00:00.000Z', page: { version: 5 } }

  it('restores against the revision it has just read and says what the post shows now', async () => {
    const { fetch, sent } = server(({ method }) =>
      method === 'POST' ? { ...restored, visibility: 'team' } : { revision }
    )
    const plain = await cli(['post', 'restore-page', postId, '2', '--yes'], fetch)
    expect(plain.stderr).toBe('')
    expect(sent).toEqual([
      { method: 'GET', path: `${base}${query}&include=metadata`, body: undefined },
      {
        method: 'POST',
        path: `${base}/pages/2/restore${query}`,
        body: { expectedRevision: revision },
      },
    ])
    expect(plain.stdout).toBe(
      `Restored version 2: ${postId} now shows it as version 5. Its readers see it now.\n` +
        `The page it replaced is still in \`teler post pages ${postId}\`. Revision: ${restored.revision}\n`
    )
  })

  it('sends the revision it is given without reading the post, and reports JSON', async () => {
    const { fetch, sent } = server(() => ({ ...restored, visibility: 'private' }))
    const args = ['post', 'restore-page', postId, '2', '--revision', revision, '--yes']
    const json = await cli([...args, '--json'], fetch)
    expect(sent.map(({ method }) => method)).toEqual(['POST'])
    expect(JSON.parse(json.stdout)).toEqual({
      postId,
      restoredVersion: 2,
      version: 5,
      visibility: 'private',
      revision: restored.revision,
    })
    const plain = await cli(args, fetch)
    expect(plain.stdout).toStartWith(`Restored version 2: ${postId} now shows it as version 5.\n`)
  })

  it('changes nothing without --yes or with a bad version or revision', async () => {
    const { fetch, sent } = server(() => restored)
    const refused = await cli(['post', 'restore-page', postId, '2'], fetch)
    expect(refused.exitCode).toBe(2)
    expect(refused.stderr).toContain('--yes')
    for (const args of [
      [postId, '0', '--yes'],
      [postId, '1.5', '--yes'],
      [postId, 'last', '--yes'],
      [postId, '2147483648', '--yes'],
      [postId, '--yes'],
      [postId, '2', '--revision', 'yesterday', '--yes'],
    ])
      expect((await cli(['post', 'restore-page', ...args], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })

  it('says when the post changed meanwhile, or the old page is no longer accepted', async () => {
    const args = ['post', 'restore-page', postId, '2', '--revision', revision, '--yes', '--json']
    const changed = await cli(args, server(() => refusal(409, 'CONFLICT')).fetch)
    expect(errorOf(changed.stderr).message).toContain('nothing was restored')
    const review = await cli(
      args,
      server(() => refusal(409, 'PERSONAL_DATA_REVIEW_REQUIRED')).fetch
    )
    expect(errorOf(review.stderr).message).toContain('public')
    const issues = [{ code: 'page-chart', message: 'This chart is gone', path: 'figure' }]
    const old = await cli(
      args,
      server(() => Response.json({ code: 'INVALID_PAGE', issues }, { status: 422 })).fetch
    )
    expect(errorOf(old.stderr)).toMatchObject({
      code: 'INVALID_PAGE',
      issues,
      hint: expect.stringContaining('teler post page <post-id> <version>'),
    })
  })
})

describe('an older server', () => {
  it('says that each of these commands is not open to the CLI yet', async () => {
    const commands = [
      ['duplicate', postId],
      ['pages', postId],
      ['page', postId],
      ['restore-page', postId, '2', '--revision', revision, '--yes'],
    ]
    for (const command of commands)
      for (const forbidden of olderServers) {
        const { fetch } = server(({ path }) =>
          path.startsWith(`${base}${query}`) ? { revision, page: { version: 4 } } : forbidden()
        )
        const { exitCode, stderr } = await cli(['post', ...command, '--json'], fetch)
        expect(exitCode).toBe(1)
        expect(errorOf(stderr)).toMatchObject({
          code: 'CLI_NOT_ALLOWED',
          message: 'This Teler server does not let the CLI do this yet.',
        })
      }
  })

  it("tells the rules of a managed project apart from an older server's refusal", async () => {
    const { fetch } = server(() =>
      Response.json(
        { error: 'No', code: 'FORBIDDEN', details: { reason: 'ROLE_MISSING' } },
        { status: 403 }
      )
    )
    const { stderr } = await cli(['post', 'duplicate', postId, '--json'], fetch)
    expect(errorOf(stderr)).toMatchObject({ code: 'FORBIDDEN', reason: 'ROLE_MISSING' })
    expect(errorOf(stderr).message).toContain('project')
  })
})

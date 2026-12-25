import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const postId = `post_${suffix}`
const fileId = `doc_${suffix}`
const path = `/api/post/${postId}/style?organizationId=${orgId}`
const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((folder) => rm(folder, { recursive: true })))
})

async function cssFile(css: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'teler-post-style-'))
  directories.push(directory)
  const file = join(directory, 'style.css')
  await writeFile(file, css)
  return file
}

const state = {
  choice: 'organization',
  own: null,
  organization: { documentId: fileId, name: 'House \u001b[31mstyle' },
  css: '.x{}',
  globals: '@font-face{}',
  page: { background: '#ffffff', ink: '#111111' },
  files: [{ documentId: fileId, name: 'House \u001b[31mstyle' }],
}
const own = {
  ...state,
  choice: 'own',
  own: { documentId: fileId, name: 'Launch', sha256: 'a'.repeat(64) },
}
const errorOf = (stderr: string) => JSON.parse(stderr).error as Record<string, unknown>

describe('post style', () => {
  it('says which style the post wears and which Files it can use', async () => {
    const { fetch, sent } = server(() => state)
    const plain = await cli(['post', 'style', postId], fetch)
    expect(sent).toEqual([{ method: 'GET', path, body: undefined }])
    expect(plain.stdout).toBe(
      `This post wears the organization's style, House \\x1b[31mstyle (${fileId}).\n` +
        `Style Files you can use:\n${fileId}\tHouse \\x1b[31mstyle\n`
    )
    const json = await cli(['post', 'style', postId, '--json'], fetch)
    const { choice, own, organization, files } = state
    // The whole CSS, with its fonts, does not belong in the answer to "what does it wear".
    for (const key of ['css', 'globals', 'page'])
      expect(JSON.parse(json.stdout)).not.toHaveProperty(key)
    expect(JSON.parse(json.stdout)).toEqual({ postId, choice, own, organization, files })
  })

  it('words each other choice', async () => {
    for (const [answer, words] of [
      [
        { ...state, organization: null, files: [] },
        "This post wears the organization's style, and the organization has set none.",
      ],
      [{ ...state, choice: 'plain', files: [] }, 'This post wears no style.'],
      [{ ...own, files: [] }, `This post wears its own style, Launch (${fileId}).`],
    ] as const) {
      const result = await cli(['post', 'style', postId], server(() => answer).fetch)
      expect(result.stdout).toBe(`${words}\nThere are no style Files to choose from.\n`)
    }
  })
})

describe('post set-style', () => {
  it('sends each choice and says what the post wears by the answer', async () => {
    for (const [args, body] of [
      [['--organization'], { style: 'organization' }],
      [['--plain'], { style: 'plain' }],
      [['--style-file', fileId], { style: 'file', fileId }],
    ] as const) {
      const { fetch, sent } = server(() => own)
      const plain = await cli(['post', 'set-style', postId, ...args], fetch)
      expect(plain.stderr).toBe('')
      expect(sent).toEqual([{ method: 'PUT', path, body }])
      expect(plain.stdout).toBe(`This post now wears its own style, Launch (${fileId}).\n`)
      const json = await cli(['post', 'set-style', postId, ...args, '--json'], fetch)
      expect(JSON.parse(json.stdout)).toEqual({
        postId,
        choice: 'own',
        own: own.own,
        organization: own.organization,
      })
    }
  })

  it('saves CSS from a file as a style File and reports the File', async () => {
    const file = await cssFile('.x { color: var(--primary) }')
    const { fetch, sent } = server(() => ({ applied: true, fileId, ...own }))
    const args = ['post', 'set-style', postId, '--css-file', file, '--name', ' Launch ']
    const plain = await cli(args, fetch)
    expect(sent).toEqual([
      {
        method: 'POST',
        path: path.replace('/style?', '/style/css?'),
        body: { css: '.x { color: var(--primary) }', name: 'Launch' },
      },
    ])
    expect(plain.stdout).toBe(`This post now wears its own style, Launch (${fileId}).\n`)
    const json = await cli([...args, '--json'], fetch)
    expect(JSON.parse(json.stdout)).toMatchObject({ postId, choice: 'own', fileId })
  })

  it('fails with the issues when the CSS was not applied, though the server answers 200', async () => {
    const file = await cssFile('@import url(x.css);')
    const { fetch } = server(() => ({
      applied: false,
      code: 'POST_STYLE_REFUSED',
      message: 'Server words the CLI does not repeat',
      issues: [{ path: null, code: 'at-rule', message: 'Remove\n`@import`' }],
    }))
    const args = ['post', 'set-style', postId, '--css-file', file, '--name', 'Launch']
    const plain = await cli(args, fetch)
    expect(plain.exitCode).toBe(1)
    expect(plain.stdout).toBe('')
    expect(plain.stderr).toBe(
      "teler: This style has CSS a post cannot use, so the post's style did not change.\n" +
        '  at-rule: Remove `@import`\n' +
        'hint: Fix each issue listed, then try again.\n'
    )
    const json = await cli([...args, '--json'], fetch)
    expect(errorOf(json.stderr)).toMatchObject({
      code: 'POST_STYLE_REFUSED',
      issues: [{ code: 'at-rule', message: 'Remove `@import`' }],
    })
  })

  it.each([
    ['STYLE_FILE_NOT_FOUND', 404, 'not found'],
    ['STYLE_FILE_NOT_READY', 409, 'still being saved'],
    ['POST_STYLE_NOT_WEB_PACKAGE', 422, 'not a style File'],
    ['POST_STYLE_NO_CSS', 422, 'no CSS'],
    ['POST_STYLE_REFUSED', 422, 'cannot use'],
    ['FILES_NOT_ALLOWED', 403, 'Files'],
    ['ACCESS_DENIED', 403, 'author'],
  ])('says what %s means', async (code, status, message) => {
    const { fetch } = server(() => refusal(status, code))
    const result = await cli(['post', 'set-style', postId, '--style-file', fileId, '--json'], fetch)
    expect(errorOf(result.stderr)).toMatchObject({ code, status })
    expect(errorOf(result.stderr).message).toContain(message)
    expect(result.stderr).not.toContain('Server words')
  })

  it('takes exactly one choice, and checks the CSS before it asks Teler anything', async () => {
    const { fetch, sent } = server(() => own)
    const file = await cssFile('.x{}')
    const empty = await cssFile(' \n')
    const large = await cssFile('x'.repeat(1_000_001))
    for (const args of [
      [],
      ['--organization', '--plain'],
      ['--style-file', fileId, '--css-file', file, '--name', 'Launch'],
      ['--style-file', 'doc_1'],
      ['--css-file', file],
      ['--plain', '--name', 'Launch'],
      ['--css-file', file, '--name', 'x'.repeat(121)],
      ['--css-file', `${file}.missing`, '--name', 'Launch'],
      ['--css-file', empty, '--name', 'Launch'],
      ['--css-file', large, '--name', 'Launch'],
    ])
      expect((await cli(['post', 'set-style', postId, ...args], fetch)).exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

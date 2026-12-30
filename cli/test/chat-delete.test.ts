import { describe, expect, it } from 'bun:test'
import type { CredentialStore } from '../src/credentials'
import { main } from '../src/index'

const chatId = 'chat_01m2mgs69ge8nvmkdg6924cgg9'
const store: CredentialStore = {
  get: async () => 'token-secret',
  set: async () => undefined,
  delete: async () => undefined,
}

async function remove(args: string[], respond: () => Response) {
  const requests: { url: string; method: string }[] = []
  let stdout = ''
  let stderr = ''
  const exitCode = await main(['chat', 'delete', ...args], {
    env: { TELER_URL: 'https://app.teler.example' },
    store,
    fetch: async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET' })
      return respond()
    },
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, requests, stdout, stderr }
}

describe('teler chat delete', () => {
  it('says what goes with the chat, and deletes nothing without --yes', async () => {
    const posts = `https://app.teler.example/api/post/chat/${chatId}`
    for (const [answer, counted] of [
      [{ items: [{ id: 'post_1' }, { id: 'post_2' }] }, ' (you can see 2)'],
      [{ items: [] }, ''],
      [{ unexpected: true }, ''],
    ] as const) {
      const result = await remove([chatId, '--json'], () => Response.json(answer))
      expect(result.exitCode).toBe(2)
      expect(result.requests).toEqual([{ url: posts, method: 'GET' }])
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'INVALID_INPUT',
        message: `Deleting a chat is permanent and cannot be undone. Its posts${counted} and its charts on dashboards go with it. Pass --yes to confirm, or use \`teler chat archive\` to keep them all.`,
      })
    }
  })

  it('says it also when the posts cannot be counted', async () => {
    const result = await remove([chatId], () =>
      Response.json({ error: 'Forbidden' }, { status: 403 })
    )
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('Its posts and its charts on dashboards go with it.')
  })

  it('permanently deletes one chat, named by ID or URL', async () => {
    for (const reference of [chatId, `https://app.teler.example/chat/${chatId}`]) {
      const result = await remove(
        [reference, '--yes', '--json'],
        () => new Response(null, { status: 204 })
      )
      expect(result.exitCode).toBe(0)
      expect(result.requests).toEqual([
        { url: `https://app.teler.example/api/chat/${chatId}?permanent=true`, method: 'DELETE' },
      ])
      expect(JSON.parse(result.stdout)).toEqual({ chatId, deleted: true })
    }
    const plain = await remove([chatId, '--yes'], () => new Response(null, { status: 204 }))
    expect(plain.stdout).toBe(`Deleted chat ${chatId}.\n`)
  })

  it('explains a refusal without a reason, which older servers give the CLI', async () => {
    const result = await remove([chatId, '--yes', '--json'], () =>
      Response.json({ error: 'Forbidden' }, { status: 403 })
    )
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'CHAT_DELETE_REFUSED',
      status: 403,
      message: 'Teler refused to delete this chat from the CLI (HTTP 403).',
      hint: 'Older Teler servers do not let the CLI delete chats; delete it in the Teler app.',
    })
  })

  it("refuses someone else's chat in plain words", async () => {
    const result = await remove([chatId, '--yes'], () =>
      Response.json({ error: 'Access denied', code: 'ACCESS_DENIED' }, { status: 403 })
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe('teler: You can only delete your own chats.\ncode: ACCESS_DENIED\n')
  })
})

async function archive(args: string[], respond: () => Response) {
  const requests: { url: string; method: string }[] = []
  let stdout = ''
  let stderr = ''
  const exitCode = await main(['chat', 'archive', ...args], {
    env: { TELER_URL: 'https://app.teler.example' },
    store,
    fetch: async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET' })
      return respond()
    },
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, requests, stdout, stderr }
}

describe('teler chat archive', () => {
  it('archives one chat, keeping its messages, without asking for --yes', async () => {
    for (const reference of [chatId, `https://app.teler.example/chat/${chatId}`]) {
      const result = await archive([reference, '--json'], () => new Response(null, { status: 204 }))
      expect(result.exitCode).toBe(0)
      expect(result.requests).toEqual([
        { url: `https://app.teler.example/api/chat/${chatId}`, method: 'DELETE' },
      ])
      expect(JSON.parse(result.stdout)).toEqual({ chatId, archived: true })
    }
    const plain = await archive([chatId], () => new Response(null, { status: 204 }))
    expect(plain.stdout).toBe(
      `Archived chat ${chatId}; it no longer appears in chat lists. \`teler chat show\` still opens it and \`teler chat unarchive\` brings it back.\n`
    )
  })

  it("refuses someone else's chat in plain words", async () => {
    const result = await archive([chatId], () =>
      Response.json({ error: 'Access denied', code: 'ACCESS_DENIED' }, { status: 403 })
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toBe('teler: You can only archive your own chats.\ncode: ACCESS_DENIED\n')
  })

  it('explains a refusal without a reason, which older servers give the CLI', async () => {
    const result = await archive([chatId, '--json'], () =>
      Response.json({ error: 'Forbidden' }, { status: 403 })
    )
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'CHAT_ARCHIVE_REFUSED',
      status: 403,
      hint: 'Older Teler servers do not let the CLI archive chats.',
    })
  })

  it('takes exactly one chat', async () => {
    const result = await archive(['--json'], () => new Response(null, { status: 204 }))
    expect(result.exitCode).toBe(2)
    expect(result.requests).toEqual([])
  })
})

describe('teler chat delete help', () => {
  it('says a deletion cannot be undone and points to archive', async () => {
    let stdout = ''
    await main(['schema', 'chat.delete', '--json'], { writeOut: (text) => void (stdout += text) })
    const description = (JSON.parse(stdout) as { command: { description: string } }).command
      .description
    expect(description).toContain('cannot be undone')
    expect(description).toContain('chat archive')
  })
})

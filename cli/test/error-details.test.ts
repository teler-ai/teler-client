import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const chatId = 'chat_01m2mgs69ge8nvmkdg6924cgg9'
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'token-secret' }

/** `chat show` against a server that refuses with `response`. */
async function show(response: () => Promise<Response>, json: boolean) {
  let stderr = ''
  const exitCode = await main(['chat', 'show', chatId, ...(json ? ['--json'] : [])], {
    env,
    fetch: async () => response(),
    writeOut: () => undefined,
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, stderr }
}

function refusal(status: number, body: unknown, headers: Record<string, string> = {}) {
  return async () => Response.json(body, { status, headers })
}

describe('error details', () => {
  it("gives the request's ID, in --json and in plain output", async () => {
    const response = refusal(
      500,
      { error: 'Internal server error', code: 'INTERNAL_ERROR' },
      { 'X-Request-Id': 'req-8f14e45f' }
    )
    const json = await show(response, true)
    expect(JSON.parse(json.stderr).error).toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 500,
      requestId: 'req-8f14e45f',
    })
    const plain = await show(response, false)
    expect(plain.stderr).toBe(
      'teler: Teler API request failed (500 INTERNAL_ERROR)\nrequest id: req-8f14e45f\n'
    )
  })

  it('reads the ID an edge proxy gives when the server gives none', async () => {
    const result = await show(refusal(502, {}, { 'CF-Ray': '8f14e45fceea167a-MAD' }), true)
    expect(JSON.parse(result.stderr).error.requestId).toBe('8f14e45fceea167a-MAD')
  })

  it('drops a request ID that is not a plain token', async () => {
    const result = await show(refusal(500, {}, { 'X-Request-Id': 'a b\u0007<script>' }), true)
    expect(JSON.parse(result.stderr).error).not.toHaveProperty('requestId')
  })

  it('names the rule a managed project refused with, once when it is the code itself', async () => {
    for (const [code, reason, message] of [
      ['FORBIDDEN', 'POLICY_BLOCKED', 'Teler API request failed (403 FORBIDDEN POLICY_BLOCKED)'],
      ['PLAN_REQUIRED', 'PLAN_REQUIRED', 'Teler API request failed (403 PLAN_REQUIRED)'],
    ] as const) {
      const response = refusal(403, { error: 'No', code, details: { reason } })
      const { error } = JSON.parse((await show(response, true)).stderr)
      expect(error).toMatchObject({ code, reason, message })
    }
    const text = refusal(403, { code: 'FORBIDDEN', details: { reason: 'Ask <b>Ana</b>' } })
    expect(JSON.parse((await show(text, true)).stderr).error).not.toHaveProperty('reason')
  })

  it("names the code when the CLI's own message leaves it out", async () => {
    const result = await main(['chat', 'delete', chatId, '--yes'], {
      env,
      fetch: refusal(
        403,
        { error: 'Access denied', code: 'ACCESS_DENIED' },
        { 'X-Request-Id': 'req-1' }
      ),
      writeOut: () => undefined,
      writeErr: (text) => {
        expect(text).toBe(
          'teler: You can only delete your own chats.\ncode: ACCESS_DENIED · request id: req-1\n'
        )
      },
    })
    expect(result).toBe(1)
  })

  it('says to wait and retry only for rate limits and unavailable capacity', async () => {
    for (const [status, code] of [
      [429, 'RATE_LIMITED'],
      [429, undefined],
      [503, 'UNAVAILABLE'],
    ] as const) {
      const result = await show(refusal(status, code ? { code } : {}), true)
      expect(JSON.parse(result.stderr).error).toMatchObject({
        retryable: true,
        hint: expect.stringContaining('Wait and retry'),
      })
    }
  })

  it('never says to retry a limit that waiting does not lift', async () => {
    for (const code of ['STEER_LIMIT', 'QUOTA_EXCEEDED']) {
      const json = await show(refusal(429, { code }), true)
      const error = JSON.parse(json.stderr).error as Record<string, unknown>
      expect(error).toMatchObject({ code, retryable: false })
      expect(error).not.toHaveProperty('retrySafety')
      expect(String(error.hint ?? '')).not.toContain('retry')
      const plain = await show(refusal(429, { code }), false)
      expect(plain.stderr).not.toContain('retry')
    }
  })
})

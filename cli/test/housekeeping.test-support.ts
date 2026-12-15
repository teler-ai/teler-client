import { main } from '../src/index'

export const suffix = '01m2k72d22fqe8ww472ycs3px3'
export const orgId = `org_${suffix}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }

export interface Sent {
  method: string
  path: string
  body: unknown
}

/** A Teler that records each request and answers it; a `Response` answer is sent as it is. */
export function server(answer: (sent: Sent) => unknown) {
  const sent: Sent[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url)
    const text = typeof init?.body === 'string' ? init.body : undefined
    const request = {
      method: init?.method ?? 'GET',
      path: parsed.pathname + parsed.search,
      body: text === undefined ? undefined : (JSON.parse(text) as unknown),
    }
    if (request.path === '/api/teler-cli/me') return Response.json({ activeOrganizationId: orgId })
    sent.push(request)
    const answered = answer(request)
    return answered instanceof Response ? answered : Response.json(answered)
  }
  return { fetch, sent }
}

export function refusal(status: number, code: string) {
  return Response.json({ error: 'Server words the CLI does not repeat', code }, { status })
}

export async function cli(argv: string[], fetch: ReturnType<typeof server>['fetch']) {
  let stdout = ''
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    fetch,
    writeOut: (text) => (stdout += text),
    writeErr: (text) => (stderr += text),
  })
  return { exitCode, stdout, stderr }
}

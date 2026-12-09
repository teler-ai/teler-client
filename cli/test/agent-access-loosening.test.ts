import { describe, expect, it } from 'bun:test'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const organizationId = `org_${suffix}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }

const MESSAGE = 'The teler CLI can only narrow your own Agent Access; nothing was changed.'
const HINT =
  "To loosen it, use Agent access in the Teler app. Owners and admins change the organization's policy in Agent controls, under Guardrails."

function policyResponse() {
  return {
    success: true,
    data: {
      organizationId,
      membershipId: `member_${suffix}`,
      organization: {
        revision: 3,
        policy: { formatVersion: 1, catalogVersion: 1, default: 'permitted', rules: [] },
      },
      member: {
        revision: 7,
        policy: { formatVersion: 1, catalogVersion: 1, default: 'ask', rules: [] },
      },
    },
  }
}

/** Teler refuses a CLI change that loosens Agent Access, with its own words in the body. */
async function setRefused(argv: string[], refusal: Record<string, unknown> = {}) {
  const methods: string[] = []
  let stderr = ''
  const exitCode = await main(argv, {
    env,
    writeOut: () => undefined,
    writeErr: (text) => {
      stderr += text
    },
    fetch: async (_url, init) => {
      const method = init?.method ?? 'GET'
      methods.push(method)
      return method === 'GET'
        ? Response.json(policyResponse())
        : Response.json(
            {
              code: 'TELER_CLI_POLICY_CHANGE_DENIED',
              message: 'private-server-text',
              ...refusal,
            },
            { status: 403 }
          )
    },
  })
  return { exitCode, methods, stderr }
}

const loosen = ['agent-access', 'set', '--org', organizationId, '--preset', 'allow-everything']

describe('a CLI change that loosens Agent Access', () => {
  it('says the CLI can only narrow it, and where to loosen it, in its own words', async () => {
    const result = await setRefused([...loosen, '--yes'])
    expect(result.exitCode).toBe(1)
    // Refused once, never retried.
    expect(result.methods).toEqual(['GET', 'PATCH'])
    expect(result.stderr).toBe(
      `teler: ${MESSAGE}\nhint: ${HINT}\ncode: TELER_CLI_POLICY_CHANGE_DENIED\n`
    )
  })

  it('gives automation the code, the status and the hint', async () => {
    const result = await setRefused([...loosen, '--yes', '--json'])
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'TELER_CLI_POLICY_CHANGE_DENIED',
        message: MESSAGE,
        status: 403,
        retryable: false,
        hint: HINT,
      },
    })
  })

  it('never echoes the refusal text, even a plain-text hint', async () => {
    for (const json of [false, true]) {
      const result = await setRefused([...loosen, '--yes', ...(json ? ['--json'] : [])], {
        hint: 'private-server-hint',
      })
      expect(result.stderr).toContain(HINT)
      for (const text of ['private-server-text', 'private-server-hint', 'private-token'])
        expect(result.stderr).not.toContain(text)
    }
  })
})

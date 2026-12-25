import { z } from 'zod'
import { ApiError, type RefusalDetails } from './errors'
import { refusalIssues } from './refusal-issues'
import { clientHeaders } from './version'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** Teler no longer supports this CLI version (HTTP 426). */
export const UPDATE_REQUIRED = 'CLIENT_UPDATE_REQUIRED'
const minVersionSchema = z.object({ minVersion: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/) })

async function updateRequiredMessage(response: Response): Promise<string> {
  const body = await response
    .clone()
    .json()
    .catch(() => null)
  const parsed = minVersionSchema.safeParse(body)
  const version = parsed.success ? ` to ${parsed.data.minVersion} or later` : ''
  return `This version of the teler CLI is no longer supported. Update the teler CLI${version}.`
}

/** Teler refused a CLI change that loosens Agent Access (HTTP 403); only narrowing is allowed. */
const POLICY_CHANGE_DENIED = 'TELER_CLI_POLICY_CHANGE_DENIED'
const POLICY_CHANGE_DENIED_MESSAGE =
  'The teler CLI can only narrow your own Agent Access; nothing was changed.'

const errorCode = z.string().regex(/^[A-Z0-9_]{1,64}$/)
// A refusal's code, at the top level or inside `error` (File and code-run routes nest it).
const errorSchema = z.object({
  code: errorCode.optional(),
  error: z.unknown().optional(),
})
const nestedErrorSchema = z.object({ error: z.object({ code: errorCode }) })
// Why a schedule was refused (`code` SCHEDULE_REFUSED), or in `details` which rule of a managed
// project refused (`code` FORBIDDEN), as a code only.
const reasonSchema = z.union([
  z.object({ reason: errorCode }),
  z.object({ details: z.object({ reason: errorCode }) }).transform(({ details }) => details),
])
// A refusal's next step in the server's words, as one line of plain text; anything else is dropped.
const hintSchema = z
  .string()
  .transform((hint) => hint.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(500)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u)
  )
const hintBodySchema = z.union([
  z.object({ hint: hintSchema }),
  z.object({ error: z.object({ hint: hintSchema }) }).transform(({ error }) => error),
])
// The plan's run limit a TIME_LIMIT_EXCEEDED refusal states, as a number only.
const limitSchema = z.object({ limitSeconds: z.number().int().positive().max(86_400) })
// Only plain capability ids; a malformed list is dropped, never echoed.
const capabilitiesSchema = z.object({
  capabilities: z
    .array(z.string().regex(/^[a-z]+(?:\.[a-z]+)+$/))
    .max(64)
    .optional(),
})

// What keeps a resource in use, as plain lowercase names; anything else is dropped.
const reasonsSchema = z
  .object({ reasons: z.array(z.unknown()).max(16) })
  .transform(({ reasons }) =>
    reasons.filter(
      (reason): reason is string =>
        typeof reason === 'string' && /^[a-z]+(?:-[a-z]+)*$/.test(reason)
    )
  )

// Why this person cannot choose "In every project" (`code` EVERY_PROJECT_FORBIDDEN).
const everyProjectSchema = z.object({
  reason: z.enum(['not_item_owner', 'owner_or_admin', 'private_item_managed', 'sample']),
})

// The person's own source tables; a command that prints them escapes them.
const tablesSchema = z.object({ tables: z.array(z.string().min(1).max(256)).min(1).max(5) })

// Why a source could not be read, and how many Agents wait for a table. Each is dropped unless it
// has this shape, and only a command's own words for it are printed.
const sourceErrorSchema = z.object({ errorCode: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/) })
const agentsSchema = z.object({ agents: z.number().int().positive() })

function refusalDetails(body: unknown): RefusalDetails {
  return { ...sourceErrorSchema.safeParse(body).data, ...agentsSchema.safeParse(body).data }
}

const MAX_RETRY_AFTER_MS = 15 * 60_000

const requestIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)

/** The request's ID from the server, else from the proxy in front of it; only a plain token. */
function requestIdOf(response: Response): string | undefined {
  for (const name of ['X-Request-Id', 'CF-Ray']) {
    const parsed = requestIdSchema.safeParse(response.headers.get(name)?.trim())
    if (parsed.success) return parsed.data
  }
  return undefined
}

function retryAfterMilliseconds(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  // The server's whole wait: sync must send nothing until it passes (bounded).
  return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS)
}

/** A refusal in the CLI's own words: its status, code and request ID, nothing else. */
function ownWords(message: string, response: Response, code: string): ApiError {
  const { status } = response
  return new ApiError(
    message,
    status,
    code,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    requestIdOf(response)
  )
}

export function resolveApiUrl(baseUrl: URL, path: string): string {
  let resolved: URL
  try {
    resolved = new URL(path, baseUrl)
  } catch {
    throw new ApiError('Teler API returned an invalid endpoint', 502)
  }
  if (!path.startsWith('/') || path.startsWith('//') || resolved.origin !== baseUrl.origin) {
    throw new ApiError('Teler API endpoint escaped the configured origin', 502)
  }
  return resolved.toString()
}

export class TelerApiClient {
  constructor(
    readonly baseUrl: URL,
    private readonly token: string | undefined,
    private readonly fetchImpl: FetchLike = fetch
  ) {}

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    for (const [name, value] of Object.entries(clientHeaders())) headers.set(name, value)
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`)
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
    const endpoint = resolveApiUrl(this.baseUrl, path)
    let response: Response
    try {
      response = await this.fetchImpl(endpoint, {
        ...init,
        headers,
        redirect: 'manual',
      })
    } catch {
      // Fetch implementations may embed URLs, authorization or provider text.
      throw new ApiError('Teler API request could not be completed', 503, 'NETWORK')
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ApiError('Teler API refused an authentication redirect', response.status)
    }
    if (!response.ok) {
      let code: string | undefined
      let capabilities: string[] | undefined
      let hint: string | undefined
      let reason: string | undefined
      let reasons: string[] | undefined
      let tables: string[] | undefined
      let issues: ApiError['issues']
      let details: RefusalDetails | undefined
      try {
        const body = (await response.clone().json()) as unknown
        const parsed = errorSchema.safeParse(body)
        const nested = nestedErrorSchema.safeParse(body)
        code = parsed.success
          ? (parsed.data.code ?? (nested.success ? nested.data.error.code : undefined))
          : undefined
        const refused = z.union([reasonSchema, everyProjectSchema]).safeParse(body)
        reason = refused.success ? refused.data.reason : undefined
        const held = reasonsSchema.safeParse(body)
        reasons = held.success ? held.data : undefined
        const about = tablesSchema.safeParse(body)
        tables = about.success ? about.data.tables : undefined
        issues = refusalIssues(body)
        details = refusalDetails(body)
        const named = capabilitiesSchema.safeParse(body)
        capabilities = named.success ? named.data.capabilities : undefined
        const limit = limitSchema.safeParse(body)
        const explained = hintBodySchema.safeParse(body)
        if (code === 'TIME_LIMIT_EXCEEDED' && limit.success)
          hint = `Your plan allows runs of up to ${limit.data.limitSeconds} seconds; lower --execution-timeout.`
        else if (explained.success) hint = explained.data.hint
      } catch {
        // Status is the safe fallback. Echo only the plain-text hint and issues, never the rest.
      }
      if (code === UPDATE_REQUIRED) {
        const message = await updateRequiredMessage(response)
        throw ownWords(message, response, code)
      }
      // The CLI's own words and next step (`errors.ts`); the refusal's text and hint are dropped.
      if (code === POLICY_CHANGE_DENIED) {
        throw ownWords(POLICY_CHANGE_DENIED_MESSAGE, response, code)
      }
      throw new ApiError(
        // An expired or revoked sign-in is not a failed request: the person signs in again.
        response.status === 401
          ? 'Your Teler sign-in has ended or is no longer valid'
          : `Teler API request failed (${response.status}${code ? ` ${code}` : ''}${reason && reason !== code ? ` ${reason}` : ''})`,
        response.status,
        code,
        retryAfterMilliseconds(response.headers.get('Retry-After')),
        capabilities,
        hint,
        reason,
        reasons,
        requestIdOf(response),
        tables,
        issues,
        details
      )
    }
    return response
  }

  async json<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
    const response = await this.request(path, init)
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new ApiError('Teler API returned an invalid response', 502)
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new ApiError('Teler API returned an invalid response', 502)
    return parsed.data
  }
}

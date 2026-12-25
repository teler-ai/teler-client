import { issueLines, type RefusalIssue } from './refusal-issues'

export class UsageError extends Error {
  readonly exitCode = 2
}

export class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** What the person or agent can do next. */
    readonly hint?: string,
    /** What to fix in the page or style that was refused. */
    readonly issues?: readonly RefusalIssue[]
  ) {
    super(message)
  }
}

/** What a refusal says beside its code, in a fixed shape: a command words it, nothing prints it. */
export interface RefusalDetails {
  /** Why a source could not be read, as a plain lowercase name. */
  errorCode?: string
  /** How many Agents start when a table updates. */
  agents?: number
}

export class ApiError extends Error {
  readonly exitCode = 1

  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterMs?: number,
    /** Capability ids an approval refusal names. */
    readonly capabilities?: readonly string[],
    /** What the person or agent can do next, when it is more specific than the code's. */
    readonly hint?: string,
    /** Why a schedule was refused, when `code` is the generic SCHEDULE_REFUSED. */
    readonly reason?: string,
    /** What keeps a resource in use, as plain lowercase names (`SYNC_HELD_IN_USE`). */
    readonly reasons?: readonly string[],
    /** The ID Teler (or the proxy in front of it) gave the request, to quote to support. */
    readonly requestId?: string,
    /** The source tables a refusal names, as Teler sent them: escape them to print them. */
    readonly tables?: readonly string[],
    /** What to fix in the page or style that was refused. */
    readonly issues?: readonly RefusalIssue[],
    readonly details?: RefusalDetails
  ) {
    super(message)
  }
}

/** The next step for a refused schedule, by its reason. */
const REASON_HINTS: Readonly<Record<string, string>> = {
  SPEND_APPROVAL_REQUIRED:
    'Approve its monthly spend first: `teler schedule file quote <id>`, then `teler schedule file approve <id> --revision <n> --monthly-credits <amount> --yes`.',
  GRANT_EXPIRED:
    'Its approved spend has ended; run `teler schedule file quote <id>` and approve it again.',
  STALE_APPROVAL:
    'The quote is out of date; run `teler schedule file quote <id>` and approve the revision it shows.',
  CAP_INVALID:
    "Raise --monthly-credits to at least one run's hold (see `teler schedule file quote <id>`).",
  ADMIN_HOLD:
    'An organization owner or admin holds this schedule; only they can release it in the Teler app.',
  // Refused up front: the schedule would be skipped every time it is due.
  PLAN_INACTIVE:
    "Your organization's plan isn't active, so this schedule would be skipped every time. An owner can renew the plan in the Teler app.",
  DEFINITION_LIMIT:
    "Your plan's automatic starts are all in use: pause one (`teler schedule pause <id>`) to run this.",
}

const PLAN_HINT =
  "Your organization's plan does not allow this; an owner can change the plan in the Teler app."
/** 429 and 503 codes for a limit that waiting does not lift: no retry advice for them. */
const LASTING_LIMIT_CODES = new Set([
  'STEER_LIMIT',
  'QUOTA_EXCEEDED',
  'PDF_RENDERER_NOT_CONFIGURED',
])

/** A rate limit or a moment without capacity: the same request may work after a wait. */
function isTransient(error: ApiError): boolean {
  return (
    (error.status === 429 || error.status === 503) && !LASTING_LIMIT_CODES.has(error.code ?? '')
  )
}

const RETRY_HINT =
  'Wait and retry; repeat a submission only with the same --idempotency-key, so it is not run twice.'

/** The next step for a refused `dashboard add-widget --schedule`, by its reason. */
const FOLLOW_HINTS: Readonly<Record<string, string>> = {
  NO_RESULT:
    "The schedule's File has no result you can draw yet: it needs a successful run that you can still read. Run it once with `teler files run <file-id> ... --wait` (or wait for its schedule), then add the widget again.",
  OUTPUT_UNFIT:
    "That output can't draw this chart: --slot must name a JSON output whose value fits the chart, and --x/--y must name its columns. `teler schedule file latest <schedule-id> --json` shows the outputs.",
}

/** The CLI's own next step for a refusal's code, reason or status; none otherwise. */
function ownHint(error: ApiError): string | undefined {
  if (error.code === 'DASHBOARD_FOLLOW_REFUSED' && error.reason && FOLLOW_HINTS[error.reason])
    return FOLLOW_HINTS[error.reason]
  const reasonHint = error.reason ? REASON_HINTS[error.reason] : undefined
  if (reasonHint) return reasonHint
  const code = error.code ?? ''
  if (code === 'CLIENT_UPDATE_REQUIRED' || error.status === 426)
    return 'Run `teler update`, then retry.'
  if (code === 'INSUFFICIENT_CREDITS' || code === 'BUDGET_EXCEEDED')
    return 'Lower --max-credits to what the organization has, or add credits in the Teler app.'
  // A 503 like any other, but nothing started: say so, with the same-key retry advice.
  if (code === 'BILLING_UNAVAILABLE')
    return "Teler couldn't check your credits just now; nothing ran. Try again in a moment with the same --idempotency-key."
  if (code === 'IDEMPOTENCY_CONFLICT')
    return 'That key belongs to a different task; use a new --idempotency-key for this one.'
  if (code === 'RETRY_CONFLICT')
    return 'That --idempotency-key was already used, so nothing new ran. If an earlier answer was lost, its run may be going; use a new key only to run it again.'
  if (code === 'STALE_REVISION')
    return 'It changed since you read it; read it again and retry with what it shows now.'
  if (code === 'CAPABILITY_APPROVAL_REQUIRED')
    return 'Submit it again with --capabilities naming what this refusal lists; the person approves it in the Teler app.'
  if (code.endsWith('APPROVAL_REQUIRED') || code === 'SESSION_NEEDS_APPROVAL')
    return 'A person must approve this in the Teler app (or re-run with --approve where the command offers it); then retry.'
  if (code === 'PROJECT_NOT_FOUND')
    return 'Name a project you can see: `teler project list` shows their IDs.'
  if (code === 'STEER_LIMIT')
    return 'This turn takes no more messages; wait for it to end, then send a new one with `teler send`.'
  if (code === 'QUOTA_EXCEEDED')
    return "The organization's storage allowance is used up; free space or change the plan in the Teler app."
  // A 503 like any other, but making a PDF changes nothing: no advice about keys.
  if (code === 'PDF_RENDERER_BUSY') return 'Try again in half a minute.'
  // Nothing was saved, and a download has no key either.
  if (code === 'DOWNLOAD_INTERRUPTED') return 'Run the command again.'
  if (code === 'FOLDER_DELETE_IN_APP') return 'Delete folders in the Teler app.'
  // Loosening Agent Access, or any change to the organization's policy, happens in the app.
  if (code === 'TELER_CLI_POLICY_CHANGE_DENIED')
    return "To loosen it, use Agent access in the Teler app. Owners and admins change the organization's policy in Agent controls, under Guardrails."
  // An ask, a waiting Agent run's step or its send: answered in Teler, never by a CLI token.
  if (code === 'saved_run_surface' || code === 'ask_surface')
    return "A person decides this in Teler, not the CLI. Tell them, and don't retry."
  if (code === 'RECOVERY_EXPIRED')
    return 'Its time in the trash has passed, so it can no longer be restored.'
  if (code === 'PATH_CONFLICT_ON_RESTORE')
    return 'Another File now has its path; move or rename that one, then restore again.'
  if (error.status === 401) return 'Sign in again with `teler auth login`, or set TELER_TOKEN.'
  if (isTransient(error)) return RETRY_HINT
  return undefined
}

/**
 * The next step for a refusal: the CLI's own where it has one (so retry and approval guidance is
 * never lost), else the refusal's own hint (the server's words, or one the CLI derived from it),
 * else the generic plan hint.
 */
function apiHint(error: ApiError): string | undefined {
  const plan = error.code === 'PLAN_REQUIRED' || error.code === 'PLAN_LIMIT_EXCEEDED'
  return ownHint(error) ?? error.hint ?? (plan ? PLAN_HINT : undefined)
}

/** The next step a failure names, for `--json` errors and plain stderr. */
export function errorHint(error: unknown): string | undefined {
  if (error instanceof CommandError) return error.hint
  if (error instanceof ApiError) return apiHint(error)
  return undefined
}

/** Stable machine errors never project arbitrary exception or response text. */
export function jsonError(error: unknown) {
  if (error instanceof UsageError)
    return { error: { code: 'INVALID_INPUT', message: error.message, retryable: false } }
  const hint = errorHint(error)
  if (error instanceof CommandError)
    return {
      error: {
        code: error.code,
        message: error.message,
        retryable: false,
        ...(error.issues ? { issues: error.issues } : {}),
        ...(hint ? { hint } : {}),
      },
    }
  if (error instanceof ApiError) {
    const retryable = isTransient(error)
    return {
      error: {
        code: error.code ?? 'API_ERROR',
        message: error.message,
        status: error.status,
        retryable,
        ...(retryable ? { retrySafety: 'read-or-idempotent-only' } : {}),
        ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
        ...(error.capabilities ? { capabilities: error.capabilities } : {}),
        ...(error.reason ? { reason: error.reason } : {}),
        ...(error.requestId ? { requestId: error.requestId } : {}),
        ...(error.issues ? { issues: error.issues } : {}),
        ...(hint ? { hint } : {}),
      },
    }
  }
  return {
    error: { code: 'INTERNAL_ERROR', message: 'Command could not be completed', retryable: false },
  }
}

/** A failure as plain stderr: the message, what to fix, the next step, then code and request ID. */
export function plainError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected error'
  const hint = errorHint(error)
  const issues =
    error instanceof ApiError || error instanceof CommandError ? error.issues : undefined
  const details: string[] = []
  if (error instanceof ApiError) {
    if (error.code && !message.includes(error.code)) details.push(`code: ${error.code}`)
    if (error.requestId) details.push(`request id: ${error.requestId}`)
  }
  return (
    `teler: ${message}\n` +
    issueLines(issues) +
    (hint ? `hint: ${hint}\n` : '') +
    (details.length ? `${details.join(' · ')}\n` : '')
  )
}

export class UsageError extends Error {
  readonly exitCode = 2
}

export class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** What the person or agent can do next. */
    readonly hint?: string
  ) {
    super(message)
  }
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
    /** Why a schedule was refused (SCHEDULE_REFUSED), or why AI is off (MODEL_PROVIDER_BLOCKED). */
    readonly reason?: string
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

const FIX_PROVIDER =
  'AI is off in this organization until an owner or admin fixes its AI provider in the Teler app (Agent controls › Models). Nothing was sent.'
/** Why the organization's AI is off and what to do, by the refusal's reason. */
const MODEL_PROVIDER_HINTS: Readonly<Record<string, string>> = {
  disconnected: FIX_PROVIDER,
  needs_attention: FIX_PROVIDER,
  host_not_allowed: FIX_PROVIDER,
  compliance_confirmation_required:
    'AI is off in this organization until an owner or admin confirms its AI provider in the Teler app (Agent controls › Models). Nothing was sent.',
  runners_not_ready:
    'Teler is updating; AI in this organization resumes in a few minutes. Nothing was sent; try again then.',
  suspended_by_teler:
    "Teler paused this organization's connection to its AI provider for a security check. Nothing was sent.",
  daily_limit_reached:
    'This organization reached its daily AI limit; AI resumes at 00:00 UTC. Nothing was sent.',
}
const MODEL_PROVIDER_HINT =
  'AI is off in this organization; an owner or admin can see why in the Teler app (Agent controls › Models). Nothing was sent.'

const PLAN_HINT =
  "Your organization's plan does not allow this; an owner can change the plan in the Teler app."
const RETRY_HINT =
  'Wait and retry; repeat a submission only with the same --idempotency-key, so it is not run twice.'

/** The CLI's own next step for a refusal's code, reason or status; none otherwise. */
function ownHint(error: ApiError): string | undefined {
  const code = error.code ?? ''
  if (code === 'MODEL_PROVIDER_BLOCKED')
    return error.reason && Object.hasOwn(MODEL_PROVIDER_HINTS, error.reason)
      ? MODEL_PROVIDER_HINTS[error.reason]
      : MODEL_PROVIDER_HINT
  const reasonHint = error.reason ? REASON_HINTS[error.reason] : undefined
  if (reasonHint) return reasonHint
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
  if (code === 'FOLDER_DELETE_IN_APP') return 'Delete folders in the Teler app.'
  // An ask, a waiting Agent run's step or its send: answered in Teler, never by a CLI token.
  if (code === 'saved_run_surface' || code === 'ask_surface')
    return "A person decides this in Teler, not the CLI. Tell them, and don't retry."
  if (code === 'RECOVERY_EXPIRED')
    return 'Its time in the trash has passed, so it can no longer be restored.'
  if (code === 'PATH_CONFLICT_ON_RESTORE')
    return 'Another File now has its path; move or rename that one, then restore again.'
  if (error.status === 401) return 'Sign in again with `teler auth login`, or set TELER_TOKEN.'
  if (error.status === 429 || error.status === 503) return RETRY_HINT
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
        ...(hint ? { hint } : {}),
      },
    }
  if (error instanceof ApiError) {
    const retryable = error.status === 429 || error.status === 503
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
        ...(hint ? { hint } : {}),
      },
    }
  }
  return {
    error: { code: 'INTERNAL_ERROR', message: 'Command could not be completed', retryable: false },
  }
}

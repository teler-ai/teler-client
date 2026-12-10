import type { ZodType } from 'zod'
import { UsageError } from './errors'

/** Input fields every command names by the same flag. */
const COMMON_FLAGS: Readonly<Record<string, string>> = {
  organizationId: '--org',
  projectId: '--project',
}

/** At most this many failing options are named in one message. */
const MAX_NAMED = 3

export interface ControlInputOptions {
  /** Flag names for the input fields of this command; a field without one is named as it is. */
  flags?: Readonly<Record<string, string>>
  /** Extra advice for a failing field, added only when that field is among the failures. */
  hints?: Readonly<Record<string, string>>
  /** Advice for a failure that names no option: a single value, or fields that fail together. */
  hint?: string
}

/**
 * Parses command input; a failure names the option and why (never the rejected value, which
 * may be a secret): `Invalid run options: --idempotency-key: <reason>`.
 */
export function parseControlInput<T>(
  schema: ZodType<T>,
  input: unknown,
  label: string,
  options: ControlInputOptions = {}
): T {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const names = { ...COMMON_FLAGS, ...options.flags }
  const details = new Map<string, string>()
  const advice: string[] = []
  for (const issue of result.error.issues) {
    const [first, ...rest] = issue.path
    const field = first === undefined ? undefined : String(first)
    const name =
      field === undefined
        ? undefined
        : Object.hasOwn(names, field)
          ? names[field]
          : [field, ...rest.map((part) => String(part))].join('.')
    // Zod words a missing value as "received undefined"; the person just needs to give it.
    const missing = /, received undefined$/.test(issue.message)
    // One reason per option: the first is the one a person can act on.
    const key = name ?? ''
    if (!details.has(key))
      details.set(
        key,
        name === undefined
          ? issue.message
          : missing
            ? `${name} is required`
            : `${name}: ${issue.message}`
      )
    const hint = field === undefined ? options.hint : options.hints?.[field]
    if (hint !== undefined && !advice.includes(hint)) advice.push(hint)
  }
  const listed = [...details.values()]
  const named = listed.slice(0, MAX_NAMED).join('; ')
  const more = listed.length > MAX_NAMED ? `; and ${listed.length - MAX_NAMED} more` : ''
  const hint = advice.length > 0 ? `; ${advice.join('; ')}` : ''
  throw new UsageError(`Invalid ${label}${named ? `: ${named}${more}` : ''}${hint}`)
}

export function parseControlJson(value: string | undefined, label: string): unknown {
  if (!value) throw new UsageError(`${label} is required`)
  try {
    return JSON.parse(value) as unknown
  } catch {
    throw new UsageError(`Invalid ${label}`)
  }
}

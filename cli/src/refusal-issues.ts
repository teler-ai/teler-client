import { z } from 'zod'

/** One thing to fix in a page or style the person sent, as Teler says it. */
export interface RefusalIssue {
  code: string
  message: string
  /** Where it is, when Teler says so. */
  path?: string
}

/** The refusals whose issues are printed: they are about the text the person just sent. */
const WITH_ISSUES = new Set(['INVALID_PAGE', 'POST_STYLE_NO_CSS', 'POST_STYLE_REFUSED'])
const MAX_ISSUES = 20

/** One line of at most `max` characters, without control or format characters. */
const line = (text: string, max: number) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, max)

const issueSchema = z
  .object({
    code: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    message: z.string(),
    path: z.string().nullish(),
  })
  .transform(({ code, message, path }): RefusalIssue => {
    const place = line(path ?? '', 500)
    return { code, message: line(message, 1000), ...(place ? { path: place } : {}) }
  })
const issuesSchema = z.object({ code: z.string(), issues: z.array(z.unknown()) })

/** The issues of a refused page or style, bounded and safe to print; none for another refusal. */
export function refusalIssues(body: unknown): readonly RefusalIssue[] | undefined {
  const parsed = issuesSchema.safeParse(body)
  if (!parsed.success || !WITH_ISSUES.has(parsed.data.code)) return undefined
  const issues: RefusalIssue[] = []
  for (const candidate of parsed.data.issues) {
    if (issues.length === MAX_ISSUES) break
    const issue = issueSchema.safeParse(candidate)
    if (issue.success) issues.push(issue.data)
  }
  return issues.length > 0 ? issues : undefined
}

/** Each issue on its own line, as `  code: message (place)`. */
export function issueLines(issues: readonly RefusalIssue[] | undefined): string {
  return (issues ?? [])
    .map(({ code, message, path }) => `  ${code}: ${message}${path ? ` (${path})` : ''}\n`)
    .join('')
}

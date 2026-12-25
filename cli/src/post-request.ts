import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { assertNoFlags } from './command-args'
import { UsageError } from './errors'
import { openedToCli } from './older-server'
import { POST_REFUSALS } from './post-refusals'
import { resourceIdSchema } from './read-resources'
import { inOwnWords, type RefusalWords } from './refusal-words'

/** What a command about one post works with; `--org` is already taken out of its arguments. */
export interface PostContext {
  client: TelerApiClient
  output: Output
  organizationId?: string
}

/**
 * Awaits a request about one post on a route that older servers do not open to the CLI, and says
 * in the CLI's own words why Teler refused it; `words` are those only this command needs.
 */
export async function postRequest<T>(request: Promise<T>, words: RefusalWords = {}): Promise<T> {
  return await inOwnWords(openedToCli(request), { ...POST_REFUSALS, ...words })
}

/** The post a command names, then its other arguments; `counts` is how many it may have. */
export function postArguments(args: string[], counts: readonly number[], usage: string) {
  assertNoFlags(args)
  if (!counts.includes(args.length)) throw new UsageError(`Usage: teler post ${usage}`)
  const [postId = '', ...rest] = args
  if (!resourceIdSchema('post').safeParse(postId).success) throw new UsageError('Invalid post ID')
  return [postId, ...rest] as const
}

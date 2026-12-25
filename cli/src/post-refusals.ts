import type { RefusalWords } from './refusal-words'

/** What the refusals of `post create` and `post update` mean, and what to do next. */
export const POST_WRITE_REFUSALS: RefusalWords = {
  INVALID_PAGE: [
    "Teler can't use this page, so nothing was saved.",
    'Fix each issue listed, then send the page again.',
  ],
  POST_IS_PAGE: [
    'This post is a designed page: new `content` would lose its design, so nothing was saved.',
    'Get the page with `teler post page <post-id> --output <file.html>`, change it, and send it as `page` with the `expectedRevision` that command shows.',
  ],
  CONFLICT: [
    'This post has changed since that revision, so nothing was saved.',
    'Read it again (`teler post page <post-id>` shows its page and revision), then make your change to what it says now.',
  ],
  POST_QUOTA_EXCEEDED: [
    "Your plan's posts for this month are used up.",
    'You can make more next month; an owner can change the plan in the Teler app.',
  ],
  IDEMPOTENCY_KEY_CONFLICT: [
    'This --idempotency-key was already used for a different request, so nothing was made.',
    'Use a new key for this one.',
  ],
}

export const POST_NOT_FOUND: RefusalWords[string] = [
  'This post was not found, or you cannot open it.',
  '`teler post list` shows the posts you can see; --org names another organization.',
]
const NEEDS_REVIEW: RefusalWords[string] = [
  'This post is public, and that page would show its readers something that needs a review first.',
  'Make the post private (`teler post visibility`), restore the page, then publish the post again in the Teler app, which shows the review.',
]

/** What the refusals mean that any command about one post can meet, most of them its author's. */
export const POST_REFUSALS: RefusalWords = {
  ...POST_WRITE_REFUSALS,
  ACCESS_DENIED: ['Only the author of a post can do this.'],
  FORBIDDEN: ["Your role, or the rules of this post's project, do not allow this."],
  POST_NOT_FOUND,
  // An organization this sign-in may not use answers with the plain codes of a 404.
  NOT_FOUND: POST_NOT_FOUND,
  RESOURCE_NOT_FOUND: POST_NOT_FOUND,
  PUBLICATION_SCOPE_DENIED: POST_NOT_FOUND,
  CHAT_NOT_FOUND: ['The chat this post came from is gone, so the post cannot be copied.'],
  PAGE_VERSION_NOT_FOUND: [
    'Teler does not keep that version of the page.',
    '`teler post pages <post-id>` lists the versions it keeps.',
  ],
  RESOURCE_BUSY: ['This post is busy with another change.', 'Try again in a moment.'],
  PERSONAL_DATA_REVIEW_REQUIRED: NEEDS_REVIEW,
  PUBLIC_SHARING_REVIEW_REQUIRED: NEEDS_REVIEW,
}

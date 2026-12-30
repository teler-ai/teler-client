import { z } from 'zod'

// The JSON that `--file` holds for the post commands, for `teler schema`. The CLI sends the file
// as it is and Teler checks it, so these describe what Teler takes and the CLI refuses nothing by
// them.

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`))
const artifactId = id('artifact')

const visibility = z
  .enum(['private', 'team', 'public'])
  .describe('private: only you. team: your organization. public: anyone with the link.')

/** Who sees what of a post, beside its visibility. */
const sharing = {
  shareArtifactCode: z
    .boolean()
    .optional()
    .describe(
      'Readers see the code behind each chart. Without it, a new post and every change of visibility set it: true for team, false for private and public.'
    ),
  publicOptions: z
    .object({
      expiresIn: z.enum(['24h', '7d', '30d']).nullable().optional(),
      password: z.string().min(4).max(100).nullable().optional(),
    })
    .optional()
    .describe('When the public link ends, and its password; null for none.'),
  publicModelArtifactIds: z
    .array(artifactId)
    .max(50)
    .optional()
    .describe('Models of the post that readers of a public post see.'),
  copyModelArtifactIds: z
    .array(artifactId)
    .max(50)
    .optional()
    .describe('Of those models, the ones whose file a copy of the public post gets.'),
  allowSearchIndexing: z
    .boolean()
    .optional()
    .describe('false asks search engines not to list a public post.'),
  allowCopies: z
    .boolean()
    .optional()
    .describe('false: readers of a public post cannot make a copy of it.'),
  personalDataConfirmed: z
    .boolean()
    .optional()
    .describe(
      'true only after the person has seen the personal data Teler found in the post and wants to share it.'
    ),
}

const title = z.string().max(200)
const page = z
  .string()
  .min(1)
  .max(1_000_000)
  .describe('The post as HTML with its CSS; see the rules of a page. Not together with content.')
const content = z
  .string()
  .min(1)
  .max(50_000)
  .describe('The post as Markdown, for one without a design. Not together with page.')
const format = z
  .enum(['caption', 'publication', 'brief', 'report', 'presentation'])
  .describe('presentation: slides. The others are text that flows.')
const language = z
  .enum(['en', 'ca', 'es', 'fr', 'it', 'de', 'pt'])
  .describe('The language the post is written in.')
const artifactIds = z
  .array(artifactId)
  .max(50)
  .describe("Charts and tables of the post's chat. Those a page names are added by themselves.")
const documentIds = z.array(id('doc')).max(50).describe('Files the post cites.')
const featuredArtifactId = artifactId
  .nullable()
  .describe('The chart that stands for the post in the feed; null for none.')
const updates = z
  .strictObject({
    interval: z.enum(['manual', 'on_change', '1m', '5m', '15m', '30m', '1h', '4h', '5h', '1d']),
    artifactIds: z.array(artifactId).max(50),
  })
  .describe('Which charts update by themselves and how often: the whole choice each time.')

const shownCharts = z
  .union([
    z.literal('newest'),
    z
      .array(
        z.strictObject({
          writtenArtifactId: z.string().min(1).max(64),
          shownArtifactId: z.string().min(1).max(64),
        })
      )
      .max(50),
  ])
  .describe(
    'With new words, for charts that update: the newer charts the words are about, or newest for all of them.'
  )

/** The keywords that ask for one of these fields. */
const anyOneOf = (fields: readonly string[]) => fields.map((field) => ({ required: [field] }))
/** Every field of `sharing` that is a change by itself: a confirmation is not. */
const SHARING_CHANGES = [
  'visibility',
  ...Object.keys(sharing).filter((field) => field !== 'personalDataConfirmed'),
]

const expectedRevision = z.iso
  .datetime()
  .describe(
    'The revision `teler post page` shows, required with page: a post that changed since is not changed.'
  )

const createSchema = z
  .object({
    chatId: id('chat')
      .optional()
      .describe('The chat the post comes from. Without it, name a project with --project.'),
    title: title.optional(),
    page: page.optional(),
    content: content.optional(),
    format: format.optional(),
    language: language.optional(),
    artifactIds: artifactIds.optional(),
    documentIds: documentIds.optional(),
    featuredArtifactId: featuredArtifactId.optional(),
    updates: updates.optional(),
    visibility: visibility.default('private'),
    ...sharing,
  })
  .describe(
    'Exactly one of page and content. The charts of artifactIds need the chatId of their chat.'
  )
  .meta({
    oneOf: anyOneOf(['page', 'content']),
    anyOf: [{ required: ['chatId'] }, { properties: { artifactIds: { maxItems: 0 } } }],
  })

const updateSchema = z
  .strictObject({
    expectedRevision: expectedRevision.optional(),
    title: title.nullable().optional(),
    page: page.optional(),
    content: content.optional(),
    format: format.optional(),
    language: language.optional(),
    artifactIds: artifactIds.optional(),
    shownCharts: shownCharts.optional(),
    documentIds: documentIds.optional(),
    featuredArtifactId: featuredArtifactId.optional(),
    updates: updates.optional(),
    visibility: visibility.optional(),
    ...sharing,
  })
  .describe(
    'At least one field to change, and not both page and content. What is left out stays, except where the change affects it: a change of visibility also sets shareArtifactCode, a post that stops being public loses its link and its choice of models, a chart that a new page no longer shows leaves the post unless artifactIds names it, and a chart that leaves the post is no longer its featured one.'
  )
  .meta({
    anyOf: anyOneOf([
      ...['title', 'page', 'content', 'format', 'language', 'artifactIds', 'documentIds'],
      ...['featuredArtifactId', 'updates', ...SHARING_CHANGES],
    ]),
    not: { required: ['page', 'content'] },
    dependentRequired: { page: ['expectedRevision'] },
  })

const visibilitySchema = z
  .strictObject({
    expectedRevision: expectedRevision.optional(),
    visibility: visibility.optional(),
    ...sharing,
  })
  .describe(
    'At least one field to change. A change of visibility sets shareArtifactCode when it is left out, and a post that stops being public loses its link and its choice of models.'
  )
  .meta({ anyOf: anyOneOf(SHARING_CHANGES) })
const moveSchema = z.object({ projectId: id('prj').describe('Its ID; a slug does not work here.') })

const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' })
export const postCreateFileJsonSchema = jsonSchema(createSchema)
export const postUpdateFileJsonSchema = jsonSchema(updateSchema)
export const postVisibilityFileJsonSchema = jsonSchema(visibilitySchema)
export const postMoveFileJsonSchema = jsonSchema(moveSchema)

/** What a page has to keep to, in short. Teler's own check decides, and says what to change. */
export const POST_PAGE_RULES: readonly string[] = [
  'A page is the HTML that goes inside a page, at most 1 MB: its CSS in a <style> at the top or in style attributes, and the content. No <!doctype>, <html>, <head>, <body> or <main>, and no scripts, forms, iframes or <svg>. Close every element in order.',
  'Elements: div section article header footer aside h1-h6 p ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td figure figcaption blockquote pre hr details summary, and in a line a span strong em b i u s small sub sup mark code kbd samp var abbr q cite time data img br wbr.',
  "Colours come from the post's style: var(--primary), var(--foreground), var(--background), var(--card), var(--muted), var(--secondary), var(--primary-foreground), var(--card-foreground), var(--muted-foreground), var(--secondary-foreground), var(--border), var(--success), var(--warning), var(--destructive), var(--info), var(--chart-1) to var(--chart-8), or color-mix() of them. No #hex, rgb() or colour names. The corners of the style are var(--radius).",
  'Fonts: var(--page-font-heading), var(--page-font-body), var(--page-font-mono) or inherit, written as font-family. No font shorthand, @font-face or @import. Text of at least 10px, 7.5pt, 0.625rem or 60%.',
  'CSS (at most 64,000 bytes) names elements and classes, never ids, attributes or :root. Set your own variables on a class, under names the style does not use.',
  'Sizes in px, pt, rem, em, % or cqw (a share of the width of the page), never in units of the window such as vw or vh. Lay it out with flex, grid and margins; for a narrow page use @container (max-width: 600px), and for paper @media print.',
  'Not allowed: transform, visibility, display: none, position: fixed or sticky, @keyframes, url(), opacity below 0.3, and words in CSS content.',
  'A chart is <figure data-artifact="slug-or-id"></figure>, empty or with only a <figcaption>. A number taken from a chart is <data data-artifact="slug-or-id">42</data>. Both name a chart of the post\'s chat; a post has at most 50. <code> may have data-math="inline" or "block" for a formula in TeX, or data-lang. Slides have two data- attributes more, below; any other is refused.',
  'Pictures: <img src="..." alt="..."> of a website, of a File of Teler (/data?file=...) or written out as data:image/png;base64,... (also jpeg, gif and webp). Links, <a href="...">: a website, mailto:..., a page of Teler (/...) or an id of this page (#...).',
  'At most 50,000 characters of text, counted as Markdown: links, tables and charts count with what Markdown writes for them.',
  'With "format": "presentation", a page is one <section> for each slide and nothing beside them. Speaker notes go in one <aside data-notes> inside the slide, and data-step="1" shows a part at the first click.',
  'A page that breaks a rule is refused whole: nothing is saved, and the answer lists what to change.',
]

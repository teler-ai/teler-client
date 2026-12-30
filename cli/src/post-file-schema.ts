import { z } from 'zod'

// The JSON that `--file` holds for the post commands, for `teler schema`. The CLI sends the file
// as it is and Teler checks it, so these describe it and refuse nothing: a newer server may take
// more than they name.

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`))
const artifactId = id('artifact')

const visibility = z
  .enum(['private', 'team', 'public'])
  .describe('private: only you. team: your organization. public: anyone with the link.')

/** What a public post may have besides; each is left as it is when an update omits it. */
const sharing = {
  shareArtifactCode: z.boolean().optional().describe('Readers see the code behind each chart.'),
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
  .object({
    interval: z.enum(['manual', 'on_change', '1m', '5m', '15m', '30m', '1h', '4h', '5h', '1d']),
    artifactIds: z.array(artifactId).max(50),
  })
  .describe('Which charts update by themselves and how often: the whole choice each time.')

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
  .describe('Exactly one of page and content.')

const updateSchema = z
  .object({
    expectedRevision: z.iso
      .datetime()
      .optional()
      .describe(
        'Required with page: the revision `teler post page` shows. An update of a post that changed since is refused.'
      ),
    title: title.nullable().optional(),
    page: page.optional(),
    content: content.optional(),
    format: format.optional(),
    language: language.optional(),
    artifactIds: artifactIds.optional(),
    documentIds: documentIds.optional(),
    featuredArtifactId: featuredArtifactId.optional(),
    updates: updates.optional(),
    visibility: visibility.optional(),
    ...sharing,
  })
  .describe('At least one field; what is left out stays as it is.')

const visibilitySchema = z.object({ visibility, ...sharing })
const moveSchema = z.object({ projectId: id('prj').describe('Its ID; a slug does not work here.') })

const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' })
export const postCreateFileJsonSchema = jsonSchema(createSchema)
export const postUpdateFileJsonSchema = jsonSchema(updateSchema)
export const postVisibilityFileJsonSchema = jsonSchema(visibilitySchema)
export const postMoveFileJsonSchema = jsonSchema(moveSchema)

/** What a page has to keep to, in short. Teler's own check decides, and says what to change. */
export const POST_PAGE_RULES: readonly string[] = [
  'A page is the HTML that goes inside a page, at most 1 MB: one <style> block first, then the content. No <!doctype>, <html>, <head>, <body> or <main>, and no scripts, forms, iframes or <svg>. Close every element in order.',
  'Elements: div section article header footer aside h1-h6 p ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td figure figcaption blockquote pre hr details summary, and in a line a span strong em b i u s small sub sup mark code kbd samp var abbr q cite time data img br wbr.',
  "Colours come from the post's style: var(--primary), var(--foreground), var(--background), var(--card), var(--muted), var(--muted-foreground), var(--secondary), var(--border), var(--success), var(--warning), var(--destructive), var(--info), var(--chart-1) to var(--chart-8), or color-mix() of them. No #hex, rgb() or colour names.",
  'Fonts: var(--page-font-heading), var(--page-font-body) or var(--page-font-mono), written as font-family. No font shorthand, @font-face or @import. Text of at least 10px or 0.625rem.',
  'CSS (at most 64,000 bytes) names elements and classes, never ids, attributes or :root. Set your own variables on a class, under names the style does not use.',
  'Sizes in px, rem, em, % or cqw (a share of the width of the page), never vw or vh. Lay it out with flex, grid and margins; for a narrow page use @container (max-width: 600px), and for paper @media print.',
  'Not allowed: transform, visibility, display: none, position: fixed or sticky, @keyframes, url(), opacity below 0.3, and words in CSS content.',
  'A chart is <figure data-artifact="slug-or-id"></figure>, empty or with only a <figcaption>. A number taken from a chart is <data data-artifact="slug-or-id">42</data>. Both name a chart of the post\'s chat; a post has at most 50. No other data- attributes, except data-math="inline" or "block" and data-lang on <code>.',
  'Pictures: <img src="https://..." alt="...">, or a File of Teler as src="/data?file=...". Links: https://..., mailto:..., a page of Teler (/...) or an id of this page (#...).',
  'At most 50,000 characters of text, counted as Markdown: links, tables and charts count with what Markdown writes for them.',
  'With "format": "presentation", a page is one <section> for each slide and nothing beside them. Speaker notes go in one <aside data-notes> inside the slide, and data-step="1" shows a part at the first click.',
  'A page that breaks a rule is refused whole: nothing is saved, and the answer lists what to change.',
]

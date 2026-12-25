import { z } from 'zod'
import type { TelerApiClient } from './api'
import { projectListResponseSchema } from './data-contract'
import { ApiError, CommandError, UsageError } from './errors'

const typeIdSuffix = '[0-9a-hjkmnp-tv-z]{26}'
export const PROJECT_ID = new RegExp(`^prj_${typeIdSuffix}$`)
export const PROJECT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const skillId = z.string().regex(new RegExp(`^skll_${typeIdSuffix}$`))
const person = z.object({ name: z.string() }).passthrough().nullable().optional()

/** A Knowledge entry as list and get return it; project fields are absent on older servers. */
export const skillSchema = z
  .object({
    id: skillId,
    name: z.string(),
    label: z.string(),
    description: z.string().nullable().optional(),
    scope: z.enum(['personal', 'organization']).optional(),
    projectId: z.string().nullable().optional(),
    revision: z.number().int().nonnegative().optional(),
    reviewState: z.string().optional(),
    writtenFromOutside: z.boolean().optional(),
    author: person,
    approvedBy: person,
    triggers: z.array(z.string()).nullable().optional(),
    content: z.string().optional(),
  })
  .passthrough()
export type Skill = z.infer<typeof skillSchema>

/** The applied project filter is echoed as `projectId` by servers that support project skills. */
export const skillListSchema = z.object({
  skills: z.array(skillSchema),
  projectId: z.string().nullable().optional(),
})

export interface ResolvedProject {
  id: string
  /** Safe for a folder name: the project's slug, or one made from its ID. */
  slug: string
  name?: string
}

const unsupported = () =>
  new CommandError(
    'PROJECT_SKILLS_UNSUPPORTED',
    "This Teler server doesn't support project skills yet.",
    'Run the command without --project, or try again after the server is updated.'
  )

function folderSlug(id: string, slug: string | undefined): string {
  if (slug && PROJECT_SLUG.test(slug) && slug.length <= 40) return slug
  return id.toLowerCase().replace('_', '-')
}

/** The one project of a list an ID or slug names; refused when several share the slug. */
export function matchProject<T extends { id: string; slug?: string }>(
  projects: readonly T[],
  reference: string
): T | undefined {
  const key = PROJECT_ID.test(reference) ? 'id' : 'slug'
  const matches = projects.filter((project) => project[key] === reference)
  if (matches.length > 1)
    throw new CommandError(
      'PROJECT_AMBIGUOUS',
      `More than one project has the slug ${reference}.`,
      'Pass the project ID instead; `teler project list --json` shows it.'
    )
  return matches[0]
}

/**
 * A project by its ID or slug, from the projects the member can see. An ID is used as given
 * unless the slug is needed; a slug must name exactly one project.
 */
export async function resolveProject(
  client: TelerApiClient,
  organizationId: string,
  reference: string,
  needSlug = false
): Promise<ResolvedProject> {
  const isId = PROJECT_ID.test(reference)
  if (!isId && !PROJECT_SLUG.test(reference))
    throw new UsageError('--project must be a project ID (prj_…) or slug')
  if (isId && !needSlug) return { id: reference, slug: folderSlug(reference, undefined) }
  const search = new URLSearchParams({ organizationId })
  const { projects } = await client.json(`/api/projects?${search}`, projectListResponseSchema)
  const match = matchProject(projects, reference)
  if (!match) {
    if (isId) return { id: reference, slug: folderSlug(reference, undefined) }
    throw new CommandError(
      'PROJECT_NOT_FOUND',
      `No project you can see has the slug ${reference}.`,
      '`teler project list --json` lists your projects with their IDs and slugs.'
    )
  }
  return { id: match.id, slug: folderSlug(match.id, match.slug), name: match.name }
}

/** Fails unless the list response echoes the requested project, as only newer servers do. */
export function assertListProject(list: z.infer<typeof skillListSchema>, projectId: string): void {
  if (list.projectId !== projectId) throw unsupported()
}

/** Fails unless one skill belongs to the requested project; an older server omits the field. */
export function assertSkillProject(skill: Skill, projectId: string): void {
  if (skill.projectId === undefined) throw unsupported()
  if (skill.projectId !== projectId)
    throw new CommandError(
      'SKILL_NOT_IN_PROJECT',
      `Knowledge entry ${skill.id} is not in project ${projectId}.`
    )
}

export function skillListPath(organizationId: string, projectId?: string): string {
  const search = new URLSearchParams({ organizationId })
  if (projectId) search.set('projectId', projectId)
  return `/api/skills?${search}`
}

/** `/api/skills[/<id>]`, with `?projectId=` when a project is given. */
export function skillPath(id: string | undefined, projectId?: string): string {
  const path = id ? `/api/skills/${id}` : '/api/skills'
  return projectId ? `${path}?${new URLSearchParams({ projectId })}` : path
}

export async function listSkills(
  client: TelerApiClient,
  organizationId: string,
  projectId?: string
): Promise<z.infer<typeof skillListSchema>> {
  const list = await client.json(skillListPath(organizationId, projectId), skillListSchema)
  if (projectId) assertListProject(list, projectId)
  return list
}

/** One skill, checked to belong to the project when one is given. */
export async function getSkill(
  client: TelerApiClient,
  id: string,
  projectId?: string
): Promise<Skill> {
  const skill = await client.json(skillPath(id, projectId), skillSchema)
  if (projectId) assertSkillProject(skill, projectId)
  return skill
}

/**
 * After a create or update in a project: the saved entry, checked to be in it. A response
 * without `projectId` is confirmed by reading the entry back in the project.
 */
export async function confirmSaved(
  client: TelerApiClient,
  saved: Skill,
  projectId: string
): Promise<Skill> {
  const outside = () =>
    new CommandError(
      'SKILL_NOT_IN_PROJECT',
      `Knowledge entry ${saved.id} was saved outside project ${projectId}.`,
      `Delete it with \`teler skill delete ${saved.id} --yes\` if you don't want it there.`
    )
  if (saved.projectId === projectId) return saved
  if (saved.projectId !== undefined) throw outside()
  try {
    const read = await client.json(skillPath(saved.id, projectId), skillSchema)
    if (read.projectId !== projectId) throw outside()
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw outside()
    throw error
  }
  return { ...saved, projectId }
}

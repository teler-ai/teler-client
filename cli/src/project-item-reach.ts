import { z } from 'zod'
import type { TelerApiClient } from './api'
import { ApiError } from './errors'
import { escapeHumanCell } from './human-cell'
import { namedProject } from './item-projects-command'
import { inOwnWords } from './refusal-words'
import { PROJECT_ID } from './skill-project'

const namedSchema = z.object({ id: z.string().regex(PROJECT_ID), name: z.string() })
/** Why an item is in a project's list; an older server does not say. */
const reasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('own') }),
  z.object({ kind: z.literal('parent'), project: namedSchema }),
  z.object({ kind: z.literal('inside'), projects: z.array(namedSchema).min(1) }),
  z.object({ kind: z.literal('every_project') }),
])
type Reason = z.infer<typeof reasonSchema>
const pageSchema = z.object({
  items: z.array(z.looseObject({ id: z.string() })),
  total: z.number(),
})

const PAGE = 200
const MAX_PAGES = 10

function reasonOf(reach: unknown): Reason | undefined {
  return reasonSchema.safeParse(reach).data
}

/** The last column of a project's item that nobody put in the project itself; empty otherwise. */
export function reachColumn(reach: unknown): string {
  const reason = reasonOf(reach)
  if (reason?.kind === 'every_project') return '\tused in every project'
  if (reason?.kind === 'parent') return `\tfrom ${escapeHumanCell(reason.project.name)}`
  if (reason?.kind !== 'inside') return ''
  const [first, ...others] = reason.projects
  const more = others.length > 0 ? ` and ${others.length} more` : ''
  return `\tin ${escapeHumanCell(first?.name ?? '')}${more}`
}

export interface ProjectItem {
  /** `/api/projects/<id>`. */
  path: string
  projectId: string
  kind: 'file' | 'connector'
  id: string
}

/**
 * Whether a project still lists an item and why, read from its own list. `inProject` is null
 * when that cannot be told: the list could not be read, or is longer than what is read here.
 */
export async function readProjectItem(
  client: TelerApiClient,
  { path, kind, id }: ProjectItem
): Promise<{ inProject: boolean | null; reach?: unknown }> {
  try {
    let offset = 0
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const { items, total } = await client.json(
        `${path}/${kind}s?limit=${PAGE}&offset=${offset}`,
        pageSchema
      )
      const found = items.find((item) => item.id === id)
      if (found) return { inProject: true, reach: found.reach }
      offset += items.length
      if (items.length === 0 || offset >= total) return { inProject: false }
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
  }
  return { inProject: null }
}

/** What keeps an item in a project where nobody put it, when that is known. */
function holds(reason: Reason | undefined, kind: ProjectItem['kind']): string | undefined {
  if (reason?.kind === 'every_project') return 'it is used in every project'
  if (reason?.kind === 'parent')
    return `it is in ${namedProject(reason.project)}, the client this project is inside`
  if (reason?.kind === 'inside')
    return `it is in ${reason.projects.map(namedProject).join(', ')}, inside this project`
  return kind === 'file' ? 'a folder or a connection it belongs to is in this project' : undefined
}

/** What is true of an item after a removal Teler accepted. */
export function afterRemoval(
  { projectId, kind, id }: ProjectItem,
  { inProject, reach }: { inProject: boolean | null; reach?: unknown }
): string {
  if (inProject === false)
    return `${id} is no longer in project ${projectId}; it was not deleted.\n`
  if (inProject === null)
    return `Nobody has put ${id} in project ${projectId} itself any more; it was not deleted. \`teler project ${kind}s ${projectId}\` shows whether something else keeps it there.\n`
  const why = holds(reasonOf(reach), kind)
  return `${id} is still in project ${projectId}${why ? `: ${why}` : ''}.\n`
}

/** Takes an item out of a project; a refusal says what holds it there and where to change that. */
export async function removeProjectItem(
  client: TelerApiClient,
  item: ProjectItem
): Promise<Response> {
  const { path, projectId, kind, id } = item
  const projects = `teler ${kind === 'file' ? 'files' : 'connector'} projects ${id}`
  try {
    return await inOwnWords(client.request(`${path}/${kind}s/${id}`, { method: 'DELETE' }), {
      USED_IN_EVERY_PROJECT: [
        `${id} is in this project because it is used in every project; nobody put it in this one.`,
        `\`${projects}\` shows what decides that; with --only it names the projects that use it instead.`,
      ],
    })
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'FROM_ANOTHER_PROJECT') throw error
    const reason = reasonOf((await readProjectItem(client, item)).reach)
    const [holder] =
      reason?.kind === 'parent'
        ? [reason.project]
        : reason?.kind === 'inside'
          ? reason.projects
          : []
    return await inOwnWords(Promise.reject<Response>(error), {
      FROM_ANOTHER_PROJECT: holder
        ? [
            `${id} is in this project because ${holds(reason, kind)}.`,
            `Take it out there: \`teler project remove-${kind} ${holder.id} ${id}\`.`,
          ]
        : [
            `${id} is in this project because the client it is inside, or a project inside it, has it.`,
            `\`teler project ${kind}s ${projectId}\` names which; take it out there.`,
          ],
    })
  }
}

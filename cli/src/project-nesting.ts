import type { z } from 'zod'
import type { projectListResponseSchema } from './data-contract'
import { CommandError } from './errors'
import { escapeHumanCell } from './human-cell'
import type { RefusalWords } from './refusal-words'
import { matchProject } from './skill-project'

export type ProjectList = z.infer<typeof projectListResponseSchema>
export type ListedProject = ProjectList['projects'][number]

const NESTING_OFF =
  'Projects inside projects are not available in this organization, which manages who works in each project.'
const NESTING_PLAN = "Your organization's plan does not include projects inside projects."

/** Why a project cannot be created, or put, inside another one. */
export const NESTING_REFUSALS: RefusalWords = {
  PROJECT_NESTING_OFF: [NESTING_OFF],
  PLAN_REQUIRED: [NESTING_PLAN],
  PROJECT_NOT_FOUND: [
    'A project this command names is no longer among those you can see, or is archived; nothing was changed.',
  ],
  PROJECT_IMMUTABLE: ['General and the sample project stay on their own.'],
  ADMIN_REQUIRED: [
    'Only an owner or admin of the organization can create or change a project shared with it.',
  ],
  PROJECT_CANNOT_HOLD: [
    'That project cannot hold others: General, the sample project, an archived one and one that is itself inside another cannot.',
  ],
  PROJECT_HAS_INSIDE: [
    'This project has projects inside it, archived ones included, so it cannot go inside another.',
    'Take those out first with `teler project take-out`.',
  ],
  PROJECT_HAS_PEOPLE: [
    'People from outside the organization are invited into this project, so it cannot go inside another.',
    'Remove them first in the Teler app.',
  ],
  PROJECT_OWNERS_DIFFER: [
    'Both projects must be only yours, or both shared with the organization.',
  ],
  KNOWLEDGE_RUN_CEILING_REACHED: [
    'Together the two projects have more Knowledge entries than one chat can use.',
    'Remove some first.',
  ],
}

/**
 * Fails unless the organization can put projects inside others. An older server does not say, and
 * would drop the request's other project and answer as if all went well.
 */
export function assertNesting(nesting: ProjectList['nesting']): void {
  if (nesting === undefined)
    throw new CommandError(
      'PROJECT_NESTING_UNSUPPORTED',
      "This Teler server doesn't support projects inside projects yet; nothing was changed.",
      'Try again after the server is updated.'
    )
  if (nesting === 'off')
    throw new CommandError(
      'PROJECT_NESTING_OFF',
      NESTING_OFF,
      'Leave the project where it is; who works in it is set in the Teler app.'
    )
  if (nesting === 'plan')
    throw new CommandError(
      'PLAN_REQUIRED',
      NESTING_PLAN,
      'An owner can change the plan in the Teler app.'
    )
}

/** The project of the list an ID or slug names; fails, saying which, when there is none. */
export function requireProject(
  projects: readonly ListedProject[],
  reference: string
): ListedProject {
  const project = matchProject(projects, reference)
  if (project) return project
  throw new CommandError(
    'PROJECT_NOT_FOUND',
    `No project you can see is ${reference}.`,
    '`teler project list` shows your projects; --org names another organization.'
  )
}

/** The project another one is inside, by name when the list has it. */
export function clientOf(
  project: Pick<ListedProject, 'parentProjectId'>,
  projects: readonly ListedProject[]
): { id: string; name: string } | undefined {
  const id = project.parentProjectId
  if (!id) return undefined
  return { id, name: projects.find((candidate) => candidate.id === id)?.name ?? id }
}

/** One line for a project: its ID, its name and the project it is inside. */
export function projectLine(project: ListedProject, projects: readonly ListedProject[]): string {
  const client = clientOf(project, projects)
  const cells = [project.id, project.name, ...(client ? [`inside ${client.name}`] : [])]
  return `${cells.map(escapeHumanCell).join('\t')}\n`
}

/** Fails unless the server's answer says the project is inside that one. */
export function assertInside(project: ListedProject, client: ListedProject): void {
  if (project.parentProjectId === client.id) return
  throw new CommandError(
    'PROJECT_NOT_INSIDE',
    `Teler answered, but project ${project.id} is not inside ${client.id}.`,
    `\`teler project list\` shows where it is; \`teler project put-inside ${project.id} ${client.id} --yes\` tries again.`
  )
}

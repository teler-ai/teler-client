import { resolve } from 'node:path'
import type { TelerApiClient } from './api'
import { AGENTS, type Agent } from './agent-setup'
import { resolveCliOrganizationId, type Output } from './chats'
import { assertNoFlags, takeFlag, takeOption } from './command-args'
import { emitJson } from './command-output'
import { escapeHumanCell } from './data-command'
import { CommandError, UsageError } from './errors'
import { getSkill, listSkills, resolveProject, type Skill } from './skill-project'
import {
  applyPull,
  insideGitWorkTree,
  MAX_FOLDER_NAME,
  planPull,
  type PulledSkill,
  type PullEntry,
  type PullReason,
  realFolder,
} from './skill-pull-files'

const USAGE =
  'Usage: teler skill pull --project <id|slug> [--claude] [--codex] [--dir <path>] [--check] [--force] [--org <id>] [--json]'
const FOLDERS: Record<Agent, string> = { claude: '.claude/skills', codex: '.agents/skills' }
const PLANNED: Record<PullEntry['action'], string> = {
  installed: 'would install',
  updated: 'would update',
  unchanged: 'unchanged',
  kept: 'would keep',
  replaced: 'would replace',
  removed: 'would remove',
  skipped: 'would skip',
}
const REASONS: Record<PullReason, string> = {
  name: `its name is not a safe skill name (lowercase letters, digits and single hyphens; at most ${MAX_FOLDER_NAME} characters with the teler-<project>- prefix)`,
  duplicate: 'your own entry with the same name was pulled instead',
  shell: 'it contains !` or ```!, which Claude Code runs as a shell command when it loads a skill',
  changed: 'you changed it; --force replaces or removes it',
  foreign: 'a folder teler skill pull did not write; it is never replaced',
}

/** Text from the server, safe to print: no control or text-direction characters. */
function printable(value: string): string {
  return escapeHumanCell(value).replace(
    /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16)}`
  )
}

/** Only approved entries of this project, written in Teler: never ones written from outside. */
function pullable(skill: Skill, projectId: string): boolean {
  return (
    skill.projectId === projectId &&
    skill.reviewState === 'approved' &&
    skill.writtenFromOutside === false
  )
}

async function fetchPullable(
  client: TelerApiClient,
  organizationId: string,
  projectId: string
): Promise<PulledSkill[]> {
  const list = await listSkills(client, organizationId, projectId)
  const pulled: PulledSkill[] = []
  for (const listed of list.skills.filter((skill) => pullable(skill, projectId))) {
    const skill = await getSkill(client, listed.id, projectId)
    // Read again with its text: an entry that changed since the list must still qualify.
    if (!pullable(skill, projectId)) continue
    if (typeof skill.content !== 'string' || skill.revision === undefined)
      throw new CommandError('INVALID_RESPONSE', 'Teler API returned an invalid response')
    pulled.push({
      id: skill.id,
      name: skill.name,
      description: skill.description ?? skill.label,
      triggers: skill.triggers ?? [],
      content: skill.content,
      revision: skill.revision,
      projectId,
      scope: skill.scope ?? 'organization',
      author: skill.author?.name ?? null,
      approvedBy: skill.approvedBy?.name ?? null,
    })
  }
  return pulled
}

function describe(skill: PulledSkill): string {
  const by = skill.author === null ? 'author unknown' : `written by ${printable(skill.author)}`
  const approved =
    skill.approvedBy === null ? 'approver unknown' : `approved by ${printable(skill.approvedBy)}`
  return `  ${printable(skill.name)}  revision ${skill.revision}, ${by}, ${approved}\n`
}

/**
 * `teler skill pull`: copies a project's approved Knowledge entries into Claude Code and Codex
 * skill folders, once, when asked. It never syncs by itself.
 */
export async function runSkillPullCommand(
  group: string | undefined,
  action: string | undefined,
  args: string[],
  client: TelerApiClient,
  output: Output
): Promise<boolean> {
  if (group !== 'skill' || action !== 'pull') return false
  const projectRef = takeOption(args, '--project')
  const claude = takeFlag(args, '--claude')
  const codex = takeFlag(args, '--codex')
  const dirOption = takeOption(args, '--dir')
  const check = takeFlag(args, '--check')
  const force = takeFlag(args, '--force')
  const organizationOption = takeOption(args, '--org')
  assertNoFlags(args)
  if (args.length > 0 || !projectRef) throw new UsageError(USAGE)
  if (dirOption !== undefined && (claude || codex))
    throw new UsageError('--dir cannot be combined with --claude or --codex')
  const agents = (['claude', 'codex'] as const).filter((agent) =>
    claude || codex ? (agent === 'claude' ? claude : codex) : true
  )
  const targets =
    dirOption === undefined
      ? agents.map((agent) => ({ agent: agent as Agent | null, dir: resolve(FOLDERS[agent]) }))
      : [{ agent: null, dir: resolve(dirOption) }]

  const organizationId = await resolveCliOrganizationId(client, organizationOption)
  const project = await resolveProject(client, organizationId, projectRef, true)
  const skills = await fetchPullable(client, organizationId, project.id)
  const plans = []
  const seen = new Map<string, Agent | null>()
  for (const target of targets) {
    const real = await realFolder(target.dir)
    // Two agents' folders can be one folder (a link): it is pulled into once.
    const sameAs = seen.has(real) ? (seen.get(real) ?? null) : undefined
    seen.set(real, target.agent)
    plans.push({
      ...target,
      realDir: real,
      ...(sameAs === undefined ? {} : { sameAs }),
      insideGitWorkTree: await insideGitWorkTree(real),
      entries: sameAs === undefined ? await planPull(real, project, skills, force) : [],
    })
  }

  if (output.json) {
    emitJson(output, {
      project: { id: project.id, slug: project.slug },
      check,
      skills: skills.map(({ content: _content, ...skill }) => skill),
      targets: plans.map(({ entries, ...plan }) => ({
        ...plan,
        results: entries.map(({ text: _text, ...entry }) => ({
          ...entry,
          action: check ? PLANNED[entry.action] : entry.action,
        })),
      })),
    })
  } else {
    const name = project.name ? `${printable(project.name)} (${project.id})` : project.id
    output.write(
      skills.length === 0
        ? `Project ${name} has no approved Knowledge entries to pull.\n`
        : `Project ${name}, ${skills.length} approved Knowledge ${skills.length === 1 ? 'entry' : 'entries'}:\n`
    )
    for (const skill of skills) output.write(describe(skill))
    for (const plan of plans) {
      const dir = plan.realDir === plan.dir ? plan.dir : `${plan.dir} -> ${plan.realDir}`
      const where = plan.agent ? `${AGENTS[plan.agent]} (${printable(dir)})` : printable(dir)
      output.write(`${where}:\n`)
      if (plan.sameAs !== undefined) {
        output.write(`  same folder as ${plan.sameAs ? AGENTS[plan.sameAs] : 'above'}\n`)
        continue
      }
      if (plan.insideGitWorkTree)
        output.write(
          '  Warning: this folder is in a git work tree. Pulled entries become instructions for coding agents that open it; read them before you commit them.\n'
        )
      for (const entry of plan.entries) {
        const done = check ? PLANNED[entry.action] : entry.action
        const why = entry.reason ? ` (${REASONS[entry.reason]})` : ''
        output.write(`  ${done}  ${printable(entry.folder)}${why}\n`)
      }
      if (plan.entries.length === 0) output.write('  nothing to pull\n')
    }
  }
  if (check) return true
  for (const plan of plans) await applyPull(plan.realDir, plan.entries)
  const all = plans.flatMap((plan) => plan.entries)
  if (all.some((entry) => entry.action === 'kept'))
    throw new CommandError(
      'SKILL_CHANGED',
      'A pulled Knowledge entry you changed was left as it is.',
      'Re-run with --force to replace or remove your changed copies.'
    )
  if (all.some((entry) => entry.reason === 'foreign'))
    throw new CommandError(
      'SKILL_FOLDER_TAKEN',
      'A folder with the same name, which teler skill pull did not write, was left as it is.',
      'Rename or move that folder to pull the entry; --force never replaces it.'
    )
  return true
}

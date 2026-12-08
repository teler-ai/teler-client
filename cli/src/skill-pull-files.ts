import { lstat, mkdir, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { version } from '../package.json'
import { matchesSkillDigest, readExisting, withSkillDigest, writeSkill } from './agent-setup'
import { CommandError } from './errors'

/** A Knowledge entry `teler skill pull` writes, with its text. */
export interface PulledSkill {
  id: string
  name: string
  description: string
  triggers: readonly string[]
  content: string
  revision: number
  projectId: string
  scope: 'personal' | 'organization'
  author: string | null
  approvedBy: string | null
}

export type PullAction =
  'installed' | 'updated' | 'unchanged' | 'kept' | 'replaced' | 'removed' | 'skipped'

/** Why an entry was skipped or kept. */
export type PullReason = 'name' | 'duplicate' | 'shell' | 'foreign' | 'changed'

export interface PullEntry {
  folder: string
  action: PullAction
  skillId?: string
  reason?: PullReason
  /** The file to write; set for installed, updated and replaced. */
  text?: string
}

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** The longest skill name Claude Code and Codex accept; the folder name is the skill name. */
export const MAX_FOLDER_NAME = 64
const GENERATOR = /^ {2}generator: teler skill pull \S+$/m
const PROJECT = /^ {2}teler-project: (prj_[0-9a-z]{26})$/m
/** Claude Code runs `` !`command` `` (and ```! blocks) in a skill when it loads it. */
const SHELL = /!`|^\s*```!/m
// A copy checked out with Windows line endings or a byte-order mark is still the same copy.
const normal = (text: string) => text.replace(/^\ufeff/, '').replace(/\r\n/g, '\n')

/** `teler-<project>-<name>`, or null when the name is unsafe or too long to be a skill name. */
export function pulledFolderName(projectSlug: string, name: string): string | null {
  if (!NAME.test(projectSlug) || !NAME.test(name)) return null
  const folder = `teler-${projectSlug}-${name}`
  return folder.length <= MAX_FOLDER_NAME ? folder : null
}

/** A YAML double-quoted scalar: JSON escapes, plus the characters YAML reads as breaks or forbids. */
export function yamlString(value: string): string {
  const wellFormed = value.replace(
    /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
    '\ufffd'
  )
  return JSON.stringify(wellFormed).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/** SKILL.md for one pulled entry: escaped frontmatter, provenance metadata and a digest. */
export function renderPulledSkill(
  skill: PulledSkill,
  folder: string,
  cliVersion: string = version
): string {
  const lines = [
    '---',
    `name: ${folder}`,
    `description: ${yamlString(skill.description)}`,
    'metadata:',
    `  generator: teler skill pull ${cliVersion}`,
    `  teler-skill-id: ${skill.id}`,
    `  teler-revision: "${skill.revision}"`,
    `  teler-project: ${skill.projectId}`,
  ]
  if (skill.triggers.length > 0)
    lines.push(`  teler-triggers: ${yamlString(JSON.stringify(skill.triggers))}`)
  const body = skill.content.replace(/\r\n/g, '\n')
  return withSkillDigest(`${lines.join('\n')}\n---\n${body.endsWith('\n') ? body : `${body}\n`}`)
}

/** The frontmatter of a SKILL.md, or an empty string when it has none. */
function frontmatter(text: string): string {
  const match = /^---\n([\s\S]*?\n)---\n/.exec(text)
  return match?.[1] ?? ''
}

/**
 * A copy pull wrote for this project in this folder, and whether it is unchanged since; null
 * otherwise. A copy moved or copied to another folder name is not pull's.
 */
export function ownCopy(
  text: string,
  projectId: string,
  folder: string
): { clean: boolean } | null {
  const head = frontmatter(text)
  if (!GENERATOR.test(head) || PROJECT.exec(head)?.[1] !== projectId) return null
  if (!head.split('\n').includes(`name: ${folder}`)) return null
  return { clean: matchesSkillDigest(text) }
}

type Found =
  { kind: 'missing' } | { kind: 'foreign' } | { kind: 'own'; text: string; clean: boolean }

/** What is at `<dir>/<folder>`; links, files and folders pull did not write are foreign. */
async function inspect(dir: string, folder: string, projectId: string): Promise<Found> {
  const target = join(dir, folder)
  const entry = await lstat(target).catch(() => null)
  if (entry === null) return { kind: 'missing' }
  if (!entry.isDirectory()) return { kind: 'foreign' }
  const file = await lstat(join(target, 'SKILL.md')).catch(() => null)
  if (file === null || !file.isFile()) return { kind: 'foreign' }
  const read = await readExisting(join(target, 'SKILL.md'))
  const text = read === null ? null : normal(read)
  const own = text === null ? null : ownCopy(text, projectId, folder)
  return own && text !== null ? { kind: 'own', text, clean: own.clean } : { kind: 'foreign' }
}

/**
 * What a pull would do in one skills folder: write each entry to its own folder, and remove the
 * copies of entries the project no longer has. A folder pull did not write is never touched;
 * `force` replaces or removes only pull's own copies a person changed.
 */
export async function planPull(
  dir: string,
  project: { id: string; slug: string },
  skills: readonly PulledSkill[],
  force: boolean,
  cliVersion: string = version
): Promise<PullEntry[]> {
  const root = resolve(dir)
  const entries: PullEntry[] = []
  // Folders this pull writes or keeps; any other copy of its own here is stale.
  const taken = new Set<string>()
  // Names an earlier entry took, even one skipped as unsafe.
  const claimed = new Set<string>()
  // As in Teler, a person's own entry wins over a shared one with the same name.
  const ordered = [...skills].sort(
    (a, b) => Number(a.scope !== 'personal') - Number(b.scope !== 'personal')
  )
  for (const skill of ordered) {
    const folder = pulledFolderName(project.slug, skill.name)
    if (folder === null || dirname(join(root, folder)) !== root) {
      entries.push({ folder: skill.name, action: 'skipped', skillId: skill.id, reason: 'name' })
      continue
    }
    if (claimed.has(folder)) {
      entries.push({ folder, action: 'skipped', skillId: skill.id, reason: 'duplicate' })
      continue
    }
    claimed.add(folder)
    if (SHELL.test(skill.content)) {
      // Not written: Claude Code would run it on the computer of whoever uses the skill. Its
      // name stays claimed, so a shared entry with that name does not take its place, and an
      // old copy is removed below.
      entries.push({ folder, action: 'skipped', skillId: skill.id, reason: 'shell' })
      continue
    }
    taken.add(folder)
    const text = renderPulledSkill(skill, folder, cliVersion)
    const found = await inspect(root, folder, project.id)
    const base = { folder, skillId: skill.id }
    if (found.kind === 'missing') entries.push({ ...base, action: 'installed', text })
    else if (found.kind === 'foreign')
      entries.push({ ...base, action: 'skipped', reason: 'foreign' })
    else if (found.text === text) entries.push({ ...base, action: 'unchanged' })
    else if (found.clean) entries.push({ ...base, action: 'updated', text })
    else if (force) entries.push({ ...base, action: 'replaced', text })
    else entries.push({ ...base, action: 'kept', reason: 'changed' })
  }
  const existing = await readdir(root).catch(() => [] as string[])
  for (const folder of existing.sort()) {
    if (!folder.startsWith('teler-') || taken.has(folder)) continue
    const found = await inspect(root, folder, project.id)
    if (found.kind !== 'own') continue
    if (found.clean || force) entries.push({ folder, action: 'removed' })
    else entries.push({ folder, action: 'kept', reason: 'changed' })
  }
  return entries
}

/** Carries out a plan: writes SKILL.md files, and removes pull's own stale copies. */
export async function applyPull(dir: string, entries: readonly PullEntry[]): Promise<void> {
  const root = resolve(dir)
  for (const entry of entries) {
    const folder = join(root, entry.folder)
    if (entry.action === 'installed') {
      await mkdir(root, { recursive: true })
      // A folder made since the plan is not pull's: leave it.
      await mkdir(folder).catch((error: unknown) => {
        throw error instanceof Error && 'code' in error && error.code === 'EEXIST'
          ? new CommandError('SKILL_FOLDER_TAKEN', `${folder} appeared while pulling.`)
          : error
      })
    }
    if (entry.text !== undefined)
      await writeSkill(join(folder, 'SKILL.md'), entry.text).catch(async (error: unknown) => {
        // A folder this pull made and could not fill would read as someone else's next time.
        if (entry.action === 'installed') await rmdir(folder).catch(() => undefined)
        throw error
      })
    if (entry.action !== 'removed') continue
    await unlink(join(folder, 'SKILL.md')).catch(() => undefined)
    // Anything else a person put in the folder stays, and so does the folder.
    await rmdir(folder).catch(() => undefined)
  }
}

/** Where `dir` really is: links in it or above it followed, as far as it exists. */
export async function realFolder(dir: string): Promise<string> {
  const path = resolve(dir)
  const parent = dirname(path)
  const real = await realpath(path).catch(() => null)
  if (real !== null) return real
  return parent === path ? path : join(await realFolder(parent), basename(path))
}

/** Whether `dir`, or the nearest folder above it, is inside a git work tree. */
export async function insideGitWorkTree(dir: string): Promise<boolean> {
  for (let current = resolve(dir); ; current = dirname(current)) {
    if ((await lstat(join(current, '.git')).catch(() => null)) !== null) return true
    if (dirname(current) === current) return false
  }
}

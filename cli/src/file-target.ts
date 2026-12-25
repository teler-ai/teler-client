import type { TelerApiClient } from './api'
import { codeFileIdSchema } from './code-file-contract'
import { CommandError, UsageError } from './errors'
import { fileDiscoveryTreeSchema } from './file-discovery'

export interface FileTargetOptions {
  /** The organization to look a path up in; not asked for an ID. */
  organization: () => Promise<string>
  /** The project to look in, where the organization manages who works in each. */
  projectId?: string
  signal?: AbortSignal
}

/** A folder by its place: one that is only a path has no ID. */
export interface FolderTarget {
  kind: 'folder'
  path: string
  place: { organizationId: string; scope: string; path: string }
}
export type FileTarget = { kind: 'file'; id: string } | FolderTarget

/** What a path or a `doc_…` ID names: a File by its ID, or a folder by its place. */
export async function resolveFileTarget(
  client: TelerApiClient,
  target: string,
  options: FileTargetOptions
): Promise<FileTarget> {
  if (codeFileIdSchema.safeParse(target).success) return { kind: 'file', id: target }
  const path = target.replace(/\/+$/, '')
  const [, scope, inScope] = /^\/(organization|personal)\/(.+)$/s.exec(path) ?? []
  if (!scope || !inScope) {
    throw new UsageError('Name a File by its path (/personal/… or /organization/…) or its ID')
  }
  const slash = path.lastIndexOf('/')
  const name = path.slice(slash + 1)
  const organizationId = await options.organization()
  // The parent folder's entries whose path starts with this one; the exact name is picked below.
  const query = new URLSearchParams({
    organizationId,
    path: path.slice(0, slash),
    glob: path,
    limit: '500',
    offset: '0',
  })
  if (options.projectId) query.set('projectId', options.projectId)
  const tree = await client.json(`/api/files/tree?${query}`, fileDiscoveryTreeSchema, {
    signal: options.signal,
  })
  const entry = tree.children.find((child) => child.name === name)
  if (entry?.kind === 'folder') {
    return { kind: 'folder', path, place: { organizationId, scope, path: inScope } }
  }
  const id = entry && (entry.documentId ?? entry.fileId)
  if (!id || !codeFileIdSchema.safeParse(id).success) {
    throw new CommandError('NOT_FOUND', `No File or folder at ${path}`)
  }
  return { kind: 'file', id }
}

/** The ID of the one File a path or a `doc_…` ID names. */
export async function resolveFileId(
  client: TelerApiClient,
  target: string,
  options: FileTargetOptions
): Promise<string> {
  const found = await resolveFileTarget(client, target, options)
  if (found.kind === 'folder') {
    throw new CommandError('FOLDER_NOT_SUPPORTED', 'This is a folder; name one File in it.')
  }
  return found.id
}

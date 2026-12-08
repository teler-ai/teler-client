import type { TelerApiClient } from './api'
import type { Output } from './chats'
import { emitJson, resolveOrganizationId } from './command-output'
import { CommandError } from './errors'
import { fileDiscoveryTreeSchema, type FileDiscoveryTree } from './file-discovery'
import { escapeHumanCell } from './human-cell'

const PAGE_SIZE = 500
/** The most tree entries (files and folders) one walk reads before it gives up. */
export const MAX_WALK_ENTRIES = 20_000

type TreeNode = FileDiscoveryTree['children'][number]
type TreeLeaf = Exclude<TreeNode, { kind: 'folder' }>

/** One file of the walk: what the tree returns for it, with its full path. */
export interface WalkedFile {
  path: string
  scope: 'organization' | 'personal'
  size_bytes: number | null
  [field: string]: unknown
}

export interface WalkFilesOptions {
  organizationId?: string
  path?: string
  query?: string
  kind?: string
  scope?: string
  maxEntries?: number
  signal?: AbortSignal
}

function joinPath(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent}/${name}`
}

function toWalkedFile(path: string, leaf: TreeLeaf): WalkedFile {
  const { name: _name, sizeBytes, ...rest } = leaf
  return { path, ...rest, size_bytes: sizeBytes ?? null }
}

/** Every file under a path, with each folder paged in full; no folder is listed twice. */
export async function collectFiles(
  client: TelerApiClient,
  organizationId: string,
  options: WalkFilesOptions
): Promise<WalkedFile[]> {
  const maxEntries = options.maxEntries ?? MAX_WALK_ENTRIES
  const files: WalkedFile[] = []
  const queued = new Set<string>()
  const pending: string[] = []
  let entries = 0

  const root = (options.path ?? '/').replace(/\/+$/, '') || '/'
  queued.add(root)
  pending.push(root)

  const visit = (nodes: readonly TreeNode[], parent: string): void => {
    for (const node of nodes) {
      entries += 1
      if (entries > maxEntries) {
        throw new CommandError(
          'FILES_WALK_TOO_LARGE',
          `The tree has more than ${maxEntries} entries.`,
          'List a narrower folder with --path, or add --scope, --kind or --query.'
        )
      }
      const path = joinPath(parent, node.name)
      if (node.kind !== 'folder') {
        files.push(toWalkedFile(path, node))
      } else if (node.truncated) {
        // A cut folder's children are partial: list it on its own to get them all.
        if (!queued.has(path)) {
          queued.add(path)
          pending.push(path)
        }
      } else {
        visit(node.children, path)
      }
    }
  }

  for (let folder = pending.shift(); folder !== undefined; folder = pending.shift()) {
    let offset = 0
    for (;;) {
      const query = new URLSearchParams({
        organizationId,
        path: folder,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      })
      if (options.query) query.set('query', options.query)
      if (options.kind) query.set('kind', options.kind)
      if (options.scope) query.set('scope', options.scope)
      const page = await client.json(`/api/files/tree?${query}`, fileDiscoveryTreeSchema, {
        signal: options.signal,
      })
      visit(page.children, page.path.replace(/\/+$/, '') || '/')
      if (!page.truncated) break
      if (page.children.length === 0) {
        throw new CommandError(
          'FILES_WALK_STALLED',
          `Teler returned an empty page for ${folder} but reported more entries.`
        )
      }
      offset += page.children.length
    }
  }
  return files
}

/** `teler files list --recursive`: one flat list of the files under a path. */
export async function walkFiles(
  client: TelerApiClient,
  output: Output,
  options: WalkFilesOptions
): Promise<void> {
  const organizationId = await resolveOrganizationId(client, options.organizationId, options.signal)
  const files = await collectFiles(client, organizationId, options)
  if (output.json) return emitJson(output, { files, count: files.length })
  if (files.length === 0) return output.write('No files found.\n')
  for (const file of files) output.write(`${escapeHumanCell(file.path)}\n`)
}

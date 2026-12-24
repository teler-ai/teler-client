import type { TelerApiClient } from './api'
import { assertNoFlags, parseLimit, takeFlag, takeOption } from './command-args'
import type { Output } from './chats'
import { UsageError } from './errors'
import { copyFile, listFiles, mkdir, moveFile, readFiles, searchFiles, writeFile } from './files'
import { CODE_FILE_ACTIONS, runCodeFileCommand } from './code-file-command'
import { walkFiles } from './file-walk'
import { downloadFile, listVersions } from './file-download-command'
import { listShares, shareFile, unshareFile } from './file-share-command'
import { listTrash, restoreFile, trashFile } from './file-trash'
import { fileProjects } from './item-projects-command'

/** Taking a File out of Teler, and who and what can use it there; each reads its own options. */
const FILE_ACCESS_ACTIONS = new Map([
  ['download', downloadFile],
  ['versions', listVersions],
  ['shares', listShares],
  ['share', shareFile],
  ['unshare', unshareFile],
  ['projects', fileProjects],
])

type FileScope = 'organization' | 'personal' | 'organization,personal'

function takeScope(args: string[]): FileScope | undefined {
  const scope = takeOption(args, '--scope')
  if (
    scope !== undefined &&
    scope !== 'organization' &&
    scope !== 'personal' &&
    scope !== 'organization,personal'
  ) {
    throw new UsageError('--scope must be personal, organization, or organization,personal')
  }
  return scope
}

export async function runFileCommand(
  client: TelerApiClient,
  output: Output,
  action: string | undefined,
  args: string[]
): Promise<void> {
  if (action && CODE_FILE_ACTIONS.has(action))
    return await runCodeFileCommand(client, output, action, args)
  const access = action ? FILE_ACCESS_ACTIONS.get(action) : undefined
  if (access) return await access(client, output, args)
  const organizationId = takeOption(args, '--org')
  if (action === 'list') {
    const path = takeOption(args, '--path')
    const query = takeOption(args, '--query')
    const kind = takeOption(args, '--kind')
    const scope = takeScope(args)
    const recursive = takeFlag(args, '--recursive')
    const rawLimit = takeOption(args, '--limit')
    const limit = parseLimit(rawLimit, 100, 500)
    const rawOffset = takeOption(args, '--offset')
    const offset = rawOffset === undefined ? 0 : Number(rawOffset)
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new UsageError('--offset must be a non-negative safe integer')
    }
    assertNoFlags(args)
    if (args.length > 1 || (path !== undefined && args.length > 0)) {
      throw new UsageError(
        'Usage: teler files list [--path <path>] [--query <text>] [--kind <kind>] [--scope <scope>] [--limit <count>] [--offset <count>] [--recursive]'
      )
    }
    if (recursive) {
      if (rawLimit !== undefined || rawOffset !== undefined) {
        throw new UsageError(
          '--recursive pages every folder itself: do not combine it with --limit or --offset'
        )
      }
      return await walkFiles(client, output, {
        organizationId,
        path: path ?? args[0],
        query,
        kind,
        scope,
      })
    }
    return await listFiles(client, output, {
      organizationId,
      path: path ?? args[0],
      query,
      kind,
      scope,
      limit,
      offset,
    })
  }
  if (action === 'read') {
    assertNoFlags(args)
    if (args.length < 1 || args.length > 20) {
      throw new UsageError('Usage: teler files read <path>...')
    }
    return await readFiles(client, output, { organizationId, paths: args })
  }
  if (action === 'search') {
    const path = takeOption(args, '--path')
    const scope = takeScope(args)
    const limit = parseLimit(takeOption(args, '--limit'), 10, 50)
    assertNoFlags(args)
    if (args.length !== 1) throw new UsageError('Usage: teler files search <query>')
    return await searchFiles(client, output, {
      organizationId,
      query: args[0] ?? '',
      path,
      scope,
      limit,
    })
  }
  if (action === 'trash') {
    const limit = parseLimit(takeOption(args, '--limit'), 50, 200)
    const rawOffset = takeOption(args, '--offset')
    const offset = rawOffset === undefined ? 0 : Number(rawOffset)
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new UsageError('--offset must be a non-negative safe integer')
    }
    assertNoFlags(args)
    if (args.length > 0) {
      throw new UsageError('Usage: teler files trash [--limit <count>] [--offset <count>]')
    }
    return await listTrash(client, output, { organizationId, limit, offset })
  }
  if (action === 'delete') {
    const confirmed = takeFlag(args, '--yes')
    assertNoFlags(args)
    if (args.length !== 1) throw new UsageError('Usage: teler files delete <path|file-id> --yes')
    // The File goes to the trash, never further: permanent deletion stays in the Teler app.
    if (!confirmed) {
      throw new UsageError(
        'Moving a File to the trash needs --yes; restore it with `teler files restore`'
      )
    }
    return await trashFile(client, output, { organizationId, target: args[0] ?? '' })
  }
  assertNoFlags(args)
  if (action === 'restore') {
    if (args.length !== 1) throw new UsageError('Usage: teler files restore <file-id>')
    return await restoreFile(client, output, { id: args[0] ?? '' })
  }
  if (action === 'write') {
    if (args.length !== 2) throw new UsageError('Usage: teler files write <path> <content>')
    return await writeFile(client, output, {
      organizationId,
      path: args[0] ?? '',
      content: args[1] ?? '',
    })
  }
  if (action === 'mkdir') {
    if (args.length !== 1) throw new UsageError('Usage: teler files mkdir <path>')
    return await mkdir(client, output, { organizationId, path: args[0] ?? '' })
  }
  if (action === 'move' || action === 'copy') {
    if (args.length !== 2) throw new UsageError(`Usage: teler files ${action} <from> <to>`)
    const options = { organizationId, from: args[0] ?? '', to: args[1] ?? '' }
    return action === 'move'
      ? await moveFile(client, output, options)
      : await copyFile(client, output, options)
  }
  throw new UsageError('Unknown files command. Run `teler --help`.')
}

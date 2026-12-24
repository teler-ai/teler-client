import { command, type CliCommand } from './command-entry'
import { FILE_DOWNLOAD_USAGE, FILE_VERSIONS_USAGE } from './file-download-command'
import { FILE_SHARE_USAGE, FILE_SHARES_USAGE, FILE_UNSHARE_USAGE } from './file-share-command'
import { FILE_PROJECTS_USAGE } from './item-projects-command'

/** Taking a File out of Teler, and who and what can use it there, for `teler schema`. */
export const FILE_ACCESS_COMMANDS: readonly CliCommand[] = [
  command(
    'files.download',
    FILE_DOWNLOAD_USAGE,
    'Save the exact bytes of a File you can read in a new local file, up to 32 MiB; --revision saves an earlier version of a File you created. It never replaces a local file.'
  ),
  command(
    'files.versions',
    FILE_VERSIONS_USAGE,
    'List the versions of a File you created, newest first: revision ID, version and time. An uploaded File has none.'
  ),
  command(
    'files.shares',
    FILE_SHARES_USAGE,
    'List the people a File was shared with by name: user ID, role, email and name.'
  ),
  command(
    'files.share',
    FILE_SHARE_USAGE,
    'Let one member of the organization read a personal File of your own, by their email address or user ID. Folders, organization Files and other roles stay in the Teler app.'
  ),
  command(
    'files.unshare',
    FILE_UNSHARE_USAGE,
    'Take back the access to a personal File of your own from one person; files shares lists their user IDs.'
  ),
  command(
    'files.projects',
    FILE_PROJECTS_USAGE,
    'List the projects whose chats, Agents and pages can use a File or folder, and how it got there. --every-project --yes uses it in every project, now and later; --only makes the named projects the ones it is put in, and needs --yes when it leaves one. Who can open it does not change.'
  ),
]

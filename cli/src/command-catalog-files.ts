import { command, type CliCommand } from './command-entry'
import { FILE_PROJECTS_USAGE } from './item-projects-command'

/** Taking a File out of Teler, and who and what can use it there, for `teler schema`. */
export const FILE_ACCESS_COMMANDS: readonly CliCommand[] = [
  command(
    'files.projects',
    FILE_PROJECTS_USAGE,
    'List the projects whose chats, Agents and pages can use a File or folder, and how it got there. --every-project --yes uses it in every project, now and later; --only makes the named projects the ones it is put in, and needs --yes when it leaves one. Who can open it does not change.'
  ),
]

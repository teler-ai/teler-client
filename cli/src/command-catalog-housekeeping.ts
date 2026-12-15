import { command, type CliCommand } from './command-entry'

/** The upkeep of chats and projects, as their owner does it in the app, for `teler schema`. */
export const HOUSEKEEPING_COMMANDS: readonly CliCommand[] = [
  command(
    'chat.stop',
    'chat stop <chat-id-or-url> [<task-id>] [--json]',
    'Stop the reply running in a chat, as Stop does in the app. Without a task ID it stops the reply of yours that teler status shows running in a chat of your own; name the task ID in a chat shared with you.'
  ),
  command(
    'chat.rename',
    'chat rename <chat-id-or-url> <title> [--json]',
    'Give one of your own chats a new title.'
  ),
  command(
    'chat.unarchive',
    'chat unarchive <chat-id-or-url> [--json]',
    'Bring an archived chat of yours back into chat lists.'
  ),
  command(
    'chat.move',
    'chat move <chat-id-or-url> --project <id|slug> [--org <id>] [--json]',
    'Move one of your own chats to another project of its organization. A slug is looked up in --org, or in your active organization.'
  ),
  command(
    'chat.shares',
    'chat shares <chat-id-or-url> [--json]',
    'List who a chat is shared with: user ID, what they can do, email and name.'
  ),
  command(
    'chat.share',
    'chat share <chat-id-or-url> <email> [--view] [--json]',
    'Share one of your own chats with a member of its organization, by their email address. They can read and write in it; --view lets them only read.'
  ),
  command(
    'chat.unshare',
    'chat unshare <chat-id-or-url> <user-id> [--json]',
    'Stop sharing a chat with one person; chat shares lists their user IDs.'
  ),
  command(
    'chat.search',
    'chat search <text> [--project <id|slug>] [--limit <count>] [--offset <count>] [--org <id>] [--json]',
    'Find the chats you can see in an organization (yours, and those shared with you or with everyone) whose title contains the text, up to 50 at a time. Archived chats are left out.'
  ),
  command(
    'project.edit',
    'project edit <id|slug> [--name <name>] [--description <text>] [--org <id>] [--json]',
    'Rename a project or change its description: your own project, or as an owner or admin one shared with the organization.'
  ),
  command(
    'project.archive',
    'project archive <id|slug> [--org <id>] [--json]',
    'Archive a project: it leaves the project list and keeps its chats and Files. project restore brings it back; deleting one for good is done in the Teler app.'
  ),
  command(
    'project.restore',
    'project restore <project-id> [--org <id>] [--json]',
    'Bring an archived project back, by its ID; project list --archived shows the archived ones.'
  ),
  command(
    'project.files',
    'project files <id|slug> [--limit <count>] [--org <id>] [--json]',
    'List the Files and folders in a project: ID, type and path.'
  ),
  command(
    'project.connectors',
    'project connectors <id|slug> [--limit <count>] [--org <id>] [--json]',
    'List the data connections in a project: ID, type, status and name.'
  ),
  command(
    'project.add-file',
    'project add-file <id|slug> <file-id> [--org <id>] [--json]',
    'Put a File or folder you can see in a project, by its ID, so chats and Agents there can read it.'
  ),
  command(
    'project.remove-file',
    'project remove-file <id|slug> <file-id> [--org <id>] [--json]',
    'Take a File or folder out of a project. The File itself is kept.'
  ),
  command(
    'project.add-folder',
    'project add-folder <id|slug> <folder-path> [--personal] [--org <id>] [--json]',
    "Put a folder in a project by its path in the organization's Files, or in your own Files with --personal."
  ),
  command(
    'project.add-connector',
    'project add-connector <id|slug> <connector-id> [--org <id>] [--json]',
    'Put a data connection you can use in a project, so chats and Agents there can read its tables.'
  ),
  command(
    'project.remove-connector',
    'project remove-connector <id|slug> <connector-id> [--org <id>] [--json]',
    'Take a data connection out of a project. The connection itself is kept.'
  ),
]

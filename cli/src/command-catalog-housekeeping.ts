import { command, type CliCommand } from './command-entry'
import { LIVE_UPDATES_USAGE } from './dashboard-live-updates'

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
    'chat.inbox',
    'chat inbox [--section open|snoozed|closed|shared] [--offset <count>] [--project <id|slug>] [--org <id>] [--json]',
    'List the chats of an organization by inbox section, as the app does: your open, snoozed and closed ones, and those shared with you, saying which open ones ask you something or wait for your approval. A chat that is quiet for a week closes by itself; archived chats are left out. --project narrows it to a project and the projects inside it. --offset pages --section closed and --section shared. In JSON a section is { chats, total, hasMore }, and without --section the closed one is called settled.'
  ),
  command(
    'chat.snooze',
    'chat snooze <chat-id-or-url> (--until <time> | --for <duration>) [--json]',
    'Put one of your own chats away until a time, at most 366 days ahead. --until takes an ISO time with its offset (2026-01-05T09:00+01:00) and --for minutes, hours or days (30m, 3h, 2d). A new message wakes the chat earlier.'
  ),
  command(
    'chat.wake',
    'chat wake <chat-id-or-url> [--json]',
    'End the snooze of one of your own chats now, as Wake now does in the app. On a closed chat it reopens it.'
  ),
  command(
    'chat.close',
    'chat close <chat-id-or-url> [--json]',
    'Take one of your own chats out of your open ones, as Close does in the app: nothing is deleted, and a new message or chat reopen brings it back. teler status may still list its unseen answer until chat seen.'
  ),
  command(
    'chat.reopen',
    'chat reopen <chat-id-or-url> [--json]',
    'Bring one of your own closed chats back to your open ones, also one that closed by itself after a quiet week.'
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
    'Archive a project, and the projects inside it: they leave the project list and keep their chats and Files. project restore brings them back; deleting one for good is done in the Teler app.'
  ),
  command(
    'project.restore',
    'project restore <project-id> [--org <id>] [--json]',
    'Bring an archived project back, by its ID; project list --archived shows the archived ones.'
  ),
  command(
    'project.put-inside',
    'project put-inside <id|slug> <client-id|slug> [--yes] [--org <id>] [--json]',
    "Put a project inside another one, its client, so chats in each also read the other's Files and connections, and the client's memories and Knowledge apply in the project. Without --yes it only shows what each will read and changes nothing."
  ),
  command(
    'project.take-out',
    'project take-out <id|slug> [--org <id>] [--json]',
    'Take a project out of the one it is inside: neither reads what is in the other any more. An Ask or Never you set for that other project in Agent Access stops applying to it.'
  ),
  command(
    'project.reads',
    'project reads <id|slug> [--org <id>] [--json]',
    'Count the Files and connections that chats in a project read, by where they come from: the project, the one it is inside, those inside it, and what every project uses. Counts only what you can open.'
  ),
  command(
    'project.chat-sharing',
    'project chat-sharing <id|slug> [--mine on|off|default | --default on|off] [--yes] [--org <id>] [--json]',
    'Show whether new chats in a project start readable by everyone who can open it, and change that for your own new chats (--mine) or, as an owner or admin, for everyone (--default). Turning it on needs --yes; chats that already exist stay as they are.'
  ),
  command(
    'project.files',
    'project files <id|slug> [--limit <count>] [--org <id>] [--json]',
    'List the Files and folders a project can use: ID, type and path, and why one is there that nobody put in this project.'
  ),
  command(
    'project.connectors',
    'project connectors <id|slug> [--limit <count>] [--org <id>] [--json]',
    'List the data connections a project can use: ID, type, status and name, and why one is there that nobody put in this project.'
  ),
  command(
    'project.add-file',
    'project add-file <id|slug> <file-id> [--org <id>] [--json]',
    'Put a File or folder you can see in a project, by its ID, so chats and Agents there can read it.'
  ),
  command(
    'project.remove-file',
    'project remove-file <id|slug> <file-id> [--org <id>] [--json]',
    'Take a File or folder out of a project, and say when something else still holds it there. The File itself is kept.'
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
    'Take a data connection out of a project, and say when something else still holds it there. The connection itself is kept.'
  ),
]

/** Small upkeep: the inbox, Knowledge and a dashboard's copy and widgets. */
export const UPKEEP_COMMANDS: readonly CliCommand[] = [
  command(
    'notifications.read',
    'notifications read <notification-id> [--org <id>] [--json]',
    'Mark one of your notifications read; teler notifications lists them with their IDs.'
  ),
  command(
    'notifications.read-all',
    'notifications read-all [--org <id>] [--json]',
    'Mark all your notifications in an organization read.'
  ),
  command(
    'skill.submit',
    'skill submit <skill-id> [--json]',
    'Send a personal Knowledge entry of yours to the organization for review. An owner or admin approves it in the Teler app; your own entry stays as it is.'
  ),
  command(
    'skill.disable',
    'skill disable <skill-id> [--everyone --yes] [--json]',
    'Turn a Knowledge entry off for yourself, so Teler stops using it in your work; as an owner or admin, --everyone --yes turns it off for the whole organization.'
  ),
  command(
    'skill.enable',
    'skill enable <skill-id> [--everyone --yes] [--json]',
    'Remove your own switch-off of a Knowledge entry, or with --everyone --yes the organization-wide one. The two are separate: an entry is used only when neither is set.'
  ),
  command(
    'dashboard.duplicate',
    'dashboard duplicate <id> [--name <name>] [--org <id>] [--json]',
    'Copy a dashboard you can read into a new one you own, with its widgets and filters. An analysis a widget runs is copied as a draft that needs its own approval.'
  ),
  command(
    'dashboard.update-widget',
    'dashboard update-widget <id> <widget-id> --file <json-file> [--org <id>] [--json]',
    'Change one widget of a dashboard from a JSON file with any of its position, config and sortOrder, as dashboard get shows them.'
  ),
  command(
    'dashboard.live-updates',
    LIVE_UPDATES_USAGE,
    "Choose how often a live widget updates while its dashboard is open, as Live updates does in the app: Teler checks its live data every few seconds and reruns it when there are new rows. seconds (the default) reruns each time, 1m to 1h at most that often, and off leaves it to the dashboard's refresh. Each rerun is charged like a refresh; only a widget Teler made live has this (dashboard get shows config.live)."
  ),
  command(
    'dashboard.remove-widget',
    'dashboard remove-widget <id> <widget-id> --yes [--org <id>] [--json]',
    'Remove one widget from a dashboard; the chart or table it showed is kept.'
  ),
]

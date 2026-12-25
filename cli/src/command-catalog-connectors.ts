import { command, type CliCommand } from './command-entry'
import { CONNECTOR_PROJECTS_USAGE } from './item-projects-command'

/** An organization's data connections, as the Data page manages them, for `teler schema`. */
export const CONNECTOR_COMMANDS: readonly CliCommand[] = [
  command(
    'connector.list',
    'connector list [--org <id>] [--project <id|slug>] [--json]',
    'List the data connections you may use: ID, type, status, sync frequency (and live data) or `read directly`, sharing and name.'
  ),
  command(
    'connector.show',
    'connector show <connector-id> [--json]',
    'Show one connection, its last sync and its tables.'
  ),
  command(
    'connector.create',
    'connector create --type <postgres|mysql|sql_server|holded> --name <name> [--host <host> --database <name> --username <user> --password-file <path|-> [--port <n>] [--no-ssl] [--ssl-insecure] | --connection-string-file <path|-> | --api-key-file <path|->] [--data-mode copy|direct] [--frequency manual|every_10_minutes|hourly|daily|weekly] [--live-data] [--share-with-org] [--project <id|slug>] [--org <id>] [--check-only] [--json]',
    'Create a database or Holded connection. The secret is read from a file only you can read, or from standard input with -, never from the command line. It starts as only yours; --check-only tests the credentials and saves nothing. Databases can sync every 10 minutes. --live-data (PostgreSQL) makes questions, dashboards and schedules also read the rows the source added since the last sync, with a small read-only query each time. --data-mode direct (PostgreSQL) keeps no synced copy: they run on the database itself, so it takes no --frequency or --live-data, needs no sync, and cannot change later; `connector reading` chooses it for one table of a synced connection. Sources that sign in with a provider are set up in the Teler app.'
  ),
  command(
    'connector.test',
    'connector test <connector-id> [--json]',
    'Check that a connection still reaches its source.'
  ),
  command(
    'connector.schemas',
    'connector schemas <connector-id> [--set <schema,...>] [--json]',
    'List the database schemas a connection can read (* marks the ones it reads), or choose them with --set.'
  ),
  command(
    'connector.discover',
    'connector discover <connector-id> [--json]',
    'List the tables a connection can sync, with the sync mode Teler would use.'
  ),
  command(
    'connector.select',
    'connector select <connector-id> <table>... [--reading copy|live|direct] [--json]',
    'Add tables to the ones a connection syncs, by the names `connector discover` gives, with the sync mode Teler detects. Tables already chosen keep their settings. --reading (PostgreSQL) says how Teler reads the added ones: from a synced copy, from the copy with live data (only a table that syncs its new rows), or directly; without it they follow the connection. Teler checks a sample of each new table that is read directly for personal data and leaves those columns out.'
  ),
  command(
    'connector.deselect',
    'connector deselect <connector-id> <table>... --yes [--json]',
    'Take tables out of a connection. Teler deletes the rows it synced for them (or, read directly, forgets their column choices), so this needs --yes.'
  ),
  command(
    'connector.reading',
    'connector reading <connector-id> <table> <copy|live|direct> [--yes] [--json]',
    "Change how Teler reads one table of a synced PostgreSQL connection: from its synced copy, from the copy with live data, or directly, with no copy. Moving to direct deletes the copy, and code Files that use the table can no longer run; moving back copies it again, and nobody can ask about it until that first sync ends. Both need --yes. The answer's stream.reading is how it is read now."
  ),
  command(
    'connector.redetect',
    'connector redetect <connector-id> [--json]',
    "Re-read the chosen tables' keys and cursors from the source, and name the ones no longer found. Read directly, it re-reads their columns and checks them for personal data again."
  ),
  command(
    'connector.tables',
    'connector tables <connector-id> [--json]',
    "List a connection's chosen tables with their row counts, last sync and live data, or `read directly`. With --json, reading is how each is read now; in `connector show` it is the table's own choice, null when it follows the connection."
  ),
  command(
    'connector.sync',
    'connector sync <connector-id> [--table <name>] [--json]',
    'Start a sync of a connection now, or of one of its tables. What is read directly has nothing to sync.'
  ),
  command(
    'connector.update',
    'connector update <connector-id> [--name <name>] [--frequency manual|every_10_minutes|hourly|daily|weekly] [--live-data | --no-live-data] [--pause | --resume] [--json]',
    'Rename a connection, change how often it syncs, turn live data on or off (PostgreSQL), or pause and resume its syncs. A new live data setting is for all its synced tables: the ones with their own choice lose it and are named (clearedReadings with --json).'
  ),
  command(
    'connector.access',
    'connector access <connector-id> [--eligible | --scope <private|org> [--yes] | --add <user-id> | --remove <user-id> | --refresh] [--json]',
    "Show who may use a connection, or as its owner share it with the whole organization (--yes), make it private (--yes when people lose access), or add or remove one person. --eligible lists who can be added; --refresh gives the organization's current members access."
  ),
  command(
    'connector.projects',
    CONNECTOR_PROJECTS_USAGE,
    'List the projects whose chats, Agents and pages can use a connection. --every-project --yes uses it in every project, now and later; --only makes the named projects the ones it is put in, and needs --yes when it leaves one. Who may use the connection itself does not change.'
  ),
]

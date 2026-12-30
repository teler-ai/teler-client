import { version } from '../package.json'
import { commandHelp, helpWords } from './command-help'
import { FILE_DOWNLOAD_USAGE, FILE_VERSIONS_USAGE } from './file-download-command'
import { FILE_SHARE_USAGE, FILE_SHARES_USAGE, FILE_UNSHARE_USAGE } from './file-share-command'
import { CONNECTOR_PROJECTS_USAGE, FILE_PROJECTS_USAGE } from './item-projects-command'
import { RESOURCE_USAGE } from './resource-options'

export const USAGE = `teler — authenticated command-line client for teler.ai

TELER_URL selects the Teler origin and defaults to https://app.teler.ai.
TELER_TOKEN may provide a token without storing it in the OS credential store.
TELER_CREDENTIAL_STORE=file enables a private file store for headless hosts.
TELER_ACCESS_TOKEN passes Cloudflare Access on TELER_URL (sent only there).
Release builds check for updates once a day; TELER_NO_UPDATE_CHECK=1 turns that off.
After an update, the Teler skill \`agent setup\` wrote in your user folders is refreshed
on the next command; TELER_NO_SKILL_SYNC=1 turns that off.

Usage:
  teler --version
  teler help [command] [--json]
  help post, or post --help, shows only that part.
  teler update [--check] [--json]
  teler schema [command] [--json]
  teler project list [--archived] [--org <id>] [--json]
  teler project create <name> [--inside <id|slug>] [--description <text>] [--personal] [--if-missing] [--org <id>] [--json]
  teler project edit <id|slug> [--name <name>] [--description <text>] [--org <id>] [--json]
  teler project archive <id|slug> [--org <id>] [--json]
  teler project restore <project-id> [--org <id>] [--json]
  teler project files <id|slug> [--limit <count>] [--org <id>] [--json]
  teler project connectors <id|slug> [--limit <count>] [--org <id>] [--json]
  teler project add-file|remove-file <id|slug> <file-id> [--org <id>] [--json]
  teler project add-folder <id|slug> <folder-path> [--personal] [--org <id>] [--json]
  teler project add-connector|remove-connector <id|slug> <connector-id> [--org <id>] [--json]
  Archiving a project keeps its chats and Files; deleting one for good is done in the Teler app.
  teler project put-inside <id|slug> <client-id|slug> [--yes] [--org <id>] [--json]
  teler project take-out <id|slug> [--org <id>] [--json]
  teler project reads <id|slug> [--org <id>] [--json]
  teler project chat-sharing <id|slug> [--mine on|off|default | --default on|off] [--yes] [--org <id>] [--json]
  A project can be inside one other, its client: chats in each read the other's Files and connections.
  put-inside shows what they will read, and does it only with --yes. chat-sharing shows or sets whether
  new chats in a project start readable by everyone who can open it; on needs --yes.
  teler data list --project <id|slug> [--query <text>] [--source-type document|connector] [--limit <n>]
             [--offset <n> | --all] [--org <id>] [--json]
  teler data describe <ref> --project <id|slug> [--limit <n>] [--offset <n>] [--org <id>] [--json]
  teler run python --file <code.py> --project <id|slug> --max-credits <amount> --idempotency-key <key>
             [--chat <id>] [--org <id>] [--execution-timeout <seconds>] [--capabilities <capability,...>]
             [--wait --timeout <seconds>] [--json]
  teler connector list [--org <id>] [--project <id|slug>] [--json]
  teler connector show|test|discover|redetect|tables <connector-id> [--json]
  teler connector create --type <postgres|mysql|sql_server|holded> --name <name>
      [--host <host> --database <name> --username <user> --password-file <path|-> [--port <n>] [--no-ssl] [--ssl-insecure]
       | --connection-string-file <path|-> | --api-key-file <path|->]
      [--data-mode copy|direct] [--frequency manual|every_10_minutes|hourly|daily|weekly] [--live-data] [--share-with-org] [--project <id|slug>] [--org <id>] [--check-only] [--json]
  teler connector schemas <connector-id> [--set <schema,...>] [--json]
  teler connector select <connector-id> <table>... [--reading copy|live|direct] [--json]
  teler connector deselect <connector-id> <table>... --yes [--json]
  teler connector reading <connector-id> <table> <copy|live|direct> [--yes] [--json]
  teler connector sync <connector-id> [--table <name>] [--json]
  teler connector update <connector-id> [--name <name>] [--frequency manual|every_10_minutes|hourly|daily|weekly] [--live-data | --no-live-data] [--pause | --resume] [--json]
  teler connector access <connector-id> [--eligible | --scope <private|org> [--yes] | --add <user-id> | --remove <user-id> | --refresh] [--json]
  teler ${CONNECTOR_PROJECTS_USAGE}
  A connection's secret comes from a file only you can read, or from standard input with -. It starts as only yours.
  every_10_minutes is for databases. --live-data (PostgreSQL) also reads the rows added since the last sync.
  --data-mode direct (PostgreSQL) keeps no synced copy: every question runs on your database. It is for all tables and cannot change later.
  --reading and connector reading choose it for one table: its synced copy, the copy with live data, or direct. To or from direct needs --yes.
  teler data query --file <query.sql> --project <id|slug> --max-credits <amount> --idempotency-key <key>
             [--row-limit <n>] [--chat <id>] [--org <id>] [--execution-timeout <seconds>]
             [--capabilities <capability,...>] [--wait --timeout <seconds>] [--json]
  teler artifact create --file <chart.json> --project <id|slug> --max-credits <amount> --idempotency-key <key>
             [--chat <id>] [--org <id>] [--execution-timeout <seconds>] [--capabilities <capability,...>]
             [--wait --timeout <seconds>] [--json]
  teler run get|cancel <run-id> [--org <id>] [--json]
  teler run wait <run-id> [--org <id>] [--timeout <seconds>] [--json]
  An artifact is what a run or chat makes: a chart, table, model or data file. chat artifacts lists them with their IDs and slugs.
  Run submissions require a stable 16–128 character idempotency key. Reuse it only for the same task.
  --execution-timeout bounds sandbox execution (default 60s, up to 3600s or your plan's limit);
  --timeout only bounds local waiting.
  --capabilities lists exactly what a run may use (such as tables.rows.read,files.create); what your
  Agent Access asks about waits for your approval in the Teler app, and --wait waits for it too.
  --wait --json emits an accepted receipt and a terminal receipt as newline-delimited JSON.
  teler auth login [--device-file <absolute-path>]
  teler auth status [--json]
  teler auth logout
  teler org list [--json]
  teler members [list] [--org <id>] [--json]
  teler members invitations [--org <id>] [--json]
  teler members invite <email> [--org <id>] [--json]
  teler members cancel-invite <invitation-id> [--json]
  The CLI invites colleagues on your organization's own email domains as members; the rest is in the Teler app.
  teler agent setup [--claude] [--codex] [--project <dir>] [--print | --dry-run] [--force] [--json]
  teler agent-access show [--org <id>] [--json]
  teler agent-access set --preset standard|ask|read-only|allow-everything [--yes] [--wait] [--org <id>] [--json]
  teler status [--org <id>] [--json]
  teler watch [--org <id>] [--interval <seconds>] [--timeout <seconds>] [--json]
  teler notifications [--org <id>] [--all] [--limit <count>] [--json]
  teler notifications read <notification-id> [--org <id>] [--json]
  teler notifications read-all [--org <id>] [--json]
  teler asks [--chat <chat-id-or-url>] [--org <id>] [--json]
  teler asks show <ask-id> [--org <id>] [--json]
  The CLI lists asks and links to them; you answer them in the Teler app or on the iPhone.
  teler access-requests [list] [--org <id>] [--json]
  teler access-requests show <request-id> [--org <id>] [--json]
  teler access-requests give <request-id> [--view|--edit] [--org <id>] [--json]
  teler access-requests decline <request-id> [--reason not-needed|sensitive|ask-for-summary|not-now] [--org <id>] [--json]
  The CLI gives a chat and declines any request; tables and Files are given in the Teler app.
  teler chat list [--limit <count>] [--json]
  teler chat create --project <id|slug> --title <text> [--org <id>] [--json]
  teler chat seen <chat-id-or-url> [--json]
  teler chat show <chat-id-or-url> [--json]
  teler chat artifacts <chat-id-or-url> [--json]
  teler chat archive|unarchive <chat-id-or-url> [--json]
  teler chat inbox [--section open|snoozed|closed|shared] [--offset <count>] [--project <id|slug>] [--org <id>] [--json]
  teler chat snooze <chat-id-or-url> (--until <time> | --for <duration>) [--json]
  teler chat wake|close|reopen <chat-id-or-url> [--json]
  chat snooze puts a chat away until a time, chat close until a new message; neither deletes anything.
  teler chat stop <chat-id-or-url> [<task-id>] [--json]
  teler chat rename <chat-id-or-url> <title> [--json]
  teler chat move <chat-id-or-url> --project <id|slug> [--org <id>] [--json]
  teler chat shares <chat-id-or-url> [--json]
  teler chat share <chat-id-or-url> <email> [--view] [--json]
  teler chat unshare <chat-id-or-url> <user-id> [--json]
  teler chat search <text> [--project <id|slug>] [--limit <count>] [--offset <count>] [--org <id>] [--json]
  teler chat delete <chat-id-or-url> --yes [--json]
  chat create makes an empty chat only you can read, for charts and posts you write; it costs no credits.
  chat delete is permanent and cannot be undone: the chat's posts and its charts on dashboards go with it.
  chat archive hides a chat and keeps them all.
  teler sync <folder> --to <remote-path> [--org <id>] [--project <id|slug>] [--mirror|--no-mirror] [--once] [--dry-run] [--json]
  teler sync list|status|pause|resume|retry|confirm-deletes|remove|stop|daemon [id] [--json]
  teler sync retry <id> [--failed] [--conflicts] [--json]
  sync retry --conflicts covers folders the CLI syncs (not Teler Desktop's) and needs its sync worker stopped.
  teler link pair <code> [--name <name>] [--json]
  teler link [start]
  teler link status|unpair [--json]
  teler link account list [--json]
  teler link account add claude_code|codex <config-dir> [--id <id>] [--label <label>] [--json]
  teler link account remove <id> [--json]
  teler link service install|uninstall|status [--json]
  Teler Link runs your Teler chats on your own Claude Code or Codex: pair this computer with a code
  from Teler (Agent controls › Teler Link), then keep \`teler link\` running, or install it as a
  background service for your user. Teler's tools still run in Teler.
  teler upload <local-file> [--org <id>] [--to <path>] [--scope personal|organization]
             [--project <id|slug>] [--wait] [--timeout <seconds>] [--json]
  teler upload list [--org <id>] [--status <status>] [--limit <count>] [--json]
  teler upload status <job-id> [--wait] [--timeout <seconds>] [--json]
  teler files list [--path <path>] [--query <text>] [--kind <kind>] [--scope <scope>]
             [--limit <count>] [--offset <count>] [--recursive] [--org <id>] [--json]
  teler files read <path>... [--org <id>] [--json]
  teler files search <query> [--path <path>] [--scope <scope>] [--limit <count>]
             [--org <id>] [--json]
  teler files write <path> <content> [--org <id>] [--json]
  teler files mkdir <path> [--org <id>] [--json]
  teler files move <from> <to> [--org <id>] [--json]
  teler files copy <from> <to> [--org <id>] [--json]
  teler files delete <path|file-id> --yes [--org <id>] [--json]
  teler files restore <file-id> [--json]
  teler files trash [--limit <count>] [--offset <count>] [--org <id>] [--json]
  teler ${FILE_DOWNLOAD_USAGE}
  teler ${FILE_VERSIONS_USAGE}
  teler ${FILE_SHARES_USAGE}
  teler ${FILE_SHARE_USAGE}
  teler ${FILE_UNSHARE_USAGE}
  teler ${FILE_PROJECTS_USAGE}
  files projects and connector projects say what a project's chats, Agents and pages can use, not who can open it.
  teler files save-code <local.py> (--to <path> | --file <file-id>) [--input <name>=<ref>]...
             [--params-schema <schema.json>] [--project <id|slug>] [--org <id>] [--json]
  teler files run <file-id> --max-credits <amount> --idempotency-key <key> [--output <slot>]...
             [--input <name>=<ref>]... [--params <json>] [--alert-rule <rule>] [--project <id|slug>] [--org <id>]
             [--wait [--timeout <seconds>]] [--json]
  teler files result <run-id> [--org <id>] [--wait [--timeout <seconds>]] [--json]
  teler files runs [--limit <n>] [--cursor <cursor>] [--org <id>] [--json]
  teler files output <run-id> <slot> [--output <file>] [--org <id>] [--json]
  A code File is a Python script run in Teler's sandbox (paid plans). It reads teler.job.context()['parameters'] and
  teler.job.load_input_bytes(<name>), and writes teler.job.save_json(<slot>, value). --input <name>=<table-ref>
  reads a table in --project; <name>=file:<file-id> reads a json, dataset or model File.
  teler post list [--org <id>] [--project <id|slug>] [--limit <count>] [--cursor <cursor>] [--json]
  teler post get <post-id> [--include metadata|data|both] [--org <id>] [--json]
  teler dashboard list [--org <id>] [--project <id|slug>] [--limit <count>] [--cursor <cursor>] [--json]
  teler dashboard get <dashboard-id> [--include metadata|data|both] [--widget-ids <csv>] [--org <id>] [--json]
  teler post create --file <json-file> [--project <id|slug>] [--org <id>] [--json]
  teler dashboard create --file <json-file> [--org <id>] [--json]
  teler post|dashboard update <id> --file <json-file> [--org <id>] [--json]
  teler post|dashboard delete <id> --yes [--org <id>] [--json]
  teler post|dashboard move <id> --file <json-file> [--org <id>] [--json]
  teler dashboard refresh <id> [--org <id>] [--json]
  teler post generate <id> --file <json-file> [--org <id>] [--json]
  teler post translate <id> --languages <list> [--org <id>] [--json]
  teler post duplicate <post-id> [--title <text>] [--idempotency-key <key>] [--org <id>] [--json]
  teler post pages <post-id> [--org <id>] [--json]
  teler post page <post-id> [<version>] [--output <file.html>] [--org <id>] [--json]
  teler post restore-page <post-id> <version> --yes [--revision <revision>] [--org <id>] [--json]
  teler post check <post-id> --page <file.html> [--org <id>] [--json]
  teler post style <post-id> [--org <id>] [--json]
  teler post set-style <post-id> (--organization | --plain | --style-file <doc-id> | --css-file <file> --name <name>)
             [--org <id>] [--json]
  teler post export <post-id> --output <file.pdf> [--language <language>] [--timezone <zone>] [--org <id>] [--json]
  Your own post with charts: chat create, artifact create --chat <chat-id>, then post create with that chatId.
  Without charts, post create --project makes its private chat by itself. teler schema post.create shows the
  JSON of the file and the rules of a page; post check tells what is wrong with a page and saves nothing.
  post page prints the HTML that \`page\` in post create and post update takes; post get shows its stored form, which is not the one to send back.
  teler artifact source <artifact-id> [--org <id>] [--json]
  teler artifact get <artifact-id> --chat <chat-id-or-url> [--slug <slug>] [--download --output <file>] [--json]
  teler post artifact <post-id> <artifact-id> [--download --output <file>] [--org <id>] [--json]
  teler post document <post-id> <document-id> [--cursor <cursor>] [--max-bytes <n>] [--page-number <n>] [--anchor <anchor>] [--org <id>] [--json]
  teler post comments|comment|delete-comment|mark-comments-seen <post-id> [options]
  teler post react|unreact|hide|unhide <post-id> [options]
  teler post|dashboard visibility <id> --file <json-file> [--org <id>] [--json]
  teler dashboard shares|share|unshare|public-links|create-public-link|revoke-public-link <id> [options]
  teler dashboard activity|create-post <id> [options]
  teler dashboard duplicate <id> [--name <name>] [--org <id>] [--json]
  teler dashboard update-widget <id> <widget-id> --file <json-file> [--org <id>] [--json]
  teler dashboard live-updates <id> <widget-id> seconds|1m|5m|15m|1h|off [--org <id>] [--json]
  teler dashboard remove-widget <id> <widget-id> --yes [--org <id>] [--json]
  teler dashboard templates [--project <id|slug>] [--org <id>] [--json]
  teler dashboard from-template --file <json-file> [--org <id>] [--json]
  teler dashboard template-progress --chat <chat-id> [--org <id>] [--json]
  Template creation queues jobs; poll progress, then add the completed charts and tables with add-widget.
  Resource writes accept --file <json-file>; deletions/revocations require --yes.
  post export saves the PDF Teler makes of a post; with --file <html-request.json> it is made from that HTML instead.
  teler dashboard create --name <name> [--description <text>] [--project <id|slug>] [--visibility private|organization]
             [--refresh-interval <setting>] [--org <id>] [--json]
  teler dashboard add-widget <id> --artifact <id> --position <json> [--idempotency-key <key>] [--json]
  teler dashboard add-widget <id> --schedule <id> --slot <slot> --chart line|bar|scatter|pie|table|number [--x <column>] [--y <column>] [--color <column>] [--title <title>] [--idempotency-key <key>] [--org <id>] [--json]
  A widget added with --schedule follows the schedule's File: each successful run, or Run now, redraws it.
  The File needs a successful run first (409 NO_RESULT otherwise). --slot names a JSON output: a list of
  rows with the same keys for table, line, bar, scatter and pie (--x/--y name keys), or a value or an
  object of values for number (--y picks one). The README's Dashboards section has examples.
  teler dashboard update <id> --refresh-interval manual|on_change|15m|30m|1h|4h|5h|1d [--json]
  Your plan sets the shortest interval; a refusal's hint names the settings you can use.
  teler dashboard approve-refresh <id> [--approve <capability,...>] [--json]
  teler dashboard archive <id> --yes [--json]
  teler schedule create --agent <id> --frequency daily|weekly|monthly (--time-utc <HH:MM> | --time <HH:MM> --timezone <zone>)
             [--day-of-week <0-6>] [--day-of-month <1-31>] [--org <id>] [--project <id|slug>] [--approve <capability,...>] [--json]
  teler schedule approve <id> [--approve <capability,...>] [--json]
  teler schedule list [--org <id>] [--json]
  Lists time schedules, event starts (a table update, an Agent finishing, an alert opening) and File schedules.
  teler schedule update <id> [--project <id|slug>] [--frequency <cadence>] [--time-utc <HH:MM> | --time <HH:MM> | --timezone <zone>] [--json]
  --time is a wall-clock time in --timezone (an IANA zone such as Europe/Madrid); --time-utc is the same in UTC.
  teler schedule pause|resume|history <id> [--json]
  teler schedule delete <id> --yes [--json]
  teler schedule file create <file-id> --frequency daily|weekly|monthly (--time-utc <HH:MM> | --time <HH:MM> --timezone <zone>)
             --idempotency-key <key> [--day-of-week <0-6>] [--day-of-month <1-31>] [--output <slot>]...
             [--input <name>=<ref>]... [--params <json>] [--alert-rule <rule>] [--project <id|slug>] [--org <id>] [--json]
  teler schedule file quote <id> [--max-run-minutes <minutes>] [--json]
  teler schedule file approve <id> --revision <n> --monthly-credits <amount> --yes [--max-run-minutes <minutes>] [--json]
  teler schedule file show|runs|pause|resume|re-pin <id> [--json]
  teler schedule file latest <id> [--slot <slot>] [--output <file>] [--json]
  teler schedule file delete <id> --yes [--json]
  A File schedule starts paused; approve exactly the quoted revision with a monthly credit cap to start it.
  teler skill  list|get|create|update|delete|pull [options] [--json]
  teler skill  submit <skill-id> [--json]
  teler skill  disable|enable <skill-id> [--everyone --yes] [--json]
  teler memory list|get|create|update|delete|move [options] [--json]
  teler agent  list|get|create|update|delete [options] [--json]
  teler agent  runs [--org <id>] [--agent <id>] [--active] [--limit <count>] [--json]
  teler agent  run <agent-id> [--idempotency-key <key>] [--prompt <text>] [--project <id|slug>]
             [--approve <capability,...>] [--wait [--timeout <seconds>]] [--json]
  teler agent  run-show <run-id> [--wait [--timeout <seconds>]] [--json]
  teler agent  run-cancel <run-id> [--json]
  teler agent  run-post <run-id> [--json]
  teler agent  delivery <agent-id> [--retry] [--org <id>] [--json]
  teler agent  spend-cap <agent-id> [--monthly-credits <1-1000000> --yes | --none] [--json]
  teler agent  archived [--project <id|slug>] [--org <id>] [--json]
  teler agent  restore <agent-id> [--project <id|slug> [--org <id>]] [--json]
  teler agent  delete-permanently <agent-id> [--confirm <fingerprint>] [--project <id|slug> [--org <id>]] [--json]
  teler agent  enable <agent-id> [--org-wide --yes] [--json]
  teler agent  disable <agent-id> [--org-wide] [--json]
  teler agent  run-cap <agent-id> [--monthly-credits <1-1000000> --yes | --suggested --yes] [--json]
  teler agent  versions <agent-id> [--before <revision>] [--json]
  teler agent  restore-version <agent-id> <revision> [--json]
  teler agent  tests <agent-id> [--org <id>] [--json]
  teler agent  tests add-run <agent-id> <run-id> [--name <text>] [--org <id>] [--json]
  teler agent  tests run <agent-id> [--waiting] [--example <id>] [--retry-errors] --yes [--org <id>] [--json]
  teler agent  tests limit <agent-id> --credits <1-2000> --yes [--org <id>] [--json]
  teler agent  approvals|sends <agent-id> [--json]
  teler agent  allow-and-rerun <run-id> [--capabilities <capability,...>] [--json]
  teler agent  apply-skipped <run-id> <n> [--json]
  teler send (--chat <chat-id-or-url> | --new [--project <id|slug>] [--private|--shared]) [--org <id>] [--model-set lite|pro]
             [--title <title>] [--wait] [--timeout <seconds>] [--json]
             [--metadata-only] "message"
  teler steer <chat-id-or-url> [--timeout <seconds>] [--json] "message"
  teler approval respond <chat-id-or-url> <approval-id> (--allow | --deny)
             [--org <id>] [--wait] [--timeout <seconds>] [--json]
  teler task watch <chat-id-or-url> <task-id> [--timeout <seconds>] [--json] [--metadata-only]
${RESOURCE_USAGE}`

/** Writes the output of `--help`, for all or a part of the CLI, or of `--version`; false for any other command. */
export function writeInfo(
  args: readonly string[],
  json: boolean,
  write: (text: string) => void
): boolean {
  const [first] = args
  const words = helpWords(args)
  if (words !== undefined) write(words.length > 0 || json ? commandHelp(words, json) : USAGE)
  else if (first === '--version' || first === 'version')
    write(json ? `${JSON.stringify({ version })}\n` : `teler ${version}\n`)
  else return false
  return true
}

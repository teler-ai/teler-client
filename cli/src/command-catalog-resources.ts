import { command, type CliCommand } from './command-entry'
import { POST_COMMANDS } from './command-catalog-posts'
import {
  POST_PAGE_RULES,
  postCreateFileJsonSchema,
  postMoveFileJsonSchema,
  postUpdateFileJsonSchema,
  postVisibilityFileJsonSchema,
} from './post-file-schema'
import {
  createDashboardInputJsonSchema,
  updateDashboardRefreshInputJsonSchema,
} from './dashboard-contract'

/** Posts, dashboards, schedules and personal knowledge, for `teler schema`. */
export const RESOURCE_COMMANDS: readonly CliCommand[] = [
  ...(['post', 'dashboard'] as const).flatMap((kind) => [
    command(
      `${kind}.list`,
      `${kind} list [--org <id>] [--project <id|slug>] [--limit <count>] [--cursor <cursor>] [--json]`,
      `List ${kind}s you can see.`
    ),
    command(
      `${kind}.get`,
      `${kind} get <${kind}-id> [--include metadata|data|both]${kind === 'dashboard' ? ' [--widget-ids <csv>]' : ''} [--org <id>] [--json]`,
      `Read one ${kind} with its metadata and data.`
    ),
    kind === 'post'
      ? command(
          'post.update',
          'post update <id> --file <json-file> [--org <id>] [--json]',
          'Change a post from a JSON file.',
          { fileSchema: postUpdateFileJsonSchema, pageRules: POST_PAGE_RULES }
        )
      : command(
          'dashboard.update',
          'dashboard update <id> (--refresh-interval <setting> | --file <json-file> [--org <id>]) [--json]',
          'Change when a dashboard refreshes, or change it from a JSON file.',
          {
            inputSchema: updateDashboardRefreshInputJsonSchema,
            flags: { refreshInterval: '--refresh-interval' },
          }
        ),
    command(
      `${kind}.delete`,
      `${kind} delete <id> --yes [--org <id>] [--json]`,
      `Delete a ${kind}.`
    ),
    command(
      `${kind}.move`,
      `${kind} move <id> --file <json-file> [--org <id>] [--json]`,
      `Move a ${kind} to another project, named in a JSON file.`,
      kind === 'post' ? { fileSchema: postMoveFileJsonSchema } : {}
    ),
    command(
      `${kind}.visibility`,
      `${kind} visibility <id> --file <json-file> [--org <id>] [--json]`,
      `Change who can see a ${kind}.`,
      kind === 'post' ? { fileSchema: postVisibilityFileJsonSchema } : {}
    ),
  ]),
  command(
    'post.create',
    'post create --file <json-file> [--project <id|slug>] [--org <id>] [--json]',
    'Create a post from a JSON file. A post belongs to a chat: name it as chatId in the file, or name a project with --project and the CLI makes a private chat for the post, named after it.',
    { fileSchema: postCreateFileJsonSchema, pageRules: POST_PAGE_RULES }
  ),
  command(
    'post.generate',
    'post generate <id> --file <json-file> [--org <id>] [--json]',
    "Draft a post's content with Teler's agent; streams progress."
  ),
  command(
    'post.translate',
    'post translate <id> --languages <list> [--org <id>] [--json]',
    'Translate a saved post into other languages (en, ca, es, fr, it, de, pt).'
  ),
  command(
    'post.artifact',
    'post artifact <post-id> <artifact-id> [--download --output <file>] [--org <id>] [--json]',
    'Read, or download, a chart or file shown in a post.'
  ),
  command(
    'post.document',
    'post document <post-id> <document-id> [--cursor <cursor>] [--max-bytes <n>] [--page-number <n>] [--anchor <anchor>] [--org <id>] [--json]',
    'Read a document cited by a post, a page at a time.'
  ),
  command(
    'post.comments',
    'post comments <post-id> [--org <id>] [--json]',
    "List a post's comments."
  ),
  command(
    'post.comment',
    'post comment <post-id> --file <json-file> [--org <id>] [--json]',
    'Comment on a post.'
  ),
  command(
    'post.delete-comment',
    'post delete-comment <post-id> <comment-id> --yes [--org <id>] [--json]',
    'Delete one of your comments.'
  ),
  command(
    'post.mark-comments-seen',
    'post mark-comments-seen <post-id> [--org <id>] [--json]',
    "Mark a post's comments as seen."
  ),
  command(
    'post.react',
    'post react <post-id> --file <json-file> [--org <id>] [--json]',
    'React to a post with an emoji.'
  ),
  command(
    'post.unreact',
    'post unreact <post-id> --file <json-file> --yes [--org <id>] [--json]',
    'Remove your emoji reaction from a post.'
  ),
  command('post.hide', 'post hide <post-id> [--org <id>] [--json]', 'Hide a post from your feed.'),
  command(
    'post.unhide',
    'post unhide <post-id> --yes [--org <id>] [--json]',
    'Show a hidden post again.'
  ),
  ...POST_COMMANDS,
  command(
    'dashboard.create',
    'dashboard create (--name <name> [--description <text>] [--project <id|slug>] [--visibility private|organization] [--refresh-interval <setting>] | --file <json-file>) [--org <id>] [--json]',
    'Create a dashboard by name, or from a JSON file.',
    {
      inputSchema: createDashboardInputJsonSchema,
      flags: {
        organizationId: '--org',
        projectId: '--project',
        name: '--name',
        description: '--description',
        visibility: '--visibility',
        refreshInterval: '--refresh-interval',
      },
    }
  ),
  command(
    'dashboard.refresh',
    'dashboard refresh <id> [--org <id>] [--json]',
    "Refresh a dashboard's widgets now."
  ),
  command(
    'dashboard.add-widget',
    'dashboard add-widget <id> --artifact <id> --position <json> [--idempotency-key <key>] [--json] | dashboard add-widget <id> --schedule <id> --slot <slot> --chart line|bar|scatter|pie|table|number [--x <column>] [--y <column>] [--color <column>] [--title <title>] [--idempotency-key <key>] [--org <id>] [--json]',
    "Pin a chart or table to a dashboard at a position on its four-column grid, or add one that follows a scheduled File's output: each successful run of the schedule redraws it. A followed File needs one successful run first (409 NO_RESULT), and --slot must name a JSON output that fits the chart (422 OUTPUT_UNFIT)."
  ),
  command(
    'dashboard.approve-refresh',
    'dashboard approve-refresh <id> [--approve <capability,...>] [--json]',
    "Approve what a dashboard's scheduled refreshes may do."
  ),
  command('dashboard.archive', 'dashboard archive <id> --yes [--json]', 'Archive a dashboard.'),
  command(
    'dashboard.shares',
    'dashboard shares <id> [--org <id>] [--json]',
    'List who a dashboard is shared with.'
  ),
  command(
    'dashboard.share',
    'dashboard share <id> --file <json-file> [--org <id>] [--json]',
    'Share a dashboard with people in the organization.'
  ),
  command(
    'dashboard.unshare',
    'dashboard unshare <id> <share-id> --yes [--org <id>] [--json]',
    'Remove one share of a dashboard.'
  ),
  command(
    'dashboard.public-links',
    'dashboard public-links <id> [--org <id>] [--json]',
    "List a dashboard's public links."
  ),
  command(
    'dashboard.create-public-link',
    'dashboard create-public-link <id> --file <json-file> [--org <id>] [--json]',
    'Create a public link to a dashboard.'
  ),
  command(
    'dashboard.revoke-public-link',
    'dashboard revoke-public-link <id> <link-id> --yes [--org <id>] [--json]',
    'Revoke a public link to a dashboard.'
  ),
  command(
    'dashboard.activity',
    'dashboard activity <id> [--org <id>] [--json]',
    "Show a dashboard's recent activity."
  ),
  command(
    'dashboard.create-post',
    'dashboard create-post <id> [--org <id>] [--json]',
    'Create a post from a dashboard.'
  ),
  command(
    'dashboard.templates',
    'dashboard templates [--project <id|slug>] [--org <id>] [--json]',
    'List dashboard templates.'
  ),
  command(
    'dashboard.from-template',
    'dashboard from-template --file <json-file> [--org <id>] [--json]',
    'Start creating a dashboard from a template; its widgets are generated as jobs.'
  ),
  command(
    'dashboard.template-progress',
    'dashboard template-progress --chat <chat-id> [--org <id>] [--json]',
    "Show the progress of a template's widget jobs."
  ),
  command(
    'schedule.create',
    'schedule create --agent <id> --frequency daily|weekly|monthly (--time-utc <HH:MM> | --time <HH:MM> --timezone <zone>) [--day-of-week <0-6>] [--day-of-month <1-31>] [--org <id>] [--project <id|slug>] [--approve <capability,...>] [--json]',
    'Schedule a Teler Agent to run daily, weekly or monthly at a UTC time, or at a local time in an IANA time zone such as Europe/Madrid.'
  ),
  command(
    'schedule.approve',
    'schedule approve <id> [--approve <capability,...>] [--json]',
    "Approve what a schedule's runs may do."
  ),
  command(
    'schedule.list',
    'schedule list [--org <id>] [--json]',
    'List Agent schedules and event starts (a table update, another Agent finishing, an alert opening on an Agent or a File), and File schedules.'
  ),
  command(
    'schedule.update',
    'schedule update <id> [--project <id|slug>] [--frequency <cadence>] [--time-utc <HH:MM> | --time <HH:MM> | --timezone <zone>] [--json]',
    'Change only the given fields of a schedule.'
  ),
  command('schedule.pause', 'schedule pause <id> [--json]', 'Pause a schedule.'),
  command('schedule.resume', 'schedule resume <id> [--json]', 'Resume a paused schedule.'),
  command(
    'schedule.history',
    'schedule history <id> [--json]',
    "Show a schedule's last ten occurrences and their runs."
  ),
  command('schedule.delete', 'schedule delete <id> --yes [--json]', 'Delete a schedule.'),
  ...(['skill', 'memory', 'agent'] as const).flatMap((kind) => {
    const noun = { skill: 'Knowledge entry', memory: 'memory', agent: 'Teler Agent' }[kind]
    const plural = { skill: 'Knowledge entries', memory: 'memories', agent: 'Teler Agents' }[kind]
    // Knowledge entries and memories can belong to a project: --project works on that project's.
    const project = kind === 'agent' ? '' : ' [--project <id|slug>]'
    const inProject = kind === 'agent' ? '' : ' [--project <id|slug>] [--org <id>]'
    return [
      kind === 'memory'
        ? command(
            'memory.list',
            'memory list [--project <id|slug> | --all-projects] [--org <id>] [--json]',
            'List your memories that apply in every project; with --project, what applies in that one, and with --all-projects, all of them, each with the project it applies in.'
          )
        : command(
            `${kind}.list`,
            `${kind} list${project} [--org <id>] [--json]`,
            `List your ${plural}.`
          ),
      command(`${kind}.get`, `${kind} get <id>${inProject} [--json]`, `Read one ${noun}.`),
      command(
        `${kind}.create`,
        `${kind} create --name <slug> --label <label> --content-file <path>${project} [options] [--json]`,
        kind === 'skill'
          ? `Create a ${noun} from a content file; with --project it is shared with that project unless --scope personal.`
          : kind === 'memory'
            ? 'Create a memory from a content file. It applies in every project, or with --project only in that one and the projects inside it.'
            : `Create a ${noun} from a content file.`
      ),
      command(
        `${kind}.update`,
        `${kind} update <id>${inProject} [options] [--json]`,
        `Change a ${noun}.`
      ),
      command(
        `${kind}.delete`,
        `${kind} delete <id> --yes${inProject} [--json]`,
        `Delete a ${noun}.`
      ),
    ]
  }),
  command(
    'memory.move',
    'memory move <id> (--project <id|slug> | --every-project) [--org <id>] [--json]',
    'Change where one of your memories applies: only in one project and the projects inside it, or in every project. Its text stays as it is.'
  ),
  command(
    'skill.pull',
    'skill pull --project <id|slug> [--claude] [--codex] [--dir <path>] [--check] [--force] [--org <id>] [--json]',
    "Copy a project's approved Knowledge entries into .claude/skills and .agents/skills (or --dir) as teler-<project>-<name> skills, once, when asked. Prints each entry's author, approver and revision first; never replaces or removes a folder it did not write (--force replaces only its own copies you changed); --check shows what would change."
  ),
  command(
    'agent.runs',
    'agent runs [--org <id>] [--agent <id>] [--active] [--limit <count>] [--json]',
    "List your Teler Agent runs; --active shows the running ones, and a run that skipped actions for safety after reading data says what to do. --json includes each run's skippedActions and askSkipped."
  ),
  command(
    'agent.run',
    'agent run <agent-id> [--idempotency-key <key>] [--prompt <text>] [--project <id|slug>] [--approve <capability,...>] [--wait [--timeout <seconds>]] [--json]',
    "Run a Teler Agent now; --approve approves what it asks for, --project picks the project it runs in (without it, it sees no project's tables) and --wait follows it to its result. After reading data, a run started now skips what would need someone's approval, saving included; only its scheduled runs may still create or update Files and tables then. Costs credits, as in the app; the same key again starts nothing new, and without one the CLI makes one and names it when a retry needs it."
  ),
  command(
    'agent.run-show',
    'agent run-show <run-id> [--wait [--timeout <seconds>]] [--json]',
    'Show one Agent run: its status, credits and result; --wait follows it until it ends and says once where to approve it if it waits for you. Exits 1 if it failed or was cancelled.'
  ),
  command(
    'agent.run-cancel',
    'agent run-cancel <run-id> [--json]',
    'Stop an Agent run and the runs it started, as Stop does in the app.'
  ),
  command(
    'agent.run-post',
    'agent run-post <run-id> [--json]',
    "Compose a finished Agent run's result as a private post."
  ),
  command(
    'agent.delivery',
    'agent delivery <agent-id> [--retry] [--org <id>] [--json]',
    "Show how an Agent's result emails fared; --retry sends the failed ones again."
  ),
  command(
    'agent.spend-cap',
    'agent spend-cap <agent-id> [--monthly-credits <1-1000000> --yes | --none] [--json]',
    'Read or set how many credits a month of File schedule spend your personal Agent may approve for you.'
  ),
  command(
    'agent.archived',
    'agent archived [--project <id|slug>] [--org <id>] [--json]',
    'List the deleted Teler Agents you can still restore, newest first, with when each can be restored until. --project names the managed project they belong to. Needs a server that allows these routes for CLI sign-ins; older servers answer 403 Forbidden.'
  ),
  command(
    'agent.restore',
    'agent restore <agent-id> [--project <id|slug> [--org <id>]] [--json]',
    'Restore a deleted Teler Agent. Its schedules stay paused; resume them in the app. --org only picks where a --project slug is looked up.'
  ),
  command(
    'agent.delete-permanently',
    'agent delete-permanently <agent-id> [--confirm <fingerprint>] [--project <id|slug> [--org <id>]] [--json]',
    'Delete a deleted Teler Agent for good. Without --confirm, only previews what goes, what is kept and what blocks it, with a fingerprint of that preview. With --confirm <fingerprint>, deletes it; it refuses if the Agent changed since the preview. Cannot be undone. --org only picks where a --project slug is looked up.'
  ),
  command(
    'agent.allow-and-rerun',
    'agent allow-and-rerun <run-id> [--capabilities <capability,...>] [--json]',
    "Allow what a scheduled run skipped because it asks first (all of it, or --capabilities), for that schedule's runs, and run it again now."
  ),
  command(
    'agent.apply-skipped',
    'agent apply-skipped <run-id> <n> [--json]',
    "Apply the alert recipients a run kept for you; <n> is the action's place in the run's skippedActions, from 0."
  ),
]

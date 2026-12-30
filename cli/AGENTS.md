# @teler-ai/cli — authenticated public CLI

Scope: `cli/`. Also follow the repository root `AGENTS.md`.

## Scope

This package is the publishable, user-authenticated Teler CLI. It communicates
only with the versioned HTTP API selected by `TELER_URL`; production
(`https://app.teler.ai`) is the default.

## Boundaries

- Use only Teler's public HTTP API. Import nothing but builtins, this package's
  declared dependencies and its own files (`test/package-boundary.test.ts`).
- Never accept user IDs, session cookies, database URLs, or internal service
  credentials as authentication substitutes.
- Bind stored credentials to the canonical resource origin that issued them.
- Require HTTPS except for loopback development and reject cross-origin redirects
  on authenticated requests.
- Keep access tokens, refresh tokens, authorization codes, and cookies out of
  stdout, stderr, errors, and test snapshots.
- Human-readable output is the default; `--json` is the stable automation surface.

## Commands

Every command is in `src/command-catalog*.ts`, which `teler schema` prints; its test
fails when the usage text (`src/usage.ts`) and the catalog differ. By area:

- Sign-in and discovery: `auth login|status|logout`, `schema`, `help`, `--version`, `update`.
  `help <command>` and `<command> --help` (`src/command-help.ts`) print that part of the catalog,
  before any sign-in or request. A command that reads a JSON file can carry its `fileSchema`, and
  one that takes a post's page the `pageRules` (`src/post-file-schema.ts`); both only describe what
  Teler checks, and the CLI sends the file as it is.
- Teler Link: `link pair|start|status|unpair`, `link account list|add|remove`,
  `link service install|uninstall|status` (`src/link/`). It has its own pairing (a one-time code
  from Agent controls › Teler Link buys a secret kept in the credential store under
  `<origin>#link`), never the CLI sign-in. `teler link` polls `/api/link-device` and runs each chat
  turn with fixed options on the member's own Claude Code (`src/link/claude-turn.ts`) or Codex
  (`src/link/codex-turn.ts`, which runs `codex exec`), on the login the turn names: `default`, or
  an account added with its config folder (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`), kept in
  `link-accounts.json` (0600). Detection asks each engine (`claude auth status`,
  `codex login status`) and never reads its credentials. The turn's tools come from a loopback MCP
  server that forwards every call to Teler. Keep it running nothing on the computer itself: no
  built-in shell, file, web, browser or computer tools, settings, hooks, rules, skills or other MCP
  servers; Codex runs read-only, and a turn ends if Codex reports a command, file change or search
  of its own. Codex's code mode would hide Teler's tools inside its JavaScript `exec` tool, so they
  are offered directly and Codex's own are kept out of `exec`; `test/link-codex-tools.json` records
  the tools Codex sends a fake Responses API with these options. Managed mode
  (`TELER_LINK_MANAGED=1`, Teler Desktop): `link pair --json` prints the secret on stdout instead
  of storing it, and `teler link` reads `TELER_LINK_PAIRING`.
  `link service` installs a user-level service (systemd user unit, LaunchAgent, per-user logon
  task; never sudo) from the pure definitions in `src/link/service-units.ts`; it runs the same CLI
  with `link` and a fixed `TELER_URL`.
- Coding agents: `agent setup` installs the skill folder `skills/teler/` (bundled
  as text: `SKILL.md` and every guide in `references/`) for Claude Code and Codex,
  offline. Agents read it whenever they use Teler: keep `SKILL.md` lean (core loop,
  safety rules, links to the guides) and each guide short, public and in step with
  the commands. A new guide must be imported in `src/agent-setup.ts`, linked from
  `SKILL.md` and copied to `../plugins/teler/skills/teler/`; the tests check all
  three. Reruns report `unchanged`. After an update, `src/skill-sync.ts` refreshes the
  user-folder copies an older setup wrote before the next command, once per version (a
  marker in the state folder), silently; it keeps changed copies and hints once on a
  terminal without `--json`. Project copies are not recorded. `TELER_NO_SKILL_SYNC` turns it off.
- Members: `members [list]|invitations|invite|cancel-invite` (`src/members-command.ts`) call
  Better Auth's organization routes; the server lets a CLI token invite only a member on the
  organization's own email domains, and a refused invite names the app's Members page.
- Connections: `connector list|show|create|test|schemas|discover|select|deselect|reading|redetect|tables|sync|update|access`
  (`src/connector-command.ts`, `connector-create.ts`, `connector-selection.ts`,
  `connector-access.ts`). A secret is read only from a private file or standard input
  (`src/connector-secret.ts`), never from argv, and is never printed. Teler saves a table
  selection whole, so `select` sends back the tables already chosen with their stored sync
  settings, and `reading` only for the ones it adds. How one table is read
  (`src/connector-table-reading.ts`, `connector-reading-command.ts`): in a connection a table's
  `reading` is its own choice and null follows the connection, in `/tables` it is how the table is
  read now, and no key at all is an older server. The commands print the way Teler answers, and
  word a refusal's `errorCode` and `agents` without printing them. Column settings and deleting a
  connection stay in the app.
- Data and runs: `data list|describe|query`, `run python|get|wait|cancel`,
  `artifact create|get|source`.
- Files: `files list|read|search|write|mkdir|move|copy|delete|restore|trash` (`delete` moves
  one File to the trash with `--yes`, never permanently and never a folder);
  `files download|versions` (`src/file-download-command.ts`: exact bytes, up to 32 MiB, in a new
  local file that only the person names) and `files shares|share|unshare`
  (`src/file-share-command.ts`: one member reads one personal File of the person's own); code Files:
  `files save-code|run|result|runs|output` and
  `schedule file create|show|quote|approve|pause|resume|re-pin|runs|latest|delete`
  (approval takes the revision read, an explicit monthly cap and `--yes`).
- Where Teler can use an item: `files projects` and `connector projects`
  (`src/item-projects-command.ts`). `--only` replaces the list, so it reads it first and needs
  `--yes` for what the item would leave; the result is worded from the answer, since a project the
  person may not take it out of keeps it without a refusal. `--every-project` needs `--yes`. Both
  refuse from the read when `mayChooseProjects` is false: a managed organization's own refusal of the
  change can say that the item was not found.
- Uploads and sync: `upload <file>`, `upload list|status`, `sync <folder>` (`--mirror` also
  trashes the Files of deleted local files), `sync list|status|pause|resume|retry|remove|stop|daemon`
  and `sync confirm-deletes <id> [--count <n>]` (approves mirror deletes held for review).
  `sync retry <id> --conflicts` (folders the CLI syncs, not Teler Desktop's own sync state) resets
  conflicts and the rest of the retry in one immediate write transaction under the worker's lease
  (`SyncStore.resetConflicts`), and is refused while a worker holds it. A connection that holds
  the lease writes only while it still holds it (`SyncLeaseLost`), checked in each write; what Teler
  already did stays recorded (the rate limit, a trash's count toward the hourly hold), and a
  `sync --once` run that loses the lease fails with `SYNC_WORKER_TOOK_OVER`.
- Chats: `send`, `steer`, `task watch`, `approval respond`,
  `chat list|create|show|artifacts|seen|archive|unarchive|delete` and, for a chat's owner,
  `chat stop|rename|move|shares|share|unshare|search` (`src/chat-housekeeping-command.ts`;
  `stop` finds the running reply in the attention route) and `chat inbox|snooze|wake|close|reopen`
  (`src/chat-inbox-command.ts`, the app's words: the API calls closed `settled`). They print the
  state the server answers, never the one asked for: waking a closed chat reopens it, and a message
  meanwhile undoes a snooze or a close. A route older servers do not open to the CLI is awaited
  through `openedToCli` (`src/older-server.ts`), which fails with `CLI_NOT_ALLOWED`.
  `chat create` (`src/new-chat.ts`) makes an empty private chat and checks its `scope` before it
  reports success. `chat delete` without `--yes` reads how many posts of the chat the person can see
  and says that they go too; a failed count is left out.
- Projects: `project list|create`, and their upkeep `project edit|archive|restore|files|
connectors|add-file|remove-file|add-folder|add-connector|remove-connector`
  (`src/project-housekeeping-command.ts`). An item can be in a project through its folder, a client,
  a project inside or "every project": after a removal the CLI reads the project's list again and
  says what still holds it (`src/project-item-reach.ts`). A refusal a command knows is worded by the CLI
  (`src/refusal-words.ts`), since the client drops the server's text. Deleting or promoting a
  project stays in the app.
- Projects inside projects: `project create --inside`, `put-inside` (a preview without `--yes`),
  `take-out` and `reads` (`src/project-nesting.ts`, `project-nesting-command.ts`). They check
  `nesting` in the project list before a write and `parentProjectId` in its answer, because an
  older server drops the field and answers as if it had worked. `project chat-sharing`
  (`src/project-chat-sharing.ts`) prints what the server answers, and `on` needs `--yes`.
  `openedToCli` (`src/older-server.ts`) words the 403 of a server that does not open a route to
  the CLI. `send --new --private|--shared` checks the new chat's `scope` before it sends the message;
  `--shared` first looks its project up and refuses a personal one, which has nobody to share with.
- Attention: `status`, `watch` (events as NDJSON with `--json`), `chat seen`,
  `agent runs`, `notifications`; all read the public attention and inbox routes.
  `@teler-ai/cli/attention` exports the schema, the reader, the tracker and the watch loop.
- Access requests: `access-requests [list]|show|give|decline` (`src/access-requests-command.ts`)
  read `/api/access/activity` and one request's review, and answer it. The CLI gives only a chat
  (Viewer, or Editor with `--edit`) and declines any request; tables and Files are given in the
  app. `teler notifications` prints the request ID of an access notice.
- Small upkeep (`src/upkeep-command.ts`): `notifications read|read-all`, `skill submit|disable|
enable` (`--everyone` needs `--yes`; the personal and the organization-wide switch-off are separate, so the success line
  says what was changed, not that the entry is now used). `dashboard duplicate|update-widget|remove-widget` are
  entries of `DASHBOARD_ACTIONS` in `src/resource-actions.ts`; `dashboard live-updates`
  (`src/dashboard-live-updates.ts`) sets a live widget's Live updates in its config. Deciding a Knowledge review stays
  in the app.
- Dashboards and posts: `dashboard …` and `post …` (list, get, create, update,
  delete, move, visibility, sharing, public links, templates, comments);
  `post create --project` (`src/post-create.ts`) first makes the post's private chat, and a refusal
  then names the chat that is left, as empty only when the post surely was not made;
  `src/resource-actions.ts` holds the actions beyond the basic ones. A post's copy, page versions,
  the check of a page, style and PDF have their own files (`src/post-page-command.ts`,
  `post-check-command.ts`, `post-style-command.ts`, `post-export-command.ts`), which word refusals through `postRequest` (`src/post-request.ts`).
  `post page` prints only the written form Teler returns, never the stored one of `post get`, and
  reads the revision before the page, so a change in between fails an update. The issues of a
  refused page or style are printed as Teler words them (`src/refusal-issues.ts`: only for those
  codes, bounded, without control characters). Dashboard
  refresh settings are `manual`, `on_change` or an interval; the server enforces
  plan minimums and explains refusals in a `hint`.
- Teler Agents and schedules: `agent list|get|create|update|delete`, the owner's
  `agent run|spend-cap|allow-and-rerun|apply-skipped` (`src/agent-owner-command.ts`; `run` makes
  an idempotency key when none is given and names it when the answer may be lost, raising a spend
  cap needs `--yes`), `agent run-show|run-cancel|run-post|delivery` (`src/agent-run-follow.ts`;
  `run --wait` and `run-show --wait` follow a run to its end and print one receipt, one JSON
  document with `--json`), the read-only `asks [show]` (`src/asks-command.ts`; an ask is answered
  in the app, never by the CLI), the Agent page's settings
  (`src/agent-config-command.ts`: `agent enable`, `disable`, `run-cap`, `versions`,
  `restore-version`, and the read-only `approvals` and `sends`; a run-cap change and enabling
  for everyone need `--yes`) and `agent tests` (`src/agent-tests-command.ts`: show, `add-run`,
  `run` and `limit`, the last two with `--yes`; making a waiting version live or discarding it
  stays in the app), and the deleted-Agent commands
  `agent archived|restore|delete-permanently` (`src/agent-archive-command.ts`; `delete-permanently`
  only previews until `--confirm <fingerprint>`, which it sends as given and never re-reads, so
  the deletion binds to the preview the person saw; each takes `--project <id|slug>`),
  `schedule create|approve|list|update|pause|resume|history|delete`. The list reads
  `alert_opened` starts and leaves out a start kind it does not know; `update|pause|resume|approve`
  report one instead of failing. A File that alerts keeps its rule: `--output` needs `--alert-rule`.
- Knowledge: `skill …` and `memory …` (`src/resource-options.ts`). `--project <id|slug>` on the
  skill commands works on a project's entries (`src/skill-project.ts`); it requires the server to
  echo the requested project and fails with `PROJECT_SKILLS_UNSUPPORTED` otherwise, checking before
  it creates, changes or deletes. The memory commands (`src/memory-command.ts`) do the same with the
  `projectId` key of the memory list (`PROJECT_MEMORIES_UNSUPPORTED`), where null means General or no
  particular project; `memory move` sends the place alone, never with other fields.
  `skill pull` (`src/skill-pull.ts`, `src/skill-pull-files.ts`) writes a project's approved entries
  as `teler-<project>-<name>` skills, with a digest like `agent
setup`'s copies; it never replaces or removes a folder it did not write, even with `--force`, and never
  syncs by itself.
- Agent Access: `agent-access show` and `agent-access set --preset standard|ask|read-only|allow-everything`
  (the app's presets, `src/agent-access-presets.ts`; `allow-everything` needs `--yes`), each with
  optional `--org <id>`. `show` emits policy metadata; `set` changes only the
  authenticated member's preset through the normal revision-checked API and
  preserves chat overrides. Teler answers a change that loosens it with HTTP 202 and a
  pending approval (`src/agent-access-request.ts`) when the request says `Prefer: respond-async`:
  the CLI prints the app link and exits 0, or with `--wait` reads the redacted request status
  until a person decides it in the app. The CLI never approves or declines it. Older servers
  refuse it (403 `TELER_CLI_POLICY_CHANGE_DENIED`); the CLI prints its own message and hint for
  that.
- Project references: every `--project` that names a project (not `agent setup --project <dir>`)
  takes a project ID or slug through
  `resolveProjectReference` (`src/project-reference.ts`): an ID passes through without a request, a
  slug is looked up with `resolveProject` in the organization's projects (the active one for a
  command with no `--org`). Option errors come from `parseControlInput` (`src/control-args.ts`),
  which names the failing option, passed a field-to-flag map, and never the rejected value.
- Errors: `--json` failures are `{"error":{"code","message",...,"hint"}}`. The CLI's
  own hint for a code, reason or status wins; a refusal's plain-text `hint` fills in
  or replaces the generic plan hint (`src/errors.ts`, `src/api.ts`).
- Library entry (`@teler-ai/cli`): the API client, device sign-in, credential
  store, sending chat messages, watching tasks and uploads, for programs that drive Teler like the CLI does. The
  command itself is the `@teler-ai/cli/cli` entry.
- Run from a checkout: `bun src/index.ts <command>` in this directory.
- Updates: `teler update [--check]` installs only stable releases of this
  repository after verifying `SHA256SUMS.txt`; the daily startup check stays off
  for `--json`, CI, Teler Desktop's sidecar and `TELER_NO_UPDATE_CHECK`.
- Version: a release bumps `version` in `package.json` and in both manifests in
  `../plugins/teler/` (`test/plugin-listing.test.ts` checks they match).
- Release executables: `bun scripts/compile.ts [target...]`; published by
  `.github/workflows/cli-release.yml` (manual, `main` only). On a Mac, macOS
  executables are re-signed (`scripts/mac-signature.ts`): ad hoc locally; in
  releases with Teler's Developer ID (`DESKTOP_MAC_CSC_LINK`), the hardened
  runtime and `build/entitlements.mac.plist`, then notarized with the App Store
  Connect API key (`DESKTOP_APPLE_API_*`). A release without them fails.
- Typecheck: `bun run --filter @teler-ai/cli typecheck`
- Test: `bun run --filter @teler-ai/cli test`

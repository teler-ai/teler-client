# Teler CLI

The `teler` CLI works with your Teler account through Teler's authenticated HTTP
API. Add `--json` for machine-readable output; `teler schema --json` lists every
command, and `teler schema <command> --json` gives one command's usage, flags and,
for typed commands, its input schema.

## What it can do

| Area                             | Commands                                                                                                                                                                                                   | Section                                                                                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Sign-in, updates, discovery      | `auth login\|status\|logout`, `org list`, `members`, `update`, `--version`, `help`, `schema`                                                                                                               | [Sign-in and organizations](#sign-in-and-organizations)                                                    |
| Coding agents                    | `agent setup`                                                                                                                                                                                              | [Coding agents](#coding-agents)                                                                            |
| Data and SQL                     | `project list\|create\|edit\|archive\|…`, `data list\|describe\|query`, `connector list\|show\|create\|…`                                                                                                  | [Data analysis from an agent](#data-analysis-from-an-agent)                                                |
| Python runs and charts           | `run python\|get\|wait\|cancel`, `artifact create\|get\|source`                                                                                                                                            | [Data analysis from an agent](#data-analysis-from-an-agent)                                                |
| Teler Files                      | `files list\|read\|search\|write\|mkdir\|move\|copy\|delete\|restore\|trash\|download\|versions\|shares\|share\|unshare\|projects`                                                                         | [Teler Files](#teler-files)                                                                                |
| Uploads and folder sync          | `upload`, `upload list\|status`, `sync`, `sync list\|status\|pause\|resume\|retry\|confirm-deletes\|remove\|stop\|daemon`                                                                                  | [Chat results and uploads](#chat-results-and-uploads), [Folder sync](#folder-sync)                         |
| Teler's analyst and chats        | `send`, `steer`, `task watch`, `approval respond`, `chat list\|create\|show\|search\|inbox\|snooze\|close\|stop\|rename\|move\|share\|…`                                                                   | [Chat results and uploads](#chat-results-and-uploads), [Approvals and steering](#approvals-and-steering)   |
| What runs and waits for you      | `status`, `watch`, `notifications [read\|read-all]`, `agent runs`, `access-requests [show\|give\|decline]`                                                                                                 | [What runs and what waits for you](#what-runs-and-what-waits-for-you)                                      |
| Dashboards                       | `dashboard list\|get\|create\|duplicate\|add-widget\|update-widget\|live-updates\|remove-widget\|update\|refresh\|approve-refresh\|archive\|delete\|move`, templates, sharing                              | [Dashboards and Agent schedules](#dashboards-and-agent-schedules), [Posts and sharing](#posts-and-sharing) |
| Posts                            | `post list\|get\|create\|generate\|translate\|update\|duplicate\|page\|pages\|check\|restore-page\|style\|set-style\|export\|delete\|move\|visibility`, comments, reactions                                | [Posts and sharing](#posts-and-sharing)                                                                    |
| Teler Agents and their schedules | `agent list\|get\|create\|update\|delete\|archived\|restore\|delete-permanently\|run\|spend-cap\|allow-and-rerun\|apply-skipped`, `schedule create\|approve\|list\|update\|pause\|resume\|history\|delete` | [Teler Agents](#teler-agents), [Dashboards and Agent schedules](#dashboards-and-agent-schedules)           |
| Code Files and File schedules    | `files save-code\|run\|result\|runs\|output`, `schedule file create\|show\|quote\|approve\|pause\|resume\|re-pin\|runs\|latest\|delete`                                                                    | [Code Files and File schedules](#code-files-and-file-schedules)                                            |
| Personal knowledge               | `skill list\|get\|create\|update\|delete\|submit\|disable\|enable\|pull`, `memory list\|get\|create\|update\|delete\|move`                                                                                 | [Personal Knowledge](#personal-knowledge)                                                                  |
| Agent Access                     | `agent-access show\|set`                                                                                                                                                                                   | [Sign-in and organizations](#sign-in-and-organizations)                                                    |

## Install and update

Each [release](https://github.com/teler-ai/teler-client/releases) (tags `cli-v…`)
has standalone executables that include the Bun runtime: `teler-mac-arm64`,
`teler-mac-x64`, `teler-linux-x64`, `teler-linux-arm64` and `teler-win-x64.exe`.
Download the one for your computer, check it against `SHA256SUMS.txt`, rename it
to `teler` (`teler.exe` on Windows), make it executable and put it on your `PATH`.
From 0.1.1, the macOS executables are signed with Teler's Developer ID and
notarized by Apple, so macOS opens them without a warning. With 0.1.0, a file
downloaded with a browser is quarantined; run `xattr -d com.apple.quarantine teler`
before the first start.

```sh
teler --version
teler update --check   # is there a newer release?
teler update           # download, verify and install it
```

`teler update` replaces the executable with the newest stable release for your
platform after checking it against the release's `SHA256SUMS.txt`. A release
build also checks for a new release once a day when you run it in a terminal
and mentions it on stderr. It never checks for `--json` output, in CI, for
Teler Desktop's sync helper or with `TELER_NO_UPDATE_CHECK=1`.

In a checkout, after `bun install`, run it from this package's directory, and
compile a release executable for this machine into `release/`:

```sh
bun src/index.ts --help
bun scripts/compile.ts
```

Releases are published by the manual **Publish teler CLI release** workflow
(`.github/workflows/cli-release.yml`) from `main`: `nightly` publishes
`cli-v<version>-nightly.<run>` as a prerelease, and `stable` requires the version
input to equal `package.json`'s `version`. A release also carries the package
tarball (`teler-ai-cli-<version>.tgz`) for programs that use the CLI as a library
with Bun. Nothing is published to a package registry.

`TELER_URL` selects the origin (default `https://app.teler.ai`). For an origin
behind Cloudflare Access, set `TELER_ACCESS_TOKEN` to an Access token (for
example `cloudflared access token -app=$TELER_URL`); the CLI sends it as
`cf-access-token`, only to that origin.

## Sign-in and organizations

```sh
teler auth login           # approve a code in a browser
teler auth status --json   # the signed-in account on the selected origin
teler auth logout          # revoke the sign-in and remove it from this computer
teler org list --json      # the organizations this sign-in may use, and the active one
```

The sign-in is kept in the system keyring. On a Linux host without one (no
`secret-tool`), `TELER_CREDENTIAL_STORE=file teler auth login` keeps it in a
private file; `TELER_TOKEN` provides a token without storing it. A sign-in is bound
to the origin that issued it. Commands use the session's active organization;
`--org <org-id>` selects another for one command.

`auth status` shows the active organization's name next to its ID, and `org list`
prints `id`, `name` and `role` for each organization this sign-in may use, marking
the active one with `*`; `--json` gives `{ "organizations": [...],
"activeOrganizationId": ... }`. Both need a server that returns the organizations:
with an older one `auth status` is unchanged and `org list` fails with
`ORGANIZATIONS_UNSUPPORTED`.

```sh
teler members --json                     # members: ID, role, name and email
teler members invitations --json         # pending invitations
teler members invite alex@example.com    # invite a colleague as a member
teler members cancel-invite <invitation-id>
```

`members invite` invites only an address on the organization's own email domains
(those of its members' verified emails, public providers such as gmail.com left
out) and only as a member. Anyone else, an admin role, invite links, role
changes and removing a member are done on the Members page of the Teler app;
a refused invite names that page. Inviting and cancelling need an owner or
admin, as in the app.

Agent Access is your policy for what agents may do on your behalf without asking,
such as changing tables or files. `teler agent-access show --json` reads it,
including which `preset` it is (or `custom`). `teler agent-access set --preset
<preset> --json` sets one of the presets the app offers: `standard` (reads data,
asks before web access and changes), `ask` (asks before everything),
`read-only` (reads, never changes) or `allow-everything` (never asks; needs
`--yes`). Chat overrides are kept. The CLI narrows your Agent Access at once, for
example from `standard` to `ask`. A change that loosens it is not applied: Teler
records it as a request that you approve in the Teler app, and the command prints
the link and the deadline (`--json`: `status` `pending_approval` with
`approvalUrl`). Add `--wait` to wait for the decision (with `--json`, that pending
record comes first and the result second): it ends with the new policy once approved, or fails with `AGENT_ACCESS_REQUEST_DECLINED`, `_EXPIRED` or
`_REFUSED` (Agent Access changed since you asked) and changes nothing. The CLI never
approves it. Servers without approval requests refuse the change with
`TELER_CLI_POLICY_CHANGE_DENIED`; then loosen it under Agent access in the Teler app.

## Coding agents

`teler agent setup` teaches Claude Code and Codex to use Teler. It installs the
Teler skill folder (`skills/teler/` in this package) where they look for skills: a
short `SKILL.md` with the core loop and safety rules (credit caps, idempotency keys,
`--yes`), and a guide per area in `references/` (data and queries, runs and code
Files, File schedules, outputs, Agents and chats, Knowledge, auth and access).

| Agent       | Your user folder (default)  | A project (`--project <dir>`) |
| ----------- | --------------------------- | ----------------------------- |
| Claude Code | `~/.claude/skills/teler/` ¹ | `<dir>/.claude/skills/teler/` |
| Codex       | `~/.agents/skills/teler/`   | `<dir>/.agents/skills/teler/` |

¹ `$CLAUDE_CONFIG_DIR/skills/teler/` when `CLAUDE_CONFIG_DIR` is set.

```sh
teler agent setup                  # both agents, user folders
teler agent setup --codex --project .
teler agent setup --dry-run        # what it would write
teler agent setup --print          # every file, each under a ==> path <== header
```

It never uses the network, prints where it installs each skill (`--json` lists
every file), and is safe to repeat: it reports `unchanged` when nothing changed,
updates a copy it wrote earlier, including removing a guide that copy had and this
version does not, and keeps a copy you changed (any of its files) unless you pass
`--force`. Files you add to the folder yourself are left alone. `teler auth login`
suggests it after you sign in; nothing is installed for you.

The skill in your user folders stays current by itself. After you update the
CLI, the next `teler` command refreshes a copy an older `teler agent setup`
wrote, offline and without output, once per CLI version. A copy you changed is
kept; run in a terminal without `--json`, `teler` says so once on stderr, and
`teler agent setup --force` replaces it. A copy installed with `--project` is
not tracked; re-run `teler agent setup --project <dir>` there after an update.
`TELER_NO_SKILL_SYNC=1` turns the refresh off.

The same skill is also packaged as a Claude Code and Codex plugin in
[`plugins/teler`](../plugins/teler/). Use the plugin or `teler agent setup`, not
both.

On a Linux host without a system keyring (no `secret-tool`), sign in with
`TELER_CREDENTIAL_STORE=file teler auth login`, which keeps the sign-in in a
private file, or provide `TELER_TOKEN`. `teler schema --json` lists every
command with its usage; typed commands also give their input schema and which
flag sets each field.

## Chat results and uploads

```sh
teler send --chat <chat-id> --wait --json "Analyze sales"
teler send --new --project <project-id> --wait --json "Analyze sales"
teler task watch <chat-id> <task-id> --timeout 180 --json
teler upload ./sales.csv --org <org-id> --wait --timeout 120 --json
teler upload status <job-id> --wait --json
```

Chat waiting commands emit NDJSON. `task.update` events contain streaming deltas.
On completion, `task.result` contains the authoritative assistant message as
`{ chatId, taskId, messageId, content }`, including approval cards. Replace the
accumulated deltas with this snapshot; do not append it. The successful terminal
`task.update` follows reconciliation. The same rule applies to
`approval respond --wait --json`. Standalone `task watch` requires a server that
includes the message ID in terminal events to recover the final snapshot.
Reconciliation uses `GET /api/chat/<chat-id>?messageId=<message-id>`; recovering
older tasks beyond the chat's latest message page requires a server supporting
this exact-message filter.
`--metadata-only` omits content and never fetches the final message.
`send --new` starts the chat in the organization's default project, or in the project
`--project <project-id-or-slug>` names (`teler project list --json` shows the IDs and slugs; Teler
refuses a project you cannot see with `PROJECT_NOT_FOUND`). `--private` starts a chat only you can
read and `--shared` one that everyone who can open its project can read (not in a personal
project); without either, the project's
[chat sharing](#projects-inside-projects-and-chat-sharing) decides, and the CLI says so when
the new chat is shared (`chat.created` has its `scope`, `personal` or `organization`, with
`--json`). If Teler makes a chat that is not what you asked for, your message is not sent.
Every `--project` that names a project (all
but `agent setup --project <dir>`, which takes a folder) takes the project's ID or its slug; a slug is looked up among the organization's projects (`--org`, or the active one), and
an ID is used as given.

Human output appends missing text. When the final answer replaces the streamed
text, a terminal erases the streamed text if it is still all on screen; otherwise,
and when output goes to a pipe or a file, one marker line says the answer below
replaces the text above. Pending approvals include a command to respond.

An upload emits `{ jobId, status }` as soon as byte transfer is accepted. With
`--wait --json`, the final status is a second NDJSON record. If waiting times out,
keep the first receipt and resume with `upload status`; the accepted upload
continues on the server.

## Approvals and steering

```sh
teler approval respond <chat-id> <approval-id> --allow --wait --json   # or --deny
teler steer <chat-id> "Use only last year's orders." --json
```

A turn that stops for your approval shows `awaiting_approval`; `approval respond`
answers one pending approval and, with `--wait`, follows the resumed turn.
`steer` adds guidance to a turn that is still running.

## What runs and what waits for you

```sh
teler status --org <org-id>                 # running chats and Agents, unseen finished chats, unread notices
teler watch --org <org-id> --interval 15    # one line per turn, run or notice that starts or ends
teler watch --json --timeout 600            # NDJSON: a `status` record, then `chat.started`,
                                            # `chat.finished`, `agent_run.started`, `agent_run.finished`,
                                            # `notification` events
teler chat seen <chat-id>                   # the finished turn no longer waits for you
teler agent runs --org <org-id> --active    # the member's Agent runs (`--agent <id>` filters)
teler notifications --org <org-id> [--all]  # the unread notifications of one organization
teler notifications read <notification-id>  # mark one read
teler notifications read-all                # mark all of an organization's read
```

`status` and `watch` read `GET /api/attention`, one cheap owner-scoped read. `watch` reads every
15 s (5 s while something runs) and passes the previous cursor as `since`, so a turn that starts
and ends between two reads is still reported; nothing is reported twice. `send --wait` and
`task watch` mark the chat seen once they have printed its result, except with `--metadata-only`.
A turn that stopped to ask for your approval shows the state `awaiting_approval` instead of
`completed` (`awaitingApproval: true` in JSON) until you answer it or the approval expires.
A server without this read answers 404: update it first.

### Your chat inbox

```sh
teler chat inbox --org <org-id>                         # your open, snoozed and closed chats, and those shared with you
teler chat inbox --section closed --offset 25           # one section; closed and shared chats come in pages
teler chat snooze <chat-id> --for 3h                    # or 30m, 2d; it comes back by itself
teler chat snooze <chat-id> --until 2026-01-05T09:00+01:00
teler chat wake <chat-id>                               # end the snooze now
teler chat close <chat-id>                              # done with it for now; nothing is deleted
teler chat reopen <chat-id>
```

These are the app's Snooze, Wake now, Close and Reopen, for your own chats. `inbox` says which open
chats ask you something or wait for your approval, and takes `--project <id|slug>`, which also lists
the chats of the projects inside it. With `--json` a section is `{ chats, total, hasMore }`; without
`--section` the answer holds all four, the closed one as `settled`. A snooze ends at most 366 days
ahead, and a chat that is still running cannot be snoozed or closed.

A new message wakes a snoozed chat and reopens a closed one, and so do `chat rename`, `chat archive`
and `chat unarchive`: rename first, then close. A chat that is quiet for a week closes by itself.
Each command prints the state Teler answers: `chat wake` on a closed chat reopens it. With `--json`
that is `{ chatId, inbox: { needsYou, snoozedUntil, settledAt } }`.

`teler status` and `teler watch` do not look at the inbox: after `chat close`, `status` may still list
an unseen answer until `teler chat seen <chat-id>`. All of this needs a server that offers the chat
inbox to the CLI; on an older one the commands fail with `CLI_NOT_ALLOWED`.

### Access requests

```sh
teler access-requests --org <org-id>                    # waiting for your answer, and your own
teler access-requests show <request-id>                 # who asks, for what and why, and how to answer
teler access-requests give <request-id> [--edit]        # a chat: they can view it, or also write with --edit
teler access-requests decline <request-id> [--reason not-needed|sensitive|ask-for-summary|not-now]
```

When a colleague asks for something of yours (a chat they can't open, a connection's tables
or Files), `teler notifications` names the request ID. Only the person who can give it answers
a request. The CLI gives a chat, as `teler chat share` does, and declines any request; tables and
Files are given on Home in the Teler app, where you pick what to give. Asking for access is done
in the app. When they got access another way before your answer, the request is already closed:
`give` and `decline` say so and fail. This needs a server that offers access requests to the CLI;
an older one refuses them.

## Teler Files

```sh
teler files list --path /organization --json
teler files list --path /organization --recursive --json   # every file, flat
teler files search "churn definition" --json
teler files read /organization/notes/metrics.md --json
teler files write /personal/notes/summary.md "Text" --json
teler files mkdir /personal/notes --json
teler files move <from> <to> --json
teler files copy <from> <to> --json
teler files delete /personal/notes/summary.md --yes
teler files trash --json
teler files restore <file-id>
```

Teler Files holds personal (`/personal/…`) and organization (`/organization/…`)
files. `list` filters with `--path`, `--query`, `--kind` and `--scope` and pages
with `--limit`/`--offset`; `search` narrows with `--path`, `--scope` and `--limit`.
Changes follow your Agent Access policy.

`list --recursive` walks the tree from `--path` (default `/`), pages every folder
itself and prints one flat list of files, no folders: one path per line, or with
`--json` `{ "files": [...], "count": N }`. Each file has `path`, `scope` and
`size_bytes`, plus the other fields the tree returns for it (such as `fileId` and
`version`). It does not take `--limit` or `--offset`, and combines with `--scope`,
`--kind` and `--query`. A tree of more than 20,000 entries fails with
`FILES_WALK_TOO_LARGE`: list a narrower `--path`.

`delete` takes a File's path or ID and moves it to the trash, as Delete does in
the Teler app: it prints until when it can be restored, and `restore <file-id>`
brings it back. `trash` lists what is there, with that time, paged with
`--limit`/`--offset`. Who may delete a File is the same as in the app: its owner
for a personal File, its uploader or an organization owner or admin for an
organization File. The CLI never deletes permanently and never deletes a folder;
both are done in the Teler app.

`read` returns text for documents. A table File (an uploaded spreadsheet or a saved
table) has rows instead, which `read` does not return: for one without text it prints
how to find and read it (`teler data list --query`, then `data describe` or `data
query`), and in `--json` the item gets that as a `hint`.

### Download a File and its versions

```sh
teler files download /organization/reports/q3.csv --output ./q3.csv
teler files versions <file-id>                    # revision ID, version and time, newest first
teler files download <file-id> --revision <revision-id> --output ./q3-old.py
```

`download` saves the exact bytes of a File you can read, up to 32 MiB, in the local file you name;
it never replaces one that exists. An uploaded File comes as it was uploaded; when columns were
hidden at upload, Teler keeps no original and says so. It follows your Agent Access policy: a File
Teler would ask you about before reading is refused. With `--json` it answers
`{ "id", "revisionId", "downloadedTo", "bytes" }`.

Teler keeps versions of the Files it writes, and only the person who created a File sees them and
downloads an earlier one. To make an earlier version of a code File the current one again, download
it and save it back with `teler files save-code <local.py> --file <file-id>`.

### Share a personal File

```sh
teler files shares <path|file-id>                 # user ID, role, email and name
teler files share <path|file-id> <email|user-id>  # one colleague can read it
teler files unshare <path|file-id> <user-id>
```

`share` lets one member of the organization read a personal File of your own, as `teler chat share`
does for a chat. It never lowers what someone can already do, and Teler does not notify them. Where
your organization manages who works in each project, they also need a role in a project that has the
File. Folders, organization Files and roles other than reading are shared in the Teler app, and a
colleague who can do more than read a File is taken off it there too.

### Projects that use a File, a folder or a connection

```sh
teler files projects <path|file-id>               # also takes a folder's path
teler connector projects <connector-id>
teler files projects <path|file-id> --only sales,<project-id>
teler files projects <path|file-id> --every-project --yes
```

These say in which projects chats, Agents and pages can use an item, and how it got there: put
there itself, or through its folder or connection. It is separate from who can open the item, and
projects you cannot see are not counted.

- `--only` makes the projects you name the ones the item is put in. When it would leave a project,
  or stop being used in every project, the command names what changes and needs `--yes`. A project
  that also has it through its folder or connection keeps it, and so does one you may not take it out
  of: the result names them, and those the item left, in `--json` as `stillIn` and `noLongerIn`. To
  add one project and touch nothing else, use `teler project add-file` or `add-connector`.
- `--every-project --yes` uses it in every project, now and later (for a folder, everything in it).
  An owner or admin decides that for an item shared with the organization, and its owner for a
  private one. `--only` takes it back.
- Where your organization manages who works in each project, only its owners and admins choose in
  which projects an item is used. Anyone else sees it by naming, with `--project <id|slug>`, a project
  they work in that has the item.

The commands in these three sections need a server that offers them to the CLI; an older one
refuses them, and the CLI says so.

## Teler Agents

A Teler Agent is a saved set of instructions Teler runs on demand or on a schedule.

```sh
teler agent list --json
teler agent create --name weekly-sales --label "Weekly sales" --content-file agent.md --json
teler agent update <agent-id> --content-file agent.md --model-set pro --json
teler agent get <agent-id> --json
teler agent delete <agent-id> --yes --json
```

`create` and `update` also take `--description`, `--model-set lite|pro`,
`--output none|private_post`, `--quick-action`/`--no-quick-action` and
`--capabilities <capability,...>`; `create` takes `--scope personal|organization`.
Schedule an Agent with `teler schedule create` (below).

```sh
teler agent run <agent-id> --prompt "Only last week" --wait --json
teler agent run-show <run-id> [--wait [--timeout <seconds>]] --json
teler agent run-cancel <run-id>
teler agent run-post <run-id>
teler agent delivery <agent-id> [--retry] --org <org-id>
teler asks [--chat <chat-id>] --org <org-id>
teler agent spend-cap <agent-id> --monthly-credits 50 --yes --json
teler agent enable|disable <agent-id> [--org-wide] --json
teler agent run-cap <agent-id> [--monthly-credits <n> --yes | --suggested --yes] --json
teler agent versions <agent-id> [--before <revision>] --json
teler agent restore-version <agent-id> <revision> --json
teler agent tests <agent-id> --json
teler agent tests add-run|run|limit <agent-id> ... --json
teler agent approvals|sends <agent-id> --json
teler agent runs --agent <agent-id> --json
teler agent allow-and-rerun <run-id> --json
teler agent apply-skipped <run-id> <n> --json
teler agent archived --json
teler agent restore <agent-id> --json
teler agent delete-permanently <agent-id> --json
teler agent delete-permanently <agent-id> --confirm <fingerprint> --json
```

`agent run` starts an Agent now, as Run now in the app does, and costs credits
the same way. `--idempotency-key <key>` (16 to 128 characters) makes a retry
safe: the same key sent again starts nothing new. Without one the CLI makes a
key and, when the answer may have been lost, names it so the retry reuses it; a
script that retries on its own should pass its own key. `--wait` follows the run
to its end and prints its receipt (one JSON document with `--json`, the generated
key included); a run that waits for someone's approval says where to give it in
the app. `run-show`, `run-cancel` and `run-post` read, stop and post a run;
`delivery` shows how the Agent's result emails fared and `--retry` sends failed
ones again. `teler asks` lists the Agent, schedule and dashboard approvals that wait
for you outside chats, and `teler asks --chat <chat-id>` those of one chat, with the
app link where you answer each: the CLI never answers one. A `teler run` that needs
approval prints its own link. `agent run` takes `--project <id|slug>`, the
project the run works in (without it, the run sees no project's tables), and
`--approve <capability,...>` for what the Agent asks for. After it reads data, a run started this way skips anything that
would need someone's approval, saving a File or table included, because what it
read could steer it. After a read, only the Agent's scheduled runs may still
create or update Files and tables, as approved for the schedule.
`agent enable` and `agent disable` turn an Agent on or off for you, or with
`--org-wide` for everyone (admins; enabling for everyone also needs `--yes`). A
starter schedule an Agent proposes is accepted in the app. `agent run-cap`
reads the most credits the Agent's runs may use a month, sets it with
`--monthly-credits <n> --yes`, or goes back to Teler's suggested cap with
`--suggested --yes`. `agent versions` lists its recorded versions (`--before`
pages back) and `agent restore-version` makes one the definition again (with
tests, as a version that waits for them). `agent tests` shows the Agent's Tests;
`tests add-run` adds a finished run as an example, `tests run --yes` runs a round
(it costs credits; `--waiting` tests the waiting version) and `tests limit
--credits <n> --yes` caps a round. Making a waiting version live or discarding it
stays in the app. `agent approvals` and `agent sends` show its approvals and
where it posts and emails; changing them stays in the app.
`agent spend-cap` reads, or with `--monthly-credits <n> --yes` or `--none` sets,
how many credits a month of File schedule spend your personal Agent may approve
for you.

`agent archived` lists the deleted Agents you can still restore, newest first, with
when each can be restored until (or `deleting`). `agent restore <agent-id>` brings
one back; its schedules stay paused, so resume them in the app. `agent
delete-permanently <agent-id>` only previews: what it would delete (run chats,
files, dashboards, schedules), what it keeps because it is used elsewhere, what
blocks it, and a fingerprint of that preview. Run it again with `--confirm
<fingerprint>` to delete the Agent for good; this cannot be undone, and it
refuses if the Agent changed since the preview. All three take `--project
<id|slug>` for an Agent in a managed project; `archived` also takes `--org <id>`, and
the others take it only to look up a `--project` slug (without one, it is refused). They need a server
that allows these routes for CLI sign-ins; older servers answer 403 Forbidden.

A scheduled run that needed something it asks for first, with nobody there,
skips it and goes on. `agent runs --json` lists those in each run's
`skippedActions` and `askSkipped`; without `--json`, a run that skipped actions
for safety after reading data says so under its line, with what to do instead.
`agent allow-and-rerun <run-id>` allows them (or only
`--capabilities <capability,...>`) for that schedule's runs and starts a run
now. `agent apply-skipped <run-id> <n>` applies the alert recipients a run kept
for you, where `<n>` is the action's place in `skippedActions`, from 0.

## Personal Knowledge

Every `memory` command accepts `--org <org-id>` to select the organization.
Omission uses the login session's active organization. Explicit selection requires
a server supporting the `organizationId` query on memory endpoints.

A memory applies in every project, or only in one project and the projects inside it:

```sh
teler memory list                               # those that apply in every project
teler memory list --project sales               # what applies in one project, and from where
teler memory list --all-projects                # all of them, each with its project
teler memory create --project sales --name fiscal-year --label "Fiscal year" \
  --description "When it starts" --content-file fiscal-year.md --type domain
teler memory move <memory-id> --project sales   # or --every-project
```

With `get`, `update` and `delete`, `--project` says where the memory is: the CLI checks it
there first, and never moves it. An organization that manages who works in each project
needs it on every `memory` command, and its memories cannot move. In any other, General
keeps no memories of its own: one saved there applies in every project. A memory about
you, such as what you do, always applies in every project. A place holds a limited number
of memories: creating one more there deletes the one that went longest without a change.

This needs a server that keeps memories per project. An older one would ignore the
project and save the memory for all of them, so the CLI asks first and fails with
`PROJECT_MEMORIES_UNSUPPORTED` before it changes anything.

The `skill` commands manage Knowledge entries: how to do a kind of task. `skill create`
creates personal Knowledge entries (`--scope personal`). Organization Knowledge
entries require a reviewed copy: create a personal entry, then send it for review
with `teler skill submit <skill-id>`; an owner or admin approves it in the Teler app.
Existing organization entries remain available to the read and update commands
according to the member's permissions. `teler skill disable <skill-id>` stops Teler
from using an entry in your own work and `skill enable` brings it back; an owner or
admin adds `--everyone --yes` to do the same for the whole organization. The two
switches are separate and an entry is used only when neither is off: `skill enable`
removes your own switch-off, not one an admin set for everyone, and the other way round.

### Project Knowledge

Add `--project <project-id-or-slug>` to `skill list|get|create|update|delete` to work
on a project's Knowledge entries; `teler project list --json` shows each project's ID
and slug. `skill create --project` makes an entry shared with the project (approved
right away for those who may approve it, otherwise left for review in the Teler app);
`--scope personal --project` makes one that is yours, in that project only. This needs
a server with project Knowledge entries: an older one would ignore the project, so the
CLI checks that each response names the requested project, fails with
`PROJECT_SKILLS_UNSUPPORTED` otherwise, and checks before it creates, changes or
deletes anything.

```sh
teler skill pull --project sales --check   # what would change, nothing written
teler skill pull --project sales           # .claude/skills and .agents/skills
teler skill pull --project sales --codex   # only .agents/skills
teler skill pull --project sales --dir ~/skills
```

`skill pull` copies the project's approved entries, never ones written from outside
Teler, into skill folders for Claude Code (`.claude/skills`) and Codex
(`.agents/skills`) in the current folder, or into `--dir`. Each entry becomes
`teler-<project-slug>-<name>/SKILL.md`, with its name and description in escaped
frontmatter and, under `metadata`, its ID, revision, project and a digest. A name that
is not lowercase letters, digits and single hyphens, or that would make a folder name
longer than 64 characters, is skipped with a note. So is an entry whose text has `` !` `` or a
` ```! ` block, which Claude Code runs as a shell command when it loads a skill.

- It prints each entry's author, approver and revision before it writes anything.
- Pulled entries become instructions for your coding agent. It warns when the target
  is inside a git work tree; read the entries before you commit them.
- It replaces or removes only folders it wrote for that project, and removes its
  copies of entries the project no longer has. A folder it did not write is never
  touched, even with `--force`; `--force` replaces or removes only its own copies
  you changed (without it they are kept, and the command exits with `SKILL_CHANGED`).
  Files you add to a pulled folder stay.
- It runs only when you run it; nothing syncs in the background.

## Data analysis from an agent

Discover the command input contracts offline, then use exact project and table references:

```sh
teler schema --json
teler schema data.describe --json
teler project list --json
teler data list --project <project-id> --limit 20 --json
teler data list --project <project-id> --source-type connector --all --json
teler data describe organization.sales --project <project-id> --json
teler data query --file query.sql --project <project-id> --row-limit 100 \
  --max-credits 1 --idempotency-key sales-query-000001 --wait --json
teler run python --file analysis.py --project <project-id> \
  --max-credits 1 --idempotency-key sales-chart-000001 --wait --json
teler run get <run-id> --json
teler run wait <run-id> --timeout 180 --json
teler run cancel <run-id> --json
```

`teler project create <name> [--personal] --if-missing` returns the project with the
same name and scope when one exists instead of creating a duplicate; with `--json` the
result is `{ "project": {...}, "created": false }` (`true` when it created one). With
`--inside`, only a project inside that same one counts.

A project's upkeep. Editing or archiving a project shared with the organization takes an
owner or admin; any member who sees a project can list it and put in it what they can see:

```sh
teler project edit <id|slug> --name "Finance" --description "Monthly close"
teler project archive <id|slug>            # hidden; its chats and Files are kept
teler project list --archived              # the archived ones, with their IDs
teler project restore <project-id>
teler project files <id|slug>              # the Files and folders in it
teler project connectors <id|slug>         # the data connections in it
teler project add-file <id|slug> <file-id>
teler project add-folder <id|slug> sales/2026
teler project add-connector <id|slug> <connector-id>
teler project remove-file <id|slug> <file-id>            # the File itself is kept
teler project remove-connector <id|slug> <connector-id>  # so is the connection
```

`project files` and `project connectors` also list what nobody put in the project itself, with the
reason in the last column: `used in every project`, `from <client>` (the project is inside that
client) or `in <project>` (a project inside this one has it). `--json` gives it as `reach`. After a
removal the CLI reads the project again: when something else still holds the item there, it says
what, and `--json` answers `"inProject": true` with that `reach` (`null` when it could not tell).

Deleting a project for good, and sharing a personal one with the organization, are done
in the Teler app.

SQL and Python execute directly in a fresh sandbox, using the current member's
project data access. Each task needs an explicit credit maximum (greater than
zero, at most 100) and a stable 16–128 character idempotency key. Preflight checks
how the run will be funded. Identical retries recover the existing run before
quoting credits; changing the task with the same key fails with a conflict.
There is one execution attempt, with no automatic replay after a worker failure.

`--execution-timeout` limits execution to 1–3600 seconds (default 60); your
organization's plan sets the actual maximum, and Teler refuses a longer run with
`TIME_LIMIT_EXCEEDED`, naming the limit. `--timeout` only limits local waiting; it
never cancels a dispatched run. Without it, `--wait` waits for the execution limit
plus two minutes (at least 180 seconds).
`--wait --json` emits an initial receipt and a terminal receipt as NDJSON. Keep
the run ID for `run get`, `run wait`, or `run cancel`. Receipts include the chat,
status, charged credits, bounded output, and the IDs and slugs of the charts, tables and files it made (`artifacts`). A `reconciling`
run is still being settled and can still hold credits.

SQL returns bounded JSON rows with `truncated`; data metadata uses `nextOffset`.
The CLI never fetches all pages implicitly: `data list --all` reads every page
(`--limit` tables at a time, 100 unless set; up to 100 pages). `--source-type document`
keeps tables from uploaded Files and `--source-type connector` those a connector syncs;
without `--all` it filters the page it read, and the next page is still named. Use `--chat <id>` to reuse your own
chat in the same project; otherwise each run creates a private analysis chat.
Delete chats you no longer need with `teler chat delete <chat-id> --yes`; deletion
is permanent and cannot be undone, and the chat's posts and its charts on dashboards go
with it. Without `--yes` it deletes nothing, and says how many of its posts you can see when
there are any and Teler can tell.
`teler chat archive <chat-id>` instead takes a chat out of chat lists and keeps them all:
`chat show` still opens it and `teler chat unarchive <chat-id>` brings it back.

The rest of a chat's upkeep is there too. `search` finds chats in one organization
that are yours or shared with you, except archived ones. Only the chat's owner can
`rename`, `move`, `share` or `unshare` it:

```sh
teler chat search "sales" --json                     # chats by title
teler chat stop <chat-id>                            # stop the reply running there
teler chat rename <chat-id> "Q3 sales by region"
teler chat move <chat-id> --project <id|slug>
teler chat share <chat-id> ana@acme.example --view   # a member of the chat's organization
teler chat shares <chat-id>                          # who it is shared with
teler chat unshare <chat-id> <user-id>
```

Without `--view` the colleague can also write in the chat. Copying or continuing a chat
is done in the Teler app.

Python can use Teler's chart helpers and read the project's data through DuckDB:

```python
from teler import get_connection

con = get_connection()
df = con.sql("SELECT region, sum(amount) AS total FROM organization.sales GROUP BY 1").df()
print(df.head())
```

`get_connection()` is for reading. `teler.execute(sql)` only runs `INSERT`,
`UPDATE` or `DELETE` on an organization table. Runs cannot reach the web.

### Projects inside projects, and chat sharing

A project can be inside one other project, its client; that one cannot be inside another.
Chats in each read the other's Files and connections, and the client's Knowledge and your
memories there also apply in the project. Two projects inside the same client do not read
each other, and nobody can open anything they could not open before.

```sh
teler project list                                      # "inside <client>" beside each one
teler project create "Day cream" --inside aurora-labs   # with the client's visibility
teler project put-inside day-cream aurora-labs          # shows what each will read; changes nothing
teler project put-inside day-cream aurora-labs --yes    # puts it inside
teler project take-out day-cream
teler project reads day-cream                           # Files and connections, by where they come from
```

`put-inside` counts only what you can open. Taking a project out also ends any Ask or Never
you set for the client in Agent Access, as far as this project goes. Archiving a client
archives the projects inside it, and restoring it brings them back; the commands name them.
With `--json`, `project list` keeps each project's `parentProjectId` and `archivedWithParent`,
and `nesting` says whether the organization can do this: `available`, `plan` (its plan does
not include it) or `off` (it manages who works in each project). An older server does not send
`nesting`, and the commands then fail with `PROJECT_NESTING_UNSUPPORTED` without changing
anything. On a server that does not open them to the CLI, the preview has no counts (`preview`
is null with `--json`), and `reads` and `chat-sharing` fail with `CLI_NOT_ALLOWED`: use the Teler app.

`project chat-sharing` shows whether new chats in a project start private or shared with
everyone who can open it:

```sh
teler project chat-sharing sales
teler project chat-sharing sales --mine on --yes      # your own new chats; off, or default to follow the project
teler project chat-sharing sales --default on --yes   # everyone's, as an owner or admin
```

It covers new chats started in the app too, and leaves existing chats as they are.
`teler send --new --private` starts one private chat whatever the setting is.

### Data connections

`teler connector` manages the connections on the Data page: databases (PostgreSQL,
MySQL, SQL Server) and Holded.

```sh
teler connector list --json
teler connector create --type postgres --name Warehouse --host db.example.com \
  --database sales --username reader --password-file ~/.secrets/warehouse
teler connector schemas <connector-id> --set public,crm   # PostgreSQL and SQL Server
teler connector discover <connector-id>                   # the tables it has
teler connector select <connector-id> public.orders public.customers   # adds to the selection
teler connector select <connector-id> public.events --reading direct   # PostgreSQL: with no copy
teler connector sync <connector-id>
teler connector show <connector-id>                       # status, last sync, tables
teler connector reading <connector-id> public.orders live # PostgreSQL: how one table is read
teler connector access <connector-id> --scope org --yes   # share with the organization
```

- A secret (`--password-file`, `--connection-string-file`, `--api-key-file`) is read
  from a file only you can read (`chmod 600`), or from standard input with `-`. It is
  never a command-line value.
- `create` checks the credentials before it saves; `--check-only` checks and saves
  nothing. A new connection is only yours unless you pass `--share-with-org`.
- `select` adds tables and keeps the ones already chosen with their sync settings; a new
  table gets the sync mode `discover` shows. `deselect <id> <table>... --yes` takes tables
  out, which deletes the rows Teler synced for them.
- Databases can sync every 10 minutes (`--frequency every_10_minutes`). With `--live-data`
  (PostgreSQL, on `create` or `update`; `--no-live-data` turns it off), questions,
  dashboards and schedules also read the rows the source added since the last sync,
  with a small read-only query on your database each time. When more than about 200,000 rows
  arrive in a table between syncs, Teler reads its last synced copy alone, so use live data
  with a sync every 10 minutes; `create` and `update` warn when it is slower. Dashboards and
  Agents set to run when data changes can run after every sync, so a faster one can use more
  credits.
- `--data-mode direct` (PostgreSQL, only on `create`) keeps no synced copy: every question,
  dashboard and schedule runs on your database, read-only. There is nothing to sync, so it
  takes no `--frequency` or `--live-data`, and it cannot change later. It needs PostgreSQL 14
  or later and a login that can only read. `select` checks a sample of each table for personal
  data and leaves those columns out; change that in the Teler app. Results you save as a table
  or File are kept in Teler.
- In a synced PostgreSQL connection each table can be read its own way: `copy` (its synced copy),
  `live` (the copy with live data, only for a table that syncs its new rows) or `direct` (no copy).
  `select --reading <way>` sets it for the tables it adds, and `reading <id> <table> <way>` changes
  one later; without either, a table follows the connection. Live data on or off is only a setting,
  and a move to or from `direct` asks for `--yes`:
  - To `direct`, Teler stops using the copy at once and deletes it. Code Files that use the table
    can no longer run, by hand or on a schedule. Dashboards that refresh when data changes refresh
    its charts at most once an hour, and live widgets rerun it at most every 5 minutes, changed or
    not; each time is charged. Its sync settings are forgotten: a later copy starts with the ones
    Teler detects. Teler refuses the move while an Agent starts when the table updates.
  - Back to `copy` or `live`, Teler copies the table again. Until that first sync ends, nobody can
    ask about it, and no other table of the connection can move to or from `direct`.
- `tables --json` says in `reading` how each table is read now. `show --json` says there what was
  chosen for the table itself, `null` when it follows the connection. Servers that read every table
  of a connection the same way send neither, and `reading` and `select --reading` fail on them with
  `TABLE_READING_UNAVAILABLE`.
- `update --live-data` and `--no-live-data` are for all the synced tables. The ones with a choice of
  their own lose it, and the command names them (`clearedReadings` with `--json`).
- `update` renames a connection, changes how often it syncs, or pauses and resumes it;
  `test` checks that it still reaches its source; `redetect` re-reads the chosen
  tables from the source.
- `access` shows who may use a connection. Its owner shares it with the organization
  (asks for `--yes`), makes it private (asks for `--yes` when someone loses access),
  or adds and removes one person by user ID (`--eligible` lists who can be added).
- `connector projects` shows and changes in which projects a connection is used:
  [Projects that use it](#projects-that-use-a-file-a-folder-or-a-connection).
- Deleting a connection, a table's column settings, and sources that sign in with a
  provider are in the Teler app.

### Capabilities and approval

Without `--capabilities`, a run holds what your Agent Access settings allow
without asking, and leaves out what they ask about first. Under the default
Standard settings, reading data is allowed and every change asks, so code that
saves a File (for example a model with `teler.models.save`) or changes a table
needs `--capabilities`:

```sh
teler run python --file train.py --project <project-id> --max-credits 1 \
  --idempotency-key churn-model-000001 \
  --capabilities tables.metadata.read,tables.rows.read,files.create --wait --json
```

`--capabilities` (also on `data query` and `artifact create`) lists exactly what
the run may use, so it includes the reads the code needs. The capabilities a run
can name are:

- reads: `tables.metadata.read`, `tables.rows.read`, `files.metadata.read`,
  `files.content.read`, `connectors.discover` and `connectors.query`;
- changes: `files.create`, `files.update`, `files.copy`, `files.move`,
  `files.delete`, `tables.create`, `tables.rows.write`, `tables.schema.update`,
  `tables.copy`, `tables.move` and `tables.delete`.

A copy also needs what it reads and creates; a move, what it creates.

What your settings deny refuses the run (`CAPABILITY_DENIED`). What they ask
about holds it as `needs_approval`, with no sandbox started, until you answer
in the Teler app:

- **The approval link.** The receipt has an `approval` object (`requestId`,
  `expiresAt`, the capabilities it asks about) and, from the CLI, `approvalUrl`
  and a `hint`. Plain output prints one line,
  `Approve <capabilities> in the Teler app: <url> (by <time>)`. The request also
  reaches your notifications.
- **Approving.** Only a browser signed in as you can approve it, never the CLI.
  Approve this run once, or always, which saves an allow rule in your Agent
  Access. A high-risk change, or one your organization wants approved each time,
  can only be approved once.
- **Waiting.** With `--wait`, the CLI keeps reading the run while it waits (every
  five seconds). Without `--timeout`, it waits up to 15 more minutes for your
  answer; `run wait` does the same.
- **After your answer.** An approved run starts. One you deny, or whose request
  expires, ends `cancelled`.

Changing your settings between the request and your answer replaces the
request, or ends the run when a capability becomes denied.

A failed run without `--capabilities` names, in its `hint`, what it left out
because your settings ask about it first. A SQL query whose row reads ask first
is refused with `CAPABILITY_APPROVAL_REQUIRED`; send it again with
`--capabilities tables.rows.read`. These need a server that supports run
capabilities; older servers refuse the field.

A failed run reports `errorCode`. When your own code raised (`execution_failed`),
servers that support it also return the traceback, with secrets redacted, as
`errorDetail`; plain output prints it after the receipt. Fix the code and submit
it with a new idempotency key: the same key returns the failed run.

When the server reports that a run stopped at a limit of the sandbox (a `limit`
object whose `kind` is `memory_limit`, `time_limit` or `gpu_needed`), the commands
that submit a run or wait for it (`run python`, `data query`, `artifact create`,
`run wait`) say in plain output that the run needs more compute or a GPU, and
where to ask (`Contact sales: https://teler.ai/contact?topic=sales`), with the
same exit status as any failed run. With `--json`, every receipt of that run,
including `run get`, keeps `errorCode`, passes `limit` through, and adds a `hint`
string with the same contact link. A run that only reached its own
`--execution-timeout` has no `limit` and is reported as before.

The `artifact` commands work on what a run or chat made: charts, tables, models
and data files. `teler chat artifacts` lists them with their IDs and slugs.

Create a chart from an explicit static data snapshot:

```json
{
  "type": "bar",
  "title": "Revenue",
  "x": "month",
  "y": "revenue",
  "data": [{ "month": "Jan", "revenue": 120 }]
}
```

```sh
teler artifact create --file chart.json --project <project-id> \
  --max-credits 1 --idempotency-key imported-chart-001 --wait --json
teler artifact get <artifact-id> --chat <chat-id> --slug <slug> --json
teler artifact get <artifact-id> --chat <chat-id> --slug <slug> \
  --download --output chart-result.json --json
```

Imported types are `bar`, `line`, `table`, and `metric`; the schema describes
their required fields. Imported charts retain their supplied snapshot when
rerun. Existing dashboard commands can pin the returned chart.
Inspecting a chart or file omits physical storage details. Downloads are capped at
32 MiB and never overwrite an existing destination.

With `--json`, failures emit `{ "error": { "code", "message", "retryable" } }`
on stderr and return a nonzero exit code. When Teler or the proxy in front of it
gives the request an ID, the error has it as `requestId`; quote it when you report
a problem. Plain output prints the code (when the message leaves it out) and the
request ID on a last line. When there is a clear next step, the
error also has a `hint` (plain output prints it as a `hint:` line). When Teler's
refusal explains what to do instead, the `hint` is the server's own, unless the
CLI has its own next step for that error, such as retrying with the same
idempotency key. Only transient errors (a rate limit or a moment without capacity,
HTTP 429 or 503) are `retryable` and get retry advice; a limit that waiting does not
lift, such as a turn that takes no more messages, is not. Transient errors include
`retrySafety: "read-or-idempotent-only"`: retry writes only with the same
idempotency key. Exit code 2 denotes invalid command input; 1 denotes an
operation failure. Successful inspection of a failed run remains exit code 0;
waiting for a failed or cancelled run returns exit code 1.

## Dashboards and Agent schedules

Dashboard commands use the same API as the Teler web app. Use exact IDs returned
by prior commands or `chat artifacts`; widgets keep the usual access
checks on the chart or table they show and the dashboard's four-column grid.

```sh
teler dashboard create --name "Daily overview" --refresh-interval 1h --org <org-id> --json
teler dashboard add-widget <dashboard-id> --artifact <artifact-id> \
  --position '{"x":0,"y":0,"w":4,"h":3}' --idempotency-key overview.chart.1 --json
teler dashboard add-widget <dashboard-id> --schedule <schedule-id> --slot result \
  --chart line --x date --y yhat --color category \
  --idempotency-key forecast.chart.1 --json                # follows a scheduled File
teler dashboard update <dashboard-id> --refresh-interval on_change --json
teler dashboard list --org <org-id> --limit 20 --json   # next page: --cursor <nextCursor>
teler dashboard get <dashboard-id> --org <org-id> --json
teler dashboard duplicate <dashboard-id> --name "Board review" --json   # a copy you own
teler dashboard update-widget <dashboard-id> <widget-id> --file widget.json --json
teler dashboard live-updates <dashboard-id> <widget-id> 15m --json
teler dashboard remove-widget <dashboard-id> <widget-id> --yes --json
teler dashboard archive <dashboard-id> --yes --json
```

`update-widget` reads a JSON object with any of the widget's `position`, `config` and
`sortOrder`, as `dashboard get` shows them. Removing a widget keeps the chart or table it
showed. A copy carries the widgets and filters; an analysis a widget runs is copied as a
draft, so it needs its own approval before it runs in the copy.

A live widget (`config.live: true` in `dashboard get`) shows what is happening now on a
connection with live data. While its dashboard is open, Teler checks that data every few seconds
and reruns the widget when there are new rows; each rerun is charged like a refresh.
`dashboard live-updates` sets its pace, like Live updates in the app's widget menu: `seconds`
(the default), at most every `1m`, `5m`, `15m` or `1h`, or `off`, which leaves it to the
dashboard's refresh. It needs a server with live widgets and refuses any other widget with
`WIDGET_NOT_LIVE`.

Teler can't see when data changes in a table it reads directly (`connector tables` shows them). A
widget that reads one has `readsDirect: true` in `dashboard get`: live, it reruns every 5
minutes at the soonest, and with `on_change` it refreshes up to once an hour, changed or not.
Each time is charged.

A widget added with `--schedule` follows a scheduled code File: each successful run of the
schedule, or its owner's Run now, redraws its chart. Only the schedule's owner can add one, to
a dashboard in the schedule's project. With `--idempotency-key`, adding it again with the same
key on the same dashboard returns the widget the first call made instead of a second one; the
same key for a different chart is refused. Servers that predate this ignore the key, so with
those check `dashboard get` before adding it again.

The schedule's File must already have a successful run (one of the schedule's, or its owner's
`files run`); until then Teler refuses the widget with HTTP 409, `reason: "NO_RESULT"`, so run
the File once with `--wait` first. A test run does not count. The widget draws the output that
`--slot` names: a JSON value the code saved with `teler.job.save_json("<slot>", value)`, at most
1 MiB. What each `--chart` needs from that value:

| `--chart`                | The output's JSON value                                                             | Flags                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `table`                  | A list of rows: objects with the same keys, each a text, number, true/false or null | none; every key is a column                                                        |
| `line`, `bar`, `scatter` | The same list of rows                                                               | `--x` and `--y` name keys; `--color` optionally names a key that splits the series |
| `pie`                    | The same list of rows                                                               | `--x` names the key with the slice names, `--y` the key with their values          |
| `number`                 | One value, or an object of values                                                   | `--y` picks one key of the object; without it an object shows each of its values   |

For example, `teler.job.save_json("result", [{"month": "2026-01", "revenue": 120}, {"month":
"2026-02", "revenue": 135}])` feeds `--chart bar --x month --y revenue`, and
`teler.job.save_json("total", {"revenue": 255})` feeds `--chart number --y revenue`. Rows with
different keys, or a nested value in a row, do not fit: Teler refuses the widget with HTTP 422,
`reason: "OUTPUT_UNFIT"`. `teler schedule file latest <schedule-id> --json` shows what the
latest run saved.

`dashboard get` gives each widget that follows a schedule a `follow` object: `state` is
`following`, `paused` (the schedule reached its monthly spending cap; it resumes on its own) or
`stopped` with a `reason` (`file_deleted`, `access_lost`, `output_changed` or
`schedule_deleted`), and `updatedAt` is when the run its chart shows finished. Only the
schedule's owner also gets `owner`, with the File's ID and name, the schedule, when a paused
widget resumes (`resumesOn`) and whether a newer run failed (`failedRunAt`).

Create also accepts `--description`, `--project`, and
`--visibility private|organization`. Omitted `--org` uses the active organization.
`--refresh-interval` takes `manual` (refresh only when asked), `on_change`
(refresh only after its data changes), or an interval:
`15m`, `30m`, `1h`, `4h`, `5h` or `1d`. New dashboards are `manual` unless you
choose otherwise. The organization's plan sets the shortest interval, and Teler
refuses a faster one with `PLAN_LIMIT_EXCEEDED` and a `hint` naming the settings
the plan allows. `dashboard refresh <id>` refreshes a dashboard now.

Template creation is asynchronous:

```sh
teler dashboard templates --org <org-id> --json
teler dashboard from-template --file template.json --org <org-id> --json
teler dashboard template-progress --chat <returned-chat-id> --org <org-id> --json
```

`template.json` contains `templateId` from the template list and optionally
`projectId`. The creation receipt contains `dashboard`, `chatId`, and `pending`
jobs with their planned positions; it does not mean the widgets are ready.
Poll `template-progress` until each job settles. For each completed job with an
`artifactId`, use `dashboard add-widget` with the returned dashboard ID, the chart's
ID (`artifactId`), and corresponding pending job's position. Inspect failed or timed-out jobs
before proceeding; a failure placeholder chart is not a successful result.
The CLI does not automatically wait for jobs or pin their charts.

List/get JSON includes `refreshInterval` and `lastRefreshedAt`. Get also includes
each widget's `refreshState`: `status`, `lastAttemptAt`, `lastSuccessAt`, and a
static `errorReason` category. A refresh paused because the dashboard owner has no
credits reports `status: "error"` with `pausedReason: "no_credits"` and a `null`
`errorReason`. A failed attempt preserves the previous successful timestamp. Missing legacy observation fields remain `null`; `lastRefreshedAt`
alone does not prove success. Refreshes run on Teler's normal schedule; the CLI
only reports them.

A dashboard's content (new or reworked charts, filters and analyses) is changed
by asking Teler's analyst with `teler send`, naming the dashboard; `dashboard update
<id> --file <json-file>` changes its settings. `dashboard delete <id> --yes` deletes
one and `dashboard move <id> --file <json-file>` (`{"projectId":"<id>"}`) moves it
to another project.

Agent schedules use real daily, weekly, or monthly recurrence at a UTC time
(`--time-utc`), or at a wall-clock time in an IANA time zone (`--time 09:00
--timezone Europe/Madrid`), which keeps that local time across daylight-saving changes.
They require a ready Agent and membership in the organization; the same setup,
approval and quota rules as in the web app apply.

```sh
teler schedule create --agent <agent-id> --org <org-id> \
  --frequency daily --time-utc 09:00 --json
teler schedule create --agent <agent-id> --frequency daily \
  --time 09:00 --timezone Europe/Madrid --json
teler schedule list --org <org-id> --json
teler schedule update <schedule-id> --frequency weekly --day-of-week 1 --time-utc 09:00 --json
teler schedule history <schedule-id> --json
teler schedule pause <schedule-id> --json
teler schedule resume <schedule-id> --json
teler schedule delete <schedule-id> --yes --json
```

Weekly create requires `--day-of-week 0..6` (Sunday is `0`); monthly create
requires `--day-of-month 1..31`. Create/update accept `--prompt`, `--clear-prompt`,
and `--delivery chat|email`. Update changes only the supplied fields: `--timezone`
alone keeps the schedule's time in the new zone, and `--time-utc` cannot be mixed with
`--time` or `--timezone`. History
returns at most ten occurrences with `scheduledFor`, dispatch `status`, linked
`agentRunId`/`agentRunStatus`, `chatId`, and `taskId`/`taskStatus`. A successful
dispatch can still have a running or failed Agent task: `agentRunOutcome`
(`success`, `limited`, `failed` or `cancelled`) says how its run ended and
`agentRunReason` why it did not succeed (such as `needs_capability`). A skipped or
failed occurrence has a `reason` (such as `no_credits` or
`no_free_automatic_start`). Each row's `reasonText` says the same in a sentence,
and plain output ends a row with it: why it was skipped, or that it started but
didn't finish and why. These keys need a server that returns them; with an older
one they are `null` and `reasonText` says what it can. Missing historical links
remain `null`; error text and stored prompts are excluded from CLI schedule JSON.

`schedule list` also lists an Agent's event starts, which start a run without a
time: its table updating (`table_update`), another Agent finishing
(`agent_finished`), or an alert opening on an Agent or a File (`alert_opened`,
with `startAlert` naming it). `update`, `pause`, `resume` and `approve` take
their IDs too. A table start whose table no longer exists says why, in
`startTable.gone` and in words: `deleted` (it won't run until its table is
chosen again) or `replaced` (a Replace upload is still loading; the start moves
to the new file's table by itself). It needs a server that returns the key;
with an older one it is absent. A start of a kind this version does not know yet is left out of
the list; `teler update` shows it.

Tokens remain bound to their granted organizations on collection, mutation,
widget, and history routes. Pause, archive and delete provide ordinary cleanup.

## Posts and sharing

```sh
teler post list --json                                  # page with --cursor <nextCursor>
teler post get <post-id> --json
teler post create --file post.json --json                         # the file names its chat
teler post create --file post.json --project <id|slug> --json   # in a new private chat
teler dashboard create-post <dashboard-id> --json
teler post comments <post-id> --json
teler post delete <post-id> --yes --json
```

`post.json` holds the chat the post comes from, its Markdown and the charts and
files it shows (`artifactIds`): `{"chatId":"<chat-id>","title":"Q3 revenue","content":"…","artifactIds":["<artifact-id>"]}`.
With `page` instead of `content` it is a page you designed. `teler schema post.create` gives
the JSON Schema of the file and the rules of a page: its elements, colours, sizes, charts and limits.

A post always belongs to a chat, and shows charts of that chat. The short way to write one
yourself, without asking Teler's analyst:

```sh
teler chat create --project <id|slug> --title "Q3 revenue" --json    # a private, empty chat
teler artifact create --chat <chat-id> --project <id|slug> --file chart.json \
  --max-credits <amount> --idempotency-key <key> --wait --json       # once for each chart
teler post create --file post.json --json                            # with that chat as chatId
```

Making the chat costs no credits. For a post without charts, leave `chatId` out and give
`post create` the project: it makes the private chat itself, named after the post, and the answer
names it in `createdChat`. If the post is then refused, the error says which empty chat is left and
how to remove it. If the answer is lost (`POST_UNCERTAIN`), it says where to look for the post first. Deleting the chat later deletes its posts too.

`post generate <id> --file <json-file>` has Teler's agent draft a post's content.
`post translate <id> --languages fr,de` has Teler translate your own post's saved text
into other languages: `en`, `ca`, `es`, `fr`, `it`, `de` or `pt`, up to six at a time.
It reports each language as translated, failed with a code (`INSUFFICIENT_CREDITS` or
`TRANSLATION_FAILED`), already in that language (the text was read, and that language is
now the post's main one) or skipped (the post's main language, at no cost). It exits
non-zero when a language failed and none was translated. Each language costs credits; translating a
language again replaces its earlier translation, hand edits included. `post get <id>
--include metadata` shows every translation and whether it is out of date. This needs a
server that translates posts; older servers refuse it.
Posts also have `move`, `visibility`, `artifact`, `document`, `comment`,
`delete-comment`, `mark-comments-seen`, `react`, `unreact`, `hide` and `unhide`;
`teler schema post.<action>` shows each one's usage.

### Change a post's page

A post is a designed page. Read it, change it and send it back:

```sh
teler post page <post-id> --output page.html --json     # its "revision" goes in the update
jq -n --rawfile page page.html --arg revision "<revision>" \
  '{page: $page, expectedRevision: $revision}' > update.json
teler post update <post-id> --file update.json --json
teler post pages <post-id>                              # the versions Teler keeps, newest first
teler post page <post-id> 3 --output version-3.html
teler post restore-page <post-id> 3 --yes               # version 3 again, as the newest
teler post duplicate <post-id> --title "Q4 revenue"     # a private copy to try things on
```

These commands are for the post's author.

- `post page` gives the page as one piece of HTML: its CSS in a `<style>`, each chart as
  `<figure data-artifact="…">` and, on slides, the speaker notes in `<aside data-notes>`. That is
  the form `page` takes in `post create` and `post update`. The `page` that `post get` shows is
  the stored form, with the CSS and the notes apart: sending its `html` back loses them, or is
  refused.
- `expectedRevision` keeps you from overwriting a newer change: if the post changed since you
  read it, the update is refused (`CONFLICT`). New Markdown `content` for a designed page is
  refused too (`POST_IS_PAGE`), since it would lose the design.
- `teler post check <post-id> --page page.html` checks a page for your post and lists what to change
  if Teler refuses it, without saving anything. The update can still be refused for something else,
  such as a post that changed since or more than 50 charts with those it already has. It needs a server that offers it to the CLI. A new
  post has no ID to check against, but a page that `post create` refuses is not saved either.
- When Teler can't use a page it saves nothing (`INVALID_PAGE`), and the CLI prints each issue: what
  to change and where. `--json` errors have them in `issues`, as `code`, `message` and `path`.
- `post pages` lists up to 30 versions; older ones are not kept. Restoring one writes it again as
  the newest, which the post's readers see at once, so it needs `--yes`; the page it replaces stays
  in the list. `--revision` refuses if the post changed since you read it.
- A copy has the page, charts, style and translations, and those Files you can still attach. It
  counts toward your plan's posts of the month. `--idempotency-key` makes a retry safe; without
  one the CLI makes its own and names it if the answer is lost.

The style is what gives a page its colours and fonts:

```sh
teler post style <post-id>                              # what it wears, and the style Files you can use
teler post set-style <post-id> --style-file <doc-id>    # or --organization, or --plain for none
teler post set-style <post-id> --css-file brand.css --name "Brand 2027"
```

`--css-file` saves the CSS as a style File of yours and puts it on the post. When the post wears its
own style, and that is a personal style File of yours, the same name changes that File; in every
other case Teler makes a new one. A post keeps the CSS as it was when you chose it: after a change
to the File, choose it again. CSS a post cannot use changes nothing and exits 1, with the issues.

### Save a post as a PDF

```sh
teler post export <post-id> --output post.pdf --json
```

Teler makes the PDF of any post you can open, and the CLI saves it as a new file: this form never
replaces one. It can take over a minute, and Teler makes one at a time: `PDF_RENDERER_BUSY` means to
try again shortly. `--timezone` sets the zone of the dates (this computer's by default) and
`--language` the language of the PDF's own words; it prints the post's main text, not a
translation. Pictures linked from other websites are left out. With `--file <html-request.json>`,
the PDF is made from the HTML in that file instead, and overwrites an existing `--output` file.

Copies, pages, styles and PDFs need a server that offers them to the CLI; with an older one these
commands fail with `CLI_NOT_ALLOWED`.

### Share a dashboard

Dashboards are shared with people in the organization, or through public links:

```sh
teler dashboard visibility <dashboard-id> --file visibility.json --json   # {"visibility":"organization"}
teler dashboard share <dashboard-id> --file share.json --json             # {"email":"<email>","permission":"view"}
teler dashboard shares <dashboard-id> --json
teler dashboard unshare <dashboard-id> <share-id> --yes --json
teler dashboard public-links <dashboard-id> --json
teler dashboard activity <dashboard-id> --json
```

`create-public-link` and `revoke-public-link <id> <link-id> --yes` manage public
links; some organizations turn them off, and Teler refuses the request.

## Code Files and File schedules

Code that worked in `teler run python` can run in Teler on a schedule as a code
File: a Python script that Teler's sandbox runs with only its declared inputs,
writing JSON results that your team opens in Teler. These commands need a server
that supports code Files, and a paid plan to run code; older servers refuse them.

A code File reads its parameters and inputs, and saves each output slot, through
`teler.job`:

```python
import json
import joblib, io
import teler.job

params = teler.job.context()["parameters"]
sales = json.loads(teler.job.load_input_bytes("sales"))          # a table: a list of rows
model = joblib.load(io.BytesIO(teler.job.load_input_bytes("model")))  # a model File
teler.job.save_json("result", {"forecast": model.predict(...).tolist()})
```

```sh
# Save the script; an input is <name>=<table-ref> (read in --project) or <name>=file:<file-id>.
teler files save-code score.py --to /personal/jobs/score.py --project <project-id> \
  --input sales=<table-ref> --input model=file:<model-file-id> --json
# Run it once now; this also records what it reads and writes for its schedule.
teler files run <file-id> --project <project-id> --input sales=<table-ref> \
  --input model=file:<model-file-id> --output result --params '{"horizon":4}' \
  --max-credits 2 --idempotency-key score-test-0001 --wait --json
# Schedule it (it starts paused), read the quote, approve a monthly cap.
teler schedule file create <file-id> --frequency daily --time 06:00 --timezone Europe/Madrid \
  --idempotency-key score-daily-0001 --json
teler schedule file quote <schedule-id> --json
teler schedule file approve <schedule-id> --revision <n> --monthly-credits 20 --yes --json
teler schedule file runs <schedule-id> --json
teler schedule file latest <schedule-id> --json
teler schedule file latest <schedule-id> --slot result --output result.json
teler files result <code-run-id> --json
```

`schedule file latest` reads the newest occurrence that started a run, whether
it succeeded or not, and its outputs with their contracts: a dataset's columns,
rows and time coverage, a model's framework, features and output, or a JSON
value. `--json` returns each output's contract; `--slot` with `--output <file>`
saves one to a new file. `files runs` lists your code runs, and
`files output <run-id> <slot>` prints one JSON output or, with `--output`, saves
any output, including a model's bytes. Outputs are readable by the person who
ran or scheduled the File.

`files run` charges at most `--max-credits`. Keep the run ID from its receipt:
repeating an `--idempotency-key` is refused (`RETRY_CONFLICT`) rather than run
twice, so a lost answer can hide a run that is already going.

`files save-code --file <file-id>` saves a new version of the same File. A
schedule keeps the version it was made with until `teler schedule file re-pin`,
which ends its approved spend: quote and approve it again. Without `--output`,
`files run` and `schedule file create` repeat your own last run of the File's
current version, its alert rule included. With several outputs, one must be named
`result`.

A File whose code raises an alert (`teler.job.alert(...)`) alerts by a rule: one
line of up to 280 characters, shown as "Alerts when …". Naming outputs with
`--output` declares the run anew, so pass the rule with it:
`--alert-rule "<rule>"`. Without it the CLI refuses (`ALERT_RULE_REQUIRED`) when
your last run of the File had a rule, instead of dropping the rule. `schedule
file show` prints the rule a schedule alerts by (`alertRule` in `--json`).

A File schedule starts paused. `quote` shows, for the schedule's current
`revision`, the most one run may hold (`--max-run-minutes`, 1 to 30, sets its run
time), the runs expected in a month and a suggested monthly cap. `approve` needs
`--yes`, the `--revision` you read and your own `--monthly-credits`; it approves
the server's quote for exactly that revision, and Teler refuses it (`STALE_QUOTE`
locally, or `STALE_APPROVAL` / `STALE_REVISION`) when anything moved since. Only the
schedule's owner can approve. Approving starts a schedule that was waiting for it.
Runs past the cap, an organization hold, a lost access or repeated failures stop
or skip occurrences as they do in the web app; `runs` shows each occurrence with
its code run and, for a skipped or failed one, why in a sentence. `--json` keeps
its reason code (such as `SPEND_CAP_REACHED`) in `reason` and adds the sentence as
`reasonText`. That `reason` is the recorded code, unlike `schedule history`'s,
which is the reason key (such as `no_credits`).
A schedule is refused when it is created, resumed or approved while it would be
skipped every time it is due: its plan isn't active, or every automatic start is in
use. The error says the next step.
`pause`, `resume`, `re-pin` and `delete --yes` name the revision they just read,
so a change made meanwhile is refused instead of overwritten. Repeating an
`approve` whose answer was lost reports the approval already in force.

A run of a saved code File does not return its traceback. Debug the same code
with `teler run python` first. A model saved there with `teler.models` becomes a
model File input only where your Agent Access settings allow file changes without
asking; otherwise train the model inside the job from its table inputs.

## Folder sync

Sync keeps analytical inputs fresh with recursive, one-way local → Teler uploads.
It requires an authenticated Teler account and the server's safe sync upload API.
It uploads every format Teler accepts except archives (`.zip`, `.gz` and the like),
which `--dry-run` lists as skipped.

```sh
teler auth login
teler sync ./reports --to /personal/reports
teler sync ./exports --to /organization/exports --org <organization-id>
teler sync ./q3 --to /organization/q3 --org <organization-id> --project <project-id>
teler sync list
teler sync status --json
teler sync pause <registration-id>
teler sync resume <registration-id>
teler sync retry <registration-id> [--failed] [--conflicts]
teler sync ./reports --to /personal/reports --mirror
teler sync confirm-deletes <registration-id> [--count <n>]
teler sync remove <registration-id>
teler sync stop
```

`--project` takes a project's ID or slug; the registration keeps the ID. A `--dry-run` preview
signs in to nothing, so it needs the ID.

The first registration starts one detached daemon for your OS user; subsequent
folders share it. Synced files belong to the organization's default project, or
to the project given with `--project`. Repeating the same folder, origin, account,
organization, destination and project reuses the registration. Relative paths are preserved. Registrations
pin those identities, so switching the active organization cannot redirect work.
An account mismatch or expired login pauses uploads until the matching account
is authenticated again. A temporary failure retries automatically with growing
backoff (up to about four minutes); `sync status --json` shows each waiting
file's `retryAt` and `error` code, and `sync retry <id>` tries them on the next
pass (after any rate limit). A file that failed for good (for example an upload that
was interrupted, or processing that failed) stays failed while its content is
unchanged; `sync retry <id> --failed` uploads such files again. A conflict (the
File in Teler changed since it was synced, or no longer fits the file, such as a
CSV whose columns changed: `SYNC_INCOMPATIBLE_SCHEMA`) is never uploaded over that
File. After you move the File in Teler out of the way (trash, rename or move it),
`sync retry <id> --conflicts` uploads the local file as a new File at its path;
while a File is still there it stays a conflict. The reset file no longer belongs
to its old File, so `--mirror` never trashes that File for it. The command resets
the conflicts itself, so it is refused (`SYNC_WORKER_RUNNING`) while the CLI's sync
worker (its daemon or a `sync --once` run) is running: stop it with `teler sync stop`
first; the command starts the daemon again afterwards. It covers only folders the
CLI syncs: Teler Desktop keeps its folders in its own sync state, which this command
does not see. When
Teler rate-limits uploads (HTTP 429), sync sends no further upload request, not even the
commit of an upload that already started, until its `Retry-After` has passed
(`throttledUntil`), because refused requests count against the limit. Credentials stay in the configured credential store;
no credentials are written into the sync database. An environment token is used
only for the origin selected by that process's `TELER_URL`.

The daemon survives terminal closure, watches folders, and rescans every five
seconds to recover missed events and sleep. Local state and private immutable
pending snapshots live in `$XDG_STATE_HOME/teler/sync` (default
`~/.local/state/teler/sync`). Sync never uploads that directory or the file
credential store, at their configured or default locations. Hashes avoid
reingesting unchanged content. Transient
failures retry with bounded backoff. Pending jobs survive daemon restarts.
`status --json` includes `daemonRunning`, registration status, and per-file state.
A stopped daemon's lease can take up to 30 seconds to expire after a crash.
A worker that loses its lease (for example after stalling for longer than that) writes
nothing more and stops; a `sync --once` run then fails with `SYNC_WORKER_TOOK_OVER`,
and its pending work is kept: run the command again to finish it. The daemon, when it is
the worker that took the lease, finishes it too.

Login services are not installed automatically. After logout/reboot, run any
normal registration command or `sync resume <id>` to start the daemon again.
A supervising application, such as Teler Desktop, sets `TELER_SYNC_DAEMON=managed`
so registration and resume never start a detached daemon; it runs and stops
`teler sync daemon` itself. With `TELER_TOKEN` set, sync uses it for that
origin's folders without opening the OS credential store, so a supervisor can
provide the credential on hosts without one.
A compiled `teler` executable starts its daemon from the same executable.
For your existing service manager use `teler sync daemon` in the foreground;
`teler sync stop` requests and acknowledges a safe stop without deleting registrations; SIGTERM/SIGINT also stop it. Ensure that service has access to the same credential
store and state directory. Detached daemons inherit their launching environment;
restart the daemon when changing `TELER_TOKEN`. File/OS credential store updates
are picked up on each reconciliation.

```sh
# Preview eligible and excluded files without authentication, registration, or writes.
# A folder already synced lists only new and changed files (JSON: `unchanged`).
teler sync ./reports --to /personal/reports --dry-run --json

# Reconcile through processing without starting a daemon (default timeout 120s).
teler sync ./reports --to /personal/reports --once --timeout 300
```

`--once` requires the daemon to be stopped with `teler sync stop` and shares its lock. It waits
out the server's upload rate limit and retry backoffs within the timeout, so a large folder can
take a while: give it a long `--timeout` (up to 3600). A file that fails does not stop the
others: `--once` finishes every file it can, then returns a nonzero exit status for the failures.
It also returns nonzero for pending processing after the timeout; inspect `sync status` and rerun
to continue. The registration is retained. A
normal background registration returns immediately: inspect status to distinguish
pending processing from `ready`. Unsupported, excluded, empty, unstable, and
unreadable files are reported individually.

Without `--mirror`, local deletion, unavailable roots, pause, and removal never delete
remote files; see [Mirroring deletes](#mirroring-deletes).
A file must settle for one second before upload. Changed content is staged and
processed before promotion; failed or partial processing retains the previous
usable remote version. An updated file keeps its identity in Teler. Independent
remote changes and incompatible output shapes
become conflicts. Resolve conflicts deliberately; sync never automatically adopts
a remote revision. Stop tracking with `remove` to discard its pending local
snapshots while leaving uploaded content in Teler.

Uploads in progress use temporary `._teler_sync/` paths in the destination. These
may appear in file listings until the new version is promoted, and count toward
storage quota alongside the previous version. Teler removes abandoned uploads
after a while; a resumed sync starts a fresh upload if its earlier one expired.

### Mirroring deletes

With `--mirror`, deleting a local file moves the File sync wrote for it to the Teler
trash, where it can be restored until the date the server gives. It needs a server that
supports trashing synced files (its `/api/teler-cli/config` returns `syncTrash: true`);
otherwise `--mirror` is refused and nothing is registered. The setting is stored on the
registration, not part of its identity: rerunning the plain command keeps it, and
`--no-mirror` turns it off. Mirror is not retroactive: it only trashes files a scan saw
present after it was turned on.

Mirror is careful about what counts as deleted:

- Excluded, ignored, skipped or unreadable files, and every file under a skipped folder,
  are never trashed. A file deleted while it was excluded or under a skipped folder stays
  in Teler: after an exclusion is lifted, mirror trashes a file only once a scan has seen it
  present again. An empty root counts as unavailable (`root-unavailable`), never as
  everything deleted, so an unmounted drive trashes nothing.
- A file is trashed only when it is still missing in a scan at least two minutes after the
  first scan that missed it, and deletes run after that pass's uploads. A file that comes
  back first is kept, and each delete checks the local path again right before trashing, so
  a file restored while the pass uploads is kept too. A rename trashes the old name and uploads the new one; folders left
  empty in Teler stay.
- Mass deletes are held: when more files would be trashed in an hour than a quarter of the
  folder's synced files (at least 2, at most 10), or every synced file would go, nothing
  is trashed and the registration shows `trash-held` with the held count; `sync list`
  prints the held paths. `teler sync confirm-deletes <id>` approves the deletes held then
  and prints their paths; later ones are checked again. With `--count <n>` it approves
  only when exactly `n` deletes are held, and otherwise refuses and approves nothing, so it
  approves no more than was reviewed.

Per-file states in `sync status`: `trash-pending` (waiting for the second scan),
`trash-held` (waiting for confirmation), `trash-held-in-use` (Teler keeps the File while it
is shared or used, for example by an Agent, dashboard or schedule; the reasons are listed,
and it is checked again after an hour), `local-missing-remote-changed` (the File changed in
Teler since it was synced: a conflict that is never trashed automatically),
`trash-refused` (the File is not one this sync may trash; `sync retry <id>` tries it
again, for example after access changed) and `trash-retrying` (a temporary
failure or rate limit; retried with backoff, never read as gone). A trashed File leaves the
sync state. A File trashed in the app is not uploaded again while its local file is
unchanged. `--dry-run --mirror` lists what the folder's mirror would trash (`trash`) or
hold (`held`) from its existing registration, without calling Teler or changing the sync
state; without a registration it lists none. With `--mirror`, `--once`
waits for that second scan of a deleted file, so give it a `--timeout` above two minutes.

Default exclusions include `.git`, dependency/build directories, `.ssh`, `.aws`,
`.codex`, `.agents`, `.env*`, private keys, credential JSON, and temporary files.
Symlinks are skipped. Add a root `.telerignore` with one glob per line:

```text
# Private exports
private/**
*.backup.csv
scratch/
```

Patterns match relative paths; patterns without `/` also match path components.
Blank lines and `#` comments are ignored. Negation (`!`) and nested ignore files
are not supported. An unreadable or symlinked ignore file stops the scan.
Review `--dry-run` before registering sensitive folders; default exclusions are
not a complete secret detector.

Supported candidates include CSV/TSV, Excel/ODS, JSON/JSONL/NDJSON, text/Markdown,
PDF, DOCX, HTML/RTF, and PNG/JPEG/WebP; server support and quotas are authoritative.
Archives are excluded in this first iteration. Deleting a local file changes nothing in
Teler unless the folder uses `--mirror`. There is no downloading or two-way conflict
resolution.

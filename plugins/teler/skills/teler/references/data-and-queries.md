# Data and queries

## Find data

Every `--project` takes a project's ID or its slug; `teler project list --json` shows both.

```sh
teler project list --json
teler data list --project <project-id> --query sales --limit 50 --json
teler data describe <table-ref> --project <project-id> --json
```

- `data list` returns a project's tables with whether each can be queried and where it came
  from. It pages with `--offset <nextOffset>`, or reads every page with `--all`.
  `--source-type document` keeps tables from uploaded Files, `--source-type connector` synced ones.
- Use each table's `ref` exactly as `data list` returns it, in SQL and Python alike.
- `data describe` lists a table's columns, also paged.

## Connections

```sh
teler connector list --json
teler connector create --type postgres --name <name> --host <host> --database <db> \
  --username <user> --password-file <path>
teler connector discover <connector-id> --json
teler connector select <connector-id> <table>...
teler connector sync <connector-id>
```

- Types: `postgres`, `mysql`, `sql_server` (or `--connection-string-file`) and `holded`
  (`--api-key-file`). Other sources are set up in the Teler app.
- Never put a secret on the command line or in a file you write for the person: ask them for the
  path of a file only they can read, or pipe it with `-`.
- `--check-only` tests credentials and saves nothing. A new connection is only the person's
  unless `--share-with-org`.
- `select` adds tables, keeping the ones chosen; `deselect <id> <table>... --yes` removes tables
  and their synced rows: ask first.
- `connector schemas <id> [--set a,b]` chooses schemas; `show` gives status, last sync and tables;
  `update` renames, sets `--frequency`, `--live-data`/`--no-live-data` or `--pause`/`--resume`.
- Databases can sync `--frequency every_10_minutes`. `--live-data` (PostgreSQL) also reads the rows
  added since the last sync, from the person's database. Use both: past ~200,000 new rows between
  syncs, only the copy is read. Say first that on-change dashboards and Agents may cost more.
- `--data-mode direct` (PostgreSQL, only on `create`, permanent) keeps no copy: every read runs on
  the person's database. Ask which mode they want.
- One PostgreSQL table can differ: `select ... --reading copy|live|direct` when adding it,
  `connector reading <id> <table> <way>` later. To or from `direct` needs `--yes`: first show the
  person its refusal. Changing the connection's live data resets its tables' own copy/live choices.
- `connector access <id>` shows who may use it; `--scope org|private`, `--add`/`--remove <user-id>`
  change it. Sharing with the whole organization or making it private needs `--yes`: ask the
  person first.

## Query with SQL

```sh
teler data query --file query.sql --project <project-id> --row-limit 100 \
  --max-credits 1 --idempotency-key <key> --wait --json
```

- One `SELECT` per file. Up to `--row-limit` rows come back (at most 1000), with `truncated`
  when there were more: aggregate in SQL rather than paging rows out.
- It is a run like any other: credits, idempotency key, receipts and failures work as in
  [runs and code Files](runs-and-code-files.md).
- Each run without `--chat <chat-id>` creates a chat. Reuse one chat for related runs in the
  same project.
- Where Agent Access asks before reading rows, a query is refused with
  `CAPABILITY_APPROVAL_REQUIRED`: submit it again with `--capabilities tables.rows.read`, and the
  person approves it ([changes that need approval](runs-and-code-files.md#changes-that-need-approval)).

## Teler Files

Teler Files is the organization's file space, under `/personal/…` and `/organization/…`.

```sh
teler files list --path /organization --json
teler files list --path /organization --recursive --json
teler files search "churn definition" --json
teler files read /organization/notes/metrics.md --json
teler files write /personal/notes/summary.md "<text>" --json
teler files mkdir /personal/notes --json
teler files move <from> <to> --json
teler files copy <from> <to> --json
teler files delete /personal/notes/summary.md --yes --json
teler files trash --json
teler files restore <file-id> --json
```

`files read` returns a document's text. A table File (a spreadsheet or saved table) has rows
instead: read it with `data list --query <name>`, then `data describe` or `data query`.

`files list` shows one folder level at a time, with `--limit`/`--offset`. `--recursive` returns every
file under `--path` as one flat `{ files, count }` list (no `--limit` or `--offset`); on
`FILES_WALK_TOO_LARGE` list a narrower `--path`.

Writing, moving, copying and deleting change the person's files: do it only when asked. Their
Agent Access policy decides what may change without asking. `delete` moves a File to the trash
and answers `recoverableUntil`; tell the person, and that `teler files restore <file-id>` brings
it back. The CLI never deletes permanently or deletes a folder: those stay in the Teler app.

## Bring data in

```sh
teler upload ./sales.csv --wait --timeout 120 --json
teler upload status <job-id> --wait --json
teler upload list --json
```

An upload is processed into tables or documents. It is the person's own unless you pass
`--scope organization` (do that only when asked); `--to <folder>` picks a folder in that scope
and `--project <id|slug>` a project. The first NDJSON record has the `jobId`; if waiting times out,
keep it and continue with `upload status`.

`teler sync <folder> --to <remote-path>` keeps uploading a local folder in the background
(one way, local to Teler; it never deletes remote files unless the person asks for `--mirror`,
which moves the Files of deleted local files to the Teler trash). Preview first with
`--dry-run --json`, and never point it at a folder with secrets.
`sync list|status|pause|resume|retry|remove|stop` manage it; `sync confirm-deletes <id> --count <n>` approves
the deletes mirror held, only when the person confirms them (`n` is the held count they reviewed in `sync list`). Supported types include CSV/TSV, Excel/ODS, JSON/JSONL, text and Markdown, PDF,
DOCX, HTML and images.

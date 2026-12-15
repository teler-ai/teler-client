# Agents and chats

## Ask Teler's analyst

Teler's analyst agent knows the organization's data, writes and runs its own queries and code,
and makes charts, dashboards and posts. Ask it when a question needs exploring rather than one
query you can write yourself.

```sh
teler send --new --wait --json "Which regions grew fastest last quarter?"
teler send --chat <chat-id> --wait --json "Break that down by product."
```

- `--wait --json` streams NDJSON. `task.update` events carry partial text; the `task.result`
  event holds the final answer, which replaces the streamed text (do not append it).
- `--model-set lite|pro` picks a lighter or stronger model set; `--title` names a new chat, and
  `--project <project-id-or-slug>` starts it in that project (the default project otherwise).
- `teler steer <chat-id> "<guidance>"` adds guidance to a turn that is still running.
- `teler task watch <chat-id> <task-id> --json` follows a turn you started earlier.

## Approvals

A turn can stop to ask permission (state `awaiting_approval`). Ask the person, then answer
with their decision (a saved Agent run's step is answered in Teler, not here):

```sh
teler approval respond <chat-id> <approval-id> --allow --wait --json   # or --deny
```

## Chats

```sh
teler chat list --json
teler chat show <chat-id> --json
teler chat artifacts <chat-id> --json
teler chat seen <chat-id> --json
teler chat archive <chat-id> --json       # out of lists; chat show still opens it
teler chat delete <chat-id> --yes --json   # permanent: cannot be undone
```

Runs and `send --new` each create a chat. Reuse one with `--chat`, and delete the ones you made
and no longer need. Archive instead when the person may want it back: the CLI cannot unarchive.

## What is running

```sh
teler status --json                 # running chats and Agent runs, unseen results, notifications
teler watch --json --timeout 600    # NDJSON: chat.started|finished, agent_run.started|finished, notification
teler notifications --json
teler agent runs --active --json
```

A `waiting` run paused for its owner's or an admin's OK, which they give in Teler: tell them;
never retry it or use `allow-and-rerun` to get past the wait.

## Teler Agents

A Teler Agent is a saved set of instructions Teler runs on demand or on a schedule.

```sh
teler agent list --json
teler agent get <agent-id> --json
teler agent create --name weekly-sales --label "Weekly sales" --content-file agent.md --json
teler agent update <agent-id> --content-file agent.md --json
teler agent delete <agent-id> --yes --json
```

`create` and `update` also take `--description`, `--model-set lite|pro`,
`--output none|private_post`, `--capabilities <capability,...>` and, for create,
`--scope personal|organization`.

For its owner, `agent get` may include `tests`: whether a new version waits (`versionWaiting`),
the newest round's counts, and `targetPath`, where they decide in Teler.

```sh
teler agent run <agent-id> --idempotency-key <key> --json      # now; costs credits as in the app
teler agent spend-cap <agent-id> --monthly-credits 50 --yes --json   # File schedule spend it may approve
teler agent allow-and-rerun <run-id> --json               # allow what a scheduled run skipped, rerun
teler agent apply-skipped <run-id> <n> --json             # apply alert recipients a run kept
```

```sh
teler agent archived --json                  # deleted Agents, with restore-until
teler agent restore <agent-id> --json        # its schedules stay paused
teler agent delete-permanently <agent-id> --json   # preview and fingerprint only
```

`delete-permanently <agent-id> --confirm <fingerprint>` is irreversible: show the person the
preview first and add it only after they say yes. All three take `--project <id|slug>`.

A scheduled run skips what asks first when nobody is there; `teler agent runs --json` lists it
in `skippedActions` (`<n>` is its place, from 0) and `askSkipped`. Allowing, applying and caps
act for the person: do them when they ask. A spend cap lets the Agent approve spend for them, so
it also needs the amount: tell them the monthly credits and add `--yes` only after they say yes to
it in the conversation.

`agent run` sees no project's tables without `--project <project-id-or-slug>`. After it reads
data, a run started this way skips what would need someone's approval, saving included
(`skippedActions` reason `untrusted`), because what it read could steer it. After a read, only the
Agent's scheduled runs may still create or update Files and tables, as approved for the schedule;
for anything else, ask in a chat.

Schedule a ready Agent at a UTC time (`--time-utc`), or at a local time with `--time <HH:MM>
--timezone <IANA zone>`:

```sh
teler schedule create --agent <agent-id> --frequency weekly --day-of-week 1 --time-utc 09:00 --json
teler schedule list --json
teler schedule history <schedule-id> --json
teler schedule update <schedule-id> --time 10:00 --timezone Europe/Madrid --json
teler schedule pause <schedule-id> --json
teler schedule resume <schedule-id> --json
teler schedule delete <schedule-id> --yes --json
```

`create` and `update` take `--prompt "<text>"` and `--delivery chat|email`. A schedule whose
runs need permissions waits for `teler schedule approve <schedule-id> --approve <capability,...>`.
`schedule list` also shows event starts (a table updating, another Agent finishing, an alert
opening on an Agent or a File); `update`, `pause`, `resume` and `approve` take their IDs.
A table start's `startTable.gone` says its table no longer exists: `deleted` means it won't run
until the person chooses a table again in Teler; `replaced` means a Replace upload is still
loading, and the start moves to the new file's table by itself.
In `history`, a skipped row has a `reason` (such as `no_credits`), and a started row's
`agentRunOutcome` (`limited`, `failed`, `cancelled`) and `agentRunReason` say its run didn't
finish and why (such as `needs_capability`). Tell the person each row's `reasonText`, not the code.

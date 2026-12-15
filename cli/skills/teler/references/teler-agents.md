# Teler Agents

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

```sh
teler agent enable|disable <agent-id> [--org-wide] --json   # for you; --org-wide is for admins
teler agent run-cap <agent-id> --monthly-credits 100 --yes --json   # credits its runs may use a month
teler agent versions <agent-id> --json
teler agent restore-version <agent-id> <revision> --json
teler agent tests <agent-id> --json            # examples, waiting version, rounds, next round's cost
teler agent tests add-run <agent-id> <run-id> --json
teler agent tests run <agent-id> [--waiting] --yes --json   # costs credits
teler agent tests make-live <agent-id> --reason "<why>" --yes --json
teler agent approvals|sends <agent-id> --json  # read only: change them in the app
```

A run cap, a test round, a test limit and Make live act for the person: tell them the credits or
what goes live, and add `--yes` only after they say yes. Widening approvals or recipients, a
start address and accepting a starter schedule stay in the app.

For its owner, `agent get` may include `tests`: whether a new version waits (`versionWaiting`),
the newest round's counts, and `targetPath`, where they decide in Teler.

```sh
teler agent run <agent-id> --wait --json      # now, to its result; costs credits
teler agent run-show|run-cancel|run-post <run-id> --json   # follow, stop, post a run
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

Without `--idempotency-key`, `agent run` makes one; after a lost answer, retry with the key it
names. A script that retries by itself passes its own key.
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

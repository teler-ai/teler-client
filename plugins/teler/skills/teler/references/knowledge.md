# Knowledge: entries and memories

Teler's analyst also reads the person's Knowledge entries (how to do a kind of task; the
`skill` commands) and memories (facts and preferences). Add one only when the person asks.

```sh
teler skill list --json
teler skill create --name <slug> --label "<label>" --description "<when to use it>" --content-file entry.md --json
teler memory list --json
teler memory create --name <slug> --label "<label>" --description "<what it is>" \
  --content-file memory.md --type preference --json   # or domain, feedback, reference
```

`update` and `delete <id> --yes` work on both.

## Project entries

A project can have its own Knowledge entries. Add `--project <id|slug>` to any `skill`
command to work on them; `create --project` shares the entry with the project
(`--scope personal` keeps it the person's own, in that project). The CLI fails with
`PROJECT_SKILLS_UNSUPPORTED` when the server is too old for project entries.

## Pulling into coding-agent skills

`teler skill pull --project <id|slug>` copies the project's approved entries into this
folder's `.claude/skills` and `.agents/skills` (`--claude`, `--codex`, or `--dir <path>`)
as `teler-<project>-<name>` skills. Run it only when the person asks: pulled entries
become instructions for coding agents, so show the person each entry's author, approver
and revision that it prints, and use `--check` first inside a repository. It never
replaces or removes a folder it did not write; `--force` replaces only its own copies
the person changed. It skips entries with shell commands Claude Code would run
(`` !` ``). It does not sync by itself.

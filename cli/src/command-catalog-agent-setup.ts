import { command, type CliCommand } from './command-entry'

/** An Agent's settings and Tests, as its owner changes them on the Agent page, for `teler schema`. */
export const AGENT_SETUP_COMMANDS: readonly CliCommand[] = [
  command(
    'agent.enable',
    'agent enable <agent-id> [--org-wide] [--json]',
    'Turn a Teler Agent on for you, or with --org-wide for everyone in the organization (admins). A starter schedule it proposes is accepted in the app.'
  ),
  command(
    'agent.disable',
    'agent disable <agent-id> [--org-wide] [--json]',
    'Turn a Teler Agent off for you, or with --org-wide for everyone in the organization (admins).'
  ),
  command(
    'agent.run-cap',
    'agent run-cap <agent-id> [--monthly-credits <1-1000000> --yes | --none --yes] [--json]',
    "Read or set the most credits an Agent's runs may use a month; a change needs --yes."
  ),
  command(
    'agent.versions',
    'agent versions <agent-id> [--json]',
    "List an Agent's recorded versions, newest first: revision, when, how it was saved, by whom and what changed."
  ),
  command(
    'agent.restore-version',
    'agent restore-version <agent-id> <revision> [--json]',
    "Make an earlier version the Agent's definition again, as Restore in History does. An Agent with tests saves it as a version that waits for them."
  ),
  command(
    'agent.tests',
    'agent tests <agent-id> [--org <id>] [--json]',
    "Show an Agent's Tests: its examples, the version waiting for them, recent rounds, the test limit and the next round's expected cost."
  ),
  command(
    'agent.tests.add-run',
    'agent tests add-run <agent-id> <run-id> [--name <text>] [--org <id>] [--json]',
    'Add a finished run of the Agent as a test example, as Add as example does.'
  ),
  command(
    'agent.tests.run',
    'agent tests run <agent-id> [--waiting] [--example <id>] [--retry-errors] --yes [--org <id>] [--json]',
    'Run the tests on the live version, or with --waiting on the version waiting for them. Costs credits: --yes once the person agrees.'
  ),
  command(
    'agent.tests.limit',
    'agent tests limit <agent-id> --credits <1-2000> --yes [--org <id>] [--json]',
    'Set the most credits one test round may use.'
  ),
  command(
    'agent.tests.make-live',
    'agent tests make-live <agent-id> --reason <text> --yes [--org <id>] [--json]',
    'Make the waiting version live without passing its tests, with the reason History keeps.'
  ),
  command(
    'agent.tests.discard',
    'agent tests discard <agent-id> [--org <id>] [--json]',
    'Discard the version waiting for its tests; the live version stays.'
  ),
  command(
    'agent.approvals',
    'agent approvals <agent-id> [--json]',
    "Show how long an Agent's runs wait for an approval and what it is always allowed. Changing them stays in the app."
  ),
  command(
    'agent.sends',
    'agent sends <agent-id> [--json]',
    'Show where an Agent posts and who it emails outside Teler. Changing them stays in the app.'
  ),
]

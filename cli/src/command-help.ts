import { CLI_COMMANDS } from './command-catalog'
import type { CliCommand } from './command-entry'
import { UsageError } from './errors'

/** `-h` can also be the value of an option before it (`--title -h`), and no value starts with `--`. */
const asksHelp = (argument: string, index: number, all: readonly string[]) =>
  argument === '--help' ||
  (argument === '-h' && !all.slice(0, index).some((earlier) => earlier.startsWith('--')))

/**
 * The words a request for help names (`teler help post create`, `teler post create <x> --help`),
 * empty for all of it; undefined when the arguments ask for none.
 */
export function helpWords(args: readonly string[]): string[] | undefined {
  const isHelp = args[0] === 'help'
  if (args.length > 0 && !isHelp && !args.some(asksHelp)) return undefined
  const named = (isHelp ? args.slice(1) : [...args]).filter(
    (argument) => argument !== '--help' && argument !== '-h'
  )
  const end = named.findIndex((argument) => argument.startsWith('-'))
  return end < 0 ? named : named.slice(0, end)
}

/** The command those words start with, or every command of the group they name; all without words. */
function commandsNamed(words: readonly string[]): readonly CliCommand[] {
  if (words.length === 0) return CLI_COMMANDS
  for (let count = words.length; count > 0; count--) {
    const name = words.slice(0, count).join('.')
    // `members list` is `members [list]`: a word its usage may leave out.
    const alias = `teler ${words.slice(0, count - 1).join(' ')} [${words[count - 1]}]`
    const same = CLI_COMMANDS.filter(({ usage }) => `${usage} `.startsWith(`${alias} `))
    if (same.length > 0) return same
    const found = CLI_COMMANDS.filter(
      (entry) => entry.name === name || entry.name.startsWith(`${name}.`)
    )
    if (found.length > 0) return found
  }
  throw new UsageError('Unknown command. Run `teler --help`.')
}

/** Help for a part of the CLI, from the same list as `teler schema`. */
export function commandHelp(words: readonly string[], json: boolean): string {
  const commands = commandsNamed(words)
  if (json) {
    const listed = commands.map(({ name, description, usage }) => ({ name, description, usage }))
    return `${JSON.stringify({ commands: listed })}\n`
  }
  return commands
    .map(
      ({ name, usage, description, fileSchema }) =>
        `${usage}\n  ${description}\n` +
        (fileSchema ? `  \`teler schema ${name}\` shows the JSON of its file.\n` : '')
    )
    .join('')
}

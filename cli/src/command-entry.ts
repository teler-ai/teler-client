/** One `teler` command as `teler schema` describes it. */
export interface CliCommand {
  name: string
  usage: string
  description: string
  /** The command-line flag or argument each input-schema field comes from. */
  flags?: Readonly<Record<string, string>>
  inputSchema?: object
  /** The JSON of its `--file`, for a command that reads one. */
  fileSchema?: object
  /** What the HTML page of a post has to keep to. */
  pageRules?: readonly string[]
}

export function command(
  name: string,
  usage: string,
  description: string,
  typed: Partial<CliCommand> = {}
): CliCommand {
  return { name, usage: `teler ${usage}`, description, ...typed }
}

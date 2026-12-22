import { readFile, stat } from 'node:fs/promises'
import { CommandError } from './errors'

/** Where a secret comes from when its option says `-`. */
export type ReadStdin = () => Promise<string>

const NOT_PRIVATE =
  'Keep the secret in a file only you can read (chmod 600), or pass - to read it from standard input.'

/**
 * A connection's secret (a password, an API key, a connection string) from a file only its owner
 * can read, or from standard input with `-`. Never from the command line, where other programs
 * and the shell history could read it. One trailing line break is dropped; nothing here prints or
 * quotes the secret or the file's content.
 */
export async function readSecret(
  option: string,
  path: string,
  readStdin: ReadStdin = () => Bun.stdin.text()
): Promise<string> {
  let raw: string
  if (path === '-') {
    raw = await readStdin()
  } else {
    try {
      const metadata = await stat(path)
      if (process.platform !== 'win32' && (metadata.mode & 0o077) !== 0) {
        throw new CommandError(
          'SECRET_FILE_NOT_PRIVATE',
          `${option}: other users of this computer can read that file.`,
          NOT_PRIVATE
        )
      }
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (error instanceof CommandError) throw error
      throw new CommandError('SECRET_FILE_UNREADABLE', `${option}: cannot read that file.`)
    }
  }
  const secret = raw.replace(/\r?\n$/, '')
  if (secret.length === 0) throw new CommandError('SECRET_EMPTY', `${option}: the secret is empty.`)
  return secret
}

import { describe, expect, it } from 'bun:test'
import { CLI_COMMANDS } from '../src/command-catalog'
import { main } from '../src/index'
import { USAGE } from '../src/usage'
import { helpWords } from '../src/command-help'

async function help(...args: string[]) {
  let stdout = ''
  let stderr = ''
  const exitCode = await main(args, {
    env: {},
    fetch: async () => {
      throw new Error('help must not use the network')
    },
    createStore: () => {
      throw new Error('help must not read the sign-in')
    },
    writeOut: (text) => void (stdout += text),
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, stdout, stderr }
}

const usageLines = (text: string) => text.split('\n').filter((line) => line.startsWith('teler '))

describe('help for one part of the CLI', () => {
  it('shows only that group, however it is asked', async () => {
    const posts = CLI_COMMANDS.filter(({ name }) => name.startsWith('post.'))
    for (const args of [
      ['help', 'post'],
      ['post', '--help'],
      ['post', '-h'],
      ['--help', 'post'],
    ]) {
      const { exitCode, stdout, stderr } = await help(...args)
      expect([exitCode, stderr]).toEqual([0, ''])
      expect(usageLines(stdout)).toEqual(posts.map(({ usage }) => usage))
    }
  })

  it('shows one command, also after its arguments', async () => {
    const [entry] = CLI_COMMANDS.filter(({ name }) => name === 'chat.delete')
    for (const args of [
      ['help', 'chat', 'delete'],
      ['chat', 'delete', '--help'],
      ['chat', 'delete', 'chat_x', '--yes', '--help'],
    ])
      expect((await help(...args)).stdout).toBe(`${entry?.usage}\n  ${entry?.description}\n`)
    expect(usageLines((await help('agent', 'tests', '--help')).stdout)).toHaveLength(4)
    expect(usageLines((await help('send', '--help')).stdout)).toHaveLength(1)
    // A word the usage may leave out names that one command.
    for (const words of [
      ['members', 'list'],
      ['access-requests', 'list'],
      ['link', 'start'],
    ])
      expect(usageLines((await help(...words, '--help')).stdout)).toHaveLength(1)
  })

  it('points to the JSON of a command that reads one from a file', async () => {
    expect((await help('post', 'create', '--help')).stdout).toContain(
      '`teler schema post.create` shows the JSON of its file.'
    )
  })

  it('shows the group when the action is not one, and refuses a group that is not one', async () => {
    expect((await help('post', 'creat', '--help')).stdout).toBe((await help('help', 'post')).stdout)
    const unknown = await help('help', 'postt')
    expect(unknown.exitCode).toBe(2)
    expect(unknown.stderr).toContain('Unknown command. Run `teler --help`.')
  })

  it('leaves -h alone as the value of an option', () => {
    for (const args of [
      ['send', '--new', '--title', '-h', 'Hi'],
      ['post', 'list', '--query', '-h'],
    ])
      expect(helpWords(args)).toBeUndefined()
    expect(helpWords(['send', '--new', '--title', '-h', '--help'])).toEqual(['send'])
  })

  it('gives the commands as JSON, and still the whole usage without a name', async () => {
    const { commands } = JSON.parse((await help('help', 'chat', 'delete', '--json')).stdout) as {
      commands: { name: string }[]
    }
    expect(commands.map(({ name }) => name)).toEqual(['chat.delete'])
    const all = JSON.parse((await help('help', '--json')).stdout) as {
      commands: { name: string }[]
    }
    expect(all.commands.map(({ name }) => name)).toEqual(CLI_COMMANDS.map(({ name }) => name))
    for (const args of [[], ['help'], ['--help'], ['-h']])
      expect((await help(...args)).stdout).toBe(USAGE)
  })
})

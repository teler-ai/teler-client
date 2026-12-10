import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/index'

const suffix = '01m2k72d22fqe8ww472ycs3px3'
const org = `org_${suffix}`
const projectId = `prj_${suffix}`
const env = { TELER_URL: 'https://app.teler.example', TELER_TOKEN: 'private-token' }

/** Runs a command that must fail before any request, and returns what it printed. */
async function fails(args: string[]) {
  let stderr = ''
  const exitCode = await main(args, {
    env,
    fetch: async () => {
      throw new Error('no request expected')
    },
    writeOut: () => undefined,
    writeErr: (text) => void (stderr += text),
  })
  return { exitCode, stderr }
}

describe('option errors name the option and the reason', () => {
  it('names --idempotency-key for a key that is too short, without printing it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teler-options-'))
    try {
      const file = join(directory, 'task.py')
      await writeFile(file, 'print(1)\n')
      const shortKey = 'abcdefghijklmno'
      const result = await fails([
        ...['run', 'python', '--file', file, '--project', projectId, '--max-credits', '1'],
        ...['--idempotency-key', shortKey],
      ])
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toStartWith(
        'teler: Invalid run options: --idempotency-key: Invalid string: must match pattern'
      )
      expect(result.stderr).toContain('use 16 to 128 letters, digits')
      expect(result.stderr).not.toContain(shortKey)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('names the other run options by their flags', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teler-options-'))
    try {
      const file = join(directory, 'task.py')
      await writeFile(file, 'print(1)\n')
      const common = ['run', 'python', '--file', file, '--project', projectId]
      const key = ['--idempotency-key', 'key-0123456789-abcdef']
      expect((await fails([...common, '--max-credits', 'lots', ...key])).stderr).toContain(
        'Invalid run options: --max-credits: '
      )
      expect(
        (await fails([...common, '--max-credits', '1', ...key, '--execution-timeout', '0'])).stderr
      ).toContain('Invalid run options: --execution-timeout: ')
      expect(
        (await fails([...common, '--max-credits', '1', ...key, '--chat', 'nope'])).stderr
      ).toContain('Invalid run options: --chat: ')
      expect(
        (await fails([...common, '--org', 'nope', '--max-credits', '1', ...key])).stderr
      ).toContain('Invalid run options: --org: ')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('names a missing --project instead of blaming another option', async () => {
    const result = await fails(['data', 'list'])
    expect(result.stderr).toBe('teler: Invalid data table list options: --project is required\n')
  })

  it('keeps the --source-type hint only when --source-type failed', async () => {
    const source = await fails([
      'data',
      'list',
      '--project',
      projectId,
      '--source-type',
      'database',
    ])
    expect(source.stderr).toStartWith(
      'teler: Invalid data table list options: --source-type: Invalid option: expected one of'
    )
    expect(source.stderr).toContain('document means uploaded Files, connector means synced data')
    expect(source.stderr).not.toContain('database')

    const query = await fails(['data', 'list', '--project', projectId, '--query', '  '])
    expect(query.stderr).toStartWith('teler: Invalid data table list options: --query: ')
    expect(query.stderr).not.toContain('uploaded Files')
  })

  it('names the option for describe, dashboard and schedule commands', async () => {
    expect(
      (await fails(['data', 'describe', 'sales', '--project', projectId, '--org', 'x'])).stderr
    ).toStartWith('teler: Invalid data table describe options: --org: ')
    expect(
      (await fails(['dashboard', 'create', '--name', ' ', '--project', projectId, '--org', org]))
        .stderr
    ).toStartWith('teler: Invalid dashboard create options: --name: ')
    expect(
      (
        await fails([
          ...['schedule', 'create', '--org', org, '--agent', `agent_${suffix}`],
          ...['--frequency', 'hourly', '--time-utc', '12:00'],
        ])
      ).stderr
    ).toStartWith('teler: Invalid schedule create options: --frequency: ')
  })
})

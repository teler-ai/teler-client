import { describe, expect, it } from 'bun:test'
import { cli, orgId, refusal, server, suffix } from './housekeeping.test-support'

const projectId = `prj_${suffix}`
const path = `/api/projects/${projectId}/chat-sharing`
const sharing = (change: Record<string, unknown> = {}) => ({
  chatSharing: {
    projectDefault: false,
    mine: null,
    newChatsShared: false,
    canManage: false,
    ...change,
  },
})
const command = (...args: string[]) => ['project', 'chat-sharing', projectId, ...args]

describe('teler project chat-sharing', () => {
  it('says how new chats start, and where that comes from', async () => {
    for (const [answer, lines] of [
      [
        sharing(),
        ['Your new chats here start private: only you can read them.', 'Project default: private.'],
      ],
      [
        sharing({ projectDefault: true, newChatsShared: true, canManage: true }),
        [
          'Your new chats here start shared: everyone who can open the project can read them.',
          'Project default: shared; you can change it with --default on|off.',
        ],
      ],
      [
        sharing({ projectDefault: true, mine: false }),
        [
          'Your new chats here start private: only you can read them.',
          'Project default: shared. Your own choice, private, comes first; --mine default clears it.',
        ],
      ],
    ] as const) {
      const teler = server(() => answer)
      const result = await cli(command(), teler.fetch)
      expect(result.stdout).toBe(`${lines.join('\n')}\n`)
      expect(teler.sent).toEqual([{ method: 'GET', path, body: undefined }])
      const json = await cli(command('--json'), teler.fetch)
      expect(JSON.parse(json.stdout)).toEqual({ projectId, ...answer })
    }
  })

  it('sets or clears the person’s own choice, and prints what the server answers', async () => {
    for (const [args, newChatsShared] of [
      [['--mine', 'on', '--yes'], true],
      [['--mine', 'off'], false],
      [['--mine', 'default', '--yes'], null],
    ] as const) {
      // The answer is not what was asked: the command must repeat the answer.
      const teler = server(() => sharing({ mine: false }))
      const result = await cli(command(...args), teler.fetch)
      expect(teler.sent).toEqual([
        { method: 'PUT', path: `${path}/mine`, body: { newChatsShared } },
      ])
      expect(result.stdout).toStartWith('Your new chats here start private')
      expect(result.stdout).toEndWith('Chats that already exist stay as they are.\n')
    }
  })

  it('needs --yes to clear a private choice where the project shares new chats', async () => {
    const teler = server(() => sharing({ projectDefault: true, mine: false }))
    const result = await cli(command('--mine', 'default'), teler.fetch)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('Your new chats in this project')
    expect(result.stderr).toContain('add --yes')
    expect(teler.sent).toEqual([{ method: 'GET', path, body: undefined }])
  })

  it('clears a choice without --yes when that starts no sharing', async () => {
    for (const now of [
      sharing({ mine: false }),
      sharing({ mine: true, newChatsShared: true }),
      sharing({ projectDefault: true, mine: true, newChatsShared: true }),
      sharing({ projectDefault: true, newChatsShared: true }),
    ]) {
      const teler = server(() => now)
      const result = await cli(command('--mine', 'default'), teler.fetch)
      expect(result.exitCode).toBe(0)
      expect(teler.sent).toEqual([
        { method: 'GET', path, body: undefined },
        { method: 'PUT', path: `${path}/mine`, body: { newChatsShared: null } },
      ])
    }
  })

  it('sets the project default', async () => {
    const teler = server(() => sharing({ projectDefault: true, newChatsShared: true }))
    await cli(command('--default', 'on', '--yes', '--org', orgId), teler.fetch)
    await cli(command('--default', 'off', '--json'), teler.fetch)
    expect(teler.sent).toEqual([
      { method: 'PUT', path, body: { newChatsShared: true } },
      { method: 'PUT', path, body: { newChatsShared: false } },
    ])
  })

  it('needs --yes to start sharing, and one choice at a time, before any request', async () => {
    const teler = server(() => sharing())
    for (const [args, words] of [
      [['--mine', 'on'], 'add --yes'],
      [['--default', 'on'], 'add --yes'],
      [['--mine', 'shared'], '--mine must be on, off or default'],
      [['--default', 'default'], '--default must be on or off'],
      [['--mine', 'off', '--default', 'off'], 'one at a time'],
      [['--everyone'], 'Unknown option'],
    ] as const) {
      const result = await cli(command(...args), teler.fetch)
      expect([args, result.exitCode]).toEqual([args, 2])
      expect(result.stderr).toContain(words)
    }
    expect(teler.sent).toHaveLength(0)
  })

  it('explains the refusals', async () => {
    for (const [status, code, words] of [
      [404, 'PROJECT_NOT_FOUND', 'an archived one must be restored first'],
      [404, 'NOT_FOUND', 'you have no role in it'],
      [403, 'ADMIN_REQUIRED', 'Only an owner or admin'],
      [409, 'PROJECT_NOT_SHARED', 'only yours'],
      [403, 'FORBIDDEN', 'This Teler server does not let the CLI do this yet.'],
    ] as const) {
      const teler = server(() => refusal(status, code))
      const result = await cli(command('--default', 'on', '--yes'), teler.fetch)
      expect([code, result.exitCode]).toEqual([code, 1])
      expect(result.stderr).toContain(words)
      expect(result.stderr).not.toContain('Server words')
    }
  })
})

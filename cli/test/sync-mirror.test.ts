import { afterEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiError } from '../src/errors'
import { reconcile } from '../src/sync-engine'
import { SyncStore } from '../src/sync-store'
import type { SyncFile, SyncRemote, SyncTrashResult } from '../src/sync-types'

const MINUTE = 60_000
/** Folders of forty files take a few seconds to sync on a busy machine. */
const SLOW = 30_000
const REVISION = 'a'.repeat(64)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A synced folder with `count` files and mirror turned on at `enabledAt`. */
async function fixture(count: number, options: { mirror?: boolean; enabledAt?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'sync-mirror-'))
  roots.push(root)
  const source = join(root, 'source')
  await mkdir(source)
  const names = Array.from({ length: count }, (_, index) => `file-${index}.csv`)
  for (const name of names) await writeFile(join(source, name), `a\n${name}\n`)
  const store = new SyncStore(join(root, 'sync.db'))
  const registration = store.register({
    localPath: source,
    origin: 'https://app.teler.example',
    accountId: 'user',
    organizationId: 'org',
    destination: '/personal/reports',
  })
  if (options.mirror !== false) store.setMirror(registration.id, true, options.enabledAt ?? 0)
  const trashed: string[] = []
  const answers = new Map<string, () => Promise<SyncTrashResult>>()
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => ({ status: 'ready', revision: REVISION }),
    async trash(_registration, file) {
      trashed.push(file.relativePath)
      const answer = answers.get(file.relativePath)
      return answer ? answer() : { result: 'trashed', recoverableUntil: '2030-01-01T00:00:00Z' }
    },
  }
  const pass = (at: number) =>
    reconcile(store, registration.id, remote, join(root, 'snapshots'), 0, [], undefined, () => at)
  const file = (name: string) =>
    store.files(registration.id).find((entry) => entry.relativePath === name)
  const remove = (name: string) => rm(join(source, name))
  return { root, source, store, id: registration.id, names, trashed, answers, pass, file, remove }
}

test('a deleted file is trashed only after two scans at least two minutes apart', async () => {
  const f = await fixture(10)
  await f.pass(1_000)
  await f.pass(2_000)
  await f.remove('file-0.csv')
  await f.pass(3_000)
  expect(f.file('file-0.csv')?.status).toBe('trash-pending')
  await f.pass(3_000 + MINUTE)
  expect(f.trashed).toEqual([])
  await f.pass(3_000 + 2 * MINUTE)
  expect(f.trashed).toEqual(['file-0.csv'])
  expect(f.file('file-0.csv')).toBeUndefined()
  expect(f.store.get(f.id)?.status).toBe('ready')
  f.store.close()
})

test('a file that comes back before the second scan is kept', async () => {
  const f = await fixture(10)
  await f.pass(1_000)
  await f.pass(2_000)
  await f.remove('file-0.csv')
  await f.pass(3_000)
  await writeFile(join(f.source, 'file-0.csv'), 'a\nfile-0.csv\n')
  await f.pass(3_000 + 3 * MINUTE)
  await f.pass(3_000 + 6 * MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.file('file-0.csv')?.status).toBe('ready')
  f.store.close()
})

test('mirror is not retroactive: only files seen present since it was turned on are trashed', async () => {
  const f = await fixture(10, { mirror: false })
  await f.pass(1_000)
  await f.remove('file-0.csv')
  await f.pass(2_000)
  expect(f.file('file-0.csv')?.status).toBe('local-missing-remote-retained')
  f.store.setMirror(f.id, true, 3_000)
  await f.pass(4_000)
  await f.remove('file-1.csv')
  await f.pass(5_000)
  await f.pass(5_000 + 3 * MINUTE)
  expect(f.trashed).toEqual(['file-1.csv'])
  expect(f.file('file-0.csv')?.status).toBe('local-missing-remote-retained')
  f.store.close()
})

test('excluded files and files under a skipped folder are never trashed', async () => {
  const f = await fixture(8)
  await mkdir(join(f.source, 'private'))
  await writeFile(join(f.source, 'private', 'secret.csv'), 'a\n1\n')
  await writeFile(join(f.source, 'notes.csv'), 'a\n1\n')
  await f.pass(1_000)
  await f.pass(2_000)
  expect(f.file('private/secret.csv')?.revision).toBe(REVISION)
  await writeFile(join(f.source, '.telerignore'), 'private/\nnotes.csv\n')
  await f.pass(3_000)
  await f.pass(3_000 + 3 * MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.file('private/secret.csv')?.status).toBe('excluded')
  expect(f.file('notes.csv')?.status).toBe('excluded')
  f.store.close()
})

test('an empty root is unavailable, never everything deleted', async () => {
  const f = await fixture(3)
  await f.pass(1_000)
  await f.pass(2_000)
  for (const name of f.names) await f.remove(name)
  await f.pass(3_000)
  await f.pass(3_000 + 3 * MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.store.get(f.id)?.status).toBe('root-unavailable')
  expect(f.file('file-0.csv')?.status).toBe('ready')
  f.store.close()
})

async function deleteAndConfirm(f: Awaited<ReturnType<typeof fixture>>, names: string[]) {
  await f.pass(1_000)
  await f.pass(2_000)
  for (const name of names) await f.remove(name)
  await f.pass(3_000)
  await f.pass(3_000 + 3 * MINUTE)
}

test(
  'the hold limit is 25% of tracked files, at least 2 and at most 10',
  async () => {
    const small = await fixture(4)
    await deleteAndConfirm(small, ['file-0.csv', 'file-1.csv'])
    expect(small.trashed).toHaveLength(2)
    small.store.close()

    const smallOver = await fixture(4)
    await deleteAndConfirm(smallOver, ['file-0.csv', 'file-1.csv', 'file-2.csv'])
    expect(smallOver.trashed).toEqual([])
    expect(smallOver.store.get(smallOver.id)?.status).toBe('trash-held')
    expect(smallOver.file('file-0.csv')?.status).toBe('trash-held')
    smallOver.store.close()

    const large = await fixture(40)
    await deleteAndConfirm(large, large.names.slice(0, 10))
    expect(large.trashed).toHaveLength(10)
    large.store.close()

    const largeOver = await fixture(40)
    await deleteAndConfirm(largeOver, largeOver.names.slice(0, 11))
    expect(largeOver.trashed).toEqual([])
    expect(largeOver.store.get(largeOver.id)?.status).toBe('trash-held')
    largeOver.store.close()
  },
  SLOW
)

test('deleting every tracked file is held, even in a one-file folder', async () => {
  const single = await fixture(1)
  await mkdir(join(single.source, 'kept'))
  await writeFile(join(single.source, 'kept', 'readme.zip'), 'zip')
  await deleteAndConfirm(single, ['file-0.csv'])
  expect(single.trashed).toEqual([])
  expect(single.store.get(single.id)?.status).toBe('trash-held')
  single.store.close()
})

test(
  'the hold counts trashes in a rolling hour',
  async () => {
    const f = await fixture(40)
    await deleteAndConfirm(f, f.names.slice(0, 6))
    expect(f.trashed).toHaveLength(6)
    for (const name of f.names.slice(6, 11)) await f.remove(name)
    await f.pass(20 * MINUTE)
    await f.pass(23 * MINUTE)
    expect(f.trashed).toHaveLength(6)
    expect(f.store.get(f.id)?.status).toBe('trash-held')
    f.store.close()

    const later = await fixture(40)
    await deleteAndConfirm(later, later.names.slice(0, 6))
    for (const name of later.names.slice(6, 11)) await later.remove(name)
    await later.pass(70 * MINUTE)
    await later.pass(73 * MINUTE)
    expect(later.trashed).toHaveLength(11)
    later.store.close()
  },
  SLOW
)

test('confirm-deletes trashes the held set; later deletes are checked again', async () => {
  const f = await fixture(4)
  await deleteAndConfirm(f, ['file-0.csv', 'file-1.csv', 'file-2.csv'])
  expect(f.store.confirmDeletes(f.id)).toEqual({
    held: ['file-0.csv', 'file-1.csv', 'file-2.csv'],
    approved: true,
  })
  expect(f.store.get(f.id)?.status).toBe('pending')
  await f.pass(4 * MINUTE)
  expect(f.trashed.sort()).toEqual(['file-0.csv', 'file-1.csv', 'file-2.csv'])
  expect(f.store.get(f.id)?.status).toBe('ready')
  f.store.close()
})

test('a held file that comes back is no longer held', async () => {
  const f = await fixture(4)
  await deleteAndConfirm(f, ['file-0.csv', 'file-1.csv', 'file-2.csv'])
  for (const name of ['file-0.csv', 'file-1.csv', 'file-2.csv'])
    await writeFile(join(f.source, name), `a\n${name}\n`)
  await f.pass(5 * MINUTE)
  expect(f.store.get(f.id)?.status).toBe('ready')
  expect(f.store.confirmDeletes(f.id)).toEqual({ held: [], approved: false })
  f.store.close()
})

async function answered(answer: () => Promise<SyncTrashResult>) {
  const f = await fixture(10)
  f.answers.set('file-0.csv', answer)
  await deleteAndConfirm(f, ['file-0.csv'])
  return f
}

test('absent counts as gone', async () => {
  const f = await answered(async () => ({ result: 'absent' }))
  expect(f.file('file-0.csv')).toBeUndefined()
  f.store.close()
})

test('a remote change since sync is a conflict that is not retried', async () => {
  const f = await answered(async () => {
    throw new ApiError('Changed', 409, 'SYNC_REVISION_MISMATCH')
  })
  expect(f.file('file-0.csv')?.status).toBe('local-missing-remote-changed')
  expect(f.store.get(f.id)?.status).toBe('attention-required')
  await f.pass(30 * MINUTE)
  expect(f.trashed).toEqual(['file-0.csv'])
  f.store.close()
})

test('a File in use is held with its reasons and checked again later', async () => {
  const f = await answered(async () => {
    throw new ApiError(
      'In use',
      409,
      'SYNC_HELD_IN_USE',
      undefined,
      undefined,
      undefined,
      undefined,
      ['shared', 'dashboard']
    )
  })
  expect(f.file('file-0.csv')).toMatchObject({
    status: 'trash-held-in-use',
    trashReasons: ['shared', 'dashboard'],
  })
  await f.pass(10 * MINUTE)
  expect(f.trashed).toHaveLength(1)
  f.answers.delete('file-0.csv')
  await f.pass(3_000 + 3 * MINUTE + 61 * MINUTE)
  expect(f.trashed).toHaveLength(2)
  expect(f.file('file-0.csv')).toBeUndefined()
  f.store.close()
})

test(
  'files Teler does not own for sync are kept and not retried',
  async () => {
    for (const code of ['SYNC_NOT_SYNC_OWNED', 'SYNC_INCOMPATIBLE_FAMILY', 'ACCESS_DENIED']) {
      const f = await answered(async () => {
        throw new ApiError('Refused', code === 'ACCESS_DENIED' ? 403 : 409, code)
      })
      expect(f.file('file-0.csv')).toMatchObject({ status: 'trash-refused', error: code })
      await f.pass(30 * MINUTE)
      expect(f.trashed).toHaveLength(1)
      f.store.close()
    }
  },
  SLOW
)

test(
  'not ready, rate limits, 404 and unknown answers are retried, never read as gone',
  async () => {
    const failures: Array<() => never> = [
      () => {
        throw new ApiError('Not ready', 409, 'SYNC_NOT_READY')
      },
      () => {
        throw new ApiError('Limited', 429, 'RATE_LIMITED', 90_000)
      },
      () => {
        throw new ApiError('Not found', 404)
      },
      () => {
        throw new ApiError('Teler API returned an invalid response', 502)
      },
      () => {
        throw new ApiError('Teler API request could not be completed', 503, 'NETWORK')
      },
    ]
    for (const failure of failures) {
      const f = await answered(async () => failure())
      const file = f.file('file-0.csv') as SyncFile
      expect(file.status).toBe('trash-retrying')
      expect(file.retryAt).toBeGreaterThan(3_000 + 3 * MINUTE)
      f.answers.delete('file-0.csv')
      await f.pass(file.retryAt)
      expect(f.trashed).toHaveLength(2)
      expect(f.file('file-0.csv')).toBeUndefined()
      f.store.close()
    }
  },
  SLOW
)

test('a rate limit stops the pass and waits for Retry-After', async () => {
  const f = await fixture(10)
  f.answers.set('file-0.csv', async () => {
    throw new ApiError('Limited', 429, 'RATE_LIMITED', 90_000)
  })
  await deleteAndConfirm(f, ['file-0.csv', 'file-1.csv'])
  expect(f.trashed).toEqual(['file-0.csv'])
  expect(f.file('file-1.csv')).toMatchObject({
    status: 'trash-retrying',
    retryAt: 3_000 + 3 * MINUTE + 90_000,
  })
  f.store.close()
})

test('a deleted file with staged work is trashed and its snapshot removed', async () => {
  const f = await fixture(10)
  await f.pass(1_000)
  await f.pass(2_000)
  const snapshot = join(f.root, 'staged-snapshot')
  await writeFile(snapshot, 'staged')
  const staged = f.file('file-0.csv') as SyncFile
  f.store.saveFile({
    ...staged,
    pendingHash: 'b'.repeat(64),
    requestId: 'request',
    jobId: 'job',
    snapshotPath: snapshot,
    status: 'processing',
  })
  await f.remove('file-0.csv')
  await f.pass(3_000)
  await f.pass(3_000 + 3 * MINUTE)
  expect(f.trashed).toEqual(['file-0.csv'])
  expect(f.file('file-0.csv')).toBeUndefined()
  expect(existsSync(snapshot)).toBe(false)
  f.store.close()
})

test('deletes run after the pass uploads', async () => {
  const f = await fixture(10)
  await f.pass(1_000)
  await f.pass(2_000)
  const order: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async (_registration, file) => {
      order.push(`upload ${file.relativePath}`)
      return { status: 'ready', revision: REVISION }
    },
    trash: async (_registration, file) => {
      order.push(`trash ${file.relativePath}`)
      return { result: 'trashed', recoverableUntil: '2030-01-01T00:00:00Z' }
    },
  }
  await f.remove('file-0.csv')
  await f.pass(3_000)
  await writeFile(join(f.source, 'new.csv'), 'a\nnew\n')
  await reconcile(f.store, f.id, remote, join(f.root, 'snapshots'), 0, [], undefined, () => 300_000)
  expect(order).toEqual(['upload new.csv', 'trash file-0.csv'])
  f.store.close()
})

test('without mirror nothing is trashed', async () => {
  const f = await fixture(10, { mirror: false })
  await deleteAndConfirm(f, ['file-0.csv'])
  expect(f.trashed).toEqual([])
  expect(f.file('file-0.csv')?.status).toBe('local-missing-remote-retained')
  f.store.close()
})

test('a file deleted while its folder was excluded is kept once the exclusion is lifted', async () => {
  // Synced before mirror was on, so mirror has never seen it present.
  const f = await fixture(8, { mirror: false })
  await mkdir(join(f.source, 'private'))
  await writeFile(join(f.source, 'private', 'secret.csv'), 'a\n1\n')
  await f.pass(1_000)
  await writeFile(join(f.source, '.telerignore'), 'private/\n')
  f.store.setMirror(f.id, true, 2_000)
  await f.pass(3_000)
  expect(f.file('private/secret.csv')?.seenAt).toBeUndefined()
  await f.remove('private/secret.csv')
  await f.pass(4_000)
  await f.remove('.telerignore')
  await f.pass(5_000)
  await f.pass(5_000 + 3 * MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.file('private/secret.csv')?.status).toBe('local-missing-remote-retained')
  f.store.close()
})

test('files deleted while excluded are never trashed, even if mirror saw them before', async () => {
  const f = await fixture(8)
  await mkdir(join(f.source, 'private'))
  await writeFile(join(f.source, 'private', 'secret.csv'), 'a\n1\n')
  await writeFile(join(f.source, 'notes.csv'), 'a\n1\n')
  await f.pass(1_000)
  await f.pass(2_000)
  expect(f.file('notes.csv')?.seenAt).toBe(2_000)
  await writeFile(join(f.source, '.telerignore'), 'private/\nnotes.csv\n')
  await f.pass(3_000)
  await f.remove('private/secret.csv')
  await f.remove('notes.csv')
  await f.pass(4_000)
  await f.pass(4_000 + 3 * MINUTE)
  await f.remove('.telerignore')
  await f.pass(5 * MINUTE)
  await f.pass(9 * MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.file('notes.csv')?.status).toBe('local-missing-remote-retained')
  expect(f.file('private/secret.csv')?.status).toBe('local-missing-remote-retained')
  f.store.close()
})

test('a file restored while the pass uploads is not trashed', async () => {
  const f = await fixture(10)
  await f.pass(1_000)
  await f.pass(2_000)
  await f.remove('file-0.csv')
  await f.pass(3_000)
  expect(f.file('file-0.csv')?.status).toBe('trash-pending')
  await writeFile(join(f.source, 'new.csv'), 'a\nnew\n')
  const trashed: string[] = []
  const remote: SyncRemote = {
    accountId: async () => 'user',
    transfer: async () => {
      // The person restores the file while this pass uploads another one.
      await writeFile(join(f.source, 'file-0.csv'), 'a\nfile-0.csv\n')
      return { status: 'ready', revision: REVISION }
    },
    trash: async (_registration, file) => {
      trashed.push(file.relativePath)
      return { result: 'trashed', recoverableUntil: null }
    },
  }
  const at = 3_000 + 3 * MINUTE
  await reconcile(f.store, f.id, remote, join(f.root, 'snapshots'), 0, [], undefined, () => at)
  expect(trashed).toEqual([])
  await f.pass(at + MINUTE)
  expect(f.trashed).toEqual([])
  expect(f.file('file-0.csv')?.status).toBe('ready')
  f.store.close()
})

test('sync retry tries a refused delete again', async () => {
  for (const failed of [false, true]) {
    const f = await answered(async () => {
      throw new ApiError('Refused', 403, 'ACCESS_DENIED')
    })
    expect(f.file('file-0.csv')?.status).toBe('trash-refused')
    f.store.retryNow(f.id, { failed })
    expect(f.file('file-0.csv')).toMatchObject({ status: 'trash-pending', error: null })
    f.answers.delete('file-0.csv')
    await f.pass(30 * MINUTE)
    expect(f.trashed).toHaveLength(2)
    expect(f.file('file-0.csv')).toBeUndefined()
    f.store.close()
  }
})

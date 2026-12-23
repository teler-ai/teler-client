import { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SyncFile, SyncIdentity, SyncRegistration } from './sync-types'

/** A read-only, in-memory copy of a database file whose write-ahead log is empty. */
function inMemoryCopy(path: string) {
  const bytes = readFileSync(path)
  // The header's read/write versions say WAL (2); a copy without its log reads as rollback (1).
  if (bytes[18] === 2) bytes[18] = 1
  if (bytes[19] === 2) bytes[19] = 1
  return Database.deserialize(bytes, true)
}

/** The worker's lease ran out or was taken over: the pass must stop without writing. */
export class SyncLeaseLost extends Error {
  constructor() {
    super('Sync lease lost')
  }
}

export class SyncStore {
  private readonly db: Database
  /** The lease this connection holds (`acquire`); while it is set, writes need it still held. */
  private leaseOwner: string | null = null
  /** With `readonly`, the store must already exist and nothing is created or written. */
  constructor(path: string, options: { readonly?: boolean } = {}) {
    if (options.readonly) {
      // Without a write-ahead log the file holds everything: read it into memory, since even a
      // read-only open would otherwise create the log's side files.
      const logged = existsSync(`${path}-wal`) && existsSync(`${path}-shm`)
      this.db = logged ? new Database(path, { readonly: true }) : inMemoryCopy(path)
      this.db.exec('PRAGMA busy_timeout=5000;')
      return
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    chmodSync(dirname(path), 0o700)
    this.db = new Database(path, { create: true })
    chmodSync(path, 0o600)
    // Set the busy timeout first: switching to WAL takes a lock that the
    // daemon may briefly hold while status commands open the store.
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS registrations (id TEXT PRIMARY KEY, identity TEXT UNIQUE, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS files (registration TEXT, path TEXT, value TEXT NOT NULL, PRIMARY KEY(registration,path));
      CREATE TABLE IF NOT EXISTS stop_requests (owner TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS throttle (id INTEGER PRIMARY KEY CHECK(id=1), until INTEGER NOT NULL);`)
  }
  close() {
    this.db.close()
  }
  register(identity: SyncIdentity): SyncRegistration {
    const key = JSON.stringify([
      identity.localPath,
      identity.origin,
      identity.accountId,
      identity.organizationId,
      identity.destination,
      // Appended only when set, so registrations made before projects keep their key.
      ...(identity.projectId ? [identity.projectId] : []),
    ])
    const value: SyncRegistration = {
      ...identity,
      id: randomUUID(),
      paused: false,
      status: 'pending',
      checkedAt: null,
    }
    this.db
      .query('INSERT OR IGNORE INTO registrations VALUES (?,?,?)')
      .run(value.id, key, JSON.stringify(value))
    const row = this.db
      .query<{ value: string }, [string]>('SELECT value FROM registrations WHERE identity=?')
      .get(key)
    if (!row) throw new Error('Sync registration could not be saved')
    return JSON.parse(row.value) as SyncRegistration
  }
  list(): SyncRegistration[] {
    return this.db
      .query<{ value: string }, []>('SELECT value FROM registrations ORDER BY rowid')
      .all()
      .map((row) => JSON.parse(row.value) as SyncRegistration)
  }
  get(id: string) {
    return this.list().find((value) => value.id === id)
  }
  /**
   * One immediate write transaction. On a connection that holds the lease (a sync worker), the
   * write happens only while the lease is still its own, checked in the same transaction: a
   * worker that stalled past its lease never writes its old copy of a row over another's change.
   */
  private write<T>(change: () => T): T {
    return this.db
      .transaction(() => {
        if (this.leaseLost()) throw new SyncLeaseLost()
        return change()
      })
      .immediate()
  }
  private leaseLost() {
    return Boolean(this.leaseOwner && !this.owns(this.leaseOwner))
  }
  update(id: string, patch: Partial<Pick<SyncRegistration, 'paused' | 'status' | 'checkedAt'>>) {
    this.write(() => {
      const current = this.get(id)
      if (current)
        this.db
          .query('UPDATE registrations SET value=? WHERE id=?')
          .run(JSON.stringify({ ...current, ...patch }), id)
    })
  }
  /**
   * Turns `sync --mirror` on or off. Turning it on again keeps its first start, so files
   * already seen since then stay eligible; turning it off forgets it.
   */
  setMirror(id: string, mirror: boolean, now = Date.now()) {
    this.db.transaction(() => {
      const current = this.get(id)
      if (!current) return
      const mirrorSince = mirror ? (current.mirror ? (current.mirrorSince ?? now) : now) : null
      this.db
        .query('UPDATE registrations SET value=? WHERE id=?')
        .run(JSON.stringify({ ...current, mirror, mirrorSince }), id)
    })()
  }
  /**
   * After Teler trashed `trashed`'s File at `at`: counts it for the mass-delete hold (keeping only
   * the last hour) and forgets its row, in one transaction. Both record what Teler already did, so
   * they are written even when this connection's lease is gone: a row kept for a trashed File
   * would be counted again by the next worker. A row that no longer holds the trashed revision (a
   * restored file the next worker uploaded) stays as it is. A restored file whose upload is staged
   * (`missingSince` is cleared once a scan finds the file again) uploads as a new File instead:
   * the revision it expects is in the trash. Its snapshot stays, since a request may be reading it.
   * A worker that already read that row in its current pass writes its own copy back; the file then
   * ends as a conflict, which `sync retry --conflicts` uploads as a new File.
   * Returns the forgotten row's snapshot, for the caller to remove, and whether the lease was lost.
   */
  recordTrashed(
    id: string,
    trashed: Pick<SyncFile, 'relativePath' | 'revision'>,
    at: number
  ): { snapshotPath: string | null; leaseLost: boolean } {
    return this.db
      .transaction(() => {
        const current = this.get(id)
        let snapshotPath: string | null = null
        if (current) {
          const trashedAt = [
            ...(current.trashedAt ?? []).filter((time) => at - time < 3_600_000),
            at,
          ]
          this.db
            .query('UPDATE registrations SET value=? WHERE id=?')
            .run(JSON.stringify({ ...current, trashedAt }), id)
          const row = this.files(id).find((file) => file.relativePath === trashed.relativePath)
          const matches = row?.revision === trashed.revision
          if (row && matches && row.pendingHash != null && row.missingSince == null) {
            const asNew: SyncFile = {
              ...row,
              hash: null,
              revision: null,
              pendingHash: null,
              requestId: null,
              jobId: null,
              status: 'pending',
              attempts: 0,
              retryAt: 0,
              error: null,
            }
            this.db
              .query('UPDATE files SET value=? WHERE registration=? AND path=?')
              .run(JSON.stringify(asNew), id, trashed.relativePath)
          } else if (row && matches) {
            snapshotPath = row.snapshotPath
            this.db
              .query('DELETE FROM files WHERE registration=? AND path=?')
              .run(id, trashed.relativePath)
          }
        }
        return { snapshotPath, leaseLost: this.leaseLost() }
      })
      .immediate()
  }
  /**
   * Teler rate-limited a trash: mirror trashes nothing in this folder before `until`. Not fenced
   * by the lease, like `throttle`: the refusal binds the next worker too, and the wait only grows.
   */
  waitToTrash(id: string, until: number) {
    this.db
      .transaction(() => {
        const current = this.get(id)
        if (!current) return
        const trashWaitUntil = Math.max(current.trashWaitUntil ?? 0, until)
        this.db
          .query('UPDATE registrations SET value=? WHERE id=?')
          .run(JSON.stringify({ ...current, trashWaitUntil }), id)
      })
      .immediate()
  }
  /**
   * Approves the deletes held right now, unless `expected` is given and differs from how
   * many are held. Returns the held paths and whether they were approved.
   */
  confirmDeletes(id: string, expected?: number): { held: string[]; approved: boolean } {
    return this.db.transaction(() => {
      const held = this.files(id).filter((file) => file.status === 'trash-held')
      const approved = held.length > 0 && (expected === undefined || expected === held.length)
      if (approved) {
        for (const file of held) this.saveFile({ ...file, status: 'trash-approved', retryAt: 0 })
        this.update(id, { status: 'pending' })
      }
      return { held: held.map((file) => file.relativePath), approved }
    })()
  }
  remove(id: string) {
    this.db.transaction(() => {
      this.db.query('DELETE FROM files WHERE registration=?').run(id)
      this.db.query('DELETE FROM registrations WHERE id=?').run(id)
    })()
  }
  files(id: string): SyncFile[] {
    return this.db
      .query<{ value: string }, [string]>(
        'SELECT value FROM files WHERE registration=? ORDER BY path'
      )
      .all(id)
      .map((row) => JSON.parse(row.value) as SyncFile)
  }
  saveFile(file: SyncFile) {
    // A concurrent remove must not resurrect its local work.
    this.write(() => {
      if (!this.get(file.registrationId)) return
      this.db
        .query('INSERT OR REPLACE INTO files VALUES (?,?,?)')
        .run(file.registrationId, file.relativePath, JSON.stringify(file))
    })
  }
  /** Teler limits upload starts per account: no file starts before this time. */
  throttle(until: number) {
    // Keep the later end: a shorter Retry-After must not shorten an existing limit. Not fenced
    // by the lease: a 429 answered after the lease ran out still binds the next worker, since
    // refused requests count against the server's window, and the limit only ever grows.
    this.db
      .transaction(() =>
        this.db
          .query(
            'INSERT INTO throttle VALUES (1,?) ON CONFLICT(id) DO UPDATE SET until=max(until, excluded.until)'
          )
          .run(until)
      )
      .immediate()
  }
  /** When uploads may start again; 0 when they are not limited. */
  throttledUntil(): number {
    const row = this.db.query<{ until: number }, []>('SELECT until FROM throttle WHERE id=1').get()
    return row && row.until > Date.now() ? row.until : 0
  }
  /**
   * Retries the registration's waiting uploads and refused deletes on the worker's next pass. With `failed`,
   * files that failed are uploaded again from their current content, as new requests.
   */
  retryNow(id: string, options: { failed?: boolean } = {}) {
    // One transaction: a reset never writes back a file the worker changed meanwhile.
    this.db.transaction(() => {
      for (const file of this.files(id)) {
        if (
          ['retrying', 'trash-retrying', 'trash-held-in-use'].includes(file.status) &&
          file.retryAt !== 0
        )
          this.saveFile({ ...file, retryAt: 0 })
        // A delete Teler refused (for example for access, which can change) is tried again
        // from the confirmed-missing state, still subject to the mass-delete hold.
        if (file.status === 'trash-refused')
          this.saveFile({ ...file, status: 'trash-pending', attempts: 0, retryAt: 0, error: null })
        // Keeps `hash` and `revision`, so the upload still expects the last good revision;
        // the engine drops the old snapshot when it takes a new one.
        if (options.failed && file.status === 'failed')
          this.saveFile({
            ...file,
            pendingHash: null,
            requestId: null,
            jobId: null,
            status: 'pending',
            attempts: 0,
            retryAt: 0,
            error: null,
          })
      }
    })()
  }
  /**
   * `sync retry --conflicts`: each conflicted file forgets its synced hash and revision, so the
   * next pass uploads it expecting no File at its path: a new File once the old one is out of the
   * way, and a conflict again while a File is still there. Nothing is ever replaced. The rest of
   * the retry (`retryNow`, with `failed` too) happens in the same transaction.
   *
   * It runs in one immediate write transaction that takes the worker's lease, so no pass runs
   * during the reset and no other connection sees half of it. Returns the snapshots the reset
   * files no longer use, for the caller to delete after it, or `null` without changing anything
   * while a sync worker (the daemon or `sync --once`) holds the lease.
   */
  resetConflicts(id: string, options: { failed?: boolean } = {}): string[] | null {
    const owner = `retry:${randomUUID()}`
    try {
      return this.db
        .transaction(() => {
          if (!this.acquire(owner)) return null
          this.retryNow(id, options)
          const released: string[] = []
          for (const file of this.files(id)) {
            if (file.status !== 'conflict') continue
            if (file.snapshotPath) released.push(file.snapshotPath)
            this.saveFile({
              ...file,
              hash: null,
              revision: null,
              pendingHash: null,
              requestId: null,
              jobId: null,
              snapshotPath: null,
              status: 'pending',
              attempts: 0,
              retryAt: 0,
              error: null,
            })
          }
          this.release(owner)
          return released
        })
        .immediate()
    } finally {
      // A failed reset rolls its lease back with everything else.
      if (this.leaseOwner === owner) this.leaseOwner = null
    }
  }
  /** A newly started worker may hold a renewed credential: retry authentication failures now. */
  clearAuthenticationBackoff() {
    for (const registration of this.list())
      for (const file of this.files(registration.id))
        if (file.status === 'authentication-required' && file.retryAt !== 0)
          this.saveFile({ ...file, retryAt: 0 })
  }
  /** Takes the lease; from then on this connection writes only while it still holds it. */
  acquire(owner: string, now = Date.now()): boolean {
    const acquired = this.db.transaction(() => {
      this.db.query('DELETE FROM lease WHERE expires<?').run(now)
      this.db.query('INSERT OR IGNORE INTO lease VALUES (1,?,?)').run(owner, now + 30_000)
      return (
        this.db.query<{ owner: string }, []>('SELECT owner FROM lease WHERE id=1').get()?.owner ===
        owner
      )
    })()
    if (acquired) this.leaseOwner = owner
    return acquired
  }
  running() {
    return Boolean(
      this.db
        .query<{ owner: string }, [number]>('SELECT owner FROM lease WHERE expires>=?')
        .get(Date.now())
    )
  }
  owns(owner: string) {
    return (
      this.db
        .query<{ owner: string }, [number]>('SELECT owner FROM lease WHERE expires>=?')
        .get(Date.now())?.owner === owner
    )
  }
  renew(owner: string) {
    this.db
      .query('UPDATE lease SET expires=? WHERE owner=? AND expires>=?')
      .run(Date.now() + 30_000, owner, Date.now())
  }
  requestStop(): string | null {
    return this.db.transaction(() => {
      const owner = this.db
        .query<{ owner: string }, [number]>('SELECT owner FROM lease WHERE expires>=?')
        .get(Date.now())?.owner
      if (!owner) return null
      this.db.query('INSERT OR IGNORE INTO stop_requests VALUES (?)').run(owner)
      return owner
    })()
  }
  stopRequested(owner: string) {
    return Boolean(
      this.db
        .query<{ owner: string }, [string]>('SELECT owner FROM stop_requests WHERE owner=?')
        .get(owner)
    )
  }
  release(owner: string) {
    this.db.query('DELETE FROM stop_requests WHERE owner=?').run(owner)
    this.db.query('DELETE FROM lease WHERE owner=?').run(owner)
    if (this.leaseOwner === owner) this.leaseOwner = null
  }
}

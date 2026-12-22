import type { BunFile } from 'bun'
export interface SyncIdentity {
  localPath: string
  origin: string
  accountId: string
  organizationId: string
  destination: string
  /** The project the files belong to; the organization's default project when absent. */
  projectId?: string
}
export interface SyncRegistration extends SyncIdentity {
  id: string
  paused: boolean
  status: string
  checkedAt: number | null
  /** `sync --mirror`: a synced File is moved to the trash when its local file is deleted. */
  mirror?: boolean
  /** When mirror was turned on; only files a scan saw present since then are ever trashed. */
  mirrorSince?: number | null
  /** When this folder's Files were trashed in the last hour, for the mass-delete hold. */
  trashedAt?: number[]
  /** Teler rate-limited a trash: mirror trashes nothing in this folder before this time. */
  trashWaitUntil?: number
}
export interface SyncFile {
  registrationId: string
  relativePath: string
  hash: string | null
  revision: string | null
  pendingHash: string | null
  requestId: string | null
  jobId: string | null
  snapshotPath: string | null
  status: string
  attempts: number
  retryAt: number
  /** Why the last attempt failed: a server error code, `HTTP_<status>` or `NETWORK`. */
  error?: string | null
  /** The Teler documents of the last committed version (`doc_…`). */
  documentIds?: string[]
  /** When a scan last saw the file present while mirror was on (set once per mirror start). */
  seenAt?: number
  /** The first scan that found the file missing, while mirror may trash it. */
  missingSince?: number | null
  /** Why Teler keeps a File in use instead of trashing it (`trash-held-in-use`). */
  trashReasons?: string[]
}
export interface SyncSnapshot {
  relativePath: string
  hash: string
  localPath: string
  size: number
}
export interface SyncSkipped {
  relativePath: string
  reason: string
}
export interface SyncResult {
  status: 'ready' | 'pending' | 'failed' | 'conflict'
  jobId?: string
  revision?: string
  /** The Teler documents the committed file became. */
  documentIds?: string[]
}
export type SyncTrashResult =
  | { result: 'absent' }
  /** `recoverableUntil` is absent or null when the server gives no recovery date. */
  | { result: 'trashed'; recoverableUntil?: string | null }
export interface SyncRemote {
  accountId(): Promise<string>
  transfer(
    registration: SyncRegistration,
    file: SyncFile,
    bytes: BunFile,
    saveJob: (jobId: string) => void
  ): Promise<SyncResult>
  /** Moves the synced File of a deleted local file to the trash (`sync --mirror`). */
  trash?(registration: SyncRegistration, file: SyncFile): Promise<SyncTrashResult>
}

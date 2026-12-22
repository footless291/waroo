/**
 * Where the private book is kept on this phone: a database of its own, apart
 * from the groups', so neither can touch the other's.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { isGoodChange, replayBook, type Book, type BookOp, type Change } from './book.ts'
import { newId, notify, subscribe } from './db.ts'

type StoredOp = BookOp & {
  /** 1 while it isn't in the server backup. */
  pending?: 1
}

export interface BackupState {
  /** The recovery code. Set once the person has shown they've kept it. */
  code: string
  /** Whether a locked copy goes to the server each day. */
  server: boolean
  /** How far into the server's box this phone has read. */
  cursor?: number
  /** Which box that was: a deleted box that's started again gets a new one. */
  born?: string
  /** When everything here was last backed up to the server, ISO. */
  last?: string
  /** When a copy was last saved as a file, ISO. */
  lastFile?: string
}

interface BookDB extends DBSchema {
  ops: { key: string; value: StoredOp }
  meta: { key: string; value: BackupState }
}

let dbPromise: Promise<IDBPDatabase<BookDB>> | undefined
function db() {
  dbPromise ??= openDB<BookDB>('waroo-book', 1, {
    upgrade(database) {
      database.createObjectStore('ops', { keyPath: 'id' })
      database.createObjectStore('meta')
    },
  })
  return dbPromise
}

const strip = ({ pending: _p, ...op }: StoredOp): BookOp => op as BookOp

export async function bookOps(): Promise<BookOp[]> {
  return (await (await db()).getAll('ops')).map(strip)
}

export async function getBook(): Promise<Book> {
  return replayBook(await bookOps())
}

export async function changeBook(change: Change): Promise<void> {
  if (!isGoodChange(change)) throw new Error('Bad change')
  // Read and written in one transaction, so two changes can't get the same clock.
  const tx = (await db()).transaction('ops', 'readwrite')
  const clock = (await tx.store.getAll()).reduce((max, o) => Math.max(max, o.clock), 0) + 1
  await tx.store.put({ ...change, id: newId(), clock, at: new Date().toISOString(), pending: 1 })
  await tx.done
  notify()
}

/** Adds changes from a backup. Ones already here are left alone. Returns how many were new. */
export async function mergeOps(ops: BookOp[], { onServer }: { onServer: boolean }): Promise<number> {
  const tx = (await db()).transaction('ops', 'readwrite')
  let added = 0
  for (const op of ops) {
    const have = await tx.store.get(op.id)
    if (have) {
      if (onServer && have.pending) await tx.store.put(strip(have))
      continue
    }
    await tx.store.put(onServer ? op : { ...op, pending: 1 })
    added++
  }
  await tx.done
  if (added) notify()
  return added
}

export async function pendingOps(): Promise<BookOp[]> {
  return (await (await db()).getAll('ops')).filter((o) => o.pending).map(strip)
}

export async function markBackedUp(ids: string[]): Promise<void> {
  const tx = (await db()).transaction('ops', 'readwrite')
  for (const id of ids) {
    const op = await tx.store.get(id)
    if (op?.pending) await tx.store.put(strip(op))
  }
  await tx.done
}

/** The server has nothing any more: everything needs sending again. */
export async function markAllPending(): Promise<void> {
  const tx = (await db()).transaction('ops', 'readwrite')
  for (const op of await tx.store.getAll()) await tx.store.put({ ...op, pending: 1 })
  await tx.done
}

export async function backupState(): Promise<BackupState | undefined> {
  return (await db()).get('meta', 'backup')
}

/** Changes some of the backup settings, keeping the rest as they are now. */
export async function updateBackup(patch: Partial<BackupState>): Promise<void> {
  const tx = (await db()).transaction('meta', 'readwrite')
  const now = await tx.store.get('backup')
  const next = { ...now, ...patch }
  if (next.code !== undefined) await tx.store.put({ server: false, ...next, code: next.code }, 'backup')
  await tx.done
  notify()
}

// ---- Whether the Money tab shows ----

const FLAG = 'waroo-money'

export function moneyOn(): boolean {
  try {
    return localStorage.getItem(FLAG) === '1'
  } catch {
    return false
  }
}

export function setMoneyOn(on: boolean) {
  try {
    if (on) localStorage.setItem(FLAG, '1')
    else localStorage.removeItem(FLAG)
  } catch {
    // No storage: nothing to remember it in.
  }
  // Asks the browser not to clear this site's storage when space runs low. It may say no.
  if (on) void navigator.storage?.persist?.().catch(() => false)
  notify()
}

export const watchMoneyOn = (cb: () => void) => subscribe(cb)

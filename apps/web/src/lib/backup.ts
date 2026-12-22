/**
 * Backing up the private book.
 *
 * Once a day, if anything changed, the changes are locked with the recovery
 * code's key and sent to a box on the server (worker/backups.ts). A web app
 * can't run while it's closed, so "once a day" means the first time it's open
 * a day or more after the last backup. There's also a "Back up now" button,
 * and a locked copy can be saved as a file instead.
 */
import { t } from '@lingui/core/macro'
import { keysFor, lockBatches, openBatch, type BookKeys } from './bookBox.ts'
import {
  backupState, bookOps, markAllPending, markBackedUp, mergeOps, moneyOn, pendingOps, updateBackup,
} from './bookStore.ts'
import { newId } from './db.ts'
import { todayIso } from './schedule.ts'
import { relayHttpUrl } from './sync.ts'

const DAY = 24 * 60 * 60 * 1000
const PER_REQUEST = 20

const unreachable = () => new Error(t`Couldn’t reach Waroo. Check your connection.`)

async function call(keys: BookKeys, method: string, query = '', body?: unknown): Promise<Response> {
  let response: Response
  try {
    response = await fetch(relayHttpUrl(`backups/${keys.box}${query}`), {
      method,
      headers: { Authorization: `Bearer ${keys.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
    })
  } catch {
    throw unreachable()
  }
  if (response.status === 507) throw new Error(t`Your backup is full.`)
  if (!response.ok && response.status !== 404) throw unreachable()
  return response
}

interface Page {
  items: { seq: number; data: string }[]
  upTo: number
  done: boolean
  /** Set when the box was made, so one that was deleted and started again can be told apart. */
  born: string
}

/** Everything in the box after `since`. Null: there's no box. */
async function fetchBox(keys: BookKeys, since: number): Promise<{ data: string[]; upTo: number; born: string } | null> {
  const data: string[] = []
  let cursor = since
  for (;;) {
    const response = await call(keys, 'GET', `?since=${cursor}`)
    if (response.status === 404) return null
    const page = (await response.json()) as Page
    data.push(...page.items.map((i) => i.data))
    cursor = page.upTo
    if (page.done || page.items.length === 0) return { data, upTo: cursor, born: page.born }
  }
}

async function open(data: string[], key: string) {
  const batches = await Promise.all(data.map((d) => openBatch(d, key)))
  return { ops: batches.flatMap((b) => b ?? []), opened: batches.filter((b) => b !== null).length }
}

/** One at a time, across every open window. */
const alone = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks ? (navigator.locks.request('waroo-book-backup', work) as Promise<T>) : work()

async function run(): Promise<void> {
  const state = await backupState()
  if (!state?.server) return
  const keys = await keysFor(state.code)
  let since = state.cursor ?? 0
  let box = await fetchBox(keys, since)
  if (box && box.born !== state.born && since > 0) box = await fetchBox(keys, (since = 0))
  if (!box || since === 0) {
    // No box, or a new one: send everything it doesn't turn out to have.
    since = 0
    await markAllPending()
  }
  // Another phone with the same code may have added something.
  if (box) await mergeOps((await open(box.data, keys.key)).ops, { onServer: true })

  const pending = await pendingOps()
  let cursor = box?.upTo ?? 0
  let born = box?.born
  if (pending.length > 0 || !box) {
    const batches = await lockBatches(pending, keys.key)
    for (let i = 0; i < batches.length; i += PER_REQUEST) {
      const part = batches.slice(i, i + PER_REQUEST)
      const response = await call(keys, 'POST', '', { items: part.map((b) => ({ id: newId(), data: b.data })) })
      if (!response.ok) throw unreachable()
      const sent = (await response.json()) as { last: number; born: string }
      born = sent.born
      await markBackedUp(part.flatMap((b) => b.ids))
      // Skip reading our own back, unless something else arrived in between.
      if (sent.last === cursor + part.length) cursor = sent.last
    }
  }
  await updateBackup({ cursor, born, last: new Date().toISOString() })
}

export const backupNow = () => alone(run)

/** Backs up if a day has passed and there's something to back up. Quiet: it tries again next time. */
export async function backupIfDue(): Promise<void> {
  if (!moneyOn() || navigator.onLine === false) return
  await alone(async () => {
    const state = await backupState()
    if (!state?.server) return
    if (state.last) {
      const age = Date.now() - Date.parse(state.last)
      // A clock set back shouldn't put backups off, so a time in the future counts as due.
      if (age >= 0 && age < DAY) return
      if ((await pendingOps()).length === 0) return
    }
    await run()
  }).catch((err) => console.warn('backup', String(err)))
}

/** Checks for a due backup now, and whenever the app comes back to the screen or online. */
export function watchBackups(): () => void {
  const check = () => {
    if (document.visibilityState === 'visible') void backupIfDue()
  }
  check()
  document.addEventListener('visibilitychange', check)
  addEventListener('online', check)
  return () => {
    document.removeEventListener('visibilitychange', check)
    removeEventListener('online', check)
  }
}

/** Starts using a code this phone made and the person has kept. */
export async function startBackup(code: string, server: boolean): Promise<void> {
  await updateBackup({ code, server })
  if (server) await backupNow()
}

/** Brings back what's in the server's box for this code, and carries on backing up to it. */
export async function restoreFromServer(code: string): Promise<number> {
  const keys = await keysFor(code)
  const box = await fetchBox(keys, 0)
  if (!box) throw new Error(t`There’s no backup for this code.`)
  const { ops, opened } = await open(box.data, keys.key)
  if (opened === 0) throw new Error(t`There’s no backup for this code.`)
  const added = await mergeOps(ops, { onServer: true })
  await updateBackup({ code, server: true, cursor: box.upTo, born: box.born, last: new Date().toISOString() })
  return added
}

/** Deletes the server's copy and stops sending. What's on the phone stays. */
export async function deleteServerBackup(): Promise<void> {
  await alone(async () => {
    const state = await backupState()
    if (!state) return
    await call(await keysFor(state.code), 'DELETE')
    await updateBackup({ server: false, cursor: undefined, born: undefined, last: undefined })
    await markAllPending()
  })
}

// ---- As a file ----

const FILE_KIND = 'waroo-money-backup'

/** Everything in the book as a locked file. */
export async function backupFile(code: string): Promise<File> {
  const { key } = await keysFor(code)
  const items = (await lockBatches(await bookOps(), key)).map((b) => b.data)
  return new File([JSON.stringify({ kind: FILE_KIND, v: 1, items })], `waroo-money-${todayIso()}.json`, { type: 'application/json' })
}

export async function restoreFromFile(file: File, code: string): Promise<number> {
  let items: unknown
  try {
    const parsed = JSON.parse(await file.text()) as { kind?: unknown; items?: unknown }
    if (parsed.kind === FILE_KIND) items = parsed.items
  } catch {
    // Not JSON: said below.
  }
  if (!Array.isArray(items) || !items.every((i) => typeof i === 'string')) throw new Error(t`That isn’t a Waroo backup file.`)
  const { key } = await keysFor(code)
  const { ops, opened } = await open(items as string[], key)
  if (opened === 0) throw new Error(t`This code doesn’t open that file.`)
  const added = await mergeOps(ops, { onServer: false })
  if (!(await backupState())) await updateBackup({ code, server: false })
  return added
}

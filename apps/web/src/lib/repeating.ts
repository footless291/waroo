/**
 * Repeating payments: "¥1,500 to the podcast, every month on the 1st".
 * Yours alone, kept on this phone (they move with it), to a friend or to
 * any Lightning address or BOLT12 offer. Waroo reminds you when one's due,
 * and you pay with a tap. Paying a friend also tells them, in your
 * friendship; paying anyone else is recorded here, with the proof.
 */
import { isLightningAddress, isOffer, type BitcoinProof } from '@waroo/ledger'
import { getSetting, newId, setSetting } from './db.ts'
import type { Every } from './schedule.ts'

export interface Repeating {
  id: string
  /** Who it's to, as you call them. */
  name: string
  /** A friend: the friendship's group id. Paid to their own addresses, in their order. */
  friend?: string
  /** Anyone else: where they receive, in order (Lightning addresses, BOLT12 offers). */
  targets?: string[]
  amount: number
  currency: string
  note?: string
  every: Every
  start: string
  /** Periods paid (their due dates), with the proof. */
  paid: { period: string; at: string; bitcoin?: BitcoinProof }[]
}

const KEY = 'repeating'

export async function repeatingList(): Promise<Repeating[]> {
  const list = (await getSetting(KEY)) as Repeating[] | undefined
  return Array.isArray(list) ? list : []
}

async function save(list: Repeating[]) {
  await setSetting(KEY, list)
  void import('./reminders.ts').then((r) => r.scheduleReminders())
}

export async function saveRepeating(item: Omit<Repeating, 'id' | 'paid'> & { id?: string }): Promise<Repeating> {
  const list = await repeatingList()
  const existing = item.id ? list.find((r) => r.id === item.id) : undefined
  const next: Repeating = { ...item, id: existing?.id ?? newId(), paid: existing?.paid ?? [] }
  await save(existing ? list.map((r) => (r.id === next.id ? next : r)) : [...list, next])
  return next
}

export async function deleteRepeating(id: string) {
  await save((await repeatingList()).filter((r) => r.id !== id))
}

export async function markRepeatingPaid(id: string, period: string, bitcoin?: BitcoinProof) {
  const list = await repeatingList()
  await save(list.map((r) => (r.id === id && !r.paid.some((p) => p.period === period) ? { ...r, paid: [...r.paid, { period, at: new Date().toISOString(), ...(bitcoin ? { bitcoin } : {}) }] } : r)))
}

/** Where a payment can go: Lightning addresses (name@domain) and BOLT12 offers. */
export const isTarget = (t: string) => isLightningAddress(t) || isOffer(t)

/** Checks a list that came from elsewhere (a move to a new phone): anything odd is dropped. */
export function cleanRepeating(list: unknown): Repeating[] {
  if (!Array.isArray(list)) return []
  return list.filter(
    (r): r is Repeating =>
      typeof r === 'object' && r !== null &&
      typeof r.id === 'string' && typeof r.name === 'string' && r.name.length <= 80 &&
      Number.isSafeInteger(r.amount) && r.amount > 0 && /^[A-Z]{3}$/.test(r.currency) &&
      ['week', 'month', 'year'].includes(r.every) && /^\d{4}-\d{2}-\d{2}$/.test(r.start) &&
      Array.isArray(r.paid) &&
      (r.targets === undefined || (Array.isArray(r.targets) && r.targets.length <= 5 && r.targets.every((t: unknown) => typeof t === 'string' && isTarget(t)))),
  ).slice(0, 100)
}

/** Adds moved-in repeating payments to this phone's (on a fresh phone). */
export async function addMovedRepeating(list: Repeating[]) {
  const mine = await repeatingList()
  const have = new Set(mine.map((r) => r.id))
  await save([...mine, ...list.filter((r) => !have.has(r.id))])
}

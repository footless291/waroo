/**
 * The private book: your own spending and budget, for nobody but you.
 *
 * It's a separate ledger from the groups', with its own small log of changes.
 * Nothing in it is ever written to a group. Your share of group expenses is
 * read live from the groups (lib/money.ts) and never copied in here.
 *
 * Like the groups' log, nothing is edited in place: each change is added, and
 * the latest one for each thing wins, in an order every phone agrees on. That
 * lets a backup be merged into a phone that already has some of it.
 *
 * This file is pure: no storage, no network, no screens.
 */
import { minorDigits } from '@waroo/ledger'

export const CATEGORIES = ['groceries', 'eating', 'home', 'transport', 'shopping', 'health', 'fun', 'other'] as const
export type Category = (typeof CATEGORIES)[number]

export interface Entry {
  id: string
  title: string
  /** Minor units, always positive. */
  amount: number
  currency: string
  /** YYYY-MM-DD */
  date: string
  category: Category
}

export interface Budget {
  amount: number
  currency: string
}

export type Change =
  | { type: 'entry.saved'; entry: Entry }
  | { type: 'entry.deleted'; entryId: string }
  /** The monthly budget from this month (YYYY-MM) on. Null: no budget from then. */
  | { type: 'budget.set'; from: string; budget: Budget | null }

export type BookOp = Change & { id: string; clock: number; at: string }

export interface Book {
  entries: Entry[]
  /** Oldest first. */
  budgets: { from: string; budget: Budget | null }[]
}

const MAX_AMOUNT = 1_000_000_000_000
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)
const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)

function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

function isMoney(v: Record<string, unknown>): boolean {
  if (!Number.isSafeInteger(v.amount) || (v.amount as number) <= 0 || (v.amount as number) > MAX_AMOUNT) return false
  if (typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) return false
  try {
    minorDigits(v.currency)
    return true
  } catch {
    return false
  }
}

/**
 * Whether something from a backup can be kept in the log. Only the outside is
 * checked: a kind of change this version doesn't know is kept, so an older
 * app can't lose what a newer one wrote. `replayBook` skips it.
 */
export function isOp(v: unknown): v is BookOp {
  return isObject(v) && isId(v.id) && typeof v.type === 'string' && v.type.length <= 40 &&
    Number.isSafeInteger(v.clock) && (v.clock as number) >= 0 && (v.clock as number) < 1e12 &&
    typeof v.at === 'string' && v.at.length <= 40
}

/** Whether this version understands the change and everything in it makes sense. */
export function isGoodChange(op: unknown): op is Change {
  if (!isObject(op)) return false
  switch (op.type) {
    case 'entry.saved': {
      const e = op.entry
      return isObject(e) && isId(e.id) && typeof e.title === 'string' && e.title.length <= 200 && isMoney(e) &&
        isDate(e.date) && CATEGORIES.includes(e.category as Category)
    }
    case 'entry.deleted':
      return isId(op.entryId)
    case 'budget.set':
      return isMonth(op.from) && (op.budget === null || (isObject(op.budget) && isMoney(op.budget)))
    default:
      return false
  }
}

export const inOrder = (a: BookOp, b: BookOp) => a.clock - b.clock || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function replayBook(ops: BookOp[]): Book {
  const entries = new Map<string, Entry>()
  const budgets = new Map<string, Budget | null>()
  for (const op of [...ops].sort(inOrder)) {
    if (!isGoodChange(op)) continue
    if (op.type === 'entry.saved') entries.set(op.entry.id, op.entry)
    else if (op.type === 'entry.deleted') entries.delete(op.entryId)
    else budgets.set(op.from, op.budget)
  }
  return {
    entries: [...entries.values()].sort((a, b) => b.date.localeCompare(a.date)),
    budgets: [...budgets].map(([from, budget]) => ({ from, budget })).sort((a, b) => a.from.localeCompare(b.from)),
  }
}

/** The budget that applies to a month: the latest one set for it or an earlier month. */
export function budgetFor(book: Book, month: string): Budget | null {
  return book.budgets.filter((b) => b.from <= month).at(-1)?.budget ?? null
}

export type SpendKind =
  /** Typed in here. */
  | 'mine'
  /** Your share of a group's or friend's expense. */
  | 'share'
  /** Money sent to a friend that wasn't settling up: a gift, a subscription. */
  | 'sent'
  /** A repeating payment to someone who isn't a friend on Waroo. */
  | 'repeating'

export interface Spend {
  key: string
  kind: SpendKind
  title: string
  /** What it cost you. Negative for your share of a refund. */
  amount: number
  currency: string
  date: string
  category?: Category
  /** For a share: the whole expense, and where it's from. */
  total?: number
  from?: string
  /** In-app path to open it. */
  route?: string
}

export interface Summary {
  currency: string
  spent: number
  /** Of `spent`: your shares of group and friend expenses. */
  shared: number
  budget: number | null
  /** Budget minus spent; negative when over. */
  left: number | null
  /** Spending in other currencies, which isn't converted or counted. */
  uncounted: { currency: string; amount: number }[]
}

/** Adds up one month's spending in one currency. */
export function summarise(spends: Spend[], budget: Budget | null, fallbackCurrency: string): Summary {
  const currency = budget?.currency ?? fallbackCurrency
  let spent = 0
  let shared = 0
  const other = new Map<string, number>()
  for (const s of spends) {
    if (s.currency === currency) {
      spent += s.amount
      if (s.kind === 'share') shared += s.amount
    } else other.set(s.currency, (other.get(s.currency) ?? 0) + s.amount)
  }
  return {
    currency,
    spent,
    shared,
    budget: budget?.amount ?? null,
    left: budget ? budget.amount - spent : null,
    uncounted: [...other].map(([c, amount]) => ({ currency: c, amount })).filter((o) => o.amount !== 0),
  }
}

/** The month before or after: shiftMonth('2026-12', 1) is '2027-01'. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const total = y * 12 + (m - 1) + by
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`
}

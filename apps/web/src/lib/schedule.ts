/**
 * Repeating dates, for repeating payments and subscriptions. A schedule is
 * a start date and how often: every week, month or year from then. A month
 * that's too short for the day (the 31st in June) uses its last day. Every
 * phone works the dates out the same way, so nobody has to send reminders.
 */

export type Every = 'week' | 'month' | 'year'

export interface Schedule {
  every: Every
  /** The first due date, YYYY-MM-DD. Later ones follow from it. */
  start: string
}

const parse = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return { y, m, d }
}
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** The n-th due date (0 is the start). */
export function nthDue(schedule: Schedule, n: number): string {
  const { y, m, d } = parse(schedule.start)
  if (schedule.every === 'week') {
    const t = new Date(Date.UTC(y, m - 1, d + 7 * n))
    return t.toISOString().slice(0, 10)
  }
  const months = schedule.every === 'month' ? n : 12 * n
  const total = m - 1 + months
  const yy = y + Math.floor(total / 12)
  const mm = (total % 12) + 1
  return iso(yy, mm, Math.min(d, daysIn(yy, mm)))
}

/** Due dates from the start up to and including `until`. */
export function dueDates(schedule: Schedule, until: string, max = 500): string[] {
  const out: string[] = []
  for (let n = 0; n < max; n++) {
    const date = nthDue(schedule, n)
    if (date > until) break
    out.push(date)
  }
  return out
}

/** The first due date after `after`. */
export function nextDue(schedule: Schedule, after: string): string {
  for (let n = 0; n < 5000; n++) {
    const date = nthDue(schedule, n)
    if (date > after) return date
  }
  return nthDue(schedule, 5000)
}

/** Due and not yet paid, up to today: the oldest first. Only the last few count, so a forgotten plan doesn't pile up forever. */
export function unpaid(schedule: Schedule, paid: ReadonlySet<string>, today: string, keep = 3): string[] {
  return dueDates(schedule, today).filter((d) => !paid.has(d)).slice(-keep)
}

/** "Every month on the 25th"-style wording is left to the screens; this gives the day for it. */
export function dayOf(schedule: Schedule): number {
  return parse(schedule.start).d
}

export const todayIso = () => {
  const d = new Date()
  return iso(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

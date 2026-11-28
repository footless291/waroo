/**
 * What's due: repeating payments on this phone, and subscriptions you pay in
 * your friendships. Every phone works the dates out itself; the relay only
 * learns when to wake this phone ("at these times"), never what for, and the
 * notification is written here. Used by the app and the service worker.
 */
import { listGroups, replayGroup, getSetting, setSetting } from './db.ts'
import { repeatingList } from './repeating.ts'
import { nextDue, todayIso, unpaid, type Schedule } from './schedule.ts'
import { pushEndpoint, relayHttpUrl } from './sync.ts'
import { groupTitle } from './title.ts'

export interface Due {
  key: string
  kind: 'repeating' | 'plan'
  /** Who it's to. */
  name: string
  note?: string
  amount: number
  currency: string
  /** The period's due date. */
  period: string
  /** Where tapping goes: the payment screen for this period. */
  route: string
}

interface Upcoming {
  schedule: Schedule
  paid: Set<string>
}

async function everything(): Promise<{ due: Due[]; upcoming: Upcoming[] }> {
  const today = todayIso()
  const due: Due[] = []
  const upcoming: Upcoming[] = []
  for (const r of await repeatingList()) {
    const schedule = { every: r.every, start: r.start }
    const paid = new Set(r.paid.map((p) => p.period))
    upcoming.push({ schedule, paid })
    for (const period of unpaid(schedule, paid, today)) {
      due.push({ key: `r:${r.id}:${period}`, kind: 'repeating', name: r.name, note: r.note, amount: r.amount, currency: r.currency, period, route: `/repeating/${r.id}/pay?period=${period}` })
    }
  }
  for (const group of await listGroups()) {
    if (!group.friend) continue
    const state = await replayGroup(group.id)
    if (state.members.get(group.meId)?.left) continue
    for (const plan of state.plans.values()) {
      if (plan.status !== 'active' || plan.to !== group.meId) continue
      const schedule = { every: plan.every, start: plan.start }
      upcoming.push({ schedule, paid: plan.paid })
      for (const period of unpaid(schedule, plan.paid, today)) {
        due.push({
          key: `p:${plan.id}:${period}`,
          kind: 'plan',
          name: groupTitle(state, group),
          note: plan.note,
          amount: plan.amount,
          currency: plan.currency,
          period,
          route: `/g/${group.id}/send?plan=${plan.id}&period=${period}`,
        })
      }
    }
  }
  return { due: due.sort((a, b) => a.period.localeCompare(b.period)), upcoming }
}

/** Everything due today or overdue, oldest first. */
export async function dueNow(): Promise<Due[]> {
  return (await everything()).due
}

/** Hour of the day reminders arrive, on the due date. */
const REMIND_AT = 9

/**
 * Tells the relay when to wake this phone: the next due date of each
 * repeating payment and subscription (and the one after), at 9am here.
 * Only if notifications are on.
 */
export async function scheduleReminders(): Promise<void> {
  try {
    const endpoint = await pushEndpoint()
    if (!endpoint) return
    const today = todayIso()
    const times = new Set<number>()
    for (const { schedule } of (await everything()).upcoming) {
      let after = today
      for (let i = 0; i < 2; i++) {
        const date = nextDue(schedule, after)
        const [y, m, d] = date.split('-').map(Number) as [number, number, number]
        times.add(new Date(y, m - 1, d, REMIND_AT).getTime())
        after = date
      }
    }
    // Something overdue: a nudge tomorrow morning too.
    if ((await dueNow()).length) {
      const t = new Date()
      times.add(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, REMIND_AT).getTime())
    }
    const sorted = [...times].filter((t) => t > Date.now()).sort((a, b) => a - b).slice(0, 20)
    const last = (await getSetting('reminderTimes')) as string | undefined
    if (last === sorted.join(',')) return
    const res = await fetch(relayHttpUrl('wakes'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, times: sorted }),
    })
    if (res.ok) await setSetting('reminderTimes', sorted.join(','))
  } catch (err) {
    console.warn('reminders', err)
  }
}

/** For the service worker: what's due that this phone hasn't been reminded of today. */
export async function freshReminders(): Promise<Due[]> {
  const today = todayIso()
  const seen = ((await getSetting('reminded')) as { day: string; keys: string[] } | undefined) ?? { day: '', keys: [] }
  const keys = seen.day === today ? new Set(seen.keys) : new Set<string>()
  const fresh = (await dueNow()).filter((d) => !keys.has(d.key))
  if (fresh.length) await setSetting('reminded', { day: today, keys: [...keys, ...fresh.map((d) => d.key)] })
  return fresh
}

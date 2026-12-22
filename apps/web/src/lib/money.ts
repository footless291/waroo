/** Everything you spent in a month: what you typed in, and your real share of what you split. */
import { localDay } from '../components/MonthList.tsx'
import { recentActivity } from './activity.ts'
import { budgetFor, summarise, type Spend, type Summary } from './book.ts'
import { getBook } from './bookStore.ts'
import { listGroups } from './db.ts'
import { repeatingList } from './repeating.ts'

/**
 * Settling up is left out: the expense already counted when it was split, and
 * paying it back isn't spending again.
 */
export async function allSpending(): Promise<Spend[]> {
  const out: Spend[] = (await getBook()).entries.map((e) => ({
    key: `m:${e.id}`,
    kind: 'mine',
    title: e.title,
    amount: e.amount,
    currency: e.currency,
    date: e.date,
    category: e.category,
    route: `/money/e/${e.id}`,
  }))
  for (const item of await recentActivity()) {
    if (item.kind === 'expense' && item.myShare) {
      out.push({
        key: item.key,
        kind: 'share',
        title: item.title,
        amount: item.myShare,
        currency: item.currency,
        date: item.date,
        total: item.amount,
        from: item.groupName,
        route: `/g/${item.groupId}/e/${item.key.split(':')[2]}`,
      })
    } else if (item.kind === 'payment' && item.gift && item.from === null) {
      out.push({
        key: item.key,
        kind: 'sent',
        title: item.note || (item.to ?? ''),
        amount: item.amount,
        currency: item.currency,
        date: item.date,
        ...(item.note && item.to ? { from: item.to } : {}),
        route: `/g/${item.groupId}/payments`,
      })
    }
  }
  // Paying a friend is already in the friendship as money sent.
  for (const r of (await repeatingList()).filter((x) => !x.friend)) {
    for (const p of r.paid) {
      out.push({
        key: `r:${r.id}:${p.period}`,
        kind: 'repeating',
        title: r.name,
        amount: r.amount,
        currency: r.currency,
        date: localDay(p.at),
        route: `/repeating/${r.id}`,
      })
    }
  }
  return out.filter((s) => s.date).sort((a, b) => b.date.localeCompare(a.date))
}

/** The currency to start with when there's no budget: the last one used here, or in a group. */
export async function usualCurrency(): Promise<string> {
  return (await getBook()).entries[0]?.currency ?? (await listGroups())[0]?.currency ?? 'JPY'
}

export async function monthMoney(month: string): Promise<{ spends: Spend[]; summary: Summary }> {
  const spends = (await allSpending()).filter((s) => s.date.startsWith(month))
  return { spends, summary: summarise(spends, budgetFor(await getBook(), month), await usualCurrency()) }
}

import { t } from '@lingui/core/macro'
import { parseAmount } from '@waroo/ledger'
import { useState, type FormEvent } from 'react'
import { AmountInput } from '../components/AmountInput.tsx'
import { DateField } from '../components/DateField.tsx'
import { Header, PageTitle } from '../components/Header.tsx'
import { monthLabel, PAGE, ShowMore } from '../components/MonthList.tsx'
import { budgetFor, CATEGORIES, shiftMonth, type Budget, type Category, type Entry, type Spend, type Summary } from '../lib/book.ts'
import { backupState, changeBook, getBook, pendingOps } from '../lib/bookStore.ts'
import { newId } from '../lib/db.ts'
import { CURRENCIES, formatDate, money, toInput } from '../lib/format.ts'
import { go, useLoad } from '../lib/hooks.ts'
import { ledgerText } from '../lib/ledgerText.ts'
import { monthMoney, usualCurrency } from '../lib/money.ts'
import { todayIso } from '../lib/schedule.ts'

const LATE_MS = 3 * 24 * 60 * 60 * 1000

export function categoryName(c: Category): string {
  switch (c) {
    case 'groceries': return t`Groceries`
    case 'eating': return t`Eating out`
    case 'home': return t`Home and bills`
    case 'transport': return t`Transport`
    case 'shopping': return t`Shopping`
    case 'health': return t`Health`
    case 'fun': return t`Fun`
    default: return t({ context: 'spending category', message: 'Other' })
  }
}

const Arrow = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

/** The Money tab: what's left to spend this month, and what it went on. */
export function MoneyPage() {
  const thisMonth = todayIso().slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [shown, setShown] = useState(PAGE)
  const data = useLoad(async () => ({ month, ...(await monthMoney(month)) }), [month])
  const current = data?.month === month ? data : undefined
  const move = (by: number) => {
    setMonth(shiftMonth(month, by))
    setShown(PAGE)
  }
  const uncounted = current?.summary.uncounted.map((u) => money(u.amount, u.currency)).join(t`, `)
  return (
    <div className="screen with-tabbar">
      <PageTitle>{t`Money`}</PageTitle>
      <div className="month-nav">
        <button className="icon-button" aria-label={t`Month before`} onClick={() => move(-1)}>
          <Arrow d="M15 5l-7 7 7 7" />
        </button>
        <strong aria-live="polite">{monthLabel(month)}</strong>
        <button className="icon-button" aria-label={t`Month after`} disabled={month >= thisMonth} onClick={() => move(1)}>
          <Arrow d="M9 5l7 7-7 7" />
        </button>
      </div>
      {current && (
        <>
          <Hero summary={current.summary} past={month < thisMonth} />
          <BackupNudge />
          {uncounted && <p className="notice">{t`Not counted, because it’s in another currency: ${uncounted}`}</p>}
          {current.spends.length > 0 ? (
            <section className="section">
              <h2 className="section-title">{t`Spending`}</h2>
              <ul className="cards">
                {current.spends.slice(0, shown).map((s) => (
                  <SpendRow key={s.key} spend={s} />
                ))}
              </ul>
              <ShowMore shown={shown} total={current.spends.length} onMore={() => setShown(shown + PAGE)} />
            </section>
          ) : (
            <p className="empty compact">{t`Nothing spent this month yet. Your share of group expenses will show up here by itself.`}</p>
          )}
        </>
      )}
    </div>
  )
}

function Hero({ summary, past }: { summary: Summary; past: boolean }) {
  const { currency, spent, shared, budget, left } = summary
  const spentText = money(spent, currency)
  const own = money(spent - shared, currency)
  const share = money(shared, currency)
  const split = shared !== 0 ? <p className="hero-label">{t`${own} on your own, ${share} your share of split expenses`}</p> : null
  if (budget === null || left === null) {
    return (
      <section className="hero">
        <p className="hero-label">{past ? t`You spent` : t`Spent so far`}</p>
        <p className="hero-amount">{spentText}</p>
        {split}
        {!past && (
          <a className="button primary" href="#/money/budget">
            {t`Set a monthly budget`}
          </a>
        )}
      </section>
    )
  }
  const budgetText = money(budget, currency)
  return (
    <section className="hero">
      <p className="hero-label">{left < 0 ? t`Over budget by` : past ? t`Left over` : t`Left to spend`}</p>
      <p className="hero-amount">{money(Math.abs(left), currency)}</p>
      <span className="budget-bar" aria-hidden="true">
        <span style={{ width: `${Math.max(0, Math.min(100, (spent / budget) * 100))}%` }} />
      </span>
      <p className="hero-label">{t`${spentText} spent of ${budgetText}`}</p>
      {split}
      {!past && (
        <a className="hero-link" href="#/money/budget">
          {t`Change budget`}
        </a>
      )}
    </section>
  )
}

function spendLine(s: Spend): string {
  const from = s.from ?? ''
  const total = money(s.total ?? 0, s.currency)
  const what =
    s.kind === 'mine' ? (s.title ? categoryName(s.category ?? 'other') : '')
    : s.kind === 'share' ? t`${from}, your share of ${total}`
    : s.kind === 'sent' ? (from ? t`Sent to ${from}` : t`Money sent`)
    : t`Repeating payment`
  return [formatDate(s.date), what].filter(Boolean).join(t`, `)
}

function SpendRow({ spend: s }: { spend: Spend }) {
  return (
    <li>
      <a className="card-row" href={`#${s.route}`}>
        <span className="row-main">
          <strong>{s.title || (s.kind === 'mine' ? categoryName(s.category ?? 'other') : '')}</strong>
          <span className="muted">{spendLine(s)}</span>
        </span>
        <span className="amount">{money(s.amount, s.currency)}</span>
      </a>
    </li>
  )
}

/** Says so when there's no backup, or it's fallen behind. Otherwise a quiet link. */
function BackupNudge() {
  const status = useLoad(async () => {
    const [state, pending, book] = await Promise.all([backupState(), pendingOps(), getBook()])
    return { state, pending: pending.length, empty: book.entries.length === 0 && book.budgets.length === 0 }
  }, [])
  if (!status) return null
  const { state, pending, empty } = status
  if (!state) {
    return (
      <section className="notice-card money-nudge">
        <h2>{empty ? t`Used Money on another phone?` : t`Not backed up yet`}</h2>
        <p>{empty ? t`Bring it back with your recovery code.` : t`If you lose this phone, your spending and budget go with it.`}</p>
        <a className="button small outline" href="#/money/backup">
          {empty ? t`Restore` : t`Set up backup`}
        </a>
      </section>
    )
  }
  const late = state.server && pending > 0 && (!state.last || Date.now() - Date.parse(state.last) > LATE_MS)
  if (!late) return null
  return (
    <section className="notice-card money-nudge">
      <h2>{t`Your backup is behind`}</h2>
      <p>{t`Waroo hasn’t managed to back up your latest changes.`}</p>
      <a className="button small outline" href="#/money/backup">
        {t`See backup`}
      </a>
    </section>
  )
}

/** Adding something you spent yourself, or changing it. */
export function SpendingScreen({ id }: { id?: string }) {
  const loaded = useLoad(async () => ({
    entry: id ? ((await getBook()).entries.find((e) => e.id === id) ?? null) : undefined,
    currency: budgetFor(await getBook(), todayIso().slice(0, 7))?.currency ?? (await usualCurrency()),
  }), [id])
  if (!loaded) return <main className="screen" />
  if (loaded.entry === null) {
    return (
      <main className="screen">
        <Header title={t`Not found`} back="/money" />
      </main>
    )
  }
  return <SpendingForm key={id ?? 'new'} existing={loaded.entry} startCurrency={loaded.currency} />
}

function amountIn(text: string, currency: string): { amount: number; problem: string } {
  try {
    const amount = parseAmount(text || '0', currency)
    return { amount, problem: amount > 0 ? '' : t`Enter an amount` }
  } catch (e) {
    return { amount: 0, problem: ledgerText((e as Error).message) }
  }
}

function AmountAndCurrency({ text, currency, onText, onCurrency }: {
  text: string
  currency: string
  onText: (text: string) => void
  onCurrency: (currency: string) => void
}) {
  return (
    <div className="field-row">
      <label className="field grow">
        <span>{t`Amount`}</span>
        <AmountInput value={text} currency={currency} onChange={onText} />
      </label>
      <label className="field">
        <span>{t`Currency`}</span>
        <select value={currency} onChange={(e) => onCurrency(e.target.value)}>
          {[...new Set([currency, ...CURRENCIES])].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
    </div>
  )
}

function SpendingForm({ existing, startCurrency }: { existing?: Entry; startCurrency: string }) {
  const [text, setText] = useState(existing ? toInput(existing.amount, existing.currency) : '')
  const [currency, setCurrency] = useState(existing?.currency ?? startCurrency)
  const [title, setTitle] = useState(existing?.title ?? '')
  const [category, setCategory] = useState<Category>(existing?.category ?? 'groceries')
  const [date, setDate] = useState(existing?.date ?? todayIso())
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const { amount, problem } = amountIn(text, currency)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (problem || busy) return
    setBusy(true)
    await changeBook({ type: 'entry.saved', entry: { id: existing?.id ?? newId(), title: title.trim(), amount, currency, date, category } })
    go('/money')
  }

  return (
    <main className="screen">
      <Header title={existing ? t`Spending` : t`Add spending`} back="/money" />
      <form className="form" onSubmit={save}>
        <AmountAndCurrency text={text} currency={currency} onText={setText} onCurrency={setCurrency} />
        <fieldset className="field">
          <legend>{t`Category`}</legend>
          <div className="category-picker">
            {CATEGORIES.map((c) => (
              <label key={c}>
                <input type="radio" name="category" checked={category === c} onChange={() => setCategory(c)} />
                <span>{categoryName(c)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>{t`What for (optional)`}</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </label>
        <DateField label={t`Date`} value={date} onChange={setDate} />
        <button className="button primary" disabled={!!problem || busy}>
          {t`Save`}
        </button>
        <p className="hint" aria-live="polite">
          {text ? problem : t`Only you can see this. To split something, add it in a group instead.`}
        </p>
      </form>
      {existing && (
        <section className="form delete-group">
          {asking ? (
            <div className="button-row">
              <button className="button outline" onClick={() => setAsking(false)}>
                {t`Keep it`}
              </button>
              <button
                className="button danger-fill"
                onClick={async () => {
                  await changeBook({ type: 'entry.deleted', entryId: existing.id })
                  go('/money')
                }}
              >
                {t`Delete`}
              </button>
            </div>
          ) : (
            <button className="button danger" onClick={() => setAsking(true)}>
              {t`Delete this spending`}
            </button>
          )}
        </section>
      )}
    </main>
  )
}

/** The monthly budget: one amount, from this month on. */
export function BudgetScreen() {
  const month = todayIso().slice(0, 7)
  const loaded = useLoad(async () => ({ budget: budgetFor(await getBook(), month), currency: await usualCurrency() }), [month])
  return loaded ? <BudgetForm month={month} budget={loaded.budget} startCurrency={loaded.currency} /> : <main className="screen" />
}

function BudgetForm({ month, budget, startCurrency }: { month: string; budget: Budget | null; startCurrency: string }) {
  const [text, setText] = useState(budget ? toInput(budget.amount, budget.currency) : '')
  const [currency, setCurrency] = useState(budget?.currency ?? startCurrency)
  const { amount, problem } = amountIn(text, currency)
  const set = async (next: Budget | null) => {
    await changeBook({ type: 'budget.set', from: month, budget: next })
    go('/money')
  }
  return (
    <main className="screen">
      <Header title={t`Monthly budget`} back="/money" />
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!problem) void set({ amount, currency })
        }}
      >
        <p className="lead">{t`How much you’d like to spend in a month, your share of split expenses included. It applies from this month on.`}</p>
        <AmountAndCurrency text={text} currency={currency} onText={setText} onCurrency={setCurrency} />
        <button className="button primary" disabled={!!problem}>
          {t`Save`}
        </button>
        <p className="hint" aria-live="polite">
          {text ? problem : ''}
        </p>
      </form>
      {budget && (
        <section className="form delete-group">
          <button className="button danger" onClick={() => void set(null)}>
            {t`Remove the budget`}
          </button>
        </section>
      )}
    </main>
  )
}

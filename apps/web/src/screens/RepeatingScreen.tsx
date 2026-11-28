import { t } from '@lingui/core/macro'
import { cleanOffer, parseAmount } from '@waroo/ledger'
import { useState, type FormEvent } from 'react'
import { BitcoinPay } from '../components/BitcoinPay.tsx'
import { DateField } from '../components/DateField.tsx'
import { Header } from '../components/Header.tsx'
import { Segmented } from '../components/Segmented.tsx'
import { newId } from '../lib/db.ts'
import { CURRENCIES, formatDate, money, toInput } from '../lib/format.ts'
import { connectedFriends, friendIn } from '../lib/friends.ts'
import { go, useGroup, useLoad } from '../lib/hooks.ts'
import { ledgerText } from '../lib/ledgerText.ts'
import { dueNow, type Due } from '../lib/reminders.ts'
import { deleteRepeating, isTarget, markRepeatingPaid, repeatingList, saveRepeating, type Repeating } from '../lib/repeating.ts'
import { nextDue, todayIso, unpaid, type Every } from '../lib/schedule.ts'

export const everyOptions = (): { value: Every; label: string }[] => [
  { value: 'week', label: t`Weekly` },
  { value: 'month', label: t`Monthly` },
  { value: 'year', label: t`Yearly` },
]

export function everyText(every: Every, start: string) {
  const date = formatDate(start)
  if (every === 'week') return t`Every week, from ${date}`
  if (every === 'year') return t`Every year, from ${date}`
  return t`Every month, from ${date}`
}

/** Payments due now, with a Pay button each: on the Friends tab and the repeating list. */
export function DueCards({ due }: { due: Due[] | undefined }) {
  if (!due?.length) return null
  return (
    <section className="section due-cards">
      <h2 className="section-title">{t`Due`}</h2>
      {due.map((d) => {
        const amount = money(d.amount, d.currency)
        const name = d.name
        return (
          <div key={d.key} className="request-card to-me">
            <p>
              <strong>{t`${amount} to ${name}`}</strong>
              <span className="muted">{[formatDate(d.period), d.note].filter(Boolean).join(t`, `)}</span>
            </p>
            <a className="button small primary" href={`#${d.route}`}>
              {t`Pay`}
            </a>
          </div>
        )
      })}
    </section>
  )
}

/** Your repeating payments, and what's due. */
export function RepeatingListScreen() {
  const list = useLoad(repeatingList, [])
  const due = useLoad(dueNow, [])
  const today = todayIso()
  return (
    <main className="screen">
      <Header title={t`Repeating payments`} back="/friends" />
      <div className="form">
        <p className="lead">{t`Rent, a subscription, pocket money: Waroo reminds you when each is due, and you pay with a tap. Only you see these.`}</p>
        <DueCards due={due} />
        {list && list.length > 0 && (
          <ul className="cards">
            {list.map((r) => {
              const schedule = { every: r.every, start: r.start }
              const paid = new Set(r.paid.map((p) => p.period))
              const late = unpaid(schedule, paid, today).length
              const next = formatDate(nextDue(schedule, today))
              return (
                <li key={r.id}>
                  <a className="card-row" href={`#/repeating/${r.id}`}>
                    <span className="row-main">
                      <strong>{r.name}</strong>
                      <span className="muted">{[everyText(r.every, r.start), r.note].filter(Boolean).join(t`, `)}</span>
                      <span className={late ? 'owes small' : 'muted small'}>{late ? t`Due now` : t`Next: ${next}`}</span>
                    </span>
                    <span className="amount">{money(r.amount, r.currency)}</span>
                  </a>
                </li>
              )
            })}
          </ul>
        )}
        <a className="button primary" href="#/repeating/new">
          {t`Add a repeating payment`}
        </a>
      </div>
    </main>
  )
}

const SOMEONE = '+someone'

/** Adding or changing a repeating payment. */
export function RepeatingEditScreen({ id }: { id?: string }) {
  const friends = useLoad(connectedFriends, [])
  const existing = useLoad(async () => (id ? (await repeatingList()).find((r) => r.id === id) : undefined), [id])
  const loaded = !id || existing !== undefined
  return loaded && friends ? <RepeatingForm key={existing?.id ?? 'new'} existing={existing} friends={friends.map((f) => ({ id: f.friendship.id, name: f.name, currency: f.state.currency ?? f.friendship.currency }))} /> : <main className="screen" />
}

function RepeatingForm({ existing, friends }: { existing?: Repeating; friends: { id: string; name: string; currency: string }[] }) {
  const [who, setWho] = useState(existing?.friend ?? (existing ? SOMEONE : (friends[0]?.id ?? SOMEONE)))
  const [name, setName] = useState(existing?.friend ? '' : (existing?.name ?? ''))
  const [target, setTarget] = useState(existing?.targets?.join('\n') ?? '')
  const [amountText, setAmountText] = useState(existing ? toInput(existing.amount, existing.currency) : '')
  const [currency, setCurrency] = useState(existing?.currency ?? friends.find((f) => f.id === who)?.currency ?? 'JPY')
  const [note, setNote] = useState(existing?.note ?? '')
  const [every, setEvery] = useState<Every>(existing?.every ?? 'month')
  const [start, setStart] = useState(existing?.start ?? todayIso())
  const [busy, setBusy] = useState(false)

  const friend = friends.find((f) => f.id === who)
  const targets = target.split(/\s+/).map((x) => (x.startsWith('lno') || x.includes('lno1') ? cleanOffer(x) : x.trim().toLowerCase())).filter(Boolean)
  let amount = 0
  let problem = ''
  try {
    amount = parseAmount(amountText || '0', currency)
    if (amount <= 0) problem = t`Enter an amount`
  } catch (e) {
    problem = ledgerText((e as Error).message)
  }
  if (!friend) {
    if (!name.trim()) problem = problem || t`Who is it to?`
    else if (targets.length === 0 || !targets.every(isTarget)) problem = problem || t`Add their Lightning address or BOLT12 offer`
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    if (problem || busy) return
    setBusy(true)
    await saveRepeating({
      ...(existing ? { id: existing.id } : {}),
      name: friend ? friend.name : name.trim(),
      ...(friend ? { friend: friend.id } : { targets }),
      amount,
      currency,
      ...(note.trim() ? { note: note.trim() } : {}),
      every,
      start,
    })
    go('/repeating')
  }

  async function remove() {
    if (!existing) return
    await deleteRepeating(existing.id)
    go('/repeating')
  }

  return (
    <main className="screen">
      <Header title={existing ? t`Repeating payment` : t`Add a repeating payment`} back="/repeating" />
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>{t`To`}</span>
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            {friends.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
            <option value={SOMEONE}>{t`Someone else`}</option>
          </select>
        </label>
        {!friend && (
          <>
            <label className="field">
              <span>{t`Name`}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={t`Podcast`} />
            </label>
            <label className="field">
              <span>{t`Lightning address or BOLT12 offer`}</span>
              <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="name@wallet.com" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
          </>
        )}
        <div className="field-row">
          <label className="field grow">
            <span>{t`Amount`}</span>
            <input className="amount-input" value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="decimal" placeholder="0" />
          </label>
          <label className="field">
            <span>{t`Currency`}</span>
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {[...new Set([currency, ...CURRENCIES])].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="field">
          <legend>{t`How often`}</legend>
          <Segmented label={t`How often`} options={everyOptions()} value={every} onChange={setEvery} />
        </fieldset>
        <DateField label={t`First payment`} value={start} onChange={setStart} />
        <label className="field">
          <span>{t`Note (optional)`}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </label>
        {friend && <p className="hint">{t`Paid to ${friend.name}’s own wallets, in their order. They see each payment.`}</p>}
        <button className="button primary" disabled={!!problem || busy}>
          {t`Save`}
        </button>
        <p className="hint" aria-live="polite">
          {amountText ? problem : ''}
        </p>
      </form>
      {existing && (
        <section className="form delete-group">
          {existing.paid.length > 0 && (
            <p className="muted">{t`Paid: ${existing.paid.map((p) => formatDate(p.period)).join(', ')}`}</p>
          )}
          <button className="button danger" onClick={() => void remove()}>
            {t`Stop this repeating payment`}
          </button>
        </section>
      )}
    </main>
  )
}

/** Paying one period of a repeating payment. */
export function RepeatingPayScreen({ id, params }: { id: string; params: URLSearchParams }) {
  const item = useLoad(async () => (await repeatingList()).find((r) => r.id === id) ?? null, [id])
  const period = params.get('period') ?? todayIso()
  if (item === undefined) return <main className="screen" />
  if (item === null) {
    go('/repeating')
    return null
  }
  return item.friend ? <PayFriend item={item} period={period} /> : <PayAddress item={item} period={period} />
}

function PayHeader({ item, period }: { item: Repeating; period: string }) {
  const name = item.name
  const date = formatDate(period)
  return (
    <>
      <Header title={t`Pay ${name}`} back="/repeating" />
      <p className="lead">{[t`${money(item.amount, item.currency)}, due ${date}`, item.note].filter(Boolean).join(t`, `)}</p>
    </>
  )
}

function PayAddress({ item, period }: { item: Repeating; period: string }) {
  return (
    <main className="screen">
      <PayHeader item={item} period={period} />
      <section className="form">
        <BitcoinPay
          to=""
          payee={{ name: item.name, targets: item.targets ?? [] }}
          amount={item.amount}
          currency={item.currency}
          onProof={(bitcoin) => markRepeatingPaid(item.id, period, bitcoin)}
          onRecorded={() => {}}
          onPaid={() => go('/repeating')}
        />
      </section>
    </main>
  )
}

function PayFriend({ item, period }: { item: Repeating; period: string }) {
  const group = useGroup(item.friend!)
  if (!group) return <main className="screen" />
  const friend = friendIn(group.state, group.meta.meId)
  return (
    <main className="screen">
      <PayHeader item={item} period={period} />
      <section className="form">
        {friend ? (
          <BitcoinPay
            meta={group.meta}
            state={group.state}
            to={friend.id}
            amount={item.amount}
            currency={item.currency}
            drafts={(bitcoin) => [
              { type: 'money.sent', sent: { id: newId(), from: group.meta.meId, to: friend.id, amount: item.amount, currency: item.currency, bitcoin, ...(item.note ? { note: item.note } : {}) } },
            ]}
            onRecorded={() => void markRepeatingPaid(item.id, period)}
            onPaid={() => go('/repeating')}
          />
        ) : (
          <p className="notice">{t`You’re not connected with ${item.name} any more.`}</p>
        )}
      </section>
    </main>
  )
}

/** Offering a friend a subscription: they pay you this, every week, month or year. */
export function PlanOfferScreen({ groupId }: { groupId: string }) {
  const group = useGroup(groupId)
  const [amountText, setAmountText] = useState('')
  const [pickedCurrency, setCurrency] = useState<string>()
  const [note, setNote] = useState('')
  const [every, setEvery] = useState<Every>('month')
  const [start, setStart] = useState(todayIso())
  const [busy, setBusy] = useState(false)
  if (!group) return <main className="screen" />
  const { meta, state } = group
  const friend = friendIn(state, meta.meId)
  if (!friend) {
    go(`/g/${groupId}`)
    return null
  }
  const currency = pickedCurrency ?? state.currency ?? meta.currency
  let amount = 0
  let problem = ''
  try {
    amount = parseAmount(amountText || '0', currency)
    if (amount <= 0) problem = t`Enter an amount`
  } catch (e) {
    problem = ledgerText((e as Error).message)
  }
  if (!note.trim()) problem = problem || t`Say what it’s for`
  const name = friend.name

  async function offer(e: FormEvent) {
    e.preventDefault()
    if (problem || busy) return
    setBusy(true)
    const { append } = await import('../lib/db.ts')
    await append(meta, [{ type: 'plan.offered', plan: { id: newId(), from: meta.meId, to: friend!.id, amount, currency, note: note.trim(), every, start } }])
    go(`/g/${groupId}`)
  }

  return (
    <main className="screen">
      <Header title={t`Set up a subscription`} back={`/g/${groupId}`} />
      <form className="form" onSubmit={offer}>
        <p className="lead">{t`${name} pays you this on a schedule. Once they accept, Waroo reminds them when it’s due, and you see each payment.`}</p>
        <label className="field">
          <span>{t`What for`}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder={t`Rent`} />
        </label>
        <div className="field-row">
          <label className="field grow">
            <span>{t`Amount`}</span>
            <input className="amount-input" value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="decimal" placeholder="0" />
          </label>
          <label className="field">
            <span>{t`Currency`}</span>
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {[...new Set([currency, ...CURRENCIES])].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="field">
          <legend>{t`How often`}</legend>
          <Segmented label={t`How often`} options={everyOptions()} value={every} onChange={setEvery} />
        </fieldset>
        <DateField label={t`First payment`} value={start} onChange={setStart} />
        <button className="button primary" disabled={!!problem || busy}>
          {t`Send to ${name}`}
        </button>
      </form>
    </main>
  )
}

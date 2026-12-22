import assert from 'node:assert/strict'
import { test } from 'node:test'
import { budgetFor, replayBook, shiftMonth, summarise, type BookOp, type Spend } from './book.ts'
import { keysFor, lockBatches, newRecoveryCode, openBatch, readRecoveryCode, SIZES } from './bookBox.ts'
import { fromB64url } from './crypto.ts'

const entry = (id: string, amount: number, over = {}) => ({ id, title: 'Lunch', amount, currency: 'JPY', date: '2026-12-05', category: 'eating' as const, ...over })
const op = (clock: number, change: object, id = `op-${clock}`) => ({ ...change, id, clock, at: '2026-12-05T03:00:00Z' }) as BookOp

test('the latest change wins, whatever order they arrive in', () => {
  const ops = [
    op(1, { type: 'entry.saved', entry: entry('a', 900) }),
    op(2, { type: 'entry.saved', entry: entry('b', 500) }),
    op(3, { type: 'entry.saved', entry: entry('a', 1200) }),
    op(4, { type: 'entry.deleted', entryId: 'b' }),
  ]
  for (const list of [ops, [...ops].reverse()]) assert.deepEqual(replayBook(list).entries.map((e) => [e.id, e.amount]), [['a', 1200]])
})

test('changes that make no sense, or are from a newer app, are skipped', () => {
  const bad = [
    op(1, { type: 'entry.saved', entry: entry('a', -5) }),
    op(2, { type: 'entry.saved', entry: entry('b', 1.5) }),
    op(3, { type: 'entry.saved', entry: entry('c', 5, { date: '2026-02-31' }) }),
    op(4, { type: 'entry.saved', entry: entry('d', 5, { currency: 'yen' }) }),
    op(5, { type: 'holding.saved', holding: {} }),
    op(6, { type: 'budget.set', from: '2026-13', budget: null }),
  ]
  assert.deepEqual(replayBook(bad), { entries: [], budgets: [] })
})

test('a new budget leaves earlier months alone', () => {
  const book = replayBook([
    op(1, { type: 'budget.set', from: '2026-10', budget: { amount: 100000, currency: 'JPY' } }),
    op(2, { type: 'budget.set', from: '2026-12', budget: { amount: 80000, currency: 'JPY' } }),
  ])
  assert.equal(budgetFor(book, '2026-09'), null)
  assert.equal(budgetFor(book, '2026-11')?.amount, 100000)
  assert.equal(budgetFor(book, '2027-01')?.amount, 80000)
})

test('left to spend counts your share, not the whole bill, and doesn’t mix currencies', () => {
  const spends: Spend[] = [
    { key: '1', kind: 'mine', title: '', amount: 2000, currency: 'JPY', date: '' },
    { key: '2', kind: 'share', title: '', amount: 3000, total: 12000, currency: 'JPY', date: '' },
    { key: '3', kind: 'mine', title: '', amount: 1500, currency: 'USD', date: '' },
  ]
  const s = summarise(spends, { amount: 4000, currency: 'JPY' }, 'USD')
  assert.deepEqual([s.spent, s.shared, s.left, s.uncounted], [5000, 3000, -1000, [{ currency: 'USD', amount: 1500 }]])
})

test('months roll over the year', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01')
  assert.equal(shiftMonth('2026-01', -1), '2025-12')
})

test('a recovery code reads back however it’s typed, and typos are caught', async () => {
  for (let i = 0; i < 50; i++) {
    const code = await newRecoveryCode()
    assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/)
    assert.equal(await readRecoveryCode(` ${code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `), code)
  }
  const code = await newRecoveryCode()
  let missed = 0
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '-') continue
    const wrong = code.slice(0, i) + (code[i] === 'A' ? 'B' : 'A') + code.slice(i + 1)
    if ((await readRecoveryCode(wrong)) !== null) missed++
  }
  assert.ok(missed <= 1, `${missed} typos missed`)
  assert.equal(await readRecoveryCode('hello'), null)
})

test('what the server sees is unrelated to the key', async () => {
  const code = await newRecoveryCode()
  const keys = await keysFor(code)
  assert.equal(new Set(Object.values(keys)).size, 3)
  assert.deepEqual(keys, await keysFor(code))
})

test('batches open only with the right code, and their size gives little away', async () => {
  const { key } = await keysFor(await newRecoveryCode())
  const { key: other } = await keysFor(await newRecoveryCode())
  const one = await lockBatches([op(1, { type: 'entry.saved', entry: entry('a', 900) })], key)
  const five = await lockBatches([1, 2, 3, 4, 5].map((n) => op(n, { type: 'entry.saved', entry: entry(`e${n}`, 90000 * n, { title: '居酒屋' }) })), key)
  assert.equal(one[0]!.data.length, five[0]!.data.length)
  assert.equal(await openBatch(one[0]!.data, other), null)
  assert.equal((await openBatch(five[0]!.data, key))!.length, 5)
})

test('a big book splits into batches the server accepts, and all of it comes back', async () => {
  const { key } = await keysFor(await newRecoveryCode())
  const ops = Array.from({ length: 1500 }, (_, i) => op(i + 1, { type: 'entry.saved', entry: entry(`e${i}`, i + 1, { title: '長'.repeat(i % 200) }) }))
  const batches = await lockBatches(ops, key)
  assert.ok(batches.length > 1)
  for (const b of batches) {
    assert.ok(b.data.length <= 64 * 1024)
    assert.ok(SIZES.includes(fromB64url(b.data).length - 28))
  }
  const back = (await Promise.all(batches.map((b) => openBatch(b.data, key)))).flatMap((x) => x!)
  assert.deepEqual(back, ops)
})

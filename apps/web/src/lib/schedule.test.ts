import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dueDates, nextDue, nthDue, unpaid } from './schedule.ts'

describe('schedules', () => {
  it('monthly keeps the day, and uses the last day of short months', () => {
    const s = { every: 'month' as const, start: '2026-01-31' }
    assert.deepEqual([0, 1, 2, 3].map((n) => nthDue(s, n)), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'])
  })
  it('weekly and yearly', () => {
    assert.equal(nthDue({ every: 'week', start: '2026-12-28' }, 1), '2027-01-04')
    assert.equal(nthDue({ every: 'year', start: '2024-02-29' }, 1), '2025-02-28')
  })
  it('due dates, next, and what’s unpaid', () => {
    const s = { every: 'month' as const, start: '2026-09-25' }
    assert.deepEqual(dueDates(s, '2026-11-29'), ['2026-09-25', '2026-10-25', '2026-11-25'])
    assert.equal(nextDue(s, '2026-11-29'), '2026-12-25')
    assert.deepEqual(unpaid(s, new Set(['2026-10-25']), '2026-11-29'), ['2026-09-25', '2026-11-25'])
    assert.deepEqual(unpaid(s, new Set(), '2026-09-24'), [])
  })
})

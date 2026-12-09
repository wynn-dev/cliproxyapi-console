import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { leftAt, limitSeries, projectedAt, projectionEnd, windowSpan, type LimitSample } from '../src/lib/limit-series.ts'

const H = 3_600_000
const DAY = 24 * H
const now = Date.UTC(2026, 11, 9, 12)
const reset = now + 2 * DAY
const providers = new Map([['a.json', 'claude'], ['b.json', 'codex']])

/** Weekly readings for one account: [hours from now, share used]. */
const weekly = (readings: [number, number][], opts: Partial<LimitSample> = {}): LimitSample[] =>
  readings.map(([h, used]) => ({ name: 'a.json', window: '7d', label: 'Weekly', ts: now + h * H, used, resetsAt: reset, status: 'ok', ...opts }))

const one = (samples: LimitSample[], from = now - 8 * DAY) => {
  const all = limitSeries(samples, providers, now, from)
  assert.equal(all.length, 1)
  return all[0]
}

describe('windowSpan', () => {
  test('reads the spans limitWindows labels', () => {
    assert.equal(windowSpan('5h'), 5 * H)
    assert.equal(windowSpan('Weekly'), 7 * DAY)
    assert.equal(windowSpan('Fable'), 7 * DAY)
    assert.equal(windowSpan('Claude and GPT · 5h'), 5 * H)
    assert.equal(windowSpan('2d'), 2 * DAY)
    assert.equal(windowSpan('Monthly'), undefined)
  })
})

describe('limitSeries', () => {
  test('a running window starts full at its start and runs to now', () => {
    const s = one(weekly([[-48, 0.1], [-24, 0.3], [-1, 0.5]]))
    const w = s.current!
    assert.equal(w.start, reset - 7 * DAY)
    assert.deepEqual(w.points[0], { t: w.start, left: 1 })
    assert.deepEqual(w.points.at(-1), { t: now, left: 0.5 })
    assert.equal(s.left, 0.5)
  })

  test('holds the level through an idle gap instead of sloping across it', () => {
    const s = one(weekly([[-30, 0.2], [-2, 0.4]]))
    // Just before the reading after the gap, it was still at the level before it.
    assert.equal(leftAt(s.current!.points, now - 2 * H - 60_000), 0.8)
    assert.equal(leftAt(s.current!.points, now - 2 * H), 0.6)
  })

  test('drops a reading that jumps up on its own: two sources a few seconds apart', () => {
    const s = one(weekly([[-5, 0.5], [-4, 0.1], [-3, 0.52], [-2, 0.54]]))
    assert.ok(s.current!.points.every((p) => p.left !== 0.9))
    assert.equal(s.left, 1 - 0.54)
  })

  test('keeps a reset granted mid-window once the readings after it agree', () => {
    const s = one(weekly([[-5, 0.9], [-4, 0.05], [-3, 0.07], [-2, 0.1]]))
    assert.equal(leftAt(s.current!.points, now - 4 * H), 0.95)
    assert.equal(s.left, 0.9)
  })

  test('counts an exhausted reading as nothing left', () => {
    const s = one(weekly([[-3, 0.6], [-1, 0.98]], { status: 'exhausted' }))
    assert.equal(s.left, 0)
  })

  test('a window that started before the history begins starts at its first reading, not full', () => {
    const s = one(weekly([[-24, 0.7], [-1, 0.8]]), now - 2 * DAY)
    const first = s.current!.points[0]
    assert.equal(first.t, now - 24 * H)
    assert.ok(Math.abs(first.left - 0.3) < 1e-9)
  })

  test('a limit that reset since its last reading has no running window and is full', () => {
    const s = one(weekly([[-3, 0.6]], { resetsAt: now - H }))
    assert.equal(s.current, undefined)
    assert.equal(s.left, 1)
  })

  test('splits readings into windows by their reset, tolerating drift of a few minutes', () => {
    const before = weekly([[-60, 0.9]], { resetsAt: now - 10 * H })
    const drift = weekly([[-2, 0.2], [-1, 0.3]]).map((r, i) => ({ ...r, resetsAt: reset + i * 60_000 }))
    const s = one([...before, ...drift])
    assert.equal(s.current!.resetsAt, reset)
    assert.equal(s.left, 0.7)
  })

  test('leaves out account-wide signals and accounts not asked for', () => {
    const samples = [...weekly([[-1, 0.2]]), ...weekly([[-1, 0.2]], { window: 'account' }), ...weekly([[-1, 0.2]], { name: 'gone.json' })]
    assert.equal(limitSeries(samples, providers, now, now - 8 * DAY).length, 1)
  })
})

describe('projection', () => {
  test('runs out before the reset at the last day’s pace', () => {
    // 30% used over the last day: 1.25% an hour, so 40% left lasts 32h, before the reset in 48h.
    const s = one(weekly([[-24, 0.3], [-1, 0.6]]))
    assert.equal(s.projection!.runsOutAt, now + 32 * H)
    assert.deepEqual(projectionEnd(s), { t: now + 32 * H, left: 0 })
    assert.equal(projectedAt(s, now, now + 16 * H), 0.2)
  })

  test('lasts to the reset with some left at a slow pace', () => {
    // 2.4% over the last day: 0.1% an hour, so 4.8% more by the reset.
    const s = one(weekly([[-24, 0.5], [-1, 0.524]]))
    assert.equal(s.projection!.runsOutAt, undefined)
    assert.ok(Math.abs(s.projection!.leftAtReset! - (0.476 - 0.048)) < 1e-9)
    assert.equal(projectionEnd(s)!.t, reset)
  })

  test('an idle limit keeps what it has to the reset', () => {
    const s = one(weekly([[-60, 0.4]]))
    assert.equal(s.projection!.perHour, 0)
    assert.equal(s.projection!.leftAtReset, 0.6)
  })

  test('an exhausted limit has no projection line', () => {
    const s = one(weekly([[-2, 0.9], [-1, 1]]))
    assert.equal(s.left, 0)
    assert.equal(projectionEnd(s), undefined)
  })
})

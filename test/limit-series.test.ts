import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chartTabs, leftAt, limitSeries, projectedAt, projectionEnd, windowSpan, type LimitSample } from '../src/lib/limit-series.ts'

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

/** What the legend says of a running window, in one word. */
const verdict = (s: ReturnType<typeof one>) => {
  const p = s.projection!
  return s.left <= 0 ? 'out' : p.tooEarly ? 'early' : p.runsOutAt ? 'runs out' : p.perHour > 0 ? 'lasts' : 'idle'
}

describe('projection', () => {
  test('runs out before the reset at the pace so far this window', () => {
    // 75% used in the 120h since the window started: 0.625% an hour, so 25% left lasts 40h, before the reset in 48h.
    const s = one(weekly([[-100, 0.6], [-1, 0.75]]))
    assert.ok(Math.abs(s.projection!.perHour - 0.75 / 120) < 1e-12)
    assert.ok(Math.abs(s.projection!.runsOutAt! - (now + 40 * H)) < 1000)
    assert.equal(verdict(s), 'runs out')
    assert.equal(projectionEnd(s)!.left, 0)
    assert.ok(Math.abs(projectedAt(s, now, now + 20 * H)! - 0.125) < 1e-6)
  })

  test('lasts to the reset with some left at a slow pace', () => {
    // 30% in 120h: 0.25% an hour, so 12% more by the reset.
    const s = one(weekly([[-24, 0.1], [-1, 0.3]]))
    assert.equal(s.projection!.runsOutAt, undefined)
    assert.ok(Math.abs(s.projection!.leftAtReset! - (0.7 - 0.12)) < 1e-9)
    assert.equal(projectionEnd(s)!.t, reset)
  })

  test('a pause in use slows the pace instead of reading as idle', () => {
    // 40% used early on, nothing since: still 40% in 120h.
    const s = one(weekly([[-60, 0.4]]))
    assert.equal(verdict(s), 'lasts')
    assert.ok(Math.abs(s.projection!.leftAtReset! - (0.6 - (0.4 / 120) * 48)) < 1e-9)
  })

  test('a limit unused this window keeps what it has to the reset', () => {
    const s = one(weekly([[-60, 0]]))
    assert.equal(s.projection!.perHour, 0)
    assert.equal(s.projection!.leftAtReset, 1)
    assert.equal(verdict(s), 'idle')
  })

  test('counts what was used before a reset granted mid-window', () => {
    // 90% used, a reset granted back to 5% used, then 5% more: 95% in 120h.
    const s = one(weekly([[-100, 0.9], [-99, 0.05], [-98, 0.07], [-97, 0.1]]))
    assert.ok(Math.abs(s.projection!.perHour - 0.95 / 120) < 1e-12)
  })

  test('an exhausted limit has no projection line', () => {
    const s = one(weekly([[-2, 0.9], [-1, 1]]))
    assert.equal(s.left, 0)
    assert.equal(projectionEnd(s), undefined)
  })

  test('minutes into a weekly window, a little use is too early to forecast, not a run-out', () => {
    // 2% used ten minutes after the reset: 12% an hour if projected, which ran out "6d early" every week.
    const s = one(weekly([[-5 / 60, 0.02]], { resetsAt: now + 7 * DAY - 10 * 60_000 }))
    assert.equal(s.projection!.runsOutAt, undefined)
    assert.equal(verdict(s), 'early')
    assert.equal(projectionEnd(s), undefined)
    assert.equal(projectedAt(s, now, now + H), undefined)
  })

  test('a day into the window, the same light use lasts', () => {
    const s = one(weekly([[-2, 0.02], [-1, 0.03]], { resetsAt: now + 6 * DAY }))
    assert.equal(verdict(s), 'lasts')
  })

  test('a quarter of the limit used in the first hours warns without waiting a day', () => {
    // 30% in 3h: 10% an hour, out in 7h.
    const s = one(weekly([[-2, 0.1], [-1, 0.3]], { resetsAt: now + 7 * DAY - 3 * H }))
    assert.equal(verdict(s), 'runs out')
  })

  test('a 5-hour window waits a seventh of it, not a day', () => {
    const fiveHour = (minutesIn: number, used: number) =>
      one(weekly([[-1 / 60, used]], { window: '5h', label: '5h', resetsAt: now + 5 * H - minutesIn * 60_000 }))
    assert.equal(verdict(fiveHour(10, 0.05)), 'early')
    assert.equal(verdict(fiveHour(60, 0.05)), 'lasts')
  })

  test('a bursty account keeps one verdict through the day after a burst', () => {
    // A weekly window: 10% used on its first day, then idle until a 30% burst over two hours on day five.
    const start = now - 4 * DAY
    const burst = start + 4 * DAY
    const at = (t: number, used: number): LimitSample => ({ name: 'a.json', window: '7d', label: 'Weekly', ts: t, used, resetsAt: start + 7 * DAY, status: 'ok' })
    const samples = [at(start + 20 * H, 0.05), at(start + 24 * H, 0.1), at(burst, 0.1), at(burst + H / 2, 0.2), at(burst + H, 0.3), at(burst + 2 * H, 0.4)]
    const seen = new Set<string>()
    for (let h = 3; h <= 30; h++) {
      const t = burst + h * H
      const all = limitSeries(samples.filter((r) => r.ts <= t), providers, t, t - 8 * DAY)
      seen.add(verdict(all[0]))
    }
    // 40% in four days lasts the week; the last day's pace alone said "runs out", then "lasts", then "idle".
    assert.deepEqual([...seen], ['lasts'])
  })
  test('a surge late in the window warns while there is still time, not an hour before', () => {
    // 5% on day one, then 10% an hour from day six: the pace so far alone read "Lasts · ~6% left" at 85% used.
    const week = (h: number) => {
      const s0 = now - h * H
      const row = (t: number, used: number): LimitSample => ({ name: 'a.json', window: '7d', label: 'Weekly', ts: t, used, resetsAt: s0 + 7 * DAY, status: 'ok' })
      const rows = [row(s0 + 20 * H, 0.05)]
      for (let k = 145; k <= h; k++) rows.push(row(s0 + k * H - 60_000, 0.05 + (k - 144) * 0.1))
      return verdict(limitSeries(rows, providers, now, now - 8 * DAY)[0])
    }
    assert.equal(week(151), 'runs out') // 75% used, out in about 2.5h
    assert.equal(week(152), 'runs out') // 85% used
  })

  test('a run-out only a few hours before the reset reads as lasting', () => {
    // 73% in 120h: out in about 44h, under four hours before the reset in 48h.
    const s = one(weekly([[-30, 0.65], [-1, 0.73]]))
    assert.equal(verdict(s), 'lasts')
    assert.equal(s.projection!.leftAtReset, 0)
    assert.equal(projectionEnd(s)!.t, reset)
    // 76%: out about 10h before the reset, which still warns.
    assert.equal(verdict(one(weekly([[-30, 0.65], [-1, 0.76]]))), 'runs out')
  })
})

describe('chartTabs', () => {
  const gauge = (key: string, running: boolean) => ({ key, series: [{ current: running ? {} : undefined }] })
  const blank = (key: string) => ({ key, series: [] })
  const weeklyTab = gauge('claude:Weekly', true)

  test('a tab per limit with a running window, the first shown unless one is asked for', () => {
    const { tabs, shown } = chartTabs([weeklyTab, gauge('claude:5h', false)], undefined, blank)
    assert.deepEqual(tabs.map((t) => t.key), ['claude:Weekly'])
    assert.equal(shown, weeklyTab)
  })

  test('a limit asked for whose windows all reset since keeps its tab', () => {
    const fiveHour = gauge('claude:5h', false)
    assert.equal(chartTabs([weeklyTab, fiveHour], 'claude:5h', blank).shown, fiveHour)
  })

  test('a limit asked for with no readings at all opens its own empty tab, not the first', () => {
    const { tabs, shown } = chartTabs([weeklyTab], 'antigravity:5h', blank)
    assert.equal(shown?.key, 'antigravity:5h')
    assert.equal(shown?.series.length, 0)
    assert.deepEqual(tabs.map((t) => t.key), ['claude:Weekly', 'antigravity:5h'])
  })
})

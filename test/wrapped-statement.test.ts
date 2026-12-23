import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  buildFullYearWeeks,
  buildModelRows,
  fmtDeltaPct,
  fmtDeltaPts,
  fmtHourLabel,
  fmtLongDuration,
  fmtMultiple,
  fmtPriceDate,
  formatGitHubPeriod,
  formatModelName,
  formatStatementPeriod,
  monthMarkersFor,
} from '../src/components/wrapped/looks/statement-helpers.ts'
import type { GitHubDay, ShareSummary } from '../src/lib/types.ts'
import { deriveWrapped } from '../src/lib/wrapped.ts'

function baseSummary(overrides: Partial<ShareSummary> = {}): ShareSummary {
  return {
    from: Date.parse('2026-11-01T00:00:00Z'),
    to: Date.parse('2026-12-01T00:00:00Z'),
    requests: 1000,
    tokens: 1_000_000,
    value: 120,
    unpricedTokens: 0,
    unpricedModels: [],
    topModel: { model: 'claude-opus-5-5', tokens: 800_000 },
    topModels: [
      { model: 'claude-opus-5-5', tokens: 800_000 },
      { model: 'gpt-6.3-astra', tokens: 200_000 },
    ],
    cacheHitRate: 0.9,
    accounts: [],
    hours: [{ t: Date.parse('2026-11-15T14:00:00Z'), tokens: 1_000_000 }],
    input: 900_000,
    output: 100_000,
    cached: 810_000,
    avgTtft: null,
    providers: [],
    sessions: { count: 42, requests: 900, compactions: 3, longest: { requests: 120, tokens: 200_000, ms: 3_600_000 } },
    clients: [],
    planPrice: 200,
    ...overrides,
  }
}

describe('Statement wrapped helpers', () => {
  test('formatModelName produces clean proper model names without raw ids', () => {
    assert.equal(formatModelName('claude-opus-5-5'), 'Claude Opus 5.5')
    assert.equal(formatModelName('claude-opus-5-6'), 'Claude Opus 5.6')
    assert.equal(formatModelName('claude-fable-5-2'), 'Claude Fable 5.2')
    assert.equal(formatModelName('claude-haiku-4-5-20251001'), 'Claude Haiku 4.5')
    assert.equal(formatModelName('gpt-6.3-astra'), 'GPT-6.3 Astra')
    assert.equal(formatModelName('gpt-5.4-mini'), 'GPT-5.4 mini')
    assert.equal(formatModelName('gemini-4-neon-high'), 'Gemini 4 Neon')
    assert.equal(formatModelName('gemini-4-neon-s'), 'Gemini 4 Neon')
    assert.equal(formatModelName('gemini-3.5-flash-lite'), 'Gemini 3.5 Flash-Lite')
    assert.equal(formatModelName('gemini-3.1-pro-preview'), 'Gemini 3.1 Pro')
    assert.equal(formatModelName('anthropic/claude-opus-5-5-20261101-extended-thinking'), 'Claude Opus 5.5')
    assert.equal(formatModelName('o3'), 'o3')
    assert.equal(formatModelName('o4-mini'), 'o4 mini')
  })

  test('buildModelRows merges duplicate display names and appends Other for meaningful remainders', () => {
    const s = baseSummary({
      tokens: 1000,
      topModels: [
        { model: 'claude-opus-5-5', tokens: 600 },
        { model: 'gemini-4-neon-high', tokens: 150 },
        { model: 'gemini-4-neon-s', tokens: 100 },
        { model: 'gpt-6.3-astra', tokens: 100 },
      ],
    })
    assert.deepEqual(buildModelRows(s), [
      { name: 'Claude Opus 5.5', tokens: 600 },
      { name: 'Gemini 4 Neon', tokens: 250 },
      { name: 'GPT-6.3 Astra', tokens: 100 },
      { name: 'Other', tokens: 50, isOther: true },
    ])
  })

  test('buildFullYearWeeks covers all 365 days and marks remaining days in the year as future', () => {
    const days: GitHubDay[] = [
      { date: '2026-01-01', count: 5, level: 2 },
      { date: '2026-01-02', count: 0, level: 0 },
    ]
    const weeks = buildFullYearWeeks(2026, days)
    const allCells = weeks.flat().filter((c): c is NonNullable<typeof c> => c !== null)
    assert.equal(allCells.length, 365)
    assert.deepEqual(allCells[0], { date: '2026-01-01', count: 5, level: 2, future: false })
    assert.deepEqual(allCells[1], { date: '2026-01-02', count: 0, level: 0, future: false })
    assert.deepEqual(allCells[2], { date: '2026-01-03', count: 0, level: 0, future: true })
    assert.equal(allCells.at(-1)?.date, '2026-12-31')
    assert.deepEqual(
      monthMarkersFor(weeks, 3).map((m) => m.label),
      ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    )
  })

  test('formatGitHubPeriod reflects YTD, partial finished month, and complete year truthfully', () => {
    assert.equal(
      formatGitHubPeriod({ username: 'u', total: 10, year: 2026, soFar: true, days: [{ date: '2026-12-23', count: 10, level: 1 }] }),
      '2026 to date',
    )
    assert.equal(
      formatGitHubPeriod({ username: 'u', total: 10, year: 2026, soFar: false, days: [{ date: '2026-11-30', count: 10, level: 1 }] }),
      'Jan – Nov 2026',
    )
    assert.equal(
      formatGitHubPeriod({ username: 'u', total: 10, year: 2025, soFar: false, days: [{ date: '2025-12-31', count: 10, level: 1 }] }),
      '2025',
    )
  })

  test('formats hours, deltas and statement periods', () => {
    assert.equal(fmtHourLabel(0), '12 am')
    assert.equal(fmtHourLabel(12), '12 pm')
    assert.equal(fmtHourLabel(15), '3 pm')
    assert.equal(fmtDeltaPct(121, 100), '+21%')
    assert.equal(fmtDeltaPct(69, 100), '−31%')
    assert.equal(fmtDeltaPct(100, 100), '0%')
    assert.equal(fmtDeltaPts(0.982, 0.961), '+2.1 pts')
    assert.equal(fmtDeltaPts(0.95, 0.96), '−1.0 pts')
    assert.equal(fmtMultiple(154.8), '155×')
    assert.equal(fmtMultiple(6173), '6,173×')
    assert.equal(fmtMultiple(3.46), '3.5×')
    assert.equal(fmtPriceDate('2026-10-01'), 'October 2026')
    assert.equal(fmtLongDuration((7 * 24 + 22) * 3600 * 1000), '7 days 22 hours')
    assert.equal(fmtLongDuration(24 * 3600 * 1000), '1 day')
    assert.equal(fmtLongDuration((3 * 60 + 1) * 60 * 1000), '3 hours 1 minute')
    assert.equal(fmtLongDuration(42 * 1000), '42 seconds')

    const s = baseSummary()
    const w = deriveWrapped(s, { from: s.from, days: 30 })
    assert.equal(formatStatementPeriod(w, { name: 'November 2026', soFar: false, allTime: false }), 'November 2026')
    assert.equal(formatStatementPeriod(w, { name: 'December 2026', soFar: true, allTime: false }), 'December 2026 so far')
  })
})

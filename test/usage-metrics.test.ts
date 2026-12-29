import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { LONG_CONTEXT_STEPS, MODEL_PRICES, type PricedTokens, apiValue as apiValueAt, normalizeModel, priceFor } from '../server/api-prices.ts'
import { fmtSuccessRate, fmtTokenBreakdown } from '../src/lib/format.ts'

const M = 1_000_000
/** The price on a day before any announced change. */
const apiValue = (model: string, tier: string, t: PricedTokens, band = 0) => apiValueAt(model, tier, Date.UTC(2026, 11, 1), t, band)
const none = { uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 }

describe('fmtSuccessRate', () => {
  test('never rounds up to 100.0% when any request failed', () => {
    assert.equal(fmtSuccessRate(2129, 1), '99.9%')
    assert.equal(fmtSuccessRate(10_000, 1), '99.9%')
    assert.equal(fmtSuccessRate(100_000, 1, 2), '99.99%')
    assert.equal(fmtSuccessRate(2129, 1, 2), '99.95%')
  })

  test('never rounds down to 0.0% when any request succeeded', () => {
    assert.equal(fmtSuccessRate(10_000, 9999), '0.1%')
    assert.equal(fmtSuccessRate(100_000, 99_999, 2), '0.01%')
  })

  test('returns exact 100.0%, 0.0%, intermediate rates and em-dash for empty', () => {
    assert.equal(fmtSuccessRate(2129, 0), '100.0%')
    assert.equal(fmtSuccessRate(5, 5), '0.0%')
    assert.equal(fmtSuccessRate(1000, 2), '99.8%')
    assert.equal(fmtSuccessRate(0, 0), '—')
    assert.equal(fmtSuccessRate(undefined, undefined), '—')
  })
})

describe('fmtTokenBreakdown', () => {
  test('groups cached tokens inside input so parts visibly sum to total', () => {
    assert.equal(
      fmtTokenBreakdown({ input: 409_314_451, output: 2_424_749, cached: 396_567_445, total: 411_739_200 }),
      '409.3M in (396.6M cached) · 2.4M out',
    )
  })

  test('omits cached parenthetical when zero and returns undefined when total is zero', () => {
    assert.equal(fmtTokenBreakdown({ input: 12_500, output: 1_200, cached: 0, total: 13_700 }), '12.5K in · 1.2K out')
    assert.equal(fmtTokenBreakdown({ input: 0, output: 0, cached: 0, total: 0 }), undefined)
    assert.equal(fmtTokenBreakdown(undefined), undefined)
  })
})

describe('API pricing and model normalization', () => {
  test('normalizes prefixes, effort suffixes, dated previews and stable revisions', () => {
    assert.equal(normalizeModel('gemini-4-neon-high'), 'gemini-4-neon')
    assert.equal(normalizeModel('gemini-4-neon-low'), 'gemini-4-neon')
    assert.equal(normalizeModel('gemini-4-neon-xhigh'), 'gemini-4-neon')
    assert.equal(normalizeModel('gemini-api://gemini-4-neon-high'), 'gemini-4-neon')
    assert.equal(normalizeModel('models/gemini-2.5-flash'), 'gemini-2.5-flash')
    assert.equal(normalizeModel('gemini-2.5-flash-preview-09-2025'), 'gemini-2.5-flash-preview')
    assert.equal(normalizeModel('gemini-2.5-pro-preview-06-05'), 'gemini-2.5-pro-preview')
    assert.equal(normalizeModel('gemini-2.5-flash-lite-001'), 'gemini-2.5-flash-lite')
    assert.equal(normalizeModel('gemini-3-1-pro-high'), 'gemini-3.1-pro')
    // Existing Claude and OpenAI names stay unchanged.
    assert.equal(normalizeModel('claude-fable-5-2-20261101'), 'claude-fable-5.2')
    assert.equal(normalizeModel('gpt-5.1-codex-max'), 'gpt-5.1-codex-max')
  })

  test('prices Claude 5.6 input, output, cache writes and reads', () => {
    for (const [model, input, output, write, read] of [
      ['claude-opus-5-6', 4, 20, 5, 0.2],
      ['claude-sonnet-5-6', 2, 10, 2.5, 0.1],
    ] as const) {
      assert.equal(apiValue(model, '', { ...none, uncached: M }), input)
      assert.equal(apiValue(model, '', { ...none, output: M }), output)
      assert.equal(apiValue(model, '', { ...none, cacheWrite: M }), write)
      assert.equal(apiValue(model, '', { ...none, cacheRead: M }), read)
    }
  })

  test('prices Gemini 4 Neon (including 5% cache read and effort variants)', () => {
    const row = priceFor('gemini-4-neon')
    assert.equal(row?.label, 'Gemini 4 Neon')
    for (const alias of ['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-4-neon-xhigh', 'gemini-api://gemini-4-neon-high', 'gemini-4-neon-c']) {
      assert.equal(priceFor(alias), row, alias)
    }
    assert.equal(apiValue('gemini-4-neon-high', 'auto', { ...none, uncached: M }), 3)
    assert.equal(apiValue('gemini-4-neon-high', 'auto', { ...none, cacheRead: M }), 0.15)
    assert.equal(apiValue('gemini-4-neon-high', 'auto', { ...none, output: M }), 15)
    // Flat pricing up to 1M: a high band does not multiply Gemini 4 Neon.
    assert.equal(apiValue('gemini-4-neon', '', { ...none, uncached: M, output: M }, LONG_CONTEXT_STEPS.length), 18)
  })

  test('prices Gemini 4 Carbon/Argon/Hydrogen, 3.x and 2.5 families and tiers', () => {
    assert.equal(apiValue('gemini-4-carbon', '', { ...none, uncached: M, cacheRead: M, output: M }), 24.2)
    assert.equal(apiValue('gemini-4-argon', '', { ...none, uncached: M, output: M }), 24)
    assert.equal(apiValue('gemini-4-hydrogen', '', { ...none, uncached: M, cacheRead: M, output: M }), 9.075)
    assert.equal(apiValue('gemini-3.8-flash', '', { ...none, uncached: M, cacheRead: M, output: M }), 4.575)
    assert.equal(apiValue('gemini-3.5-flash-lite', '', { ...none, uncached: M, output: M }), 2.8)
    assert.equal(apiValue('gemini-3-flash', '', { ...none, uncached: M, cacheRead: M, output: M }), 3.55)
    assert.equal(apiValue('gemini-3-flash-preview', '', { ...none, uncached: M, output: M }), 3.5)
    assert.equal(apiValue('gemini-3.1-flash-lite-preview', '', { ...none, uncached: M, output: M }), 1.75)
    assert.equal(apiValue('gemini-2.5-flash', '', { ...none, uncached: M, cacheRead: M, output: M }), 2.83)
    assert.equal(apiValue('gemini-2.5-flash-lite', '', { ...none, uncached: M, output: M }), 0.5)
    // Tiers: batch/flex 0.5×, priority 1.8×, unknown tier undefined.
    assert.equal(apiValue('gemini-4-neon', 'batch', { ...none, uncached: M, output: M }), 9)
    assert.equal(apiValue('gemini-4-neon', 'flex', { ...none, uncached: M, output: M }), 9)
    assert.equal(apiValue('gemini-4-neon', 'priority', { ...none, uncached: M, output: M }), 32.4)
    assert.equal(apiValue('gemini-4-neon', 'ultrafast', { ...none, uncached: M }), undefined)
  })

  test('applies >200k long-context multiplier to Gemini 2.5 and 3.x Pro models', () => {
    const bandBelow200k = LONG_CONTEXT_STEPS.filter((n) => 200_000 > n).length
    const bandAbove200k = LONG_CONTEXT_STEPS.filter((n) => 200_001 > n).length
    assert.equal(apiValue('gemini-3.1-pro-preview', '', { ...none, uncached: M, cacheRead: M, output: M }, bandBelow200k), 14.2)
    assert.equal(apiValue('gemini-3.1-pro-preview', '', { ...none, uncached: M, cacheRead: M, output: M }, bandAbove200k), 22.4)
    assert.equal(apiValue('gemini-2.5-pro', '', { ...none, uncached: M, cacheRead: M, output: M }, bandBelow200k), 11.375)
    assert.equal(apiValue('gemini-2.5-pro', '', { ...none, uncached: M, cacheRead: M, output: M }, bandAbove200k), 17.75)
  })

  test('prices Gemini 3.6 and 3.8 Flash by the time of the request', () => {
    const change = Date.parse('2027-01-01T00:00:00Z')
    for (const model of ['gemini-3.8-flash', 'gemini-3.8-flash-tiered', 'gemini-3.6-flash-high']) {
      for (const [ts, input, output, read] of [
        [change - 1, 0.75, 3.75, 0.075],
        [change, 1.5, 7.5, 0.15],
      ] as const) {
        assert.equal(apiValueAt(model, '', ts, { ...none, uncached: M }), input)
        assert.equal(apiValueAt(model, '', ts, { ...none, output: M }), output)
        assert.ok(Math.abs(apiValueAt(model, '', ts, { ...none, cacheRead: M })! - read) < 1e-12)
        assert.equal(apiValueAt(model, 'batch', ts, { ...none, uncached: M }), input / 2)
      }
    }
  })

  test('prices GPT-6.2 Sol input, output and caching above and below the long-context threshold', () => {
    for (const [tokens, input, output, read, write] of [
      [272_000, 2, 10, 0.1, 2.5],
      [272_001, 4, 15, 0.2, 5],
    ]) {
      const band = LONG_CONTEXT_STEPS.filter((n) => tokens > n).length
      const price = (t: PricedTokens) => apiValue('gpt-6.2-sol', '', t, band)
      assert.equal(price({ ...none, uncached: M }), input)
      assert.equal(price({ ...none, output: M }), output)
      assert.equal(price({ ...none, cacheRead: M }), read)
      assert.equal(price({ ...none, cacheWrite: M }), write)
    }
  })

  test('prices GPT-6.2 Astra and Sol Ultrafast by the time of the request, other tiers unchanged', () => {
    const change = Date.parse('2027-03-01T08:00:00Z') // midnight Pacific
    for (const [model, input] of [['gpt-6.2-astra', 8], ['gpt-6.2-sol', 2]] as const) {
      const at = (tier: string, ts: number) => apiValueAt(model, tier, ts, { ...none, uncached: M })
      assert.equal(at('ultrafast', change - 1), input * 3)
      assert.equal(at('ultrafast', change), input * 6)
      for (const ts of [change - 1, change]) {
        assert.equal(at('', ts), input)
        assert.equal(at('batch', ts), input / 2)
        assert.equal(at('fast', ts), input * 2)
        assert.equal(at('priority', ts), input * 2)
        assert.equal(at('flex', ts), undefined)
      }
    }
  })

  test('leaves unlisted variants of priced models unpriced', () => {
    for (const model of ['gemini-4-neon-x', 'gemini-3.8-flash-tts', 'gpt-6.2-sol-mini']) {
      assert.equal(priceFor(model), undefined, model)
    }
  })

  test('price changes start on a usage slot boundary, so no summed slot mixes two prices', () => {
    for (const p of MODEL_PRICES) if (p.next) assert.equal(p.next.from % 900_000, 0, p.label)
  })

  test('leaves specialized audio/image/live Gemini models unpriced rather than mispricing them', () => {
    for (const model of ['gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image', 'gemini-4-live', 'gemini-embedding-001']) {
      assert.equal(priceFor(model), undefined, model)
    }
  })
})

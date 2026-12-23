import assert from 'node:assert/strict'
import { test } from 'node:test'
import { change, compact, hourName, modelName, requestCount, usd, yearLabel } from '../src/components/wrapped/looks/poster-text.ts'

test('names models the way people write them', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Claude Opus 5.5')
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Claude Haiku 4.5')
  assert.equal(modelName('claude-sonnet-5'), 'Claude Sonnet 5')
  assert.equal(modelName('gpt-6.3-astra'), 'GPT-6.3 Astra')
  assert.equal(modelName('gemini-4-neon-high'), 'Gemini 4 Neon')
  assert.equal(modelName('openrouter/gpt-oss-120b'), 'GPT-OSS 120B')
  assert.equal(modelName('o3'), 'o3')
})

test('writes a figure exactly below a million, and in three digits and a unit from there', () => {
  assert.deepEqual(compact(77_600_000_000), ['77.6', 'B'])
  assert.deepEqual(compact(78_010_000_000), ['78.0', 'B'])
  assert.deepEqual(compact(1_240_000_000), ['1.24', 'B'])
  assert.deepEqual(compact(212_000_000_000), ['212', 'B'])
  assert.deepEqual(compact(999_960_000), ['1.00', 'B'])
  assert.deepEqual(compact(1_000_000), ['1.00', 'M'])
  assert.deepEqual(compact(999_960), ['999,960', ''])
  assert.deepEqual(compact(812), ['812', ''])
})

test('writes amounts, changes, counts and hours', () => {
  assert.equal(usd(43_906.6), '$43,907')
  assert.equal(usd(0.566), '$0.57')
  assert.equal(change(73.3, 60.7), '+21%')
  assert.equal(change(92, 100), '−8%')
  assert.equal(change(1000, 999), '0%')
  assert.equal(change(12_345, 100), '+12,245%')
  assert.equal(requestCount(1), '1 request')
  assert.equal(requestCount(4.43), '4.4 requests')
  assert.equal(requestCount(362_576), '362,576 requests')
  assert.deepEqual([0, 11, 12, 17].map(hourName), ['12 am', '11 am', '12 pm', '5 pm'])
})

test('says how much of the year a GitHub total covers', () => {
  assert.equal(yearLabel(2026, '2026-12-23', true), '2026 so far')
  assert.equal(yearLabel(2026, '2026-11-30', false), 'January to November 2026')
  assert.equal(yearLabel(2026, '2026-01-31', false), 'January 2026')
  assert.equal(yearLabel(2025, '2025-12-31', false), '2025')
})

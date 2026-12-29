import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { serve } from '@hono/node-server'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

// Point data dir at an isolated scratch directory before importing server modules.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-mcp-usage-test-'))
process.env.CPA_CONSOLE_DATA = data

const CALLER_KEY = 'sk-caller-secret-key-999988887777'
const OTHER_KEY = 'sk-other-secret-key-111122223333'
const SHORT_KEY = 'sk-tiny123'

fs.writeFileSync(
  path.join(data, 'config.yaml'),
  `management:\n  secret-key: "management-key-secret"\naccess:\n  api-keys:\n    - "${CALLER_KEY}"\n    - "${OTHER_KEY}"\n    - "${SHORT_KEY}"\n`,
)

const { recordCredentialLimits } = await import('../server/limit-history.ts')
const { clearUsage, db } = await import('../server/usage.ts')
const {
  cacheHitRatePercent,
  maskClientKey,
  mcpUsageRequests,
  mcpUsageSessions,
  mcpUsageSummary,
  parseIsoTimestamp,
  resolveRange,
  successRatePercent,
  usageRequestsText,
  usageSessionsText,
  usageSummaryText,
} = await import('../server/mcp-usage.ts')

after(() => fs.rmSync(data, { recursive: true, force: true }))

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = Date.parse('2026-12-09T12:00:00Z')

// Register historical and live auth_index mappings: claude-a.json rotated from ia-old -> ia.
recordCredentialLimits([{ name: 'claude-a.json', provider: 'claude', auth_index: 'ia-old' }])
recordCredentialLimits([
  { name: 'claude-a.json', provider: 'claude', auth_index: 'ia' },
  { name: 'claude-b.json', provider: 'claude', auth_index: 'ib' },
  { name: 'codex-c.json', provider: 'codex', auth_index: 'ic' },
])

interface ReqOpts {
  ts?: number
  requestId?: string
  sessionId?: string
  provider?: string
  model?: string
  responseModel?: string
  authIndex?: string
  apiKey?: string
  failed?: boolean
  statusCode?: number
  stream?: boolean
  latencyMs?: number
  ttftMs?: number
  input?: number
  cached?: number
  cacheWrite?: number
  output?: number
  reasoning?: number
  total?: number
  reasoningEffort?: string
  serviceTier?: string
  responseServiceTier?: string
  isCompaction?: boolean
  isFork?: boolean
  error?: string
}

const insertReq = db.prepare(`
  INSERT INTO requests (
    ts, request_id, session_id, provider, model, response_model, auth_index, api_key,
    failed, status_code, stream, latency_ms, ttft_ms,
    input_tokens, cached_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens,
    reasoning_effort, service_tier, response_service_tier, is_compaction, is_fork, error
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

function addReq(o: ReqOpts = {}) {
  const input = o.input ?? 10_000
  const output = o.output ?? 1_000
  const total = o.total ?? input + output
  insertReq.run(
    o.ts ?? NOW - 10 * MIN,
    o.requestId ?? null,
    o.sessionId ?? '',
    o.provider ?? 'claude',
    o.model ?? 'claude-opus-5.5',
    o.responseModel ?? '',
    o.authIndex ?? 'ia',
    o.apiKey ?? CALLER_KEY,
    o.failed ? 1 : 0,
    o.statusCode ?? (o.failed ? 500 : 200),
    o.stream === false ? 0 : 1,
    o.latencyMs ?? 1200,
    o.ttftMs ?? 300,
    input,
    o.cached ?? 0,
    o.cacheWrite ?? 0,
    output,
    o.reasoning ?? 0,
    total,
    o.reasoningEffort ?? '',
    o.serviceTier ?? '',
    o.responseServiceTier ?? '',
    o.isCompaction ? 1 : 0,
    o.isFork ? 1 : 0,
    o.error ?? '',
  )
}

const insertTurnedAway = db.prepare(`
  INSERT INTO turned_away (ts, request_id, status_code, latency_ms, api_key, model, provider, reason, error)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

function addTurnedAway(o: { ts?: number; requestId?: string; statusCode?: number; latencyMs?: number; apiKey?: string; model?: string; provider?: string; reason?: string; error?: string } = {}) {
  insertTurnedAway.run(
    o.ts ?? NOW - 5 * MIN,
    o.requestId ?? `ta-${Math.random().toString(36).slice(2, 10)}`,
    o.statusCode ?? 429,
    o.latencyMs ?? 15,
    o.apiKey ?? CALLER_KEY,
    o.model ?? 'claude-opus-5.5',
    o.provider ?? 'claude',
    o.reason ?? 'cooldown',
    o.error ?? 'all accounts cooling down',
  )
}

/** Asserts that no raw secret key appears anywhere in a text string or serialized JSON. */
function assertNoRawKeyLeak(payload: unknown, rawKeys: string[]) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload)
  for (const key of rawKeys) {
    assert.ok(!serialized.includes(key), `Raw key leaked in output: ${key.slice(0, 4)}...`)
  }
}

describe('helpers: masking, rates, and time ranges', () => {
  test('maskClientKey masks long and short keys consistently without leaking secrets', () => {
    assert.equal(maskClientKey(''), '')
    assert.equal(maskClientKey(SHORT_KEY), '***')
    assert.equal(maskClientKey('abc12345'), '***')
    assert.equal(maskClientKey(CALLER_KEY), 'sk-c…7777')
    assert.equal(maskClientKey(OTHER_KEY), 'sk-o…3333')
    assert.equal(maskClientKey('plain-api-key-1234567890'), 'pla…7890')
  })

  test('successRatePercent matches Usage UI clamping (never rounds <100% up to 100.0%)', () => {
    assert.equal(successRatePercent(0, 0), null)
    assert.equal(successRatePercent(2129, 0), 100)
    assert.equal(successRatePercent(2129, 1), 99.9)
    assert.equal(successRatePercent(10_000, 1), 99.9)
    assert.equal(successRatePercent(10_000, 9999), 0.1)
    assert.equal(successRatePercent(5, 5), 0)
    assert.equal(successRatePercent(1000, 2), 99.8)
  })

  test('cacheHitRatePercent handles zero input and valid ratios', () => {
    assert.equal(cacheHitRatePercent(0, 0), null)
    assert.equal(cacheHitRatePercent(100_000, 85_320), 85.3)
    assert.equal(cacheHitRatePercent(100_000, 0), 0)
  })

  test('resolveRange validates ISO timestamps and rejects malformed or inverted ranges', () => {
    const r = resolveRange({ from: '2026-12-08T00:00:00Z', to: '2026-12-09T00:00:00Z' }, NOW)
    assert.equal(r.range.window, 'custom')
    assert.equal(r.range.from, '2026-12-08T00:00:00.000Z')
    assert.equal(r.range.to, '2026-12-09T00:00:00.000Z')

    assert.throws(() => parseIsoTimestamp('not-a-date', 'from'), RangeError)
    assert.throws(() => parseIsoTimestamp('12345', 'from'), RangeError)
    assert.throws(() => parseIsoTimestamp('2026-02-30T00:00:00Z', 'from'), RangeError)
    assert.throws(() => resolveRange({ from: '2026-12-09T12:00:00Z', to: '2026-12-09T12:00:00Z' }, NOW), RangeError)
    assert.throws(() => resolveRange({ from: '2026-12-10T00:00:00Z', to: '2026-12-09T00:00:00Z' }, NOW), RangeError)
  })
})

describe('usage_summary', () => {
  beforeEach(() => clearUsage())

  test('aggregates totals, token breakdown, API pricing, account merging, masked keys, and series', async () => {
    // 1) Caller on claude-a (old auth_index): 100k input (80k cached, 10k cacheWrite, 10k uncached), 5k output
    //    claude-opus-5.5: $4/M in, $20/M out, 0.05x cacheRead, 1.25x cacheWrite
    //    cost = ((10k + 80k*0.05 + 10k*1.25)*4 + 5k*20)/1e6 = (26.5k*4 + 100k)/1e6 = $0.206
    addReq({
      ts: NOW - 2 * HOUR,
      requestId: 'r1',
      sessionId: 'sess-1',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia-old',
      apiKey: CALLER_KEY,
      latencyMs: 2000,
      ttftMs: 400,
      input: 100_000,
      cached: 80_000,
      cacheWrite: 10_000,
      output: 5_000,
      reasoning: 1_000,
    })

    // 2) Caller on claude-a (current auth_index): failed attempt + retry recovery on claude-b
    addReq({
      ts: NOW - HOUR,
      requestId: 'r2',
      sessionId: 'sess-1',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia',
      apiKey: CALLER_KEY,
      failed: true,
      statusCode: 503,
      latencyMs: 500,
      ttftMs: 0,
      input: 0,
      output: 0,
    })
    addReq({
      ts: NOW - HOUR + 1000,
      requestId: 'r2',
      sessionId: 'sess-1',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ib',
      apiKey: CALLER_KEY,
      latencyMs: 1500,
      ttftMs: 200,
      input: 100_000,
      cached: 90_000,
      cacheWrite: 0,
      output: 2_000,
      isCompaction: true,
    })

    // 3) Other key on codex-c using GPT-5.4 > 272k long-context band (300k input, 1k output -> $1.5225)
    addReq({
      ts: NOW - 30 * MIN,
      requestId: 'r3',
      sessionId: 'sess-2',
      provider: 'codex',
      model: 'gpt-5.4',
      authIndex: 'ic',
      apiKey: OTHER_KEY,
      latencyMs: 3000,
      ttftMs: 600,
      input: 300_000,
      cached: 0,
      cacheWrite: 0,
      output: 1_000,
    })

    // 4) Short key with unknown auth_index and unpriced model
    addReq({
      ts: NOW - 20 * MIN,
      requestId: 'r4',
      provider: 'custom',
      model: 'my-unpriced-model',
      authIndex: 'unknown-hash-99',
      apiKey: SHORT_KEY,
      input: 5_000,
      output: 500,
      latencyMs: 400,
      ttftMs: 100,
    })

    // 5) Turned-away request for caller
    addTurnedAway({ ts: NOW - 10 * MIN, apiKey: CALLER_KEY, provider: 'claude', model: 'claude-opus-5.5', reason: 'cooldown' })

    const res = await mcpUsageSummary({ window: '24h', includeSeries: true }, CALLER_KEY, NOW)

    // Totals: 5 client requests (r1 ok, r2 recovered, r3 ok, r4 ok, 1 turned_away failed)
    assert.equal(res.totals.requests, 5)
    assert.equal(res.totals.failed, 1)
    assert.equal(res.totals.recovered, 1)
    assert.equal(res.totals.turnedAway, 1)
    assert.equal(res.totals.attempts, 5)
    assert.equal(res.totals.failedAttempts, 1)
    assert.equal(res.totals.successRatePercent, 80)
    assert.equal(res.totals.input, 505_000)
    assert.equal(res.totals.cached, 170_000)
    assert.equal(res.totals.cacheWrite, 10_000)
    assert.equal(res.totals.uncachedInput, 325_000)
    assert.equal(res.totals.output, 8_500)
    assert.equal(res.totals.reasoning, 1_000)
    assert.equal(res.totals.total, 513_500)
    assert.equal(res.totals.cacheHitRatePercent, 33.7)
    assert.equal(res.totals.unpricedTokens, 5_500)
    assert.deepEqual(res.totals.unpricedModels, ['my-unpriced-model'])

    // Exact cost:
    // r1: $0.206
    // r2 retry (100k in = 90k cached + 10k uncached, 2k out on opus-5.5): ((10k + 90k*0.05)*4 + 2k*20)/1e6 = (58k + 40k)/1e6 = $0.098
    // r3 (gpt-5.4 >272k): $1.5225
    // Total = $1.8265
    assert.equal(res.totals.valueUsd, 1.8265)

    // Conversations: sess-1 (2 req, 1 compaction) and sess-2 (1 req, 0 compactions)
    assert.equal(res.conversations.count, 2)
    assert.equal(res.conversations.requests, 3)
    assert.equal(res.conversations.compactions, 1)
    assert.equal(res.conversations.longest?.requests, 2)

    // Breakdowns sorted by cost DESC: gpt-5.4 ($1.5225) before claude-opus-5.5 ($0.304) before my-unpriced-model ($0)
    assert.deepEqual(
      res.byModel.map((m) => m.model),
      ['gpt-5.4', 'claude-opus-5.5', 'my-unpriced-model'],
    )
    assert.equal(res.byModel[0].costSharePercent, 83.4)

    // byAccount merges ia-old and ia into one claude-a.json row and falls back for unknown-hash-99
    assert.deepEqual(
      res.byAccount.map((a) => [a.account, a.requests, a.failed]),
      [
        ['codex-c.json', 1, 0],
        ['claude-a.json', 2, 1],
        ['claude-b.json', 1, 0],
        ['unknown-hash-99', 1, 0],
      ],
    )

    // byClientKey masks every key and flags caller's key
    assert.deepEqual(
      res.byClientKey.map((k) => [k.clientKey, k.isCallerKey]),
      [
        ['sk-o…3333', false],
        ['sk-c…7777', true],
        ['***', false],
      ],
    )

    // Series is included only when requested
    assert.ok(res.series && res.series.points.length > 0)
    assert.equal(res.series.points.reduce((s, p) => s + p.requests, 0), 5)

    // Account filter resolves credential name to BOTH ia and ia-old
    const byAcc = await mcpUsageSummary({ window: '24h', account: 'claude-a.json' }, CALLER_KEY, NOW)
    assert.equal(byAcc.totals.requests, 2)
    assert.equal(byAcc.totals.failed, 1)
    assert.equal(byAcc.totals.valueUsd, 0.206)
    assert.equal(byAcc.series, undefined)

    // mineOnly scopes strictly to caller's traffic and conversations
    const mine = await mcpUsageSummary({ window: '24h', mineOnly: true }, CALLER_KEY, NOW)
    assert.equal(mine.totals.requests, 3)
    assert.equal(mine.conversations.count, 1)
    assert.deepEqual(
      mine.byClientKey.map((k) => [k.clientKey, k.isCallerKey]),
      [['sk-c…7777', true]],
    )

    // Status filter: turned_away
    const ta = await mcpUsageSummary({ window: '24h', status: 'turned_away' }, CALLER_KEY, NOW)
    assert.equal(ta.totals.requests, 1)
    assert.equal(ta.totals.turnedAway, 1)
    assert.equal(ta.totals.successRatePercent, 0)
    assert.equal(ta.conversations.count, 0)

    // Never leak raw keys in text or structured output
    const text = usageSummaryText(res)
    assertNoRawKeyLeak(res, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
    assertNoRawKeyLeak(text, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
    assert.match(text, /sk-c…7777 \(yours\)/)
  })

  test('handles empty database and never rounds <100% success rate up to 100.0%', async () => {
    const empty = await mcpUsageSummary({ window: 'all', includeSeries: true }, CALLER_KEY, NOW)
    assert.equal(empty.totals.requests, 0)
    assert.equal(empty.totals.successRatePercent, null)
    assert.equal(empty.totals.cacheHitRatePercent, null)
    assert.equal(empty.totals.valueUsd, 0)
    assert.deepEqual(empty.series?.points, [])

    // 1000 succeeded + 1 failed = 99.9001% -> must clamp to 99.9, never 100.0
    db.exec('BEGIN')
    try {
      for (let i = 0; i < 1000; i++) {
        addReq({ ts: NOW - 2 * DAY + i * 1000, requestId: `ok-${i}`, input: 100, output: 10 })
      }
      addReq({ ts: NOW - DAY, requestId: 'fail-1', failed: true, input: 0, output: 0 })
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }

    const res = await mcpUsageSummary({ window: '7d' }, CALLER_KEY, NOW)
    assert.equal(res.totals.requests, 1001)
    assert.equal(res.totals.failed, 1)
    assert.equal(res.totals.successRatePercent, 99.9)
    assert.equal(res.byModel[0].successRatePercent, 99.9)
    assert.match(usageSummaryText(res), /99\.9% success/)
  })
})

describe('usage_sessions and cache-break diagnostics', () => {
  beforeEach(() => clearUsage())

  test('computes peak prompt size, compactions, forks, sorting, and cache breaks scoped by filters', async () => {
    // Session A (caller): grows from 40k to 120k input, then moves ia -> ib causing a cache break!
    addReq({
      ts: NOW - 40 * MIN,
      requestId: 'sa-1',
      sessionId: 'sess-alpha',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia',
      apiKey: CALLER_KEY,
      latencyMs: 1000,
      input: 40_000,
      cached: 0,
      cacheWrite: 38_000,
      output: 1_000,
    })
    addReq({
      ts: NOW - 38 * MIN,
      requestId: 'sa-2',
      sessionId: 'sess-alpha',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia',
      apiKey: CALLER_KEY,
      latencyMs: 1000,
      input: 120_000,
      cached: 38_000,
      cacheWrite: 80_000,
      output: 2_000,
    })
    // Moves to ib after 1 minute gap: cached drops to 0, resends all 125k -> cache break ('moved')!
    addReq({
      ts: NOW - 37 * MIN,
      requestId: 'sa-3',
      sessionId: 'sess-alpha',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ib',
      apiKey: CALLER_KEY,
      latencyMs: 1000,
      input: 125_000,
      cached: 0,
      cacheWrite: 120_000,
      output: 1_500,
      isFork: true,
    })

    // Session B (other key): idle > 60 min causes an 'idle' cache break
    addReq({
      ts: NOW - 3 * HOUR,
      requestId: 'sb-1',
      sessionId: 'sess-beta',
      provider: 'claude',
      model: 'claude-sonnet-5.5',
      authIndex: 'ia',
      apiKey: OTHER_KEY,
      latencyMs: 1000,
      input: 60_000,
      cached: 0,
      cacheWrite: 55_000,
      output: 500,
    })
    addReq({
      ts: NOW - 1 * HOUR,
      requestId: 'sb-2',
      sessionId: 'sess-beta',
      provider: 'claude',
      model: 'claude-sonnet-5.5',
      authIndex: 'ia',
      apiKey: OTHER_KEY,
      latencyMs: 1000,
      input: 62_000,
      cached: 0,
      cacheWrite: 60_000,
      output: 500,
    })

    const all = await mcpUsageSessions({ window: '24h', sortBy: 'cost', limit: 10 }, CALLER_KEY, NOW)
    assert.equal(all.totalSessions, 2)
    assert.equal(all.sessions.length, 2)
    assert.equal(all.sessions[0].sessionId, 'sess-alpha')
    assert.equal(all.sessions[0].maxInputTokens, 125_000)
    assert.equal(all.sessions[0].avgInputTokens, Math.round((40_000 + 120_000 + 125_000) / 3))
    assert.equal(all.sessions[0].forks, 1)
    assert.equal(all.sessions[0].isCallerKey, true)
    assert.equal(all.sessions[0].clientKey, 'sk-c…7777')
    assert.deepEqual(all.sessions[0].accounts.sort(), ['claude-a.json', 'claude-b.json'])
    assert.equal(all.sessions[0].cacheBreaks.count, 1)
    assert.equal(all.sessions[0].cacheBreaks.resentTokens, 125_000)

    // Window-wide cache breaks include both 'moved' and 'idle'
    assert.equal(all.cacheBreaks.totalBreaks, 2)
    assert.equal(all.cacheBreaks.brokenSessions, 2)
    assert.equal(all.cacheBreaks.resentTokens, 125_000 + 62_000)
    assert.equal(all.cacheBreaks.byCause.moved, 1)
    assert.equal(all.cacheBreaks.byCause.idle, 1)
    assert.equal(all.cacheBreaks.breaks[0].from, 'claude-a.json')
    assert.equal(all.cacheBreaks.breaks[0].to, 'claude-b.json')

    // mineOnly hides other key's session AND its cache break
    const mine = await mcpUsageSessions({ window: '24h', mineOnly: true, sortBy: 'cache_breaks' }, CALLER_KEY, NOW)
    assert.equal(mine.totalSessions, 1)
    assert.equal(mine.sessions[0].sessionId, 'sess-alpha')
    assert.equal(mine.cacheBreaks.totalBreaks, 1)
    assert.equal(mine.cacheBreaks.byCause.moved, 1)
    assert.equal(mine.cacheBreaks.byCause.idle, 0)

    // 31-day retention note appears when querying 'all'
    const allTime = await mcpUsageSessions({ window: 'all' }, CALLER_KEY, NOW)
    assert.match(allTime.cacheBreaks.note ?? '', /31 days/)

    const text = usageSessionsText(all)
    assertNoRawKeyLeak(all, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
    assertNoRawKeyLeak(text, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
  })
})

describe('usage_requests', () => {
  beforeEach(() => clearUsage())

  test('supports filtering by sessionId, sorting by cost/tokens/latency, and redacts keys in error text', async () => {
    addReq({
      ts: NOW - 30 * MIN,
      requestId: 'req-cheap',
      sessionId: 'sess-drill',
      provider: 'claude',
      model: 'claude-haiku-5.5',
      responseModel: 'claude-haiku-5.5-20261001',
      authIndex: 'ia-old',
      apiKey: CALLER_KEY,
      latencyMs: 8_500,
      ttftMs: 1_200,
      input: 10_000,
      cached: 5_000,
      output: 500,
      reasoningEffort: 'low',
    })
    addReq({
      ts: NOW - 20 * MIN,
      requestId: 'req-expensive',
      sessionId: 'sess-drill',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia',
      apiKey: CALLER_KEY,
      latencyMs: 2_100,
      ttftMs: 400,
      input: 150_000,
      cached: 50_000,
      cacheWrite: 20_000,
      output: 4_000,
      isCompaction: true,
    })
    addReq({
      ts: NOW - 10 * MIN,
      requestId: 'req-err',
      provider: 'codex',
      model: 'gpt-5.4',
      authIndex: 'ic',
      apiKey: OTHER_KEY,
      failed: true,
      statusCode: 502,
      latencyMs: 500,
      ttftMs: 0,
      input: 0,
      output: 0,
      error: `upstream rejected key ${OTHER_KEY} and ${CALLER_KEY} ${'x'.repeat(400)}`,
    })
    addTurnedAway({
      ts: NOW - 5 * MIN,
      requestId: 'req-ta',
      apiKey: CALLER_KEY,
      provider: 'claude',
      model: 'claude-opus-5.5',
      reason: 'no_model',
      error: `denied for ${CALLER_KEY}`,
    })

    // Filter by sessionId, sorted by cost
    const byCost = await mcpUsageRequests({ window: '24h', sessionId: 'sess-drill', sortBy: 'cost' }, CALLER_KEY, NOW)
    assert.equal(byCost.totalMatching, 2)
    assert.deepEqual(
      byCost.requests.map((r) => r.requestId),
      ['req-expensive', 'req-cheap'],
    )
    assert.equal(byCost.requests[0].isCompaction, true)
    assert.equal(byCost.requests[0].account, 'claude-a.json')
    assert.equal(byCost.requests[1].responseModel, 'claude-haiku-5.5-20261001')
    assert.equal(byCost.requests[1].account, 'claude-a.json')

    // Sort by latency puts req-cheap (8500ms) first
    const byLatency = await mcpUsageRequests({ window: '24h', sortBy: 'latency', limit: 2 }, CALLER_KEY, NOW)
    assert.equal(byLatency.totalMatching, 4)
    assert.equal(byLatency.requests.length, 2)
    assert.equal(byLatency.requests[0].requestId, 'req-cheap')

    // Unfiltered recent includes turned_away and redacts + truncates error text
    const recent = await mcpUsageRequests({ window: '24h', sortBy: 'recent' }, CALLER_KEY, NOW)
    assert.equal(recent.requests[0].turnedAway, true)
    assert.equal(recent.requests[0].valueUsd, null)
    assert.equal(recent.requests[0].reason, 'no_model')
    const errRow = recent.requests.find((r) => r.requestId === 'req-err')!
    assert.ok((errRow.error?.length ?? 0) <= 300)
    assert.match(errRow.error ?? '', /sk-o…3333/)
    assert.match(errRow.error ?? '', /sk-c…7777/)

    const text = usageRequestsText(recent)
    assertNoRawKeyLeak(recent, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
    assertNoRawKeyLeak(text, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
  })

  test('prices Neon low whether Antigravity returns the base name or neon-s', async () => {
    for (const responseModel of ['gemini-4-neon', 'gemini-4-neon-s']) {
      addReq({ provider: 'antigravity', model: 'gemini-4-neon-low', responseModel, serviceTier: 'auto', input: 10_000, output: 1_000 })
    }
    const { totals } = await mcpUsageSummary({ window: '7d' }, CALLER_KEY, NOW)
    assert.equal(totals.unpricedTokens, 0)
    assert.equal(totals.valueUsd, 0.09)
  })

  test('prices Nano Banana 3 thinking separately from image output in summaries and requests', async () => {
    addReq({ model: 'gemini-nano-banana-3', input: 1_000, output: 2_120, reasoning: 1_000 })
    // $1.50/M input, $7.50/M thinking, $30/M for the remaining 1,120 image tokens.
    const { totals } = await mcpUsageSummary({ window: '7d' }, CALLER_KEY, NOW)
    assert.equal(totals.valueUsd, 0.0426)
    for (const sortBy of ['cost', 'recent'] as const) {
      const { requests } = await mcpUsageRequests({ window: '7d', sortBy }, CALLER_KEY, NOW)
      assert.equal(requests[0].valueUsd, totals.valueUsd)
    }
  })

  test('prices each request by its own time across a price change, in all three tools', async () => {
    const change = Date.parse('2027-01-01T00:00:00Z')
    // 1M in and 0.2M out: $1.50 before the change, $3 after.
    for (const ts of [change - 20 * HOUR, change - 1, change, change + 20 * HOUR]) {
      addReq({ ts, sessionId: 'flash', provider: 'antigravity', model: 'gemini-3.8-flash', input: 1_000_000, output: 200_000 })
    }
    const now = change + DAY
    const range = { from: '2026-12-31T00:00:00Z', to: '2027-01-02T00:00:00Z' }
    const summary = await mcpUsageSummary({ ...range, includeSeries: true }, CALLER_KEY, now)
    assert.equal(summary.totals.valueUsd, 9)
    assert.equal(summary.byModel[0].valueUsd, 9)
    assert.equal(summary.series?.points.reduce((n, p) => n + p.valueUsd, 0), 9)
    const { sessions } = await mcpUsageSessions(range, CALLER_KEY, now)
    assert.deepEqual(sessions.map((s) => s.valueUsd), [9])
    for (const sortBy of ['recent', 'cost'] as const) {
      const { requests } = await mcpUsageRequests({ ...range, sortBy }, CALLER_KEY, now)
      assert.deepEqual(requests.map((r) => r.valueUsd), [3, 3, 1.5, 1.5], sortBy)
    }
  })

  test('agrees between SQL cost sort and JS valuation for response_model and response_service_tier', async () => {
    // Gemini 4 Neon priority tier = 1.8x ($3/M in, $15/M out -> 1M in + 1M out = $32.40)
    addReq({
      ts: NOW - 15 * MIN,
      requestId: 'gem-prio',
      provider: 'antigravity',
      model: 'gemini-alias',
      responseModel: 'gemini-4-neon-high',
      serviceTier: 'standard',
      responseServiceTier: 'priority',
      input: 1_000_000,
      output: 1_000_000,
    })
    const byCost = await mcpUsageRequests({ window: '24h', sortBy: 'cost' }, CALLER_KEY, NOW)
    const byRecent = await mcpUsageRequests({ window: '24h', sortBy: 'recent' }, CALLER_KEY, NOW)
    assert.equal(byCost.requests[0].valueUsd, 32.4)
    assert.equal(byRecent.requests[0].valueUsd, 32.4)
    assert.equal(byRecent.requests[0].responseModel, 'gemini-4-neon-high')
    assert.equal(byRecent.requests[0].serviceTier, 'priority')
  })
})

describe('over HTTP with an MCP client', () => {
  let url: URL
  let server: ReturnType<typeof serve>
  before(async () => {
    const { app } = await import('../server/app.ts')
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    await new Promise((resolve) => server.once('listening', resolve))
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/console/mcp`)
  })
  after(() => server.close())

  const connect = async (key: string) => {
    const client = new Client({ name: 'usage-test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${key}` } } }))
    return client
  }

  test('exposes all 5 read-only tools, returns usage metrics, validates bad ranges, and never leaks raw keys', async () => {
    clearUsage()
    const tNow = Date.now()
    addReq({
      ts: tNow - 5 * MIN,
      requestId: 'http-1',
      sessionId: 'sess-http',
      provider: 'claude',
      model: 'claude-opus-5.5',
      authIndex: 'ia',
      apiKey: CALLER_KEY,
      input: 50_000,
      cached: 40_000,
      output: 2_000,
    })
    addReq({
      ts: tNow - 4 * MIN,
      requestId: 'http-2',
      sessionId: 'sess-http-other',
      provider: 'codex',
      model: 'gpt-5.4',
      authIndex: 'ic',
      apiKey: OTHER_KEY,
      input: 20_000,
      cached: 10_000,
      output: 1_000,
    })

    const client = await connect(CALLER_KEY)
    try {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), ['my_limits', 'pool_limits', 'usage_requests', 'usage_sessions', 'usage_summary'])
      assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true))

      const sumRes = await client.callTool({ name: 'usage_summary', arguments: { window: '24h' } })
      assert.ok(!sumRes.isError)
      assertNoRawKeyLeak(sumRes, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
      const sumData = sumRes.structuredContent as { totals: { requests: number }; byClientKey: { clientKey: string; isCallerKey: boolean }[] }
      assert.equal(sumData.totals.requests, 2)
      assert.ok(sumData.byClientKey.some((k) => k.clientKey === 'sk-c…7777' && k.isCallerKey))

      const sessRes = await client.callTool({ name: 'usage_sessions', arguments: { window: '24h', mineOnly: true } })
      assert.ok(!sessRes.isError)
      assertNoRawKeyLeak(sessRes, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
      const sessData = sessRes.structuredContent as { totalSessions: number; sessions: { sessionId: string }[] }
      assert.equal(sessData.totalSessions, 1)
      assert.equal(sessData.sessions[0].sessionId, 'sess-http')

      const reqRes = await client.callTool({ name: 'usage_requests', arguments: { window: '24h', sessionId: 'sess-http' } })
      assert.ok(!reqRes.isError)
      assertNoRawKeyLeak(reqRes, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
      const reqData = reqRes.structuredContent as { totalMatching: number; requests: { requestId: string }[] }
      assert.equal(reqData.totalMatching, 1)
      assert.equal(reqData.requests[0].requestId, 'http-1')

      // Invalid range returns isError: true with clear message
      const badRange = await client.callTool({
        name: 'usage_summary',
        arguments: { from: '2026-12-10T00:00:00Z', to: '2026-12-09T00:00:00Z' },
      })
      assert.equal(badRange.isError, true)
      const errText = (badRange.content as { type: string; text: string }[])[0].text
      assert.match(errText, /must be strictly before/)
      assertNoRawKeyLeak(badRange, [CALLER_KEY, OTHER_KEY, SHORT_KEY])
    } finally {
      await client.close()
    }
  })
})

import type { SQLInputValue } from 'node:sqlite'
import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { LONG_CONTEXT_STEPS, apiValue } from './api-prices.ts'
import { readCpaConfig } from './cpa-config.ts'
import { cacheBreaks, cacheBreaksReady } from './insights-cache.ts'
import type { CacheBreakCause } from './insights-types.ts'
import { authIndicesByName, credentialByIndex } from './limit-history.ts'
import { REQUEST_OK, SLOT, VALUE, type UsageFilter, conversations, db, oldestTs, usageReady, withUsageRows } from './usage.ts'

/**
 * Read-only usage, token, session, cache-break, and API-equivalent cost tools for the console MCP
 * server (/console/mcp). Keeps all raw client API keys out of every output, error, and log.
 */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const

export const WINDOW_VALUES = ['1h', '6h', '24h', '7d', '30d', 'all'] as const
export type WindowPreset = (typeof WINDOW_VALUES)[number]

const WINDOW_MS: Record<Exclude<WindowPreset, 'all'>, number> = {
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
}

const CACHE_BREAK_KEEP_MS = 31 * 86_400_000
const TOP_BREAKDOWN_LIMIT = 20
const TOP_CACHE_BREAKS_LIMIT = 10
const ERROR_MAX_CHARS = 300

const ALL_CAUSES: readonly CacheBreakCause[] = ['idle', 'compaction', 'reserve', 'limit', 'failure', 'moved', 'extra-usage', 'unknown']

const SERIES_BUCKETS = [60_000, 300_000, 900_000, 3_600_000, 3 * 3_600_000, 6 * 3_600_000, 86_400_000, 7 * 86_400_000]

// --- Security & formatting helpers ----------------------------------------------------------

/**
 * Masks a client API key consistently without exposing short keys or leaking significant substrings.
 * Empty string stays empty; short keys become '***'; longer keys become e.g. 'sk-a…1234'.
 */
export function maskClientKey(key: string): string {
  if (!key) return ''
  const prefixLen = key.startsWith('sk-') ? 4 : 3
  const suffixLen = 4
  if (key.length < prefixLen + suffixLen + 4) return '***'
  return `${key.slice(0, prefixLen)}…${key.slice(-suffixLen)}`
}

/** Replaces any raw client keys that might appear inside an upstream error body, and truncates. */
export function sanitizeError(raw: string, keys: string[]): string {
  if (!raw) return ''
  let out = raw.replace(/\s+/g, ' ').trim()
  for (const key of keys) {
    if (key && key.length >= 6 && out.includes(key)) {
      out = out.split(key).join(maskClientKey(key))
    }
  }
  if (out.length > ERROR_MAX_CHARS) return `${out.slice(0, ERROR_MAX_CHARS - 1)}…`
  return out
}

const round1 = (n: number) => Math.round(n * 10) / 10
const roundUsd = (n: number) => Math.round(n * 1e6) / 1e6

/**
 * Success rate percentage (0..100, 1 decimal) matching the Usage UI rounding rules:
 * never rounds up to 100.0 when any request failed, or down to 0.0 when any succeeded.
 */
export function successRatePercent(requests: number, failed: number): number | null {
  if (!requests || requests <= 0 || Number.isNaN(requests)) return null
  const f = Math.max(0, failed)
  if (f === 0) return 100
  if (f >= requests) return 0
  const pct = ((requests - f) / requests) * 100
  return Math.min(999, Math.max(1, Math.round(pct * 10))) / 10
}

/** Cache hit rate percentage (cached / input * 100, 1 decimal), or null when input is 0. */
export function cacheHitRatePercent(input: number, cached: number): number | null {
  if (!input || input <= 0) return null
  const pct = (cached / input) * 100
  return Math.min(100, Math.max(0, round1(pct)))
}

const sharePercent = (part: number, whole: number): number | null => (whole > 0 ? Math.min(100, Math.max(0, round1((part / whole) * 100))) : null)

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/

/** Parses and strictly validates an ISO-8601 timestamp string into epoch ms. */
export function parseIsoTimestamp(value: string, label: 'from' | 'to'): number {
  const trimmed = value.trim()
  const m = ISO_RE.exec(trimmed)
  if (!m) throw new RangeError(`Invalid '${label}' timestamp: expected an ISO-8601 date/time such as '2026-12-09T00:00:00Z'.`)
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = m[4] !== undefined ? Number(m[4]) : 0
  const min = m[5] !== undefined ? Number(m[5]) : 0
  const sec = m[6] !== undefined ? Number(m[6]) : 0
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) {
    throw new RangeError(`Invalid '${label}' timestamp: date or time component is out of range.`)
  }
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Invalid '${label}' timestamp: calendar date does not exist.`)
  }
  const normalized = m[4] !== undefined && !m[8] ? `${trimmed.replace(' ', 'T')}Z` : trimmed.replace(' ', 'T')
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) throw new RangeError(`Invalid '${label}' timestamp.`)
  return ms
}

export interface TimeRangeInput {
  window?: WindowPreset
  from?: string
  to?: string
}

export interface ResolvedRange {
  /** Query start (ms, inclusive); 0 for window='all'. */
  from: number
  /** Query end (ms, exclusive). */
  to: number
  /** ISO strings returned in structuredContent.range. */
  range: { from: string; to: string; window: WindowPreset | 'custom' }
}

export function resolveRange(input: TimeRangeInput, now = Date.now()): ResolvedRange {
  const preset: WindowPreset = input.window ?? '24h'
  const hasFrom = input.from !== undefined && input.from.trim() !== ''
  const hasTo = input.to !== undefined && input.to.trim() !== ''

  const to = hasTo ? parseIsoTimestamp(input.to!, 'to') : now
  let from: number
  let windowLabel: WindowPreset | 'custom'

  if (hasFrom) {
    from = parseIsoTimestamp(input.from!, 'from')
    windowLabel = 'custom'
  } else {
    from = preset === 'all' ? 0 : to - WINDOW_MS[preset]
    windowLabel = hasTo ? 'custom' : preset
  }

  if (from >= to) {
    throw new RangeError(`Invalid time range: 'from' (${new Date(from).toISOString()}) must be strictly before 'to' (${new Date(to).toISOString()}).`)
  }

  const displayFromMs = from === 0 ? Math.min(oldestTs() ?? to, to) : from
  return {
    from,
    to,
    range: {
      from: new Date(displayFromMs).toISOString(),
      to: new Date(to).toISOString(),
      window: windowLabel,
    },
  }
}

interface AccountFilter {
  /** Original input trimmed. */
  raw: string
  /** Matching auth_index values for SQL filtering. */
  authIndices: string[]
  /** Lowercased resolved account names (and raw auth_index fallbacks) for matching cache-break from/to. */
  names: Set<string>
}

function resolveAccountFilter(account: string | undefined): AccountFilter | undefined {
  const raw = account?.trim()
  if (!raw) return undefined
  const byName = authIndicesByName(raw)
  const authIndices = byName.length ? byName : [raw]
  const names = new Set<string>([raw.toLowerCase()])
  for (const idx of authIndices) {
    names.add(idx.toLowerCase())
    const cred = credentialByIndex(idx)
    if (cred?.name) names.add(cred.name.toLowerCase())
  }
  return { raw, authIndices, names }
}

const accountNameOf = (authIndex: string) => credentialByIndex(authIndex)?.name ?? (authIndex || '(unknown)')

// --- Formatting helpers for readable text ---------------------------------------------------

const numFmt = new Intl.NumberFormat('en')
const fmtInt = (n: number) => numFmt.format(Math.round(n))

function fmtCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(Math.round(n))
}

function fmtUsd(n: number | null): string {
  if (n == null || Number.isNaN(n)) return 'unpriced'
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`
  if (n >= 0.01 || n === 0) return `$${n.toFixed(2)}`
  return `$${n.toPrecision(2)}`
}

function fmtMs(ms: number | null): string {
  if (ms == null || Number.isNaN(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`
  return fmtSpan(ms)
}

function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

const fmtPct = (p: number | null) => (p == null ? '—' : `${p.toFixed(1)}%`)

function fmtFilters(f: { mineOnly: boolean; provider?: string; model?: string; account?: string; sessionId?: string; status?: string }) {
  const parts: string[] = []
  if (f.mineOnly) parts.push('mineOnly=true')
  if (f.provider) parts.push(`provider=${f.provider}`)
  if (f.model) parts.push(`model=${f.model}`)
  if (f.account) parts.push(`account=${f.account}`)
  if (f.sessionId) parts.push(`sessionId=${f.sessionId}`)
  if (f.status) parts.push(`status=${f.status}`)
  return parts.length ? ` [${parts.join(', ')}]` : ''
}

// --- Tool 1: usage_summary ------------------------------------------------------------------

export interface UsageSummaryInput extends TimeRangeInput {
  mineOnly?: boolean
  provider?: string
  model?: string
  account?: string
  status?: 'ok' | 'failed' | 'turned_away'
  includeSeries?: boolean
}

export interface UsageBreakdownRow {
  requests: number
  failed: number
  successRatePercent: number | null
  input: number
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  total: number
  cacheHitRatePercent: number | null
  avgLatencyMs: number | null
  avgTtftMs: number | null
  valueUsd: number
  unpricedTokens: number
  costSharePercent: number | null
  tokenSharePercent: number | null
}

export interface UsageSeriesPoint {
  at: string
  requests: number
  failed: number
  turnedAway: number
  input: number
  cached: number
  output: number
  total: number
  valueUsd: number
  avgLatencyMs: number | null
}

export interface UsageSummaryResult {
  range: { from: string; to: string; window: WindowPreset | 'custom' }
  filters: {
    mineOnly: boolean
    provider?: string
    model?: string
    account?: string
    status?: 'ok' | 'failed' | 'turned_away'
  }
  totals: {
    requests: number
    failed: number
    recovered: number
    turnedAway: number
    attempts: number
    failedAttempts: number
    successRatePercent: number | null
    input: number
    uncachedInput: number
    cached: number
    cacheWrite: number
    output: number
    reasoning: number
    total: number
    cacheHitRatePercent: number | null
    avgInputTokens: number | null
    avgOutputTokens: number | null
    avgLatencyMs: number | null
    avgTtftMs: number | null
    valueUsd: number
    unpricedTokens: number
    unpricedModels: string[]
  }
  conversations: {
    count: number
    requests: number
    compactions: number
    longest: { requests: number; tokens: number; durationMs: number } | null
  }
  byModel: (UsageBreakdownRow & { model: string })[]
  byProvider: (UsageBreakdownRow & { provider: string })[]
  byAccount: (UsageBreakdownRow & { account: string })[]
  byClientKey: (UsageBreakdownRow & { clientKey: string; isCallerKey: boolean })[]
  series?: { bucketMs: number; points: UsageSeriesPoint[] }
}

interface RawAggRow {
  key?: string
  requests: number
  failed: number
  recovered: number
  turnedAway: number
  attempts: number
  failedAttempts: number
  input: number
  output: number
  reasoning: number
  cached: number
  cacheWrite: number
  total: number
  latencySum: number
  ttftSum: number
  ttftCount: number
  value: number
  unpricedTokens: number
}

const aggCols = (perAttempt: boolean) => `
  TOTAL(${perAttempt ? 'attempts' : 'requests'}) AS requests,
  TOTAL(${perAttempt ? 'failed_attempts' : 'failed'}) AS failed,
  TOTAL(${perAttempt ? 0 : 'recovered'}) AS recovered,
  TOTAL(turned_away) AS turnedAway,
  TOTAL(attempts) AS attempts,
  TOTAL(failed_attempts) AS failedAttempts,
  TOTAL(input) AS input,
  TOTAL(output) AS output,
  TOTAL(reasoning) AS reasoning,
  TOTAL(cached) AS cached,
  TOTAL(cache_write) AS cacheWrite,
  TOTAL(total) AS total,
  TOTAL(latency) AS latencySum,
  TOTAL(ttft) AS ttftSum,
  TOTAL(ttft_count) AS ttftCount,
  TOTAL(value) AS value,
  TOTAL(CASE WHEN value IS NULL THEN input + output END) AS unpricedTokens`

function toBreakdownRow(r: RawAggRow, totalValue: number, totalTokens: number): UsageBreakdownRow {
  const uncachedInput = Math.max(0, r.input - r.cached - r.cacheWrite)
  const valueUsd = roundUsd(r.value)
  return {
    requests: r.requests,
    failed: r.failed,
    successRatePercent: successRatePercent(r.requests, r.failed),
    input: r.input,
    uncachedInput,
    cached: r.cached,
    cacheWrite: r.cacheWrite,
    output: r.output,
    reasoning: r.reasoning,
    total: r.total,
    cacheHitRatePercent: cacheHitRatePercent(r.input, r.cached),
    avgLatencyMs: r.attempts > 0 ? Math.round(r.latencySum / r.attempts) : null,
    avgTtftMs: r.ttftCount > 0 ? Math.round(r.ttftSum / r.ttftCount) : null,
    valueUsd,
    unpricedTokens: r.unpricedTokens,
    costSharePercent: sharePercent(r.value, totalValue),
    tokenSharePercent: sharePercent(r.total, totalTokens),
  }
}

/** Conversation stats scoped to active filters, using the fast usage_sessions table when unfiltered. */
function scopedConversations(f: UsageFilter, isFiltered: boolean) {
  if (!isFiltered) {
    const c = conversations(f.from, f.to)
    return {
      count: c.count,
      requests: c.requests,
      compactions: c.compactions,
      longest: c.longest ? { requests: c.longest.requests, tokens: c.longest.tokens, durationMs: c.longest.ms } : null,
    }
  }
  if (f.status === 'turned_away') {
    return { count: 0, requests: 0, compactions: 0, longest: null }
  }
  const clauses = ["session_id != ''", 'ts >= ?', 'ts < ?']
  const params: SQLInputValue[] = [f.from, f.to]
  if (f.apiKey) {
    clauses.push('api_key = ?')
    params.push(f.apiKey)
  }
  if (f.provider) {
    clauses.push('provider = ?')
    params.push(f.provider)
  }
  if (f.model) {
    clauses.push('model = ?')
    params.push(f.model)
  }
  if (f.authIndices !== undefined) {
    if (!f.authIndices.length) return { count: 0, requests: 0, compactions: 0, longest: null }
    clauses.push(`auth_index IN (${f.authIndices.map(() => '?').join(', ')})`)
    params.push(...f.authIndices)
  }
  if (f.status === 'ok') clauses.push(REQUEST_OK)
  else if (f.status === 'failed') clauses.push(`NOT ${REQUEST_OK}`)

  const reqExpr = f.authIndices !== undefined ? 'COUNT(*)' : `MAX(COUNT(DISTINCT COALESCE(NULLIF(request_id, ''), '#' || id)), TOTAL(failed = 0))`
  const stmt = db.prepare(
    `SELECT session_id AS id, MIN(ts) AS firstTs, MAX(ts) AS lastTs,
       ${reqExpr} AS requests, TOTAL(is_compaction) AS compactions, TOTAL(total_tokens) AS tokens
     FROM requests WHERE ${clauses.join(' AND ')} GROUP BY session_id`,
  )
  let count = 0
  let requests = 0
  let compactions = 0
  let longest: { id: string; requests: number; tokens: number; durationMs: number } | null = null
  for (const row of stmt.iterate(...params) as Iterable<{ id: string; firstTs: number; lastTs: number; requests: number; compactions: number; tokens: number }>) {
    count++
    requests += row.requests
    compactions += row.compactions
    const durationMs = Math.max(0, row.lastTs - row.firstTs)
    if (
      !longest ||
      row.requests > longest.requests ||
      (row.requests === longest.requests && row.tokens > longest.tokens) ||
      (row.requests === longest.requests && row.tokens === longest.tokens && row.id < longest.id)
    ) {
      longest = { id: row.id, requests: row.requests, tokens: row.tokens, durationMs }
    }
  }
  return {
    count,
    requests,
    compactions,
    longest: longest ? { requests: longest.requests, tokens: longest.tokens, durationMs: longest.durationMs } : null,
  }
}

export async function mcpUsageSummary(input: UsageSummaryInput, callerKey: string, now = Date.now()): Promise<UsageSummaryResult> {
  const { from, to, range } = resolveRange(input, now)
  const mineOnly = !!input.mineOnly
  const provider = input.provider?.trim() || undefined
  const model = input.model?.trim() || undefined
  const accountFilter = resolveAccountFilter(input.account)
  const status = input.status

  await usageReady()

  const filter: UsageFilter = {
    from,
    to,
    ...(mineOnly ? { apiKey: callerKey } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(accountFilter ? { authIndices: accountFilter.authIndices } : {}),
    ...(status ? { status } : {}),
  }

  const perAttempt = !!accountFilter
  const sums = aggCols(perAttempt)
  const [reqCol, failCol] = perAttempt ? ['attempts', 'failed_attempts'] : ['requests', 'failed']

  const effectiveFrom = Math.max(from, oldestTs() ?? to)
  const spanMs = Math.max(0, to - effectiveFrom)
  const bucketMs =
    SERIES_BUCKETS.find((b) => spanMs / b <= 48) ?? Math.max(7 * 86_400_000, Math.ceil(spanMs / 48 / 86_400_000) * 86_400_000)
  const rowResolution = input.includeSeries ? Math.min(bucketMs, SLOT) : SLOT

  const summary = withUsageRows(
    filter,
    () => {
      const rawTotals = db.prepare(`SELECT ${sums} FROM usage_rows`).get() as unknown as RawAggRow
      const unpricedModels = (
        db.prepare('SELECT DISTINCT model FROM usage_rows WHERE value IS NULL AND input + output > 0 ORDER BY 1').all() as { model: string }[]
      ).map((r) => r.model)

      const totalValue = rawTotals.value
      const totalTokens = rawTotals.total
      const uncachedInput = Math.max(0, rawTotals.input - rawTotals.cached - rawTotals.cacheWrite)

      const totals: UsageSummaryResult['totals'] = {
        requests: rawTotals.requests,
        failed: rawTotals.failed,
        recovered: rawTotals.recovered,
        turnedAway: rawTotals.turnedAway,
        attempts: rawTotals.attempts,
        failedAttempts: rawTotals.failedAttempts,
        successRatePercent: successRatePercent(rawTotals.requests, rawTotals.failed),
        input: rawTotals.input,
        uncachedInput,
        cached: rawTotals.cached,
        cacheWrite: rawTotals.cacheWrite,
        output: rawTotals.output,
        reasoning: rawTotals.reasoning,
        total: rawTotals.total,
        cacheHitRatePercent: cacheHitRatePercent(rawTotals.input, rawTotals.cached),
        avgInputTokens: rawTotals.attempts > 0 ? Math.round(rawTotals.input / rawTotals.attempts) : null,
        avgOutputTokens: rawTotals.attempts > 0 ? Math.round(rawTotals.output / rawTotals.attempts) : null,
        avgLatencyMs: rawTotals.attempts > 0 ? Math.round(rawTotals.latencySum / rawTotals.attempts) : null,
        avgTtftMs: rawTotals.ttftCount > 0 ? Math.round(rawTotals.ttftSum / rawTotals.ttftCount) : null,
        valueUsd: roundUsd(rawTotals.value),
        unpricedTokens: rawTotals.unpricedTokens,
        unpricedModels,
      }

      const groupBy = (col: string) =>
        db
          .prepare(
            `SELECT ${col} AS key, ${sums} FROM usage_rows GROUP BY 1
             ORDER BY TOTAL(value) DESC, TOTAL(total) DESC, TOTAL(${reqCol}) DESC LIMIT ?`,
          )
          .all(TOP_BREAKDOWN_LIMIT) as unknown as (RawAggRow & { key: string })[]

      const byModel = groupBy('model').map((r) => ({
        model: r.key || '(unknown)',
        ...toBreakdownRow(r, totalValue, totalTokens),
      }))

      const byProvider = groupBy('provider').map((r) => ({
        provider: r.key || '(unknown)',
        ...toBreakdownRow(r, totalValue, totalTokens),
      }))

      // Resolve auth_index -> credential name and merge rows that share the same account name
      // (e.g., an account whose auth_index rotated) before sorting and capping to top N.
      const rawAccounts = db
        .prepare(`SELECT auth_index AS key, ${aggCols(true)} FROM usage_rows WHERE away = 0 GROUP BY 1`)
        .all() as unknown as (RawAggRow & { key: string })[]
      const mergedAccounts = new Map<string, RawAggRow>()
      for (const r of rawAccounts) {
        const name = accountNameOf(r.key)
        const acc = mergedAccounts.get(name)
        if (!acc) {
          mergedAccounts.set(name, { ...r })
        } else {
          acc.requests += r.requests
          acc.failed += r.failed
          acc.recovered += r.recovered
          acc.turnedAway += r.turnedAway
          acc.attempts += r.attempts
          acc.failedAttempts += r.failedAttempts
          acc.input += r.input
          acc.output += r.output
          acc.reasoning += r.reasoning
          acc.cached += r.cached
          acc.cacheWrite += r.cacheWrite
          acc.total += r.total
          acc.latencySum += r.latencySum
          acc.ttftSum += r.ttftSum
          acc.ttftCount += r.ttftCount
          acc.value += r.value
          acc.unpricedTokens += r.unpricedTokens
        }
      }
      const byAccount = [...mergedAccounts.entries()]
        .sort(([, a], [, b]) => b.value - a.value || b.total - a.total || b.requests - a.requests)
        .slice(0, TOP_BREAKDOWN_LIMIT)
        .map(([account, r]) => ({
          account,
          ...toBreakdownRow(r, totalValue, totalTokens),
        }))

      const byClientKey = groupBy('api_key').map((r) => ({
        clientKey: maskClientKey(r.key) || '(none)',
        isCallerKey: r.key !== '' && r.key === callerKey,
        ...toBreakdownRow(r, totalValue, totalTokens),
      }))

      let series: UsageSummaryResult['series']
      if (input.includeSeries) {
        const rows = db
          .prepare(
            `SELECT (slot / ?) * ? AS t, TOTAL(${reqCol}) AS requests, TOTAL(${failCol}) AS failed,
               TOTAL(turned_away) AS turnedAway, TOTAL(input) AS input, TOTAL(cached) AS cached,
               TOTAL(output) AS output, TOTAL(total) AS total, TOTAL(value) AS value,
               TOTAL(latency) AS latencySum, TOTAL(attempts) AS attempts
             FROM usage_rows GROUP BY t ORDER BY t`,
          )
          .all(BigInt(bucketMs), BigInt(bucketMs)) as {
          t: number
          requests: number
          failed: number
          turnedAway: number
          input: number
          cached: number
          output: number
          total: number
          value: number
          latencySum: number
          attempts: number
        }[]
        const byT = new Map(rows.map((r) => [r.t, r]))
        const points: UsageSeriesPoint[] = []
        if (rawTotals.requests > 0 || rawTotals.attempts > 0) {
          const start = Math.floor(effectiveFrom / bucketMs) * bucketMs
          for (let t = start; t < to; t += bucketMs) {
            const p = byT.get(t)
            points.push({
              at: new Date(t).toISOString(),
              requests: p?.requests ?? 0,
              failed: p?.failed ?? 0,
              turnedAway: p?.turnedAway ?? 0,
              input: p?.input ?? 0,
              cached: p?.cached ?? 0,
              output: p?.output ?? 0,
              total: p?.total ?? 0,
              valueUsd: roundUsd(p?.value ?? 0),
              avgLatencyMs: p && p.attempts > 0 ? Math.round(p.latencySum / p.attempts) : null,
            })
          }
        }
        series = { bucketMs, points }
      }

      return { totals, byModel, byProvider, byAccount, byClientKey, series }
    },
    rowResolution,
  )

  const isFiltered = mineOnly || !!provider || !!model || !!accountFilter || !!status
  const conv = scopedConversations(filter, isFiltered)

  return {
    range,
    filters: {
      mineOnly,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(accountFilter ? { account: accountFilter.raw } : {}),
      ...(status ? { status } : {}),
    },
    totals: summary.totals,
    conversations: conv,
    byModel: summary.byModel,
    byProvider: summary.byProvider,
    byAccount: summary.byAccount,
    byClientKey: summary.byClientKey,
    ...(summary.series ? { series: summary.series } : {}),
  }
}

function breakdownLine(label: string, r: UsageBreakdownRow): string {
  const costShare = r.costSharePercent != null ? ` (${r.costSharePercent.toFixed(1)}%)` : ''
  const tokShare = r.tokenSharePercent != null ? `${r.tokenSharePercent.toFixed(1)}%` : ''
  const hit = r.cacheHitRatePercent != null ? `${r.cacheHitRatePercent.toFixed(1)}% cache hit` : ''
  const tokMeta = [tokShare, hit].filter(Boolean).join(', ')
  return `  - ${label}: ${fmtUsd(r.valueUsd)}${costShare} · ${fmtCompact(r.total)} tok${tokMeta ? ` (${tokMeta})` : ''} · ${fmtInt(r.requests)} req (${fmtPct(r.successRatePercent)} ok)`
}

export function usageSummaryText(r: UsageSummaryResult): string {
  const t = r.totals
  const parts: string[] = [`Usage summary (${r.range.window}: ${r.range.from} to ${r.range.to})${fmtFilters(r.filters)}`]

  if (t.requests === 0 && t.attempts === 0) {
    parts.push('No matching requests in this window.')
    return parts.join('\n\n')
  }

  const reqNotes: string[] = [`${fmtPct(t.successRatePercent)} success`, `${fmtInt(t.failed)} failed`]
  if (t.recovered > 0) reqNotes.push(`${fmtInt(t.recovered)} recovered after retry`)
  if (t.turnedAway > 0) reqNotes.push(`${fmtInt(t.turnedAway)} turned away`)
  if (t.attempts !== t.requests) reqNotes.push(`${fmtInt(t.attempts)} attempts`)

  const inParts = [
    `${fmtCompact(t.cached)} cached (${fmtPct(t.cacheHitRatePercent)} hit)`,
    ...(t.cacheWrite > 0 ? [`${fmtCompact(t.cacheWrite)} cache write`] : []),
    `${fmtCompact(t.uncachedInput)} uncached`,
  ]
  const outPart = t.reasoning > 0 ? `${fmtCompact(t.output)} out (${fmtCompact(t.reasoning)} reasoning)` : `${fmtCompact(t.output)} out`
  const unpricedNote = t.unpricedTokens > 0 ? ` (+ ${fmtCompact(t.unpricedTokens)} unpriced tokens: ${t.unpricedModels.join(', ')})` : ''

  const lines = [
    `Requests: ${fmtInt(t.requests)} (${reqNotes.join(', ')})`,
    `Tokens: ${fmtCompact(t.total)} total — ${fmtCompact(t.input)} in (${inParts.join('; ')}) · ${outPart}`,
    `Averages: ${t.avgInputTokens != null ? fmtCompact(t.avgInputTokens) : '—'} in / ${t.avgOutputTokens != null ? fmtCompact(t.avgOutputTokens) : '—'} out per attempt · latency ${fmtMs(t.avgLatencyMs)} · TTFT ${fmtMs(t.avgTtftMs)}`,
    `API-equivalent cost: ${fmtUsd(t.valueUsd)}${unpricedNote}`,
  ]
  if (r.conversations.count > 0) {
    const longest = r.conversations.longest
      ? `; longest: ${fmtInt(r.conversations.longest.requests)} req, ${fmtCompact(r.conversations.longest.tokens)} tok, ${fmtSpan(r.conversations.longest.durationMs)}`
      : ''
    lines.push(
      `Conversations: ${fmtInt(r.conversations.count)} (${fmtInt(r.conversations.requests)} req, ${fmtInt(r.conversations.compactions)} compactions${longest})`,
    )
  }
  parts.push(lines.join('\n'))

  if (r.byModel.length) parts.push(`By model:\n${r.byModel.map((m) => breakdownLine(m.model, m)).join('\n')}`)
  if (r.byProvider.length) parts.push(`By provider:\n${r.byProvider.map((p) => breakdownLine(p.provider, p)).join('\n')}`)
  if (r.byAccount.length) parts.push(`By account:\n${r.byAccount.map((a) => breakdownLine(a.account, a)).join('\n')}`)
  if (r.byClientKey.length) {
    parts.push(`By client key:\n${r.byClientKey.map((k) => breakdownLine(`${k.clientKey}${k.isCallerKey ? ' (yours)' : ''}`, k)).join('\n')}`)
  }

  if (r.series) {
    const nonEmpty = r.series.points.filter((p) => p.requests > 0 || p.total > 0)
    if (nonEmpty.length) {
      parts.push(
        `Time series (${fmtSpan(r.series.bucketMs)} buckets, ${nonEmpty.length} active):\n` +
          nonEmpty.map((p) => `  - ${p.at}: ${fmtInt(p.requests)} req, ${fmtCompact(p.total)} tok, ${fmtUsd(p.valueUsd)}`).join('\n'),
      )
    }
  }

  return parts.join('\n\n')
}

// --- Tool 2: usage_sessions -----------------------------------------------------------------

export const SESSION_SORTS = ['cost', 'tokens', 'requests', 'recent', 'cache_breaks'] as const
export type SessionSort = (typeof SESSION_SORTS)[number]

export interface UsageSessionsInput extends TimeRangeInput {
  mineOnly?: boolean
  provider?: string
  model?: string
  account?: string
  sortBy?: SessionSort
  limit?: number
}

export interface UsageSessionRow {
  sessionId: string
  firstAt: string
  lastAt: string
  durationMs: number
  provider: string
  models: string[]
  accounts: string[]
  clientKey: string
  isCallerKey: boolean
  requests: number
  failed: number
  compactions: number
  forks: number
  input: number
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  total: number
  cacheHitRatePercent: number | null
  avgInputTokens: number | null
  maxInputTokens: number
  valueUsd: number
  cacheBreaks: { count: number; resentTokens: number }
}

export interface CacheBreakView {
  at: string
  sessionId: string
  provider: string
  model: string
  cause: CacheBreakCause
  from: string
  to: string
  gapMs: number
  expected: number
  resent: number
  status?: number
}

export interface UsageSessionsResult {
  range: { from: string; to: string; window: WindowPreset | 'custom' }
  filters: {
    mineOnly: boolean
    provider?: string
    model?: string
    account?: string
    sortBy: SessionSort
    limit: number
  }
  totalSessions: number
  sessions: UsageSessionRow[]
  cacheBreaks: {
    totalBreaks: number
    brokenSessions: number
    resentTokens: number
    byCause: Record<CacheBreakCause, number>
    breaks: CacheBreakView[]
    note?: string
  }
}

function sessionFilterWhere(from: number, to: number, callerKey: string, mineOnly: boolean, provider?: string, model?: string, account?: AccountFilter) {
  const clauses = ["session_id != ''", 'ts >= ?', 'ts < ?']
  const params: SQLInputValue[] = [from, to]
  if (mineOnly) {
    clauses.push('api_key = ?')
    params.push(callerKey)
  }
  if (provider) {
    clauses.push('provider = ?')
    params.push(provider)
  }
  if (model) {
    clauses.push('model = ?')
    params.push(model)
  }
  if (account) {
    clauses.push(`auth_index IN (${account.authIndices.map(() => '?').join(', ')})`)
    params.push(...account.authIndices)
  }
  return { sql: clauses.join(' AND '), params }
}

interface RawSessionAgg {
  sessionId: string
  firstTs: number
  lastTs: number
  requests: number
  failed: number
  compactions: number
  forks: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  total: number
  maxInputTokens: number
  value: number
}

function querySessionsBySql(whereSql: string, params: SQLInputValue[], perAttempt: boolean, orderSql: string, limit: number): RawSessionAgg[] {
  const reqExpr = perAttempt ? 'COUNT(*)' : `MAX(COUNT(DISTINCT COALESCE(NULLIF(request_id, ''), '#' || id)), TOTAL(failed = 0))`
  const failExpr = perAttempt
    ? 'TOTAL(failed)'
    : `COUNT(DISTINCT CASE WHEN failed = 1 AND NOT ${REQUEST_OK} THEN COALESCE(NULLIF(request_id, ''), '#' || id) END)`
  return db
    .prepare(
      `SELECT session_id AS sessionId, MIN(ts) AS firstTs, MAX(ts) AS lastTs,
         ${reqExpr} AS requests, ${failExpr} AS failed,
         TOTAL(is_compaction) AS compactions, TOTAL(is_fork) AS forks,
         TOTAL(input_tokens) AS input, TOTAL(cached_tokens) AS cached, TOTAL(cache_write_tokens) AS cacheWrite,
         TOTAL(output_tokens) AS output, TOTAL(reasoning_tokens) AS reasoning, TOTAL(total_tokens) AS total,
         MAX(input_tokens) AS maxInputTokens, TOTAL(${VALUE}) AS value
       FROM requests WHERE ${whereSql}
       GROUP BY session_id
       ORDER BY ${orderSql}
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as RawSessionAgg[]
}

export async function mcpUsageSessions(input: UsageSessionsInput, callerKey: string, now = Date.now()): Promise<UsageSessionsResult> {
  const { from, to, range } = resolveRange(input, now)
  const mineOnly = !!input.mineOnly
  const provider = input.provider?.trim() || undefined
  const model = input.model?.trim() || undefined
  const accountFilter = resolveAccountFilter(input.account)
  const sortBy: SessionSort = input.sortBy ?? 'cost'
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)))

  await Promise.all([usageReady(), cacheBreaksReady()])

  const w = sessionFilterWhere(from, to, callerKey, mineOnly, provider, model, accountFilter)
  const totalSessions = (db.prepare(`SELECT COUNT(DISTINCT session_id) AS n FROM requests WHERE ${w.sql}`).get(...w.params) as { n: number }).n

  // Cache breaks in [from, to), filtered to active criteria.
  const rawBreaks = cacheBreaks(from, now).breaks.filter((b) => {
    if (b.ts < from || b.ts >= to) return false
    if (provider && b.provider !== provider) return false
    if (model && b.model !== model) return false
    if (accountFilter && !accountFilter.names.has(b.from.toLowerCase()) && !accountFilter.names.has(b.to.toLowerCase())) return false
    return true
  })

  // When mineOnly is active, scope breaks strictly to sessions belonging to the caller's key
  // using an indexed lookup over only the unique session IDs that had breaks.
  let filteredBreaks = rawBreaks
  if (mineOnly && rawBreaks.length) {
    const breakSessionIds = [...new Set(rawBreaks.map((b) => b.sessionId))]
    const allowed = new Set<string>()
    for (let i = 0; i < breakSessionIds.length; i += 200) {
      const chunk = breakSessionIds.slice(i, i + 200)
      const rows = db
        .prepare(`SELECT DISTINCT session_id AS id FROM requests WHERE session_id IN (${chunk.map(() => '?').join(', ')}) AND ${w.sql}`)
        .all(...chunk, ...w.params) as { id: string }[]
      for (const r of rows) allowed.add(r.id)
    }
    filteredBreaks = rawBreaks.filter((b) => allowed.has(b.sessionId))
  }

  const byCause = Object.fromEntries(ALL_CAUSES.map((c) => [c, 0])) as Record<CacheBreakCause, number>
  const breaksBySession = new Map<string, { count: number; resentTokens: number }>()
  let totalResent = 0
  for (const b of filteredBreaks) {
    byCause[b.cause]++
    totalResent += b.resent
    const s = breaksBySession.get(b.sessionId)
    if (s) {
      s.count++
      s.resentTokens += b.resent
    } else {
      breaksBySession.set(b.sessionId, { count: 1, resentTokens: b.resent })
    }
  }

  const topBreaks: CacheBreakView[] = [...filteredBreaks]
    .sort((a, b) => b.resent - a.resent || b.ts - a.ts)
    .slice(0, TOP_CACHE_BREAKS_LIMIT)
    .map((b) => ({
      at: new Date(b.ts).toISOString(),
      sessionId: b.sessionId,
      provider: b.provider,
      model: b.model,
      cause: b.cause,
      from: b.from,
      to: b.to,
      gapMs: b.gapMs,
      expected: b.expected,
      resent: b.resent,
      ...(b.status ? { status: b.status } : {}),
    }))

  const perAttempt = !!accountFilter
  let rawSessions: RawSessionAgg[]
  if (sortBy === 'cache_breaks') {
    const rankedIds = [...breaksBySession.entries()]
      .sort((a, b) => b[1].count - a[1].count || b[1].resentTokens - a[1].resentTokens || (a[0] < b[0] ? -1 : 1))
      .slice(0, limit)
      .map(([id]) => id)
    const picked = rankedIds.length
      ? querySessionsBySql(`session_id IN (${rankedIds.map(() => '?').join(', ')}) AND ${w.sql}`, [...rankedIds, ...w.params], perAttempt, 'value DESC, total DESC', rankedIds.length)
      : []
    const byId = new Map(picked.map((s) => [s.sessionId, s]))
    rawSessions = rankedIds.map((id) => byId.get(id)).filter((s): s is RawSessionAgg => !!s)
    if (rawSessions.length < limit && totalSessions > rawSessions.length) {
      const remaining = limit - rawSessions.length
      const exclude = rawSessions.map((s) => s.sessionId)
      const excludeSql = exclude.length ? `session_id NOT IN (${exclude.map(() => '?').join(', ')}) AND ${w.sql}` : w.sql
      const backfill = querySessionsBySql(excludeSql, [...exclude, ...w.params], perAttempt, 'value DESC, total DESC, lastTs DESC', remaining)
      rawSessions.push(...backfill)
    }
  } else {
    const orderSql = {
      cost: 'value DESC, total DESC, lastTs DESC',
      tokens: 'total DESC, value DESC, lastTs DESC',
      requests: 'requests DESC, total DESC, lastTs DESC',
      recent: 'lastTs DESC, total DESC',
    }[sortBy]
    rawSessions = querySessionsBySql(w.sql, w.params, perAttempt, orderSql, limit)
  }

  // Enrich only the <= 50 returned sessions with exact distinct models, accounts, provider, and masked client key.
  const metaBySession = new Map<string, { provider: string; models: Set<string>; accounts: Set<string>; apiKey: string; isCallerKey: boolean }>()
  if (rawSessions.length) {
    const ids = rawSessions.map((s) => s.sessionId)
    const metaRows = db
      .prepare(
        `SELECT session_id AS sessionId, provider, model, auth_index AS authIndex, api_key AS apiKey, MAX(ts) AS lastTs
         FROM requests
         WHERE session_id IN (${ids.map(() => '?').join(', ')}) AND ${w.sql}
         GROUP BY session_id, provider, model, auth_index, api_key
         ORDER BY lastTs DESC`,
      )
      .all(...ids, ...w.params) as { sessionId: string; provider: string; model: string; authIndex: string; apiKey: string; lastTs: number }[]
    for (const m of metaRows) {
      let entry = metaBySession.get(m.sessionId)
      if (!entry) {
        entry = { provider: '', models: new Set(), accounts: new Set(), apiKey: '', isCallerKey: false }
        metaBySession.set(m.sessionId, entry)
      }
      if (!entry.provider && m.provider) entry.provider = m.provider
      if (m.model) entry.models.add(m.model)
      if (m.authIndex) entry.accounts.add(accountNameOf(m.authIndex))
      if (!entry.apiKey && m.apiKey) entry.apiKey = m.apiKey
      if (m.apiKey && m.apiKey === callerKey) entry.isCallerKey = true
    }
  }

  const sessions: UsageSessionRow[] = rawSessions.map((s) => {
    const meta = metaBySession.get(s.sessionId)
    const uncachedInput = Math.max(0, s.input - s.cached - s.cacheWrite)
    const sb = breaksBySession.get(s.sessionId) ?? { count: 0, resentTokens: 0 }
    return {
      sessionId: s.sessionId,
      firstAt: new Date(s.firstTs).toISOString(),
      lastAt: new Date(s.lastTs).toISOString(),
      durationMs: Math.max(0, s.lastTs - s.firstTs),
      provider: meta?.provider || '(unknown)',
      models: [...(meta?.models ?? [])],
      accounts: [...(meta?.accounts ?? [])],
      clientKey: maskClientKey(meta?.apiKey ?? '') || '(none)',
      isCallerKey: meta?.isCallerKey ?? false,
      requests: s.requests,
      failed: s.failed,
      compactions: s.compactions,
      forks: s.forks,
      input: s.input,
      uncachedInput,
      cached: s.cached,
      cacheWrite: s.cacheWrite,
      output: s.output,
      reasoning: s.reasoning,
      total: s.total,
      cacheHitRatePercent: cacheHitRatePercent(s.input, s.cached),
      avgInputTokens: s.requests > 0 ? Math.round(s.input / s.requests) : null,
      maxInputTokens: s.maxInputTokens,
      valueUsd: roundUsd(s.value),
      cacheBreaks: sb,
    }
  })

  const note =
    from < now - CACHE_BREAK_KEEP_MS ? 'Cache-break diagnostics are retained for the last 31 days; older breaks are not included.' : undefined

  return {
    range,
    filters: {
      mineOnly,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(accountFilter ? { account: accountFilter.raw } : {}),
      sortBy,
      limit,
    },
    totalSessions,
    sessions,
    cacheBreaks: {
      totalBreaks: filteredBreaks.length,
      brokenSessions: breaksBySession.size,
      resentTokens: totalResent,
      byCause,
      breaks: topBreaks,
      ...(note ? { note } : {}),
    },
  }
}

export function usageSessionsText(r: UsageSessionsResult): string {
  const parts: string[] = [
    `Sessions: showing ${r.sessions.length} of ${fmtInt(r.totalSessions)} (${r.range.window}: ${r.range.from} to ${r.range.to}, sorted by ${r.filters.sortBy})${fmtFilters(r.filters)}`,
  ]

  if (!r.sessions.length) {
    parts.push('No matching sessions in this window.')
  } else {
    parts.push(
      r.sessions
        .map((s) => {
          const flags = [
            s.failed ? `${s.failed} failed` : '',
            s.compactions ? `${s.compactions} compactions` : '',
            s.forks ? `${s.forks} forks` : '',
          ]
            .filter(Boolean)
            .join(', ')
          const breaks = s.cacheBreaks.count ? ` · ${s.cacheBreaks.count} cache breaks (${fmtCompact(s.cacheBreaks.resentTokens)} resent)` : ''
          return (
            `  - ${s.sessionId} · ${fmtUsd(s.valueUsd)} · ${fmtCompact(s.total)} tok ` +
            `(in ${fmtCompact(s.input)}, ${fmtPct(s.cacheHitRatePercent)} cache hit, avg ${s.avgInputTokens != null ? fmtCompact(s.avgInputTokens) : '—'}, peak ${fmtCompact(s.maxInputTokens)}; out ${fmtCompact(s.output)}) · ` +
            `${fmtInt(s.requests)} req${flags ? ` (${flags})` : ''} · ${fmtSpan(s.durationMs)} · ` +
            `${s.provider} [${s.models.join(', ')}] · acct ${s.accounts.join(', ') || '(unknown)'} · key ${s.clientKey}${s.isCallerKey ? ' (yours)' : ''}${breaks}`
          )
        })
        .join('\n'),
    )
  }

  const cb = r.cacheBreaks
  if (cb.totalBreaks === 0) {
    parts.push(`Cache breaks: none in this window.${cb.note ? ` ${cb.note}` : ''}`)
  } else {
    const causes = ALL_CAUSES.filter((c) => cb.byCause[c] > 0)
      .sort((a, b) => cb.byCause[b] - cb.byCause[a])
      .map((c) => `${c} ${cb.byCause[c]}`)
      .join(', ')
    const lines = [
      `Cache breaks: ${fmtInt(cb.totalBreaks)} breaks across ${fmtInt(cb.brokenSessions)} sessions, ${fmtCompact(cb.resentTokens)} tokens resent (${causes})`,
      ...cb.breaks.map(
        (b) =>
          `  - ${b.at} · ${b.sessionId} · ${b.model} · ${b.cause} · ${b.from} → ${b.to} · gap ${fmtSpan(b.gapMs)} · ${fmtCompact(b.resent)} resent (expected ${fmtCompact(b.expected)})`,
      ),
    ]
    if (cb.note) lines.push(`  Note: ${cb.note}`)
    parts.push(lines.join('\n'))
  }

  return parts.join('\n\n')
}

// --- Tool 3: usage_requests -----------------------------------------------------------------

export const REQUEST_SORTS = ['recent', 'cost', 'tokens', 'input', 'output', 'latency'] as const
export type RequestSort = (typeof REQUEST_SORTS)[number]

export interface UsageRequestsInput extends TimeRangeInput {
  mineOnly?: boolean
  provider?: string
  model?: string
  account?: string
  sessionId?: string
  status?: 'ok' | 'failed' | 'turned_away'
  sortBy?: RequestSort
  limit?: number
}

export interface UsageRequestItem {
  at: string
  requestId: string | null
  sessionId?: string
  provider: string
  model: string
  responseModel?: string
  account: string
  clientKey: string
  isCallerKey: boolean
  failed: boolean
  turnedAway: boolean
  statusCode: number
  latencyMs: number
  ttftMs: number | null
  input: number
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  total: number
  cacheHitRatePercent: number | null
  valueUsd: number | null
  reasoningEffort?: string
  serviceTier?: string
  isCompaction: boolean
  isFork: boolean
  reason?: string
  error?: string
}

export interface UsageRequestsResult {
  range: { from: string; to: string; window: WindowPreset | 'custom' }
  filters: {
    mineOnly: boolean
    provider?: string
    model?: string
    account?: string
    sessionId?: string
    status?: 'ok' | 'failed' | 'turned_away'
    sortBy: RequestSort
    limit: number
  }
  totalMatching: number
  requests: UsageRequestItem[]
}

export async function mcpUsageRequests(input: UsageRequestsInput, callerKey: string, now = Date.now()): Promise<UsageRequestsResult> {
  const { from, to, range } = resolveRange(input, now)
  const mineOnly = !!input.mineOnly
  const provider = input.provider?.trim() || undefined
  const model = input.model?.trim() || undefined
  const accountFilter = resolveAccountFilter(input.account)
  const sessionId = input.sessionId?.trim() || undefined
  const status = input.status
  const sortBy: RequestSort = input.sortBy ?? 'recent'
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 25)))

  await usageReady()

  const reqClauses = ['ts >= ?', 'ts < ?']
  const reqParams: SQLInputValue[] = [from, to]
  const taClauses = ['ts >= ?', 'ts < ?']
  const taParams: SQLInputValue[] = [from, to]

  if (mineOnly) {
    reqClauses.push('api_key = ?')
    reqParams.push(callerKey)
    taClauses.push('api_key = ?')
    taParams.push(callerKey)
  }
  if (provider) {
    reqClauses.push('provider = ?')
    reqParams.push(provider)
    taClauses.push('provider = ?')
    taParams.push(provider)
  }
  if (model) {
    reqClauses.push('model = ?')
    reqParams.push(model)
    taClauses.push('model = ?')
    taParams.push(model)
  }
  if (accountFilter) {
    reqClauses.push(`auth_index IN (${accountFilter.authIndices.map(() => '?').join(', ')})`)
    reqParams.push(...accountFilter.authIndices)
  }
  if (sessionId) {
    reqClauses.push('session_id = ?')
    reqParams.push(sessionId)
  }
  if (status === 'ok') reqClauses.push(REQUEST_OK)
  else if (status === 'failed') reqClauses.push(`NOT ${REQUEST_OK}`)
  else if (status === 'turned_away') reqClauses.push('0')

  const includeTurnedAway = !accountFilter && !sessionId && status !== 'ok'
  const includeRequests = status !== 'turned_away'

  let totalMatching = 0
  if (includeRequests) {
    totalMatching += (db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${reqClauses.join(' AND ')}`).get(...reqParams) as { n: number }).n
  }
  if (includeTurnedAway) {
    totalMatching += (db.prepare(`SELECT COUNT(*) AS n FROM turned_away WHERE ${taClauses.join(' AND ')}`).get(...taParams) as { n: number }).n
  }

  const needSqlCost = sortBy === 'cost'
  const costExpr = needSqlCost ? `${VALUE} AS valueUsd` : 'NULL AS valueUsd'

  const selects: string[] = []
  const queryParams: SQLInputValue[] = []
  if (includeRequests) {
    selects.push(
      `SELECT id, ts, request_id AS requestId, session_id AS sessionId, provider, model, response_model AS responseModel,
         auth_index AS authIndex, api_key AS apiKey, failed, 0 AS turnedAway, status_code AS statusCode,
         latency_ms AS latencyMs, ttft_ms AS ttftMs, input_tokens AS input, cached_tokens AS cached,
         cache_write_tokens AS cacheWrite, output_tokens AS output, reasoning_tokens AS reasoning, total_tokens AS total,
         reasoning_effort AS reasoningEffort, service_tier AS serviceTier, response_service_tier AS responseServiceTier,
         is_compaction AS isCompaction, is_fork AS isFork, '' AS reason, error, ${costExpr}
       FROM requests WHERE ${reqClauses.join(' AND ')}`,
    )
    queryParams.push(...reqParams)
  }
  if (includeTurnedAway) {
    selects.push(
      `SELECT -id AS id, ts, request_id AS requestId, '' AS sessionId, provider, model, '' AS responseModel,
         '' AS authIndex, api_key AS apiKey, 1 AS failed, 1 AS turnedAway, status_code AS statusCode,
         latency_ms AS latencyMs, 0 AS ttftMs, 0 AS input, 0 AS cached, 0 AS cacheWrite, 0 AS output, 0 AS reasoning,
         0 AS total, '' AS reasoningEffort, '' AS serviceTier, '' AS responseServiceTier, 0 AS isCompaction, 0 AS isFork,
         reason, error, NULL AS valueUsd
       FROM turned_away WHERE ${taClauses.join(' AND ')}`,
    )
    queryParams.push(...taParams)
  }

  const orderBy = {
    recent: 'ts DESC, id DESC',
    cost: 'valueUsd DESC, total DESC, ts DESC, id DESC',
    tokens: 'total DESC, ts DESC, id DESC',
    input: 'input DESC, ts DESC, id DESC',
    output: 'output DESC, ts DESC, id DESC',
    latency: 'latencyMs DESC, ts DESC, id DESC',
  }[sortBy]

  interface RawReqRow {
    id: number
    ts: number
    requestId: string | null
    sessionId: string
    provider: string
    model: string
    responseModel: string
    authIndex: string
    apiKey: string
    failed: number
    turnedAway: number
    statusCode: number
    latencyMs: number
    ttftMs: number
    input: number
    cached: number
    cacheWrite: number
    output: number
    reasoning: number
    total: number
    reasoningEffort: string
    serviceTier: string
    responseServiceTier: string
    isCompaction: number
    isFork: number
    reason: string
    error: string
    valueUsd: number | null
  }

  const rawRows = selects.length
    ? (db.prepare(`${selects.join(' UNION ALL ')} ORDER BY ${orderBy} LIMIT ?`).all(...queryParams, limit) as unknown as RawReqRow[])
    : []

  const redactList = rawRows.some((r) => r.error) ? [...new Set([callerKey, ...(readCpaConfig()?.clientKeys ?? [])])] : [callerKey]

  const requests: UsageRequestItem[] = rawRows.map((r) => {
    const uncachedInput = Math.max(0, r.input - r.cached - r.cacheWrite)
    const tier = r.responseServiceTier || r.serviceTier
    let valueUsd: number | null = null
    if (!r.turnedAway) {
      if (needSqlCost) {
        valueUsd = r.valueUsd != null ? roundUsd(r.valueUsd) : null
      } else {
        const priceModel = r.responseModel || r.model
        const band = LONG_CONTEXT_STEPS.filter((n) => r.input > n).length
        const v = apiValue(priceModel, tier, r.ts, { uncached: uncachedInput, cacheRead: r.cached, cacheWrite: r.cacheWrite, output: r.output, reasoning: r.reasoning }, band)
        valueUsd = v !== undefined ? roundUsd(v) : null
      }
    }
    const cleanErr = sanitizeError(r.error, [...redactList, r.apiKey])
    return {
      at: new Date(r.ts).toISOString(),
      requestId: r.requestId || null,
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      provider: r.provider || '(unknown)',
      model: r.model || '(unknown)',
      ...(r.responseModel && r.responseModel !== r.model ? { responseModel: r.responseModel } : {}),
      account: r.turnedAway ? '' : accountNameOf(r.authIndex),
      clientKey: maskClientKey(r.apiKey) || '(none)',
      isCallerKey: r.apiKey !== '' && r.apiKey === callerKey,
      failed: r.failed === 1,
      turnedAway: r.turnedAway === 1,
      statusCode: r.statusCode,
      latencyMs: r.latencyMs,
      ttftMs: r.ttftMs > 0 ? r.ttftMs : null,
      input: r.input,
      uncachedInput,
      cached: r.cached,
      cacheWrite: r.cacheWrite,
      output: r.output,
      reasoning: r.reasoning,
      total: r.total,
      cacheHitRatePercent: cacheHitRatePercent(r.input, r.cached),
      valueUsd,
      ...(r.reasoningEffort ? { reasoningEffort: r.reasoningEffort } : {}),
      ...(tier ? { serviceTier: tier } : {}),
      isCompaction: r.isCompaction === 1,
      isFork: r.isFork === 1,
      ...(r.reason ? { reason: r.reason } : {}),
      ...(cleanErr ? { error: cleanErr } : {}),
    }
  })

  return {
    range,
    filters: {
      mineOnly,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(accountFilter ? { account: accountFilter.raw } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(status ? { status } : {}),
      sortBy,
      limit,
    },
    totalMatching,
    requests,
  }
}

export function usageRequestsText(r: UsageRequestsResult): string {
  const parts: string[] = [
    `Requests: showing ${r.requests.length} of ${fmtInt(r.totalMatching)} (${r.range.window}: ${r.range.from} to ${r.range.to}, sorted by ${r.filters.sortBy})${fmtFilters(r.filters)}`,
  ]

  if (!r.requests.length) {
    parts.push('No matching requests in this window.')
    return parts.join('\n\n')
  }

  parts.push(
    r.requests
      .map((req) => {
        const modelStr = req.responseModel ? `${req.model}→${req.responseModel}` : req.model
        const outcome = req.turnedAway
          ? `TURNED AWAY (HTTP ${req.statusCode}${req.reason ? `, ${req.reason}` : ''})`
          : req.failed
            ? `FAILED${req.statusCode ? ` (HTTP ${req.statusCode})` : ''}`
            : 'ok'
        const timing = req.ttftMs != null ? `${fmtMs(req.latencyMs)} (TTFT ${fmtMs(req.ttftMs)})` : fmtMs(req.latencyMs)
        const tags = [req.isCompaction ? 'compaction' : '', req.isFork ? 'fork' : '', req.reasoningEffort ? `effort=${req.reasoningEffort}` : '', req.serviceTier ? `tier=${req.serviceTier}` : '']
          .filter(Boolean)
          .join(', ')
        const tokPart = req.turnedAway
          ? '0 tok'
          : `${fmtCompact(req.total)} tok (in ${fmtCompact(req.input)}, ${fmtPct(req.cacheHitRatePercent)} cached${req.cacheWrite ? `, ${fmtCompact(req.cacheWrite)} write` : ''}, ${fmtCompact(req.uncachedInput)} uncached; out ${fmtCompact(req.output)}${req.reasoning ? `, ${fmtCompact(req.reasoning)} reasoning` : ''})`
        const extra = [
          req.account ? `acct ${req.account}` : '',
          `key ${req.clientKey}${req.isCallerKey ? ' (yours)' : ''}`,
          req.sessionId ? `session ${req.sessionId}` : '',
          tags ? `[${tags}]` : '',
          req.error ? `err: ${req.error}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return `  - ${req.at} · ${modelStr} (${req.provider}) · ${fmtUsd(req.valueUsd)} · ${tokPart} · ${timing} · ${outcome} · ${extra}`
      })
      .join('\n'),
  )

  return parts.join('\n\n')
}

// --- MCP Tool Registration ------------------------------------------------------------------

const WINDOW_SCHEMA = z
  .enum(WINDOW_VALUES)
  .optional()
  .describe("Preset time window: '1h', '6h', '24h' (default), '7d', '30d', or 'all'. Ignored when 'from' is provided.")
const FROM_SCHEMA = z
  .string()
  .max(64)
  .optional()
  .describe("Explicit window start as an ISO-8601 timestamp (e.g. '2026-12-09T00:00:00Z'). Must be strictly before 'to'.")
const TO_SCHEMA = z.string().max(64).optional().describe("Explicit window end as an ISO-8601 timestamp (defaults to now when 'from' is set).")
const MINE_ONLY_SCHEMA = z.boolean().optional().describe('When true, restrict results to traffic from your authenticated client key. Default false.')
const PROVIDER_SCHEMA = z.string().max(100).optional().describe('Filter by provider name (e.g. claude, codex, antigravity).')
const MODEL_SCHEMA = z.string().max(200).optional().describe('Filter by model name.')
const ACCOUNT_SCHEMA = z.string().max(200).optional().describe('Filter by account credential name (or auth_index).')
const STATUS_SCHEMA = z.enum(['ok', 'failed', 'turned_away']).optional().describe("Filter by request status: 'ok', 'failed', or 'turned_away'.")

function toolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] }
}

/** Registers the read-only usage, session, and request drill-down tools on an MCP server instance. */
export function registerUsageTools(server: McpServer, callerKey: string) {
  server.registerTool(
    'usage_summary',
    {
      title: 'Usage summary and cost breakdown',
      description:
        'Aggregated request counts, success rate, token breakdown (input, uncached, cached, cache write, output, reasoning), cache hit rate, average latency/TTFT, API-equivalent USD cost, conversation stats, and top breakdowns by model, provider, account, and masked client key over a time window. Optionally returns time-bucketed series (includeSeries: true) to spot spikes or trends.',
      inputSchema: z.object({
        window: WINDOW_SCHEMA,
        from: FROM_SCHEMA,
        to: TO_SCHEMA,
        mineOnly: MINE_ONLY_SCHEMA,
        provider: PROVIDER_SCHEMA,
        model: MODEL_SCHEMA,
        account: ACCOUNT_SCHEMA,
        status: STATUS_SCHEMA,
        includeSeries: z.boolean().optional().describe('When true, include time-bucketed totals over the window. Default false.'),
      }),
      annotations: { title: 'Usage summary and cost breakdown', ...READ_ONLY },
    },
    async (args) => {
      try {
        const result = await mcpUsageSummary(args, callerKey)
        return { content: [{ type: 'text', text: usageSummaryText(result) }], structuredContent: { ...result } }
      } catch (err) {
        return toolError(err)
      }
    },
  )

  server.registerTool(
    'usage_sessions',
    {
      title: 'Sessions and prompt cache breaks',
      description:
        'Top or most recent conversations/sessions over a time window with peak and average prompt size (maxInputTokens, avgInputTokens), token breakdown, cache hit rate, compactions, forks, API-equivalent USD cost, and per-session plus window-wide prompt cache-break diagnostics (total breaks, resent tokens, counts by cause, and top breaks). Use this to find context bloat, expensive sessions, and why prompt caches broke.',
      inputSchema: z.object({
        window: WINDOW_SCHEMA,
        from: FROM_SCHEMA,
        to: TO_SCHEMA,
        mineOnly: MINE_ONLY_SCHEMA,
        provider: PROVIDER_SCHEMA,
        model: MODEL_SCHEMA,
        account: ACCOUNT_SCHEMA,
        sortBy: z
          .enum(SESSION_SORTS)
          .optional()
          .describe("Sort sessions by 'cost' (default), 'tokens', 'requests', 'recent', or 'cache_breaks'."),
        limit: z.number().int().min(1).max(50).optional().describe('Maximum sessions to return (1–50, default 20).'),
      }),
      annotations: { title: 'Sessions and prompt cache breaks', ...READ_ONLY },
    },
    async (args) => {
      try {
        const result = await mcpUsageSessions(args, callerKey)
        return { content: [{ type: 'text', text: usageSessionsText(result) }], structuredContent: { ...result } }
      } catch (err) {
        return toolError(err)
      }
    },
  )

  server.registerTool(
    'usage_requests',
    {
      title: 'Individual request drill-down',
      description:
        'Inspect individual requests over a time window (for expensive outliers, huge prompts, slow turns, failures, turned-away requests, or every turn of a specific sessionId). Returns timestamps, model/responseModel, account, masked client key, status, latency/TTFT, full token breakdown, cache hit rate, API-equivalent USD cost, reasoning effort, service tier, compaction/fork flags, and truncated error text.',
      inputSchema: z.object({
        window: WINDOW_SCHEMA,
        from: FROM_SCHEMA,
        to: TO_SCHEMA,
        mineOnly: MINE_ONLY_SCHEMA,
        provider: PROVIDER_SCHEMA,
        model: MODEL_SCHEMA,
        account: ACCOUNT_SCHEMA,
        sessionId: z.string().max(200).optional().describe('Filter to requests of a specific conversation/session ID.'),
        status: STATUS_SCHEMA,
        sortBy: z
          .enum(REQUEST_SORTS)
          .optional()
          .describe("Sort requests by 'recent' (default), 'cost', 'tokens', 'input', 'output', or 'latency'."),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum requests to return (1–100, default 25).'),
      }),
      annotations: { title: 'Individual request drill-down', ...READ_ONLY },
    },
    async (args) => {
      try {
        const result = await mcpUsageRequests(args, callerKey)
        return { content: [{ type: 'text', text: usageRequestsText(result) }], structuredContent: { ...result } }
      } catch (err) {
        return toolError(err)
      }
    },
  )
}

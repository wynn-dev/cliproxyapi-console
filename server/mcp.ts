import { McpServer, createMcpHandler } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { type Availability, type PoolHold, availability, poolAvailability, turnedOff } from './availability.ts'
import { readCpaConfig } from './cpa-config.ts'
import { fableStatus } from './fable.ts'
import { credentialByIndex, listedCredentials } from './limit-history.ts'
import { type LimitReading, type LimitWindow, RESERVE_WINDOWS, limitWindows } from './limit-windows.ts'
import { type ListedCredential, limitReadings } from './limits.ts'
import { management } from './management.ts'
import { registerUsageTools } from './mcp-usage.ts'
import { accountReadings, poolLimits } from './pools.ts'
import { type Isolation, isIsolated, isolation, lastIsolation } from './prefixes.ts'
import { type ReserveLimits, type Row, reserveLimits, rows } from './reserve.ts'
import { db } from './usage.ts'

/**
 * A read-only MCP server (Streamable HTTP, at /console/mcp) so agents working through CPA can see how
 * much of their limits is left: the account serving their client key and each provider's pool. It
 * serves the readings the console already has (with their age) and never asks a provider for them.
 * It changes nothing: no routing, credentials or settings.
 *
 * Callers authenticate with one of CPA's client API keys, the one their requests to CPA use. Which
 * account serves a caller is not something CPA says ahead of a request, so it is read from the usage
 * records: the accounts that answered that key's requests lately, the newest first. With sticky
 * sessions, that is where an ongoing conversation goes next, unless the account has been held back.
 */

/** How far back a client key's requests say which account serves it. */
export const LOOKBACK_MS = 6 * 3_600_000
/** Accounts used within this of the newest request also count as serving the key now (other sessions on the same key). */
const CONCURRENT_MS = 15 * 60_000
const PROVIDERS = ['claude', 'codex', 'antigravity']

export interface Traffic {
  /** The account's credential file name. */
  account: string
  provider: string
  /** Its newest successful request with this key (ms). */
  lastAt: number
  requests: number
  /** The model of that newest request. */
  model: string
}

/** One row per account and model; each account's auth_index may have changed over time. */
const trafficRows = db.prepare(`
  SELECT auth_index AS authIndex, provider, model, alias, MAX(ts) AS lastAt, COUNT(*) AS requests FROM requests
  WHERE ts > ? AND api_key = ? AND failed = 0 AND auth_index != ''
  GROUP BY +auth_index, model, alias`)

/**
 * The accounts that served a client key's requests since `now - LOOKBACK_MS`, the newest first. With
 * `model`, only that model's requests (by the name the client asked for, or the model CPA sent on);
 * none for it means none.
 */
export function callerTraffic(key: string, now: number, model?: string): Traffic[] {
  const want = model?.trim().toLowerCase()
  const rows = trafficRows.all(now - LOOKBACK_MS, key) as { authIndex: string; provider: string; model: string; alias: string; lastAt: number; requests: number }[]
  const byAccount = new Map<string, Traffic>()
  for (const r of rows) {
    if (want && r.model.toLowerCase() !== want && r.alias.toLowerCase() !== want) continue
    const cred = credentialByIndex(r.authIndex)
    // An auth_index the console never saw listed names no account it can report on.
    if (!cred) continue
    const t = byAccount.get(cred.name) ?? { account: cred.name, provider: cred.provider || r.provider, lastAt: 0, requests: 0, model: '' }
    byAccount.set(cred.name, t)
    t.requests += r.requests
    if (r.lastAt > t.lastAt) Object.assign(t, { lastAt: r.lastAt, model: r.alias || r.model })
  }
  return [...byAccount.values()].sort((a, b) => b.lastAt - a.lastAt)
}

/** The provider a model name most likely runs on, for a caller with no requests to go by. */
export function providerOfModel(model: string | undefined) {
  const m = model?.toLowerCase() ?? ''
  if (/claude|opus|sonnet|haiku|fable|mythos/.test(m)) return 'claude'
  if (/gpt|codex|^o\d/.test(m)) return 'codex'
  if (/gemini/.test(m)) return 'antigravity'
  return undefined
}

/** What the console knows right now: CPA's account list, the stored readings, holds and the reserve. */
export interface Snapshot {
  now: number
  /** CPA's account list now, or as of the console's last poll when CPA can't be asked. */
  credentials: ListedCredential[]
  stored: Record<string, LimitReading>
  holds: Map<string, Row>
  fable: Record<string, { until: number }>
  reserve: ReserveLimits
  routing?: { strategy: string; sessionAffinity: boolean }
  /** Each account's model prefix, and whether CPA forces prefixes (which isolates prefixed accounts). */
  isolation?: Isolation
}

export interface LimitView {
  /** The limit, as the console labels it: 5h, Weekly, Fable, or a model group's. */
  limit: string
  leftPercent: number
  level: LimitWindow['level']
  resetsAt?: string
  /** When the limit was read: readings come from the provider's replies to requests the account served. */
  readAt: string
  readingAgeSeconds: number
  /** The share the console keeps back: it takes the account out of rotation once only this is left. */
  reservePercent?: number
  /** What is left before the reserve. */
  leftBeforeReservePercent?: number
  /** The console holds the account (or, for Fable, its Fable models) back for this limit. */
  heldByReserve?: boolean
}

export interface AccountView {
  account: string
  provider: string
  /** Whether it takes requests now, or why not: reserved (held by the reserve), extra-usage, signed-out, cooling, disabled. */
  state: Availability
  stateUntil?: string
  /** Its model prefix: its models are also reached as `<prefix>/<model>`. */
  prefix?: string
  /**
   * Reached only with its prefix (CPA forces model prefixes): not part of the provider's shared pool,
   * so its limits are no headroom for requests without the prefix.
   */
  isolated?: boolean
  limits: LimitView[]
  note?: string
}

export interface PoolView {
  provider: string
  /** Accounts in the shared pool; isolated ones (reached only with their own model prefix) are left out. */
  accounts: number
  /** Isolated accounts of the provider, left out of everything here. */
  isolatedAccounts?: number
  available: number
  /** Accounts that can't take requests, by why, with the soonest one back. */
  unavailable: Partial<Record<Exclude<Availability, 'available'>, { count: number; until?: string }>>
  /** Limits added up over the accounts, each account counting the same (accounts without a reading count as unused). */
  limits: { limit: string; leftPercent: number; accountsLeft: number; accounts: number; unread: number; nextReset?: { at: string; givesBackAccounts: number } }[]
}

const pct = (share: number) => Math.round(share * 1000) / 10
const iso = (ms: number | undefined) => (ms ? new Date(ms).toISOString() : undefined)

/** CPA's live reading of an account and the console's stored one (see accountReadings). */
const readingsOf = (snap: Snapshot, c: ListedCredential) =>
  accountReadings(c.quota?.signals ? { observed_at: c.quota.observed_at, signals: c.quota.signals } : undefined, snap.stored[c.name])

/** A hold the console has in force on an account, as availability() takes it. */
function holdOf(snap: Snapshot, name: string): PoolHold | undefined {
  const row = snap.holds.get(name)
  return row && !row.overridden ? { reason: row.reason, until: row.until } : undefined
}

/** An account's limits: those of its newest reading, and model-scoped ones (Fable) kept from an older one. */
function accountView(snap: Snapshot, c: ListedCredential): AccountView {
  const { now } = snap
  const provider = c.provider ?? ''
  const { reading, older } = readingsOf(snap, c)
  const fresh = limitWindows(provider, reading, now)
  const shared = new Set(['5h', '7d', ':primary', ':secondary'])
  const kept = limitWindows(provider, older, now).filter((w) => !shared.has(w.id) && !fresh.some((f) => f.id === w.id))
  const readAt = (r: LimitReading | undefined) => Date.parse(r?.observed_at ?? '') || now
  const hold = holdOf(snap, c.name)
  const row = snap.holds.get(c.name)
  const reserved = (id: string | undefined) => !!id && hold?.reason === 'reserve' && !!row?.windows.includes(id)
  const reservable = provider === 'claude' || provider === 'codex'

  const limits = [...fresh.map((w) => ({ w, at: w.observedAt ?? readAt(reading) })), ...kept.map((w) => ({ w, at: w.observedAt ?? readAt(older) }))].map(
    ({ w, at }): LimitView => {
      const id = RESERVE_WINDOWS[w.label] ?? (provider === 'claude' && w.id === '7d_oi' ? 'fable' : undefined)
      const reserve = reservable && id ? snap.reserve[id] : 0
      const fableHeld = id === 'fable' && !!snap.fable[c.name]
      return {
        limit: w.label,
        leftPercent: pct(w.left),
        level: w.level,
        resetsAt: iso(w.resetsAt),
        readAt: new Date(at).toISOString(),
        readingAgeSeconds: Math.max(0, Math.round((now - at) / 1000)),
        ...(reserve ? { reservePercent: reserve, leftBeforeReservePercent: Math.max(0, pct(w.left - reserve / 100)), heldByReserve: fableHeld || reserved(id) } : {}),
      }
    },
  )
  const { state, until } = availability({ ...c, provider }, hold, now)
  const prefix = snap.isolation?.prefixes[c.name]
  const isolated = isIsolated(snap.isolation, c.name)
  const note = limits.length
    ? undefined
    : provider === 'antigravity'
      ? "No limits read yet: the console reads Antigravity quotas through the Antigravity CLI (agy) every few minutes, when it's installed."
      : "No limits read yet: the provider reports them with its replies, so they show once the account has served a request."
  return {
    account: c.name,
    provider,
    state,
    ...(until ? { stateUntil: iso(until) } : {}),
    ...(prefix ? { prefix } : {}),
    ...(isolated ? { isolated } : {}),
    limits,
    ...(note ? { note } : {}),
  }
}

/** The accounts the Overview lists: all but those turned off by hand. */
const inPool = (snap: Snapshot) => snap.credentials.filter((c) => c.provider && !turnedOff({ ...c, provider: c.provider }, holdOf(snap, c.name)))

/**
 * Each provider's shared pool: how many accounts take requests, and its weekly (and Claude's Fable)
 * limit added up. Isolated accounts serve only their own prefix, so they are not counted.
 */
export function poolViews(snap: Snapshot, providers?: string[]): PoolView[] {
  const all = inPool(snap).filter((c) => !providers || providers.includes(c.provider!))
  const accounts = all.filter((c) => !isIsolated(snap.isolation, c.name))
  const isolatedOf = (provider: string) => all.filter((c) => c.provider === provider && isIsolated(snap.isolation, c.name)).length
  const totals = poolLimits(
    accounts.flatMap((c) => {
      const row = snap.holds.get(c.name)
      // Held for a needed sign-in, an account is out of the pool; held by the reserve, it counts as used up.
      if (row?.reason === 'signed-out' && !row.overridden) return []
      const weekly = row && !row.overridden && row.windows.some((w) => w === 'weekly' || w === 'Weekly') ? row.until : undefined
      return [{ provider: c.provider!, ...readingsOf(snap, c), holds: { Weekly: weekly, Fable: snap.fable[c.name]?.until } }]
    }),
    snap.now,
  )
  return poolAvailability(
    accounts.map((c) => ({ ...c, provider: c.provider! })),
    (name) => holdOf(snap, name),
    snap.now,
  ).map((p) => ({
    provider: p.provider,
    accounts: p.total,
    ...(isolatedOf(p.provider) ? { isolatedAccounts: isolatedOf(p.provider) } : {}),
    available: p.available,
    unavailable: Object.fromEntries(Object.entries(p.held).map(([k, v]) => [k, { count: v.count, ...(v.until ? { until: iso(v.until) } : {}) }])),
    limits: totals
      .filter((t) => t.provider === p.provider)
      .map((t) => ({
        limit: t.label,
        leftPercent: pct(t.left / t.accounts),
        accountsLeft: Math.round(t.left * 100) / 100,
        accounts: t.accounts,
        unread: t.unread,
        ...(t.nextReset ? { nextReset: { at: iso(t.nextReset.at)!, givesBackAccounts: Math.round(t.nextReset.gain * 100) / 100 } } : {}),
      })),
  }))
}

export interface MyLimits {
  /** How the accounts below were found: from this key's recent requests, or not at all. */
  mapping: 'recent-requests' | 'unknown'
  explanation: string
  /** The accounts serving this key: the newest of each provider first (`current`), then others used lately. */
  accounts: (AccountView & { current: boolean; lastRequestAt: string; requestsLast6h: number; lastModel: string })[]
  pools: PoolView[]
  /** When the account can't be known: every account of the pool(s) instead. */
  poolAccounts?: AccountView[]
  reserve: ReserveLimits
  routing?: Snapshot['routing']
}

/** The limits of the accounts serving a client key, from its recent requests, and their providers' pools. */
export function myLimits(snap: Snapshot, traffic: Traffic[], model?: string): MyLimits {
  const byName = new Map(snap.credentials.map((c) => [c.name, c]))
  const known = traffic.filter((t) => byName.has(t.account))
  const newest = new Map<string, number>()
  for (const t of known) newest.set(t.provider, Math.max(newest.get(t.provider) ?? 0, t.lastAt))
  // Per provider, the newest account and any used close to it (other sessions on the same key).
  const serving = known.filter((t) => t.lastAt >= newest.get(t.provider)! - CONCURRENT_MS)
  const accounts = serving.map((t) => ({
    ...accountView(snap, byName.get(t.account)!),
    current: t.lastAt === newest.get(t.provider),
    lastRequestAt: new Date(t.lastAt).toISOString(),
    requestsLast6h: t.requests,
    lastModel: t.model,
  }))
  const common = { reserve: snap.reserve, ...(snap.routing ? { routing: snap.routing } : {}) }

  if (!accounts.length) {
    const guess = providerOfModel(model)
    const why = traffic.length
      ? 'The accounts that served this client key are no longer in CLIProxyAPI.'
      : `No request with this client key${model ? ` for ${model}` : ''} was answered in the last 6 hours.`
    return {
      mapping: 'unknown',
      explanation: `${why} Which account will serve you can't be known until one does, so here is ${guess ? `the ${guess} pool` : "each provider's pool"} instead.`,
      accounts: [],
      pools: poolViews(snap, guess ? [guess] : undefined),
      poolAccounts: allLimits(snap, guess).accounts,
      ...common,
    }
  }
  const providers = [...newest.keys()]
  const several = providers.some((p) => accounts.filter((a) => a.provider === p).length > 1)
  const away = accounts.filter((a) => a.current && a.state !== 'available')
  const explanation = [
    `Found from the requests this client key sent through CLIProxyAPI: the account that answered the newest one${providers.length > 1 ? ' for each provider' : ''} is marked current.`,
    snap.routing?.sessionAffinity ? 'Sticky sessions are on, so an ongoing conversation stays on its account until that account is held back or runs out.' : '',
    several ? 'More than one account answered this key in the same 15 minutes: other sessions or agents share the key, so yours may be on any of them.' : '',
    away.length ? `${away.map((a) => a.account).join(', ')} no longer takes requests (${away.map((a) => a.state).join(', ')}): your next requests go to another account of the pool.` : '',
    ...accounts
      .filter((a) => a.isolated)
      .map(
        (a) =>
          `${a.account} is isolated: it serves only requests for ${a.prefix}/<model>. Its limits are its own; the ${a.provider} pool below is the shared one and does not include it.`,
      ),
  ]
    .filter(Boolean)
    .join(' ')
  return { mapping: 'recent-requests', explanation, accounts, pools: poolViews(snap, providers), ...common }
}

/** Every account of the pool and each provider's totals. */
export function allLimits(snap: Snapshot, provider?: string) {
  const accounts = inPool(snap)
    .filter((c) => PROVIDERS.includes(c.provider!) && (!provider || c.provider === provider))
    .map((c) => accountView(snap, c))
  return { pools: poolViews(snap, provider ? [provider] : undefined), accounts, reserve: snap.reserve, ...(snap.routing ? { routing: snap.routing } : {}) }
}

// --- Text for the agent -------------------------------------------------------------------

/** 3d 4h, 2h 14m, 5m, 40s. */
export function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

const STATE_TEXT: Record<Availability, string> = {
  available: 'takes requests',
  reserved: 'held back by the reserve',
  'extra-usage': 'held back: it was billing paid extra usage',
  'signed-out': 'held back: it needs a new sign-in',
  cooling: 'cooling down after the provider turned it away',
  disabled: 'turned off',
}

function limitLine(l: LimitView, now: number) {
  const reserve = l.reservePercent
    ? l.heldByReserve
      ? `, held back by the ${l.reservePercent}% reserve`
      : `, ${l.leftBeforeReservePercent}% before the ${l.reservePercent}% reserve`
    : ''
  const reset = l.resetsAt ? `resets in ${span(Date.parse(l.resetsAt) - now)} (${l.resetsAt})` : 'reset time unknown'
  return `  - ${l.limit}: ${l.leftPercent}% left${reserve}; ${reset}; read ${span(l.readingAgeSeconds * 1000)} ago`
}

function accountText(a: AccountView, now: number) {
  const until = a.stateUntil ? ` until ${a.stateUntil} (in ${span(Date.parse(a.stateUntil) - now)})` : ''
  const lines = [`${a.provider} account ${a.account}${a.isolated ? ' [ISOLATED]' : ''}: ${STATE_TEXT[a.state]}${until}`]
  if (a.isolated) {
    lines.push(
      `  Isolated: reached only as ${a.prefix}/<model> (CLIProxyAPI forces model prefixes). Not part of the ${a.provider} pool: its limits are no headroom for requests without that prefix.`,
    )
  } else if (a.prefix) lines.push(`  Model prefix ${a.prefix}/: also reached as ${a.prefix}/<model>.`)
  lines.push(...a.limits.map((l) => limitLine(l, now)))
  if (a.note) lines.push(`  ${a.note}`)
  return lines.join('\n')
}

function poolText(p: PoolView, now: number) {
  const away = Object.entries(p.unavailable).map(([k, v]) => `${v.count} ${k}${v.until ? ` (first back in ${span(Date.parse(v.until) - now)})` : ''}`)
  const lines = [`${p.provider} pool: ${p.available} of ${p.accounts} accounts take requests${away.length ? `; ${away.join(', ')}` : ''}`]
  if (p.isolatedAccounts) {
    lines.push(`  (${p.isolatedAccounts} isolated account${p.isolatedAccounts === 1 ? '' : 's'} with ${p.isolatedAccounts === 1 ? 'its' : 'their'} own model prefix not counted here)`)
  }
  for (const l of p.limits) {
    const next = l.nextReset ? `; next reset in ${span(Date.parse(l.nextReset.at) - now)} gives back ${l.nextReset.givesBackAccounts} account's worth` : ''
    const unread = l.unread ? ` (${l.unread} not read yet, counted as unused)` : ''
    lines.push(`  - ${l.limit}: ${l.leftPercent}% left over the pool, ${l.accountsLeft} of ${l.accounts} accounts' worth${unread}${next}`)
  }
  return lines.join('\n')
}

function reserveText(r: ReserveLimits, providers: string[]) {
  if (!providers.some((p) => p === 'claude' || p === 'codex')) {
    return 'Antigravity accounts have no reserve: once a model runs out on one, CLIProxyAPI cools that model down on it and moves on.'
  }
  return `Reserve: the console takes a Claude or Codex account out of rotation once its 5h limit is down to ${r['5h']}% or its weekly limit to ${r.weekly}%, and stops its Fable models at ${r.fable}% Fable left. 0 turns one off.`
}

export function myLimitsText(r: MyLimits, now: number) {
  const parts = [r.explanation]
  if (r.accounts.length) {
    parts.push(
      r.accounts
        .map((a) => `${a.current ? 'Current' : 'Also used'}, last request ${span(now - Date.parse(a.lastRequestAt))} ago (${a.lastModel}):\n${accountText(a, now)}`)
        .join('\n\n'),
    )
  }
  if (r.pools.length) parts.push(r.pools.map((p) => poolText(p, now)).join('\n'))
  if (r.poolAccounts?.length) parts.push(r.poolAccounts.map((a) => accountText(a, now)).join('\n\n'))
  parts.push(reserveText(r.reserve, [...r.accounts, ...r.pools, ...(r.poolAccounts ?? [])].map((x) => x.provider)))
  return parts.join('\n\n')
}

export function allLimitsText(r: ReturnType<typeof allLimits>, now: number) {
  // A provider with only isolated accounts has no pool, but its accounts are still listed.
  const parts = [
    r.pools.map((p) => poolText(p, now)).join('\n') || (r.accounts.length ? '' : 'No accounts.'),
    r.accounts.map((a) => accountText(a, now)).join('\n\n'),
    reserveText(r.reserve, [...r.accounts, ...r.pools].map((x) => x.provider)),
  ]
  return parts.filter(Boolean).join('\n\n')
}

// --- Serving -------------------------------------------------------------------------------

/** Reads the console's current state. CPA's account list comes over localhost; providers are never asked. */
export async function snapshot(now = Date.now()): Promise<Snapshot> {
  let credentials: ListedCredential[] | undefined
  try {
    const res = await management('/credentials', { timeoutMs: 5_000 })
    if (res?.ok) credentials = ((await res.json()) as { files?: ListedCredential[] }).files
  } catch {
    // CPA busy or restarting: the list of the console's last poll does.
  }
  const cfg = readCpaConfig()
  const listed = credentials ?? (listedCredentials() as ListedCredential[])
  return {
    now,
    credentials: listed,
    isolation: await isolation(listed).catch(() => lastIsolation()),
    stored: limitReadings(),
    holds: rows(),
    fable: fableStatus(),
    reserve: reserveLimits(),
    routing: cfg ? { strategy: cfg.strategy, sessionAffinity: cfg.sessionAffinity } : undefined,
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const MODEL_ARG = z
  .string()
  .max(200)
  .optional()
  .describe('The model you run as (e.g. claude-opus-5-5, gpt-5.5-codex). Narrows the answer to the account serving that model; leave it out to cover every model this key uses.')

/** One MCP server per request, for the client key that authenticated it. */
export function mcpServer(key: string) {
  const server = new McpServer(
    { name: 'cpa-console-limits', version: '1.0.0' },
    {
      instructions:
        "Read-only view of CLIProxyAPI account limits and token/cost usage. Limits tools: call my_limits for the account serving your client key (% left, reset time, reading age, reserve) and its pool, or pool_limits for every account; readings come from providers' replies to earlier requests so check readAt. Usage tools: call usage_summary for aggregated requests, success rate, token breakdown, cache hit rate, API-equivalent USD cost, conversations, and breakdowns by model/provider/account/masked client key (plus optional time series); call usage_sessions for top or recent conversations with peak/avg prompt size, compactions, cost, and prompt cache-break diagnostics; call usage_requests to drill into individual requests (by sessionId, cost, tokens, latency, or failures). Nothing here changes routing, credentials, or settings.",
    },
  )

  server.registerTool(
    'my_limits',
    {
      title: 'My remaining limits',
      description:
        "How much usage limit is left on the account(s) serving your requests through CLIProxyAPI, and on that provider's pool of accounts. The account is found from this client key's recent requests (the newest answered one is marked current); when no recent request says which account serves you, it says so and returns the pool instead. Per limit (5-hour, weekly, Fable, model groups): % left, when it resets, when it was read, and the reserve the console keeps back (an account is taken out of rotation once a limit is down to its reserve, and requests move to another account). Use it to pace long work or pick a model before a limit runs out.",
      inputSchema: z.object({ model: MODEL_ARG }),
      annotations: { title: 'My remaining limits', ...READ_ONLY },
    },
    async ({ model }) => {
      const snap = await snapshot()
      const result = myLimits(snap, callerTraffic(key, snap.now, model), model)
      return { content: [{ type: 'text', text: myLimitsText(result, snap.now) }], structuredContent: { ...result } }
    },
  )

  server.registerTool(
    'pool_limits',
    {
      title: 'All accounts and pools',
      description:
        "Every account CLIProxyAPI routes to, with each limit's % left, reset time and reading age, whether it takes requests now (or is held back by the reserve, cooling down, signed out), and each provider's pool: accounts available and its weekly (and Claude's Fable) limit added up over the accounts. Use it to see how much the whole pool has left, or when capacity comes back.",
      inputSchema: z.object({ provider: z.enum(['claude', 'codex', 'antigravity']).optional().describe('Only this provider. Leave it out for all.') }),
      annotations: { title: 'All accounts and pools', ...READ_ONLY },
    },
    async ({ provider }) => {
      const snap = await snapshot()
      const result = allLimits(snap, provider)
      return { content: [{ type: 'text', text: allLimitsText(result, snap.now) }], structuredContent: { ...result } }
    },
  )

  registerUsageTools(server, key)
  return server
}

/** The client key a request carries: `Authorization: Bearer <key>`, or `X-Api-Key` as Anthropic clients send it. */
export function clientKey(headers: Headers) {
  const auth = headers.get('authorization')
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim() || undefined
  return headers.get('x-api-key')?.trim() || undefined
}

/** Serves MCP requests of a caller already authenticated with `key`. */
export const mcpHandler = createMcpHandler(({ authInfo }) => mcpServer(authInfo?.token ?? ''), { onerror: () => {} })

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono, type Context } from 'hono'
import { proxy } from 'hono/proxy'
import { accessLog } from './access-log.ts'
import { agyStatus } from './agy.ts'
import { authenticate, authenticateClient, extractKey } from './auth.ts'
import { failInstall, installProgress, installRelease, installedVersion, latestRelease } from './binary.ts'
import { configExists, readCpaConfig, writeInitialConfig } from './cpa-config.ts'
import { INSTALL_URL, defaults, env, paths } from './env.ts'
import { insights } from './insights.ts'
import { limitHistory, listedCredentials } from './limit-history.ts'
import { clientKey, mcpHandler } from './mcp.ts'
import { limitCheckStatus, setLimitChecks, useLimitReset } from './limit-checks.ts'
import { limitReadings } from './limits.ts'
import { hiddenByDefault } from './limit-windows.ts'
import { fableStatus } from './fable.ts'
import { apiKeyStatus, setBalance, setFallback } from './fallback.ts'
import { management } from './management.ts'
import { mythosStatus, setMythos } from './mythos.ts'
import { orderStatus, setOrderEnabled, setOwnPriority } from './order.ts'
import { isolation } from './prefixes.ts'
import { type ReserveLimits, reserveStatus, setHoldExtraUsage, setReleaseWhenAllHeld, setReserveLimits } from './reserve.ts'
import { appDirs, commandIn, isVersion, latestEdge, startRollback, startUpdate, unsupportedReason, updateProgress, versionIn } from './self-update.ts'
import { repointService } from './service.ts'
import { share, snapshot } from './share.ts'
import { shutdown } from './shutdown.ts'
import { serveSpa } from './spa.ts'
import { SIGN_IN_PROVIDERS, signInResult, signInWarnings, watchSignIn } from './sign-in.ts'
import { readState, updateState } from './state.ts'
import { supervisor } from './supervisor.ts'
import { networkAddresses } from './urls.ts'
import { VERSION, inBinary } from './version.ts'
import { clearUsage, collector, type UsageFilter, usageFacets, usageReady, usageRequests, usageSummary } from './usage.ts'


const setupTokenFile = path.join(paths.data, 'setup-token')

/**
 * One-time token required to claim a fresh install over the network. It is printed as part of the
 * setup link and persisted so the link survives restarts (and `service install` can show it).
 */
export const setupToken = configExists() ? undefined : readOrCreateSetupToken()

function readOrCreateSetupToken() {
  try {
    return fs.readFileSync(setupTokenFile, 'utf8').trim()
  } catch {
    const token = crypto.randomBytes(9).toString('base64url')
    fs.mkdirSync(paths.data, { recursive: true })
    fs.writeFileSync(setupTokenFile, token, { mode: 0o600 })
    return token
  }
}

function clientIp(c: Context) {
  const forwarded = env.trustProxy ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() : undefined
  return forwarded || getConnInfo(c).remote.address || 'unknown'
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

let installing: Promise<void> | undefined

/** Installs the latest CPA release unless one is installed. Concurrent callers share one download. */
function ensureInstalled() {
  if (installedVersion()) return Promise.resolve()
  installing ??= latestRelease()
    .then(({ tag }) => installRelease(tag))
    .catch((err) => {
      failInstall(err)
      throw err
    })
    .finally(() => (installing = undefined))
  return installing
}

/**
 * Installs CPA if needed (already during first-run setup, so the download overlaps with the form),
 * then starts it once a config exists. Safe to call repeatedly.
 */
export async function ensureInstalledAndStart() {
  await ensureInstalled()
  if (configExists() && readState().autostart) supervisor.start()
}

export const app = new Hono()

// The SPA keeps the management key in localStorage, so it must never be framed by another site.
app.use('*', async (c, next) => {
  await next()
  c.header('X-Frame-Options', 'DENY')
  c.header('Content-Security-Policy', "frame-ancestors 'none'")
  c.header('X-Content-Type-Options', 'nosniff')
})

// --- Public: first-run state and setup -------------------------------------------------------

app.get('/console/api/state', (c) =>
  c.json({ configured: configExists(), installing: installProgress(), consoleVersion: VERSION }),
)

app.post('/console/api/setup', async (c) => {
  if (configExists()) return c.json({ error: 'Already set up' }, 409)
  const body = await c.req.json<{ setupToken?: string; managementKey?: string; host?: string; port?: number }>()
  // No token means config.yaml vanished while running; require a restart (which prints a new link).
  if (!setupToken) return c.json({ error: 'Restart the console to get a new setup link' }, 403)
  if (!safeEqual(body.setupToken?.trim() ?? '', setupToken)) return c.json({ error: 'Invalid setup token' }, 403)
  const key = body.managementKey?.trim() ?? ''
  if (key.length < 12) return c.json({ error: 'Management key must be at least 12 characters' }, 400)
  const port = Number(body.port ?? 8317)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return c.json({ error: 'Invalid port' }, 400)

  writeInitialConfig({ managementKey: key, host: body.host?.trim() ?? '', port })
  updateState({ managementKey: key, autostart: true })
  fs.rmSync(setupTokenFile, { force: true })
  ensureInstalledAndStart().catch(() => {}) // progress is reported through /status
  return c.json({ status: 'ok' })
})

// --- Public: health check for uptime monitors ------------------------------------------------

/** CPA drops queued usage records after an hour, so warn well before that. */
const USAGE_STALE_MS = 10 * 60_000

/** `ok`, or why not: CPA's process state, `unresponsive`, `not-installed` or `not-set-up`. */
function healthStatus() {
  if (!configExists()) return 'not-set-up'
  if (!installedVersion()) return 'not-installed'
  if (supervisor.state !== 'running') return supervisor.state
  return supervisor.lastCheck?.ok ? 'ok' : 'unresponsive'
}

/**
 * 200 while CPA is running and answered its last liveness check, 503 otherwise. Unauthenticated, so
 * it only reports cached states, times and counts: no keys, paths or account names, and no calls to CPA.
 */
function health(c: Context) {
  const p = supervisor
  const status = healthStatus()
  // Nothing to collect while CPA is down; otherwise count from the later of the last sync and CPA's start.
  const syncedOrStarted = Math.max(collector.lastPollAt, (p.state === 'running' && p.startedAt) || 0)
  const iso = (ms: number | undefined) => (ms ? new Date(ms).toISOString() : null)
  c.header('Cache-Control', 'no-store')
  return c.json(
    {
      status,
      consoleVersion: VERSION,
      cpa: {
        state: p.state,
        uptimeSeconds: p.state === 'running' && p.startedAt ? Math.round((Date.now() - p.startedAt) / 1000) : null,
        restarts: p.restarts,
        lastCheck: p.lastCheck ? { ok: p.lastCheck.ok, at: iso(p.lastCheck.at) } : null,
        lastUnresponsiveRestartAt: iso(p.lastHangAt),
      },
      usage: {
        lastSyncAt: iso(collector.lastPollAt),
        gap: accessLog.usageGap > 0,
        stale: p.state === 'running' && Date.now() - syncedOrStarted > USAGE_STALE_MS,
      },
    },
    status === 'ok' ? 200 : 503,
  )
}

// Also with a trailing slash, which would otherwise get the SPA's 200 and keep a monitor green.
app.get('/console/health', health)
app.get('/console/health/', health)

// --- Public: share card snapshots --------------------------------------------------------------

// Only the PNG itself, by its random id; everything else about sharing stays under /console/api.
app.get('/console/share/:file', (c) => {
  const png = snapshot(c.req.param('file'))
  if (!png) return c.json({ error: 'Not found' }, 404)
  return c.body(png, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' })
})

// --- MCP: agents' own limits, for CPA's client keys -----------------------------------------

// Read-only (mcp.ts). Authenticated with the client API key the caller's requests to CPA use.
app.all('/console/mcp', async (c) => {
  const key = clientKey(c.req.raw.headers)
  const result = authenticateClient(clientIp(c), key)
  if (!result.ok) return c.json({ error: result.error }, result.status)
  return mcpHandler.fetch(c.req.raw, { authInfo: { token: key!, clientId: 'cpa-client-key', scopes: [] } })
})

// MCP clients look for OAuth here after a 401; the console has none, and the SPA must not answer for it.
app.get('/.well-known/*', (c) => c.json({ error: 'Not found' }, 404))

// --- Authenticated --------------------------------------------------------------------------

app.use('/console/api/*', async (c, next) => {
  const result = authenticate(clientIp(c), extractKey(c.req.raw.headers))
  if (!result.ok) return c.json({ error: result.error }, result.status)
  await next()
})

app.get('/console/api/status', (c) => {
  const cfg = readCpaConfig()
  return c.json({
    consoleVersion: VERSION,
    dataDir: paths.data,
    process: supervisor.snapshot(),
    cpa: { version: installedVersion() ?? null, install: installProgress() ?? null },
    config: cfg ? { host: cfg.host, port: cfg.port, tls: cfg.tls, clientKeys: cfg.clientKeys } : null,
    addresses: networkAddresses(),
    service: env.service,
    serviceCommand: serviceCommand(),
    collector: {
      lastPollAt: collector.lastPollAt || null,
      lastError: collector.lastError ?? null,
      usageGap: accessLog.usageGap,
      accessLogError: accessLog.lastError ?? null,
    },
  })
})

app.post('/console/api/process/:action', async (c) => {
  const action = c.req.param('action')
  if (action === 'start') {
    updateState({ autostart: true })
    supervisor.start()
  } else if (action === 'stop') {
    updateState({ autostart: false })
    await supervisor.stop()
  } else if (action === 'restart') {
    updateState({ autostart: true })
    await supervisor.restart()
  } else {
    return c.json({ error: 'Unknown action' }, 404)
  }
  return c.json(supervisor.snapshot())
})

app.get('/console/api/limits', (c) => c.json(limitReadings()))
app.get('/console/api/limits/history', (c) => {
  const q = c.req.query()
  const to = q.to ? Number(q.to) : Date.now()
  const from = q.from ? Number(q.from) : to - 7 * 86_400_000
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return c.json({ error: 'from and to must be times in ms, from before to' }, 400)
  if (to - from > 35 * 86_400_000) return c.json({ error: 'At most 35 days at a time' }, 400)
  return c.json(limitHistory(from, to, q.name || undefined, { previous: q.previous === '1' || q.previous === 'true' }))
})

app.route('/console/api/insights', insights)
app.route('/console/api/share', share)

const holdStatus = () => ({ ...reserveStatus(), fable: fableStatus(), warnings: signInWarnings() })

app.get('/console/api/reserve', (c) => c.json(holdStatus()))

app.get('/console/api/limit-checks', (c) => c.json(limitCheckStatus()))

/** Each Antigravity account's quota read through the Antigravity CLI (agy.ts). */
app.get('/console/api/agy', (c) => c.json(agyStatus()))

app.put('/console/api/limit-checks', async (c) => {
  const body: { enabled?: unknown } = await c.req.json().catch(() => ({}))
  if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
  setLimitChecks(body.enabled)
  return c.json(limitCheckStatus())
})

// Which limit gauges the Overview shows: those hidden by hand, and those hidden by default
// (hiddenByDefault) that were shown by hand. Display only.
const gauges = () => ({ hidden: readState().hiddenGauges ?? [], shown: readState().shownGauges ?? [] })

app.get('/console/api/gauges', (c) => c.json(gauges()))

// One gauge at a time, applied to the saved list, so quick toggles from one or more browsers each stick.
app.patch('/console/api/gauges', async (c) => {
  const body: { gauge?: unknown; shown?: unknown } = await c.req.json().catch(() => ({}))
  const { gauge, shown } = body
  if (typeof gauge !== 'string' || !gauge || gauge.length > 200) return c.json({ error: 'gauge must be a gauge name' }, 400)
  if (typeof shown !== 'boolean') return c.json({ error: 'shown must be true or false' }, 400)
  const hidden = gauges().hidden.filter((g) => g !== gauge)
  const shownByHand = gauges().shown.filter((g) => g !== gauge)
  const byDefault = hiddenByDefault(gauge)
  if ((!shown && hidden.length >= 200) || (shown && byDefault && shownByHand.length >= 200)) return c.json({ error: 'Too many gauges' }, 400)
  updateState({
    hiddenGauges: shown ? hidden : [...hidden, gauge],
    shownGauges: shown && byDefault ? [...shownByHand, gauge] : shownByHand,
  })
  return c.json(gauges())
})

// Uses a Claude account's weekly limit reset, or one of its Fable resets. Only on the user's own click; nothing else calls it.
app.post('/console/api/limit-resets', async (c) => {
  const body: { name?: unknown; kind?: unknown } = await c.req.json().catch(() => ({}))
  if (typeof body.name !== 'string' || !body.name) return c.json({ error: 'name is required' }, 400)
  if (body.kind !== undefined && body.kind !== '5h' && body.kind !== 'fable') return c.json({ error: 'kind must be 5h or fable' }, 400)
  const { ok, message } = await useLimitReset(body.name, body.kind)
  return c.json({ ok, message, checks: limitCheckStatus() })
})

app.put('/console/api/reserve', async (c) => {
  const body: Partial<Record<keyof ReserveLimits | 'extraUsage' | 'releaseWhenAllHeld', unknown>> = await c.req.json().catch(() => ({}))
  const patch: Partial<ReserveLimits> = {}
  for (const id of ['5h', 'weekly', 'fable'] as const) {
    const v = body[id]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 90) return c.json({ error: 'Reserve must be a whole percent from 0 to 90' }, 400)
    patch[id] = v
  }
  for (const k of ['extraUsage', 'releaseWhenAllHeld'] as const) {
    if (body[k] !== undefined && typeof body[k] !== 'boolean') return c.json({ error: `${k} must be true or false` }, 400)
  }
  setReserveLimits(patch)
  if (typeof body.extraUsage === 'boolean') setHoldExtraUsage(body.extraUsage)
  if (typeof body.releaseWhenAllHeld === 'boolean') setReleaseWhenAllHeld(body.releaseWhenAllHeld)
  return c.json(holdStatus())
})

// "Sign in again" for an account: once CPA's OAuth flow completes and rewrote its file, it goes back into rotation.
app.post('/console/api/sign-in', async (c) => {
  const body = await c.req.json<{ state?: unknown; provider?: unknown; name?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  if (typeof body.state !== 'string' || !/^[\w.-]{1,128}$/.test(body.state)) return c.json({ error: 'Invalid state' }, 400)
  if (typeof body.provider !== 'string' || !SIGN_IN_PROVIDERS.has(body.provider)) return c.json({ error: 'Unknown provider' }, 400)
  if (typeof body.name !== 'string' || !body.name) return c.json({ error: 'Invalid name' }, 400)
  try {
    return c.json(await watchSignIn(body.state, body.provider, body.name), 202)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
})

app.get('/console/api/sign-in', (c) => {
  const result = signInResult(c.req.query('state') ?? '')
  return result ? c.json(result) : c.json({ error: 'Unknown sign-in' }, 404)
})

// Mythos access per Claude account: the console's model list for CPA, and the Mythos models excluded on every other Claude account.
app.get('/console/api/mythos', (c) => c.json(mythosStatus()))

app.put('/console/api/mythos', async (c) => {
  const { name, enabled } = await c.req.json<{ name?: unknown; enabled?: unknown }>().catch(() => ({ name: undefined, enabled: undefined }))
  if (typeof name !== 'string' || !name) return c.json({ error: 'name is required' }, 400)
  if (typeof enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
  try {
    return c.json(await setMythos(name, enabled))
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
})

// Each credential's model prefix (CPA's list doesn't carry it) and whether CPA forces prefixes, which isolates prefixed accounts.
app.get('/console/api/isolation', async (c) => {
  const res = await management('/credentials').catch(() => undefined)
  const files = res?.ok ? (((await res.json()) as { files?: { name: string; modtime?: string }[] }).files ?? []) : listedCredentials()
  return c.json(await isolation(files))
})

app.get('/console/api/order', (c) => c.json(orderStatus()))

app.put('/console/api/order', async (c) => {
  const { enabled } = await c.req.json<{ enabled?: unknown }>().catch(() => ({ enabled: undefined }))
  if (typeof enabled !== 'boolean') return c.json({ error: 'enabled must be true or false' }, 400)
  setOrderEnabled(enabled)
  return c.json(orderStatus())
})

// While the console sets priorities, an edit in the UI is the account's own priority.
app.put('/console/api/order/own', async (c) => {
  const { name, priority } = await c.req.json<{ name?: unknown; priority?: unknown }>().catch(() => ({ name: undefined, priority: undefined }))
  if (typeof name !== 'string' || !name) return c.json({ error: 'name is required' }, 400)
  if (typeof priority !== 'number' || !Number.isSafeInteger(priority)) return c.json({ error: 'Priority must be a whole number' }, 400)
  if (!orderStatus().active) return c.json({ error: 'Smart account order is not managing priorities' }, 409)
  setOwnPriority(name, priority)
  return c.json(orderStatus())
})

app.get('/console/api/api-keys', async (c) => {
  try {
    return c.json(await apiKeyStatus())
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
})

// Fallback is set per group: the editor sends every key of the group.
app.put('/console/api/api-keys/fallback', async (c) => {
  const body = await c.req.json<{ provider?: unknown; keys?: unknown; on?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  if (body.provider !== 'claude' && body.provider !== 'codex') return c.json({ error: 'Fallback is only for Claude and Codex keys' }, 400)
  if (!Array.isArray(body.keys) || !body.keys.length || !body.keys.every((k) => typeof k === 'string' && k.trim())) return c.json({ error: 'keys must be API keys' }, 400)
  if (typeof body.on !== 'boolean') return c.json({ error: 'on must be true or false' }, 400)
  try {
    await setFallback(body.provider, body.keys as string[], body.on)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
  // Saved either way: a status that can't be read is just not sent back.
  return c.json(await apiKeyStatus().catch(() => null))
})

app.put('/console/api/api-keys/balance', async (c) => {
  const body = await c.req.json<{ key?: unknown; balance?: unknown }>().catch(() => ({}) as Record<string, unknown>)
  if (typeof body.key !== 'string' || !body.key.trim()) return c.json({ error: 'key is required' }, 400)
  if (body.balance !== null && !(typeof body.balance === 'number' && Number.isFinite(body.balance) && body.balance >= 0 && body.balance <= 1e7)) {
    return c.json({ error: 'Balance must be an amount in USD, or null to clear it' }, 400)
  }
  setBalance(body.key, body.balance as number | null)
  return c.json(await apiKeyStatus().catch(() => null))
})

app.get('/console/api/process/output', (c) => c.json(supervisor.output(Number(c.req.query('after') ?? 0))))

let consoleLatest: { at: number; version: string } | undefined

const shellQuote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)

/** This console's options that differ from the defaults, for a command that starts it again. */
function options() {
  const args: string[] = []
  if (paths.data !== defaults.data) args.push('--data', paths.data)
  if (env.port !== defaults.port) args.push('--port', String(env.port))
  if (env.host !== defaults.host) args.push('--host', env.host)
  return args.map(shellQuote)
}

/** The binary as a command: by name when it is the one on PATH. */
function binaryCommand() {
  const dir = path.dirname(process.execPath)
  return (process.env.PATH ?? '').split(path.delimiter).includes(dir) && path.basename(process.execPath) === 'cliproxyui' ? 'cliproxyui' : shellQuote(process.execPath)
}

/** Installs the newest edge build, then runs it (or installs it as a service) with this console's options. */
function updateCommand(service = env.service) {
  return [`curl -fsSL ${INSTALL_URL} | sh &&`, '~/.local/bin/cliproxyui', ...(service ? ['service', 'install'] : []), ...options()].join(' ')
}

/** Installs this console as a service: this binary, or else the newest edge build. */
function serviceCommand() {
  return inBinary ? [binaryCommand(), 'service', 'install', ...options()].join(' ') : updateCommand(true)
}

/** How long a check for the newest console build is reused; `?force=1` checks again at once. */
const CONSOLE_LATEST_TTL = 5 * 60_000

/** Newest console build: the rolling edge release on GitHub. */
app.get('/console/api/console/latest', async (c) => {
  if (c.req.query('force') === '1' || !consoleLatest || Date.now() - consoleLatest.at > CONSOLE_LATEST_TTL) {
    try {
      consoleLatest = { at: Date.now(), version: await latestEdge() }
    } catch (err) {
      return c.json({ error: `Could not check for console updates: ${(err as Error).message}` }, 502)
    }
  }
  return c.json({ current: VERSION, latest: consoleLatest.version, service: env.service, command: updateCommand(), ...selfUpdate() })
})

/** Exit code that makes the service manager start the console again (systemd restarts on failure). */
const RESTART_EXIT = 75

/** Whether Update installs from here, the version a rollback restores, and any update in progress. */
function selfUpdate() {
  const reason = unsupportedReason()
  const { prev } = appDirs()
  return {
    canUpdate: !reason,
    previous: reason || !commandIn(prev) ? null : (versionIn(prev) ?? null),
    progress: updateProgress() ?? null,
  }
}

// Answered first, so the browser hears it before the console goes down.
const hooks = { repoint: repointService, restart: () => setTimeout(() => void shutdown(RESTART_EXIT), 500) }

app.get('/console/api/console/update', (c) => c.json(selfUpdate()))

app.post('/console/api/console/update', async (c) => {
  const reason = unsupportedReason()
  if (reason) return c.json({ error: reason }, 403)
  const { version } = await c.req.json<{ version?: unknown }>().catch(() => ({ version: undefined }))
  if (!isVersion(version)) return c.json({ error: 'version must be a version such as 0.1.0-edge.12' }, 400)
  if (version === VERSION) return c.json({ error: `Already on ${version}` }, 409)
  try {
    return c.json(startUpdate(version, hooks), 202)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 409)
  }
})

app.post('/console/api/console/rollback', async (c) => {
  const reason = unsupportedReason()
  if (reason) return c.json({ error: reason }, 403)
  try {
    return c.json(await startRollback(hooks), 202)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 409)
  }
})

app.get('/console/api/release/latest', async (c) => {
  try {
    return c.json(await latestRelease(c.req.query('force') === '1'))
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
})

app.post('/console/api/release/install', async (c) => {
  const { tag } = await c.req.json<{ tag?: string }>().catch(() => ({ tag: undefined }))
  let target = tag
  try {
    target ??= (await latestRelease(true)).tag
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502)
  }
  const wasRunning = supervisor.state !== 'stopped'
  // Also covers retrying a failed first install: start afterwards unless the user stopped CPA.
  const restart = () => (wasRunning || readState().autostart) && configExists() && supervisor.start()
  installRelease(target, async () => {
    if (wasRunning) await supervisor.stop()
  }).then(restart, restart)
  return c.json({ status: 'installing', tag: target }, 202)
})

function usageFilter(c: Context): UsageFilter {
  const q = c.req.query()
  return {
    from: Number(q.from ?? Date.now() - 86_400_000),
    to: Number(q.to ?? Date.now()),
    model: q.model,
    provider: q.provider,
    authIndex: q.authIndex,
    apiKey: q.apiKey,
    status: q.status === 'ok' || q.status === 'failed' || q.status === 'turned_away' ? q.status : undefined,
  }
}

app.get('/console/api/usage/summary', async (c) => {
  await usageReady()
  return c.json(usageSummary(usageFilter(c), Number(c.req.query('tz') ?? 0)))
})
app.get('/console/api/usage/requests', (c) => {
  // `before` is the last row's "ts:id": turned-away requests sit between attempts by time, not id.
  const [ts, id] = (c.req.query('before') ?? '').split(':').map(Number)
  const before = Number.isFinite(ts) && Number.isFinite(id) ? { ts, id } : undefined
  return c.json(usageRequests(usageFilter(c), Math.min(Number(c.req.query('limit') ?? 100), 500), before))
})
app.get('/console/api/usage/facets', async (c) => {
  await usageReady()
  const f = usageFilter(c)
  return c.json(usageFacets(f.from, f.to))
})
app.delete('/console/api/usage', (c) => {
  clearUsage()
  return c.json({ status: 'ok' })
})

const cpaBase = () => (supervisor.state === 'running' && supervisor.port ? `http://127.0.0.1:${supervisor.port}` : undefined)
const notRunning = (c: Context) => c.json({ error: 'CLIProxyAPI is not running' }, 503)

/**
 * Headers forwarded to CPA: the browser's own, minus anything CPA could use to treat the request as
 * remote (forwarding headers) and with exactly one canonical credential.
 */
function upstreamHeaders(c: Context, authorization: string | undefined) {
  const headers = new Headers(c.req.raw.headers)
  for (const h of ['host', 'authorization', 'x-management-key', 'forwarded', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) {
    headers.delete(h)
  }
  if (authorization) headers.set('authorization', authorization)
  return headers
}

// The model list for the Connect page, with the first client key so the browser never needs one. Only
// the list: the console never sends requests to the accounts itself, since providers can ban
// subscriptions used outside their own clients.
app.get('/console/api/v1/models', async (c) => {
  const base = cpaBase()
  if (!base) return notRunning(c)
  const key = readCpaConfig()?.clientKeys[0]
  return proxy(`${base}/v1/models`, { ...c.req, headers: upstreamHeaders(c, key ? `Bearer ${key}` : undefined) })
})

// Management API: verified here first so wrong keys never trip CPA's localhost lockout.
app.all('/v8/management/*', async (c) => {
  const key = extractKey(c.req.raw.headers)
  const result = authenticate(clientIp(c), key)
  if (!result.ok) return c.json({ error: result.error }, result.status)
  const base = cpaBase()
  if (!base) return notRunning(c)
  const url = new URL(c.req.url)
  return proxy(`${base}${url.pathname}${url.search}`, { ...c.req, headers: upstreamHeaders(c, `Bearer ${key}`) })
})

// --- Static SPA -----------------------------------------------------------------------------

if (!env.dev) serveSpa(app)

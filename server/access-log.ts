import { readCpaConfig } from './cpa-config.ts'
import { management } from './management.ts'
import { db, onUsageCleared, onUsageRecords } from './usage.ts'

/**
 * CPA writes no usage record for a request it turns away before any account serves it (every
 * account cooling down or held back, say), so Usage would look healthy while clients fail. Its
 * access log has a line for every API request though: main.log, written while logging-to-file is on,
 * which the console's config sets. This follows that log through the management API, like the Logs
 * page, and keeps the failed requests that have no usage record in `turned_away`.
 *
 * A line has no client key, so it is taken from CPA's error request log for that request when one
 * is still there (CPA keeps the last 10): its Authorization header is masked to the first and last
 * four characters, which picks out one of the configured client keys. Nothing else from it is kept.
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS access_log_cursor (id INTEGER PRIMARY KEY CHECK (id = 1), cursor TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS requests_short_id ON requests (substr(request_id, -8));
  CREATE TABLE IF NOT EXISTS usage_pending (
    ts INTEGER NOT NULL, request_id TEXT NOT NULL, endpoint TEXT NOT NULL, latency_ms INTEGER NOT NULL,
    PRIMARY KEY (ts, request_id)
  ) WITHOUT ROWID;
`)

// [2026-10-12 14:44:56] [25d0a0da] [warn ] [gin_logger.go:106] 429 |           1ms |       127.0.0.1 | POST    "/v1/messages"
// Only API paths get a request id; the rest log "--------".
const ACCESS_LINE = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\] \[([0-9a-f]{8})\] \[\w+ *\] (?:\[gin_logger\.go:\d+\] )?(\d{3}) \| +(\S+) \| +(\S+) \| ([A-Z]+) +"([^"?]*)/
// auth unavailable: 3 of 3 candidate(s) for model "claude-sonnet-4-6" (provider=claude) are in cooldown: [...]
/**
 * Requests that ask a model to generate. Model lists, token counts and unknown paths fail without
 * an account being needed, so they are not turned away.
 */
const GENERATION_PATH =
  /^\/(?:openai\/)?v1(?:beta)?\/(?:messages|chat\/completions|completions|responses(?:\/compact)?)$|^\/backend-api\/codex\/responses(?:\/compact)?$|^\/v1(?:beta)?\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/
const COOLDOWN_LINE = /^\[[^\]]+\] \[([0-9a-f]{8})\] .*auth unavailable: .* for model "([^"]+)" \(provider=([^)]*)\) are in cooldown/

const UNITS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, µs: 0.001, us: 0.001, ns: 0.000001 }

/** A Go duration as CPA prints it ("4ms", "1.25s", "2m3s"), in ms. */
function durationMs(s: string) {
  let ms = 0
  for (const [, n, unit] of s.matchAll(/([\d.]+)(h|ms|m|s|µs|us|ns)/g)) ms += Number(n) * (UNITS[unit] ?? 0)
  return Math.round(ms)
}

const servedModel = db.prepare('SELECT 1 FROM requests WHERE (model = ? OR alias = ?) AND failed = 0 AND ts > ? LIMIT 1')

/** Why CPA refused, for the UI to word. Empty when the logs don't say. */
function reasonFor(status: number, cooldown: boolean, message: string, model = '') {
  if (status === 401 || status === 403) return 'client_key'
  if (cooldown || /cooling down/i.test(message)) return 'cooldown'
  if (/no auth available|auth_(unavailable|not_found)/i.test(message)) return 'no_account'
  // CPA says this both when every account for a model is disabled (the reserve) and for a model no
  // account offers (a typo). Only a model that was served lately points to the first.
  if (/unknown provider for model/i.test(message)) {
    return model && servedModel.get(model, model, Date.now() - 7 * 86_400_000) ? 'no_account' : 'unknown_model'
  }
  return ''
}

/** CPA's util.HideAPIKey. */
function maskKey(k: string) {
  if (k.length > 8) return `${k.slice(0, 4)}...${k.slice(-4)}`
  if (k.length > 4) return `${k.slice(0, 2)}...${k.slice(-2)}`
  if (k.length > 2) return `${k[0]}...${k.slice(-1)}`
  return k
}

const served = db.prepare('SELECT 1 FROM requests WHERE substr(request_id, -8) = ? AND ts > ? LIMIT 1')
const insert = db.prepare(`
  INSERT OR IGNORE INTO turned_away (ts, request_id, status_code, endpoint, latency_ms, client_ip, model, provider, reason)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
const enrich = db.prepare(`
  UPDATE turned_away SET api_key = ?, model = CASE WHEN model = '' THEN ? ELSE model END, error = ?,
    reason = CASE WHEN reason = '' THEN ? ELSE reason END
  WHERE id = ?`)
const forget = db.prepare('DELETE FROM turned_away WHERE request_id = ? AND ts > ?')
const pending = db.prepare('INSERT OR IGNORE INTO usage_pending VALUES (?, ?, ?, ?)')
const expire = db.prepare('DELETE FROM usage_pending WHERE ts < ?')
const reconcile = db.prepare(`DELETE FROM usage_pending AS p WHERE p.ts <= ? AND EXISTS (
  SELECT 1 FROM requests r WHERE substr(r.request_id, -8) = p.request_id
    AND r.ts BETWEEN p.ts - p.latency_ms - 5000 AND p.ts + 5000
    AND (r.endpoint IN ('', p.endpoint, substr(p.endpoint, 6))
      OR (instr(r.endpoint, '*') > 0 AND p.endpoint GLOB substr(r.endpoint, 1, instr(r.endpoint, '*'))))
)`)
const peak = db.prepare(`SELECT MAX(missing) AS count FROM (
  SELECT COUNT(*) OVER (ORDER BY ts RANGE 60000 PRECEDING) AS missing FROM usage_pending WHERE ts <= ?
)`)

function checkGaps() {
  const now = Date.now()
  expire.run(now - 3600_000)
  reconcile.run(now - 60_000)
  const { count } = peak.get(now - 60_000) as { count: number | null }
  accessLog.usageGap = count && count >= 3 ? count : 0
}

onUsageCleared(() => {
  db.exec('DELETE FROM usage_pending')
  accessLog.usageGap = 0
})

// Attempts that were made after all get a usage record, often a few seconds after the log line.
onUsageRecords((records) => {
  const since = Date.now() - 86_400_000
  for (const r of records) if (r.request_id) forget.run(r.request_id.slice(-8), since)
})

/** Cooldown lines come just before the request's access line, maybe in the previous batch. */
const cooldowns = new Map<string, { model: string; provider: string }>()

function ingest(lines: string[]) {
  const added: { id: number; requestId: string; status: number }[] = []
  for (const line of lines) {
    const c = COOLDOWN_LINE.exec(line)
    if (c) {
      cooldowns.set(c[1], { model: c[2], provider: c[3] })
      if (cooldowns.size > 1000) cooldowns.delete(cooldowns.keys().next().value!)
      continue
    }
    const m = ACCESS_LINE.exec(line)
    if (!m) continue
    const [, y, mo, d, h, mi, s, requestId, code, latency, ip, method, path] = m
    const status = Number(code)
    const cooldown = cooldowns.get(requestId)
    cooldowns.delete(requestId)
    if (method !== 'POST' || !GENERATION_PATH.test(path)) continue
    // CPA logs local time, like the console's clock.
    const ts = new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime()
    if (status === 200) pending.run(ts, requestId, `${method} ${path}`, durationMs(latency))
    if (status < 400) continue
    if (served.get(requestId, ts - 86_400_000)) continue
    const res = insert.run(ts, requestId, status, `${method} ${path}`, durationMs(latency), ip, cooldown?.model ?? '', cooldown?.provider ?? '', reasonFor(status, !!cooldown, ''))
    if (res.changes) added.push({ id: Number(res.lastInsertRowid), requestId, status })
  }
  return added
}

function section(log: string, name: string) {
  const start = log.indexOf(`=== ${name} ===`)
  if (start < 0) return ''
  const rest = log.slice(start + name.length + 8)
  const end = rest.search(/\n=== [A-Z ]+ ===/)
  return end < 0 ? rest : rest.slice(0, end)
}

const jsonAt = (text: string) => {
  try {
    return JSON.parse(text.slice(text.indexOf('{')))
  } catch {
    return undefined
  }
}

const MAX_LOG = 8 << 20

/** The response body as text, or undefined past MAX_LOG (request logs hold whole prompts). */
async function readCapped(res: Response) {
  if (!res.body || Number(res.headers.get('content-length')) > MAX_LOG) return void (await res.body?.cancel())
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.byteLength
    if (size > MAX_LOG) return void (await res.body.cancel().catch(() => {}))
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Client key, model and error message from CPA's request log for this request, when it still has one. */
async function addDetails(row: { id: number; requestId: string; status: number }) {
  const res = await management(`/observability/logs/requests/${row.requestId}`)
  if (!res?.ok) return void (await res?.body?.cancel())
  const log = await readCapped(res)
  if (log === undefined) return
  const masked = [...section(log, 'HEADERS').matchAll(/^(?:authorization|x-api-key|x-goog-api-key|api-key): *(?:bearer +)?(\S+)/gim)].map((m) => m[1])
  // A refused key is not one of ours, even when its first and last four characters match one.
  const refused = row.status === 401 || row.status === 403
  const keys = refused ? [] : (readCpaConfig()?.clientKeys ?? []).filter((k) => masked.includes(maskKey(k)))
  const body = jsonAt(section(log, 'REQUEST BODY'))
  const model = typeof body?.model === 'string' ? body.model.slice(0, 200) : ''
  const response = jsonAt(section(log, 'API RESPONSE'))
  const err = response?.error
  const message = String((typeof err === 'string' ? err : err?.message) ?? response?.message ?? '').slice(0, 500)
  enrich.run(keys.length === 1 ? keys[0] : '', model, message, reasonFor(row.status, false, message, model), row.id)
}

const BATCH = 2000

export const accessLog = { lastError: undefined as string | undefined, usageGap: 0 }

async function poll() {
  const saved = (db.prepare('SELECT cursor FROM access_log_cursor').get() as { cursor: string } | undefined)?.cursor
  let cursor = saved
  const added: ReturnType<typeof ingest> = []
  // Without a cursor (first run) this reads the newest lines, which is all that's worth backfilling.
  for (let i = 0; i < 50; i++) {
    const res = await management(`/observability/logs?limit=${BATCH}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    if (!res) return
    if (!res.ok) {
      const { error } = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(error === 'logging to file disabled' ? 'Turn on "Log to file" in Settings to see turned-away requests.' : `CLIProxyAPI's log returned ${error ?? `HTTP ${res.status}`}`)
    }
    const page = (await res.json()) as { lines?: string[]; 'next-cursor'?: string }
    const next = page['next-cursor']
    db.exec('BEGIN')
    try {
      added.push(...ingest(page.lines ?? []))
      if (next && next !== cursor) db.prepare('INSERT OR REPLACE INTO access_log_cursor (id, cursor) VALUES (1, ?)').run(next)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    if (!cursor || !next || (page.lines?.length ?? 0) < BATCH) break
    cursor = next
  }
  // CPA keeps 10 error logs, so only the newest are worth a look.
  for (const row of added.slice(-10)) await addDetails(row).catch(() => {})
}

export function startAccessLog() {
  let busy = false
  setInterval(async () => {
    if (busy) return
    busy = true
    try {
      try {
        await poll()
      } finally {
        checkGaps()
      }
      accessLog.lastError = undefined
    } catch (err) {
      accessLog.lastError = err instanceof Error ? err.message : String(err)
    } finally {
      busy = false
    }
  }, 5000)
}

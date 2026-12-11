import { applyFable } from './fable.ts'
import { applyFallback } from './fallback.ts'
import { applyMythos } from './mythos.ts'
import { isIsolated, isolation } from './prefixes.ts'
import { recordCredentialLimits } from './limit-history.ts'
import { FABLE_READ_AT } from './limit-windows.ts'
import { management } from './management.ts'
import { applyOrder } from './order.ts'
import { applyRelease } from './release.ts'
import { applyReserve } from './reserve.ts'
import { applySignIn } from './sign-in.ts'
import { db } from './usage.ts'

/**
 * CPA learns each account's usage limits from upstream response headers and keeps them in memory
 * only, so after every restart they are unknown until the account serves another request. The
 * console keeps the last reading per account.
 */

db.exec('CREATE TABLE IF NOT EXISTS limits (name TEXT PRIMARY KEY, observed_at INTEGER NOT NULL, signals TEXT NOT NULL)')

/** The fields of CPA's credential list the console acts on. */
export interface ListedCredential {
  name: string
  provider?: string
  disabled?: boolean
  auth_index?: string
  email?: string
  status?: string
  status_message?: string
  unavailable?: boolean
  next_retry_after?: string
  modtime?: string
  created_at?: string
  last_refresh?: string
  quota?: { observed_at?: string; signals?: Record<string, string> }
  /** OAuth sign-in or API key (`api_key`). */
  account_type?: string
  /** Set by the console, not CPA: reached only with its own model prefix, so outside the shared pool (prefixes.ts). */
  isolated?: boolean
}

const UPSERT = `
  INSERT INTO limits (name, observed_at, signals) VALUES (?, ?, ?)
  ON CONFLICT (name) DO UPDATE SET observed_at = excluded.observed_at, signals = excluded.signals
  WHERE excluded.observed_at`
const upsert = db.prepare(`${UPSERT} > limits.observed_at`)
const amend = db.prepare(`${UPSERT} >= limits.observed_at`)

const CLAUDE_KEY = /^anthropic-ratelimit-unified-/i
const FABLE_KEY = /^anthropic-ratelimit-unified-7d_oi-/i
const FABLE_USED = /^anthropic-ratelimit-unified-7d_oi-utilization$/i
const isReadAt = (k: string) => k.toLowerCase() === FABLE_READ_AT.toLowerCase()
const stored = db.prepare('SELECT observed_at, signals FROM limits WHERE name = ?')
const lastFable = db.prepare(`
  SELECT ts, used, resets_at AS resetsAt, status FROM limit_history
  WHERE name = ? AND window_id = '7d_oi' AND used IS NOT NULL AND ts < ? ORDER BY ts DESC LIMIT 1`)

/** The last Fable window known for an account before `before`, as reading signals with FABLE_READ_AT. */
function knownFable(name: string, before: number): Record<string, string> | undefined {
  const row = stored.get(name) as { observed_at: number; signals: string } | undefined
  if (row) {
    const s = JSON.parse(row.signals) as Record<string, string>
    const fable = Object.entries(s).filter(([k]) => FABLE_KEY.test(k))
    if (fable.some(([k]) => FABLE_USED.test(k))) {
      const at = Number(Object.entries(s).find(([k]) => isReadAt(k))?.[1]) || row.observed_at
      return at < before ? { ...Object.fromEntries(fable), [FABLE_READ_AT]: String(at) } : undefined
    }
  }
  // None stored, as after the console updates to this: the window as limit history last wrote it.
  const h = lastFable.get(name, before) as { ts: number; used: number; resetsAt: number | null; status: string } | undefined
  if (!h) return undefined
  const p = 'Anthropic-Ratelimit-Unified-7d_oi-'
  // History keeps the level limitWindows gave the window; what the used share alone doesn't explain came from its status.
  const status = h.status === 'exhausted' && h.used < 1 ? 'rejected' : h.status === 'warning' && h.used < 0.8 ? 'allowed_warning' : undefined
  return {
    [`${p}Utilization`]: String(h.used),
    ...(h.resetsAt ? { [`${p}Reset`]: String(Math.round(h.resetsAt / 1000)) } : {}),
    ...(status ? { [`${p}Status`]: status } : {}),
    [FABLE_READ_AT]: String(h.ts),
  }
}

/**
 * A Claude reading without a Fable window (FABLE_READ_AT says why) keeps the last one known, so the
 * Overview, the Fable total and the Fable reserve go on seeing the account's Fable limit.
 */
function withFable(name: string, observedAt: number, signals: Record<string, string>) {
  const keys = Object.keys(signals)
  if (!keys.some((k) => CLAUDE_KEY.test(k)) || keys.some((k) => FABLE_USED.test(k))) return signals
  const fable = knownFable(name, observedAt)
  if (!fable) return signals
  return { ...Object.fromEntries(Object.entries(signals).filter(([k]) => !FABLE_KEY.test(k) && !isReadAt(k))), ...fable }
}

/**
 * Stores a reading unless a newer one is already stored. Also used by the idle-account limit checks.
 * With `amended` it replaces a reading of the same time too: the one it corrects. A Claude reading
 * without a Fable window keeps the last one known (withFable).
 */
export function saveReading(name: string, observedAt: number, signals: Record<string, string>, amended = false) {
  ;(amended ? amend : upsert).run(name, observedAt, JSON.stringify(withFable(name, observedAt, signals)))
}

async function record() {
  const res = await management('/credentials')
  if (!res?.ok) return
  const { files } = (await res.json()) as { files?: ListedCredential[] }
  for (const f of files ?? []) {
    const at = Date.parse(f.quota?.observed_at ?? '')
    const signals = f.quota?.signals ?? {}
    if (at && Object.keys(signals).length) saveReading(f.name, at, signals)
  }
  recordCredentialLimits(files ?? [])
  return files ?? []
}

/** The last limit reading per credential file name. */
export function limitReadings() {
  const rows = db.prepare('SELECT name, observed_at, signals FROM limits').all() as { name: string; observed_at: number; signals: string }[]
  return Object.fromEntries(rows.map((r) => [r.name, { observed_at: new Date(r.observed_at).toISOString(), signals: JSON.parse(r.signals) as Record<string, string> }]))
}

/** Stages whose last run failed, so a failure that repeats every tick is logged once. */
const stageFailing = new Set<string>()

/** Often enough that the account reserve stops an account close to its threshold. */
const POLL_MS = 5_000

export function startLimitRecorder() {
  let busy = false
  setInterval(async () => {
    if (busy) return
    busy = true
    try {
      const listed = await record()
      if (listed) {
        const readings = limitReadings()
        // Prefix-isolated accounts stay out of everything that counts the shared pool.
        const iso = await isolation(listed).catch(() => undefined)
        const files = listed.map((f) => (isIsolated(iso, f.name) ? { ...f, isolated: true } : f))
        // Sign-in first: an account that needs one is held whatever its limits say. Each stage runs
        // even when one before it failed.
        const stages: [string, () => Promise<void>][] = [
          ['Sign-in check', () => applySignIn(files)],
          ['Account reserve', () => applyReserve(files, readings)],
          ['Fable reserve', () => applyFable(files, readings)],
          // After Fable: both write excluded_models, so they take turns.
          ['Mythos access', () => applyMythos(files)],
          ['Release', () => applyRelease(files, readings)],
          ['Account order', () => applyOrder(files, readings)],
          ['API key fallback', () => applyFallback(files)],
        ]
        for (const [label, stage] of stages) {
          await stage().then(
            () => stageFailing.delete(label),
            (err: Error) => {
              if (!stageFailing.has(label)) console.error(`${label}: ${err.message}`)
              stageFailing.add(label)
            },
          )
        }
      }
    } catch {
      // CPA restarting or busy: try again on the next tick.
    } finally {
      busy = false
    }
  }, POLL_MS)
}

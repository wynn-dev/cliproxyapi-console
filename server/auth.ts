import crypto from 'node:crypto'
import bcrypt from 'bcryptjs'
import { readCpaConfig } from './cpa-config.ts'
import { readState, updateState } from './state.ts'

const MAX_FAILURES = 5
const BAN_MS = 15 * 60_000

const failures = new Map<string, { tried: Set<string>; since: number; bannedUntil: number }>()
// bcrypt is deliberately slow; remember keys already verified against the current hash.
const verified = new Map<string, string>()

export type AuthResult = { ok: true } | { ok: false; status: 401 | 403 | 503; error: string }

function sameKey(key: string, secret: string) {
  const a = Buffer.from(key)
  const b = Buffer.from(secret)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function matches(key: string, secret: string) {
  if (!secret) return false
  if (secret.startsWith('$2')) {
    if (verified.get(key) === secret) return true
    const ok = bcrypt.compareSync(key, secret)
    if (ok) verified.set(key, secret)
    return ok
  }
  return sameKey(key, secret)
}

/** Refuses an address that has tried too many wrong keys, whichever kind. */
function lockedOut(ip: string): AuthResult | undefined {
  const entry = failures.get(ip)
  if (!entry || entry.bannedUntil <= Date.now()) return undefined
  const mins = Math.ceil((entry.bannedUntil - Date.now()) / 60_000)
  return { ok: false, status: 403, error: `Too many failed attempts. Try again in ${mins} min.` }
}

/**
 * Counts a wrong key. Failures are counted within a sliding window, so occasional typos never add up
 * to a ban. Each wrong key counts once: a browser still holding an old key sends it on several
 * requests at the same time, and that must not spend every attempt.
 */
function recordFailure(ip: string, key: string | undefined) {
  const entry = failures.get(ip)
  const fresh = entry && !entry.bannedUntil && Date.now() - entry.since < BAN_MS
  const tried = fresh ? entry.tried : new Set<string>()
  tried.add(crypto.createHash('sha256').update(key ?? '').digest('base64'))
  failures.set(ip, {
    tried,
    since: fresh ? entry.since : Date.now(),
    bannedUntil: tried.size >= MAX_FAILURES ? Date.now() + BAN_MS : 0,
  })
}

/**
 * Verifies a management key against CPA's config.yaml. The console checks the key itself so
 * that wrong keys never reach CPA, whose lockout would otherwise ban localhost (= the console).
 */
export function authenticate(ip: string, key: string | undefined): AuthResult {
  const banned = lockedOut(ip)
  if (banned) return banned
  const cfg = readCpaConfig()
  if (!cfg?.secretKey) return { ok: false, status: 503, error: 'Console is not set up yet' }
  if (key && matches(key, cfg.secretKey)) {
    failures.delete(ip)
    // Keep the console's own copy of the key current (e.g. after it was rotated in config.yaml).
    if (readState().managementKey !== key) updateState({ managementKey: key })
    return { ok: true }
  }
  recordFailure(ip, key)
  return { ok: false, status: 401, error: key ? 'Invalid management key' : 'Missing management key' }
}

/**
 * Verifies one of CPA's client API keys (config.yaml `api-keys`), the key clients already send to
 * CPA. Wrong keys count towards the same lockout as wrong management keys.
 */
export function authenticateClient(ip: string, key: string | undefined): AuthResult {
  const banned = lockedOut(ip)
  if (banned) return banned
  const cfg = readCpaConfig()
  if (!cfg) return { ok: false, status: 503, error: 'Console is not set up yet' }
  // Plain keys, never bcrypt hashes. A right one doesn't clear the address's failures, so it can't
  // be used to keep guessing the management key.
  if (key && cfg.clientKeys.some((k) => k && sameKey(key, k))) return { ok: true }
  recordFailure(ip, key)
  return { ok: false, status: 401, error: key ? 'Invalid client API key' : 'Missing client API key' }
}

/** Whether a key (e.g. the console's stored copy) is the management key currently in config.yaml. */
export function keyMatchesConfig(key: string | undefined) {
  const secret = readCpaConfig()?.secretKey
  return !!key && !!secret && matches(key, secret)
}

export function extractKey(headers: Headers) {
  const auth = headers.get('authorization')
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return headers.get('x-management-key')?.trim() || undefined
}

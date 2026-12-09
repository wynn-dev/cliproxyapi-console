import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { paths } from './env.ts'
import { recordLimitReading } from './limit-history.ts'
import { saveReading, type ListedCredential } from './limits.ts'
import { credentialFile, management } from './management.ts'

/**
 * Antigravity quotas, read by running the official Antigravity CLI's own `agy usage --json`. The
 * console never asks Google for them itself: agy sends exactly the request it always sends.
 *
 * agy reports the account it is signed in to, so each CPA Antigravity account gets an agy home of
 * its own (under the console's data folder) holding that account's current access token, and never
 * its refresh token: agy has nothing to refresh with, so it can't refresh or rotate CPA's sign-in.
 * CPA keeps the access token fresh itself; while it has expired, agy isn't run.
 *
 * Linux only: elsewhere agy keeps its sign-in in the system keychain, shared by every home. On
 * Linux the keychain is reached over D-Bus, which each run is pointed away from, so agy reads the
 * copied sign-in from its file and never the person's own agy login.
 */

/** How often each account is read. agy answers in a second or two; its numbers move slowly. */
const INTERVAL_MS = 5 * 60_000
/** At most one run per tick, so accounts are read one after another. */
const TICK_MS = 15_000
/** Failed runs wait 10m, 20m, 40m… before the next try. */
const backoff = (failures: number) => Math.min(3_600_000, INTERVAL_MS * 2 ** failures)
const TIMEOUT_MS = 45_000

/** One bucket of `agy usage --json`. */
interface AgyBucket {
  id?: string
  name?: string
  window?: string
  remaining_fraction?: number
  reset_time?: string
}

/**
 * `agy usage --json`'s report as the signals limitWindows reads (`agy-<bucket>-left`, `-reset`,
 * `-window`, `-group`, `-rank`). Throws when the output is not a usage report.
 */
export function agySignals(stdout: string): Record<string, string> {
  let out: { status?: string; response?: string; command?: { name?: string; data?: { groups?: { name?: string; buckets?: AgyBucket[] }[] } } }
  try {
    out = JSON.parse(stdout)
  } catch {
    throw new Error("agy's answer was not JSON")
  }
  const groups = out?.command?.data?.groups
  if (out?.status !== 'SUCCESS' || !Array.isArray(groups)) {
    const said = typeof out?.response === 'string' && out.response.trim()
    throw new Error(said ? `agy said: ${said.slice(0, 200)}` : `agy reported no quota${out?.status ? ` (${out.status})` : ''}`)
  }
  const signals: Record<string, string> = {}
  let found = 0
  for (const [gi, g] of groups.entries()) {
    for (const b of g?.buckets ?? []) {
      const id = String(b?.id ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
      const left = b?.remaining_fraction
      if (!id || typeof left !== 'number' || !Number.isFinite(left) || `agy-${id}-left` in signals) continue
      const p = `agy-${id}-`
      signals[`${p}left`] = String(Math.min(1, Math.max(0, left)))
      if (b.reset_time) signals[`${p}reset`] = b.reset_time
      if (b.window) signals[`${p}window`] = b.window
      if (g.name) signals[`${p}group`] = g.name
      // Groups in agy's order, each with its 5-hour limit first, as Claude's are.
      signals[`${p}rank`] = String(gi * 10 + (b.window === '5h' ? 0 : b.window === 'weekly' ? 1 : 2))
      found++
    }
  }
  if (!found) throw new Error('agy reported no quota')
  return signals
}

/** The last `Error:` line agy printed, or its last line. */
export function agyError(stderr: string, code: number | null) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean)
  const line = lines.findLast((l) => /^error:/i.test(l)) ?? lines.at(-1)
  return line ? line.replace(/^error:\s*/i, '').slice(0, 300) : `agy exited with code ${code}`
}

const executable = (file: string) => {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/** agy on PATH, else where its installer puts it (a service's PATH often lacks ~/.local/bin). CPA_CONSOLE_AGY names another place. */
export function findAgy() {
  const set = process.env.CPA_CONSOLE_AGY?.trim()
  if (set) return executable(set) ? set : undefined
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), path.join(os.homedir(), '.local', 'bin')]
  return dirs.map((d) => path.join(d, 'agy')).find(executable)
}

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

const AGY_HOMES = () => path.join(paths.data, 'agy')
const homeOf = (name: string) => path.join(AGY_HOMES(), hash(name).slice(0, 16))

/** CPA's access token has expired: agy isn't run until CPA refreshes it, which isn't a failure. */
class TokenExpired extends Error {}

/** How long CPA's access token must still be good for agy to be given it. */
const TOKEN_MARGIN_MS = 60_000

/**
 * The account's own agy home, holding its CPA access token in agy's format, without the refresh
 * token, so agy can never refresh or rotate CPA's sign-in.
 */
function prepareHome(name: string, auth: Record<string, unknown>, now: number) {
  const access = auth.access_token
  if (typeof access !== 'string' || !access) throw new Error('its sign-in has no access token to give agy')
  const expiry = typeof auth.expired === 'string' ? Date.parse(auth.expired) : NaN
  if (!(expiry - now > TOKEN_MARGIN_MS)) throw new TokenExpired("waiting for CLIProxyAPI to refresh this account's sign-in")
  const home = homeOf(name)
  const dir = path.join(home, '.gemini', 'antigravity-cli')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(home, 0o700)
  const token = {
    token: { access_token: access, token_type: 'Bearer', expiry: new Date(expiry).toISOString() },
    auth_method: 'consumer',
    id_token_email: typeof auth.email === 'string' ? auth.email : '',
  }
  fs.writeFileSync(path.join(dir, 'antigravity-oauth-token'), JSON.stringify(token), { mode: 0o600 })
  return home
}

/** Deletes the agy homes of accounts CPA no longer lists, with the access tokens they hold. */
function removeHomes(listed: ListedCredential[]) {
  const keep = new Set(listed.map((f) => path.basename(homeOf(f.name))))
  let dirs: string[] = []
  try {
    dirs = fs.readdirSync(AGY_HOMES())
  } catch {
    return
  }
  for (const d of dirs) if (/^[0-9a-f]{16}$/.test(d) && !keep.has(d)) fs.rmSync(path.join(AGY_HOMES(), d), { recursive: true, force: true })
}

/** Runs `agy usage --json` with `home` as its home, nothing else of this machine's environment but PATH and the locale. */
function runUsage(bin: string, home: string) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    XDG_RUNTIME_DIR: path.join(home, 'run'),
    // No keychain: the session bus would hand agy the person's own login instead of this account's.
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(home, 'no-bus')}`,
  }
  for (const k of ['LANG', 'LC_ALL']) if (process.env[k]) env[k] = process.env[k]!
  return new Promise<string>((resolve, reject) => {
    // Its own process group, so a timeout kills whatever it started too.
    const child = spawn(bin, ['usage', '--json'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => (stdout = (stdout + d).slice(-1_000_000)))
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d).slice(-20_000)))
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
      reject(new Error(`agy didn't answer within ${TIMEOUT_MS / 1000} seconds`))
    }, TIMEOUT_MS)
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`could not run agy: ${err.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(agyError(stderr, code)))
    })
  })
}

export interface AgyAccount {
  checkedAt: number
  /** The last successful read: the observed_at of the reading it stored. */
  okAt?: number
  /** Why the last read failed. */
  error?: string
  failures: number
}

/** Whether agy can be run here: `unsupported` off Linux (see above), `missing` when it isn't installed. */
type AgyState = 'ready' | 'missing' | 'unsupported'

const accounts = new Map<string, AgyAccount>()
let state: AgyState = process.platform === 'linux' ? 'ready' : 'unsupported'

/** What the Overview says about each Antigravity account's quota, by credential file name. */
export function agyStatus() {
  return { state, interval: INTERVAL_MS, accounts: Object.fromEntries([...accounts].map(([name, { failures: _, ...a }]) => [name, a])) }
}

/** Reads one account's quota through agy and stores it as the account's limit reading. */
export async function readAccount(f: ListedCredential, bin: string, now = Date.now()) {
  const prev = accounts.get(f.name)
  try {
    const home = prepareHome(f.name, await credentialFile(f.name), now)
    const signals = agySignals(await runUsage(bin, home))
    const at = Date.now()
    saveReading(f.name, at, signals)
    // Kept over time too, as CPA's readings are: the Overview's chart of limits going down.
    recordLimitReading(f.name, 'antigravity', { observed_at: new Date(at).toISOString(), signals })
    accounts.set(f.name, { checkedAt: now, okAt: at, failures: 0 })
  } catch (err) {
    // An expired token is tried again at the usual interval, not backed off.
    const failures = err instanceof TokenExpired ? 0 : (prev?.failures ?? 0) + 1
    accounts.set(f.name, { checkedAt: now, okAt: prev?.okAt, error: (err as Error).message, failures })
  }
}

/** Reads the Antigravity account whose quota is the most out of date, if one is due. */
export async function readNext(now = Date.now()) {
  if (state === 'unsupported') return
  const res = await management('/credentials')
  if (!res?.ok) return
  const { files } = (await res.json()) as { files?: ListedCredential[] }
  const all = (files ?? []).filter((f) => f.provider === 'antigravity')
  removeHomes(all)
  const listed = all.filter((f) => !f.disabled)
  for (const name of accounts.keys()) if (!listed.some((f) => f.name === name)) accounts.delete(name)
  if (!listed.length) return
  const bin = findAgy()
  state = bin ? 'ready' : 'missing'
  if (!bin) return
  const due = listed
    .map((f) => ({ f, a: accounts.get(f.name) }))
    .filter(({ a }) => !a || now - a.checkedAt >= (a.failures ? backoff(a.failures - 1) : INTERVAL_MS))
    .sort((x, y) => (x.a?.checkedAt ?? 0) - (y.a?.checkedAt ?? 0))[0]
  if (due) await readAccount(due.f, bin, now)
}

export function startAgyQuota() {
  if (state === 'unsupported') return
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      await readNext()
    } catch {
      // CPA restarting or busy: try again on the next tick.
    } finally {
      busy = false
    }
  }
  void tick()
  setInterval(tick, TICK_MS).unref()
}

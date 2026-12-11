import fs from 'node:fs'
import path from 'node:path'
import { readCpaConfig } from './cpa-config.ts'
import { env, paths } from './env.ts'
import { excludedModels } from './fable.ts'
import type { ListedCredential } from './limits.ts'
import { credentialFile, management, patchCredential } from './management.ts'
import { readState, updateState } from './state.ts'
import { db } from './usage.ts'

/**
 * Mythos access: Claude accounts in Anthropic's Cyber Verification Program can use the Mythos
 * models, which CPA's official model catalog doesn't list. While at least one Claude account has
 * Mythos access turned on here:
 *
 * - the console keeps `<dataDir>/models.json`: CPA's official catalog with the Mythos models added
 *   (the same capabilities as Fable), fetched again every few hours, and points CPA's
 *   `models.catalog` at it. Only when that setting is empty or already the console's: a catalog the
 *   user set is left alone (mythosStatus reports it). A failed fetch keeps the last file, so CPA
 *   never loses models; CPA re-reads the file on its own schedule (every 3 hours).
 * - every other Claude OAuth account gets `claude-mythos-*` added to its `excluded_models`, so CPA
 *   never routes a Mythos request to an account without access. The console tracks what it added,
 *   so it removes exactly that: never the user's own exclusions or the Fable reserve's.
 *
 * With none on, the console removes the exclusions it added and clears `models.catalog` if it is
 * still the console's.
 */

/** CPA matches `*` anywhere in a pattern, case-insensitively, against the account's model ids. */
export const MYTHOS_PATTERN = 'claude-mythos-*'

/** CPA's official catalog (internal/registry/model_updater.go, modelsURLs), tried in order. */
const OFFICIAL_URLS = ['https://raw.githubusercontent.com/router-for-me/models/refs/heads/main/models.json', 'https://models.router-for.me/models.json']
/** CPA's own refresh interval for catalogs (ModelsRefreshInterval). */
const REFRESH_MS = 3 * 3_600_000
/** After a failed fetch, the next try. */
const RETRY_MS = 5 * 60_000
/** CPA's own size limit for a catalog. */
const MAX_BYTES = 8 << 20
const FETCH_TIMEOUT_MS = 20_000

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

/** The Mythos models, as CPA's catalog lists Claude Fable 5 (1M context, 128k output, adaptive thinking). */
export const MYTHOS_MODELS = [
  ['claude-mythos-5', 'Claude Mythos 5'],
  ['claude-mythos-5-1', 'Claude Mythos 5.1'],
  ['claude-mythos-5-2', 'Claude Mythos 5.2'],
].map(([id, display_name]) => ({
  id,
  object: 'model',
  created: 1781049600,
  owned_by: 'anthropic',
  type: 'claude',
  display_name,
  description: `${display_name}, for Claude accounts in Anthropic's Cyber Verification Program`,
  context_length: 1_000_000,
  max_completion_tokens: 128_000,
  thinking: { min: 1024, max: 128_000, zero_allowed: true, levels: LEVELS },
  supportedInputModalities: ['text', 'image'],
  supportedOutputModalities: ['text'],
}))

type Catalog = Record<string, unknown> & { claude?: { id: string }[] }

/**
 * CPA's checks on a catalog (validateModelsCatalog): every section a list of models with an id, no
 * id twice in a section. A catalog CPA would reject is never written.
 */
function validate(raw: unknown): asserts raw is Catalog {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a model catalog')
  if (!Array.isArray((raw as Catalog).claude) || !(raw as Catalog).claude!.length) throw new Error('the catalog has no Claude models')
  for (const [section, models] of Object.entries(raw)) {
    if (!Array.isArray(models)) continue
    const seen = new Set<string>()
    for (const m of models as unknown[]) {
      const id = typeof (m as { id?: unknown } | null)?.id === 'string' ? (m as { id: string }).id.trim() : ''
      if (!id) throw new Error(`${section} has a model without an id`)
      if (seen.has(id)) throw new Error(`${section} lists ${id} twice`)
      seen.add(id)
    }
  }
}

/** CPA's catalog with the Mythos models added to its Claude section, after Fable; those it already lists are kept as they are. */
export function mergeMythos(upstream: unknown): Catalog {
  validate(upstream)
  const claude = upstream.claude!
  const have = new Set(claude.map((m) => m.id.trim().toLowerCase()))
  const missing = MYTHOS_MODELS.filter((m) => !have.has(m.id))
  const fable = claude.findLastIndex((m) => m.id.toLowerCase().startsWith('claude-fable-'))
  const at = fable === -1 ? claude.length : fable + 1
  return { ...upstream, claude: [...claude.slice(0, at), ...missing, ...claude.slice(at)] }
}

// --- The catalog file ----------------------------------------------------------------------------

const catalog = {
  /** The last successful refresh (ms); a file from before a restart counts from its mtime. */
  fetchedAt: 0,
  /** The last refresh attempt (ms). */
  triedAt: 0,
  error: undefined as string | undefined,
  refreshing: undefined as Promise<void> | undefined,
}

function fileTime() {
  try {
    return fs.statSync(paths.catalog).mtimeMs
  } catch {
    return 0
  }
}

/** Writes the file whole or not at all: CPA may read it at any moment. */
function writeAtomic(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, text, { mode: 0o644 })
  fs.renameSync(tmp, file)
}

async function download(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (text.length > MAX_BYTES) throw new Error('too large')
  return JSON.parse(text) as unknown
}

/** Fetches CPA's official catalog and writes it with the Mythos models. On failure the last file stays. */
export async function refreshCatalog(now = Date.now()) {
  catalog.triedAt = now
  const urls = env.modelsUrls?.length ? env.modelsUrls : OFFICIAL_URLS
  const errors: string[] = []
  for (const url of urls) {
    try {
      const merged = mergeMythos(await download(url))
      writeAtomic(paths.catalog, `${JSON.stringify(merged, null, 2)}\n`)
      catalog.fetchedAt = now
      catalog.error = undefined
      return
    } catch (err) {
      errors.push((err as Error).message)
    }
  }
  catalog.error = `Could not download CLIProxyAPI's model list (${errors.join('; ')})`
  throw new Error(catalog.error)
}

/** Refreshes the catalog when it is missing or older than REFRESH_MS. `wait` waits for it; otherwise it runs in the background. */
export async function ensureCatalog(now = Date.now(), wait = false) {
  if (!catalog.fetchedAt) catalog.fetchedAt = fileTime()
  const exists = fs.existsSync(paths.catalog)
  const due = !exists || now - catalog.fetchedAt >= REFRESH_MS
  const retry = !catalog.error || now - catalog.triedAt >= RETRY_MS || wait
  if (due && retry && !catalog.refreshing) {
    catalog.refreshing = refreshCatalog(now)
      .catch(() => {
        if (!loggedError) console.error(`Mythos access: ${catalog.error}; keeping the last model list`)
        loggedError = true
      })
      .finally(() => {
        catalog.refreshing = undefined
        if (!catalog.error) loggedError = false
      })
  }
  if (wait && catalog.refreshing) await catalog.refreshing
}
let loggedError = false

const managedPath = () => path.resolve(paths.catalog)
/** Whether CPA's models.catalog is the console's file. */
const isManaged = (source: string) => !!source && path.isAbsolute(source) && path.resolve(source) === managedPath()

async function setCatalogSource(value: string) {
  // A PATCH of the one key: CPA creates `models` if it is missing and keeps the rest of config.yaml.
  const res = await management('/config/models', { method: 'PATCH', body: { catalog: value } })
  if (!res?.ok) throw new Error(`could not set models.catalog${res ? ` (HTTP ${res.status})` : ''}`)
  console.log(value ? `Mythos access: CLIProxyAPI's model list is now ${value}` : "Mythos access: CLIProxyAPI's model list is its default again")
}

/** Points models.catalog at the console's file, or clears it, only where it is empty or already the console's. */
async function pointCatalog(on: boolean) {
  const cfg = readCpaConfig()
  if (!cfg) return
  if (on) {
    if (!cfg.modelsCatalog && fs.existsSync(paths.catalog)) await setCatalogSource(managedPath())
  } else if (isManaged(cfg.modelsCatalog)) await setCatalogSource('')
}

// --- Exclusions ----------------------------------------------------------------------------------

db.exec(`CREATE TABLE IF NOT EXISTS mythos_exclusion (
  name TEXT PRIMARY KEY,
  pending INTEGER NOT NULL DEFAULT 0
)`)

interface Exclusion {
  name: string
  /** Asked CPA to add the pattern but not yet seen it in the file. */
  pending: boolean
}

const exclusions = () =>
  new Map(
    (db.prepare('SELECT name, pending FROM mythos_exclusion').all() as { name: string; pending: number }[]).map((r) => [r.name, { name: r.name, pending: !!r.pending }]),
  )
const save = db.prepare('INSERT INTO mythos_exclusion (name, pending) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET pending = excluded.pending')
const saveExclusion = (e: Exclusion) => save.run(e.name, e.pending ? 1 : 0)
const remove = db.prepare('DELETE FROM mythos_exclusion WHERE name = ?')

/** What the console added to an account's excluded_models for Mythos, so a copy of its fields can leave it out. */
export const mythosAdded = (name: string) => (exclusions().has(name) ? [MYTHOS_PATTERN] : [])

/** Accounts with Mythos access, by file name. */
export const mythosAccounts = () => readState().mythos ?? []

/** Claude accounts signed in with OAuth: Mythos access is per subscription, so API keys are left alone. */
export const isClaudeOAuth = (f: Pick<ListedCredential, 'provider' | 'account_type'>) => f.provider === 'claude' && f.account_type !== 'api_key'

/**
 * Each account's file modtime when it was last seen as it should be, so files are only read again
 * once they change (a new sign-in, an edit by hand).
 */
const verified = new Map<string, string>()
/** Accounts whose last update failed, so a failure that repeats every tick is logged once. */
const failing = new Set<string>()

/** The poll and the toggle each read and write excluded_models, so they take turns. */
let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

/** Brings the catalog and every Claude account's Mythos exclusion in line with the accounts that have access. `files` is CPA's full list. */
export function applyMythos(files: ListedCredential[], now = Date.now()) {
  return exclusive(async () => {
    const enabled = new Set(mythosAccounts())
    const claude = files.filter(isClaudeOAuth)
    const on = claude.some((f) => enabled.has(f.name))
    if (on) void ensureCatalog(now)
    const tracked = exclusions()
    for (const f of claude) {
      try {
        await applyOne(f, on && !enabled.has(f.name), tracked.get(f.name))
        failing.delete(f.name)
      } catch (err) {
        if (!failing.has(f.name)) console.error(`Mythos access: ${(err as Error).message}`)
        failing.add(f.name)
      }
    }
    try {
      await pointCatalog(on)
      failing.delete('*')
    } catch (err) {
      if (!failing.has('*')) console.error(`Mythos access: ${(err as Error).message}`)
      failing.add('*')
    }
  })
}

async function applyOne(f: ListedCredential, want: boolean, held: Exclusion | undefined) {
  const stamp = f.modtime ?? ''
  if (want) {
    if (!held?.pending && verified.get(f.name) === stamp) return
    const current = excludedModels(await credentialFile(f.name))
    if (current.some((m) => m.toLowerCase() === MYTHOS_PATTERN)) {
      // Ours (a write CPA reported as failed went through), or the user's own: left as it is.
      if (held?.pending) saveExclusion({ name: f.name, pending: false })
      verified.set(f.name, stamp)
      return
    }
    // Saved first, so a write CPA applies but reports as failed is still ours.
    saveExclusion({ name: f.name, pending: true })
    await patchCredential(f.name, { excluded_models: [...current, MYTHOS_PATTERN] })
    saveExclusion({ name: f.name, pending: false })
    // The write changes the file: checked once more at its new modtime.
    verified.delete(f.name)
    console.log(`Mythos access: excluded the Mythos models on ${f.name}`)
    return
  }
  verified.delete(f.name)
  if (!held) return
  const current = excludedModels(await credentialFile(f.name))
  const next = current.filter((m) => m.toLowerCase() !== MYTHOS_PATTERN)
  if (next.length !== current.length) {
    await patchCredential(f.name, { excluded_models: next.length ? next : null })
    console.log(`Mythos access: allowed the Mythos models on ${f.name}`)
  }
  remove.run(f.name)
}

async function listCredentials() {
  const res = await management('/credentials')
  if (!res?.ok) throw new Error(`could not list credentials${res ? ` (HTTP ${res.status})` : ''}`)
  return ((await res.json()) as { files?: ListedCredential[] }).files ?? []
}

/** Turns Mythos access on or off for a Claude OAuth account, and applies it at once. */
export async function setMythos(name: string, on: boolean) {
  const files = await listCredentials()
  const f = files.find((x) => x.name === name)
  if (!f || !isClaudeOAuth(f)) throw new Error(`${name} is not a Claude account signed in with OAuth`)
  const accounts = mythosAccounts().filter((n) => n !== name)
  updateState({ mythos: on ? [...accounts, name] : accounts })
  // The first account on waits for the catalog, so CPA is pointed at it right away.
  if (on) await ensureCatalog(Date.now(), true)
  await applyMythos(files)
  return mythosStatus()
}

export interface MythosStatus {
  /** Accounts with Mythos access, by file name. */
  accounts: string[]
  /** Accounts the console excluded the Mythos models on. */
  excluded: string[]
  models: string[]
  catalog: {
    /** The console's catalog file. */
    path: string
    /** CPA's models.catalog points at it. */
    managed: boolean
    /** models.catalog the user set to something else, which the console leaves alone: Mythos isn't in CPA's model list then. */
    custom?: string
    /** When the file was last written (ms). */
    updatedAt?: number
    /** Why the last refresh failed; the last file stays. */
    error?: string
  }
}

export function mythosStatus(): MythosStatus {
  const source = readCpaConfig()?.modelsCatalog ?? ''
  const updatedAt = Math.round(fileTime()) || undefined
  return {
    accounts: mythosAccounts(),
    excluded: [...exclusions().keys()],
    models: MYTHOS_MODELS.map((m) => m.id),
    catalog: {
      path: managedPath(),
      managed: isManaged(source),
      ...(source && !isManaged(source) ? { custom: source } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(catalog.error ? { error: catalog.error } : {}),
    },
  }
}

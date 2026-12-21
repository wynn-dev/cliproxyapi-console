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
 * Managed model catalog and Mythos access:
 *
 * - While ahead-of-upstream models (EXTRA_MODELS) are defined or at least one Claude account has
 *   Mythos access turned on, the console keeps `<dataDir>/models.json`: CPA's official catalog with
 *   any missing ahead-of-upstream entries (and, when Mythos is on, the Mythos models) merged in,
 *   fetched again every few hours, and points CPA's `models.catalog` at it. Only when that setting
 *   is empty or already the console's: a catalog the user set is left alone (mythosStatus reports
 *   it). A failed fetch keeps the last file, so CPA never loses models; when the file is rewritten
 *   while CPA already points at it, the console nudges CPA to reload it right away.
 * - While at least one Claude account has Mythos access turned on (for accounts in Anthropic's
 *   Cyber Verification Program), every other Claude OAuth account gets `claude-mythos-*` added to
 *   its `excluded_models`, so CPA never routes a Mythos request to an account without access. The
 *   console tracks what it added, so it removes exactly that: never the user's own exclusions or
 *   the Fable reserve's. With none on, the console drops the Mythos models from the catalog and
 *   removes the exclusions it added (clearing `models.catalog` too if no extras remain).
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

const CODEX_TIERS = ['codex-free', 'codex-team', 'codex-plus', 'codex-pro'] as const

export interface ExtraModel {
  id: string
  display_name: string
  /** Existing model in the same section whose specs are copied; skipped where absent. */
  copyFrom: string
  /** Catalog sections to add it to when upstream doesn't already list `id`. */
  sections: readonly string[]
  version?: string
  description?: string
}

/**
 * Models known ahead of CPA's official catalog. Each is added only to sections that list
 * `copyFrom` and don't already list `id`; once upstream lists `id`, upstream's entry wins and ours
 * drops out automatically.
 */
export const EXTRA_MODELS: readonly ExtraModel[] = [
  { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', copyFrom: 'claude-opus-5-5', sections: ['claude'] },
  { id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6', copyFrom: 'claude-sonnet-5-5', sections: ['claude'] },
  {
    id: 'gpt-6.3-astra',
    display_name: 'GPT 6.3 Astra',
    version: 'gpt-6.3',
    description: 'GPT-6.3 Astra is our most capable model for your hardest projects, from start to finish.',
    copyFrom: 'gpt-6.2-astra',
    sections: CODEX_TIERS,
  },
]

type ModelEntry = Record<string, unknown> & { id: string }
type Catalog = Record<string, unknown> & { claude?: ModelEntry[] }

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

/**
 * CPA's catalog with ahead-of-upstream models (and, when `mythos` is on, the Mythos models) added.
 * Any model upstream already lists is kept as it is, so extras drop out once upstream adds them.
 */
export function mergeCatalog(upstream: unknown, { mythos = true } = {}): Catalog {
  validate(upstream)
  const merged: Catalog = { ...upstream }
  if (mythos) {
    const claude = upstream.claude!
    const have = new Set(claude.map((m) => m.id.trim().toLowerCase()))
    const missing = MYTHOS_MODELS.filter((m) => !have.has(m.id.toLowerCase()))
    const fable = claude.findLastIndex((m) => m.id.toLowerCase().startsWith('claude-fable-'))
    const at = fable === -1 ? claude.length : fable + 1
    merged.claude = [...claude.slice(0, at), ...missing, ...claude.slice(at)]
  }
  for (const extra of EXTRA_MODELS) {
    const wantId = extra.id.toLowerCase()
    const baseId = extra.copyFrom.toLowerCase()
    for (const section of extra.sections) {
      const list = merged[section]
      if (!Array.isArray(list)) continue
      const models = list as ModelEntry[]
      if (models.some((m) => m.id.trim().toLowerCase() === wantId)) continue
      const at = models.findIndex((m) => m.id.trim().toLowerCase() === baseId)
      if (at === -1) continue
      const base = models[at]
      const added: ModelEntry = {
        ...structuredClone(base),
        id: extra.id,
        display_name: extra.display_name,
        ...(extra.version && 'version' in base ? { version: extra.version } : {}),
        ...(extra.description && 'description' in base ? { description: extra.description } : {}),
      }
      const insertAt = section === 'claude' ? at + 1 : at
      merged[section] = [...models.slice(0, insertAt), added, ...models.slice(insertAt)]
    }
  }
  return merged
}

// --- The catalog file ----------------------------------------------------------------------------

const MYTHOS_DESCRIPTIONS = new Map(MYTHOS_MODELS.map((m) => [m.id.toLowerCase(), m.description]))
const isInjectedMythos = (m: ModelEntry) => typeof m.description === 'string' && MYTHOS_DESCRIPTIONS.get(m.id.trim().toLowerCase()) === m.description

const catalog = {
  /** The last successful refresh (ms); a file from before a restart counts from its mtime. */
  fetchedAt: 0,
  /** Whether the file last written in this process included Mythos; undefined until checked or written. */
  withMythos: undefined as boolean | undefined,
  /** Last upstream catalog downloaded in this process, so toggling Mythos works without hitting GitHub. */
  lastUpstream: undefined as unknown,
  /** The last refresh attempt (ms). */
  triedAt: 0,
  error: undefined as string | undefined,
  refreshing: undefined as Promise<void> | undefined,
  /** Whether the in-flight refresh will write Mythos models into the catalog. */
  refreshingMythos: undefined as boolean | undefined,
}

function fileTime() {
  try {
    return fs.statSync(paths.catalog).mtimeMs
  } catch {
    return 0
  }
}

/** Whether the on-disk catalog currently contains our injected Mythos entries (or cannot be verified). */
function fileHasOurMythos() {
  if (!fs.existsSync(paths.catalog)) return false
  try {
    const doc = JSON.parse(fs.readFileSync(paths.catalog, 'utf8')) as unknown
    validate(doc)
    return doc.claude!.some(isInjectedMythos)
  } catch {
    return true
  }
}

/** Whether a catalog file from before this process started is missing our extras or disagrees with `includeMythos`. */
function fileNeedsRefresh(includeMythos: boolean) {
  try {
    const doc = JSON.parse(fs.readFileSync(paths.catalog, 'utf8')) as unknown
    validate(doc)
    const claudeIds = new Set(doc.claude!.map((m) => m.id.trim().toLowerCase()))
    const hasAllMythos = MYTHOS_MODELS.every((m) => claudeIds.has(m.id.toLowerCase()))
    if (includeMythos ? !hasAllMythos : doc.claude!.some(isInjectedMythos)) return true
    for (const extra of EXTRA_MODELS) {
      const wantId = extra.id.toLowerCase()
      const baseId = extra.copyFrom.toLowerCase()
      for (const section of extra.sections) {
        const list = doc[section]
        if (!Array.isArray(list)) continue
        const ids = new Set((list as ModelEntry[]).map((m) => m.id.trim().toLowerCase()))
        if (ids.has(baseId) && !ids.has(wantId)) return true
      }
    }
    return false
  } catch {
    return true
  }
}

/** Writes the file whole or not at all: CPA may read it at any moment. */
function writeAtomic(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, text, { mode: 0o644 })
  fs.renameSync(tmp, file)
}

async function writeCatalog(merged: Catalog, includeMythos: boolean) {
  writeAtomic(paths.catalog, `${JSON.stringify(merged, null, 2)}\n`)
  catalog.withMythos = includeMythos
  // CPA only re-reads a local models.catalog every 3 hours on its own; nudge it when it already points here.
  if (isManaged(readCpaConfig()?.modelsCatalog ?? '')) {
    await management('/models/refresh', { method: 'POST' }).catch(() => {})
  }
}

/** Rebuilds the catalog file locally (from the last upstream copy or on-disk file) without hitting GitHub. */
async function rewriteLocal(includeMythos: boolean) {
  let base: unknown = catalog.lastUpstream
  if (base === undefined) {
    try {
      const doc = JSON.parse(fs.readFileSync(paths.catalog, 'utf8')) as unknown
      validate(doc)
      base = includeMythos ? doc : { ...doc, claude: doc.claude!.filter((m) => !isInjectedMythos(m)) }
    } catch {
      return false
    }
  }
  await writeCatalog(mergeCatalog(base, { mythos: includeMythos }), includeMythos)
  return true
}

async function download(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (text.length > MAX_BYTES) throw new Error('too large')
  return JSON.parse(text) as unknown
}

/** Fetches CPA's official catalog and writes the merged copy. On failure the last file stays. */
export async function refreshCatalog(now = Date.now(), includeMythos = true) {
  catalog.triedAt = now
  const urls = env.modelsUrls?.length ? env.modelsUrls : OFFICIAL_URLS
  const errors: string[] = []
  for (const url of urls) {
    try {
      const raw = await download(url)
      const merged = mergeCatalog(raw, { mythos: includeMythos })
      catalog.lastUpstream = raw
      catalog.fetchedAt = now
      catalog.error = undefined
      await writeCatalog(merged, includeMythos)
      return
    } catch (err) {
      errors.push((err as Error).message)
    }
  }
  catalog.error = `Could not download CLIProxyAPI's model list (${errors.join('; ')})`
  throw new Error(catalog.error)
}

/** Refreshes the catalog when it is missing, stale, or disagrees with `includeMythos`. `wait` waits for it; otherwise it runs in the background. */
export async function ensureCatalog(now = Date.now(), wait = false, includeMythos = true) {
  if (wait && catalog.refreshing) await catalog.refreshing
  if (!catalog.fetchedAt) catalog.fetchedAt = fileTime()
  const exists = fs.existsSync(paths.catalog)
  let wrongMode = false
  if (catalog.withMythos !== undefined) wrongMode = catalog.withMythos !== includeMythos
  else if (exists) {
    wrongMode = fileNeedsRefresh(includeMythos)
    if (!wrongMode) catalog.withMythos = includeMythos
  }
  const stale = !exists || now - catalog.fetchedAt >= REFRESH_MS
  // Drop Mythos locally before any network fetch, and handle non-stale toggles locally without hitting GitHub.
  if (wrongMode && !catalog.refreshing && (!stale || !includeMythos)) {
    if (await rewriteLocal(includeMythos)) {
      wrongMode = false
      if (!stale) return
    }
  }
  const due = stale || wrongMode
  const retry = !catalog.error || now - catalog.triedAt >= RETRY_MS || wait
  if (due && retry && !catalog.refreshing) {
    catalog.refreshingMythos = includeMythos
    catalog.refreshing = refreshCatalog(now, includeMythos)
      .catch(() => {
        if (!loggedError) console.error(`Model catalog: ${catalog.error}; keeping the last model list`)
        loggedError = true
      })
      .finally(() => {
        catalog.refreshing = undefined
        catalog.refreshingMythos = undefined
        if (!catalog.error) loggedError = false
      })
  }
  if (wait && catalog.refreshing) await catalog.refreshing
}
let loggedError = false

const managedPath = () => path.resolve(paths.catalog)
/** Whether CPA's models.catalog is the console's file. */
const isManaged = (source: string) => !!source && path.isAbsolute(source) && path.resolve(source) === managedPath()
/** Whether the user set models.catalog to something other than the console's file. */
const customCatalog = (source: string) => !!source && !isManaged(source)

async function setCatalogSource(value: string) {
  // A PATCH of the one key: CPA creates `models` if it is missing and keeps the rest of config.yaml.
  const res = await management('/config/models', { method: 'PATCH', body: { catalog: value } })
  if (!res?.ok) throw new Error(`could not set models.catalog${res ? ` (HTTP ${res.status})` : ''}`)
  console.log(value ? `Model catalog: CLIProxyAPI's model list is now ${value}` : "Model catalog: CLIProxyAPI's model list is its default again")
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
export function applyMythos(files: ListedCredential[], now = Date.now(), wait = false) {
  return exclusive(async () => {
    const enabled = new Set(mythosAccounts())
    const claude = files.filter(isClaudeOAuth)
    const on = claude.some((f) => enabled.has(f.name))
    const wantCatalog = on || EXTRA_MODELS.length > 0
    const custom = customCatalog(readCpaConfig()?.modelsCatalog ?? '')
    const syncExclusions = async () => {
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
    }
    const syncCatalog = async () => {
      if (wantCatalog && !custom) {
        // When Mythos is off, await the local drop-Mythos step even on the 5s poll so exclusions never clear first.
        if (wait || !on) await ensureCatalog(now, wait, on)
        else void ensureCatalog(now, false, on)
      }
      try {
        await pointCatalog(wantCatalog)
        failing.delete('*')
      } catch (err) {
        if (!failing.has('*')) console.error(`Model catalog: ${(err as Error).message}`)
        failing.add('*')
      }
    }
    // Exclude other Claude accounts before exposing Mythos in the catalog, and drop Mythos from the
    // catalog before removing those exclusions, so non-Mythos accounts never advertise Mythos.
    if (on) {
      await syncExclusions()
      await syncCatalog()
    } else {
      await syncCatalog()
      const stillHasMythos =
        isManaged(readCpaConfig()?.modelsCatalog ?? '') &&
        (catalog.refreshingMythos === true || catalog.withMythos === true || (catalog.withMythos === undefined && fileHasOurMythos()))
      if (!stillHasMythos) await syncExclusions()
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
  await applyMythos(files, Date.now(), true)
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

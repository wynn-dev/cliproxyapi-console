import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readCpaConfig } from './cpa-config.ts'
import { paths } from './env.ts'
import { credentialFile } from './management.ts'

/**
 * Prefix-isolated accounts. A credential's `prefix` exposes its models as `<prefix>/<model>`; with
 * CPA's routing.force-model-prefix on, unprefixed model names never reach it, so it only serves
 * clients that ask for its prefix. Such an account is outside the shared pool: its quota is not
 * headroom for everyone else, and it can't stand in when the shared accounts run out.
 *
 * CPA's credential list doesn't echo `prefix`, so it is read from the auth files themselves: only
 * that field, cached by the file's mtime. Auth files hold tokens, so nothing else of them is kept,
 * logged or returned.
 */

export interface Isolation {
  /** routing.force-model-prefix is on. */
  forceModelPrefix: boolean
  /** Each credential's prefix, by file name; only those that have one. */
  prefixes: Record<string, string>
}

/** Isolated iff force-model-prefix is on and the account has a non-blank prefix. */
export const isIsolated = (iso: Isolation | undefined, name: string) => !!iso?.forceModelPrefix && !!iso.prefixes[name]?.trim()

/** The names of the isolated accounts. */
export const isolatedNames = (iso: Isolation | undefined) =>
  new Set(iso?.forceModelPrefix ? Object.keys(iso.prefixes).filter((n) => isIsolated(iso, n)) : [])

/** Prefix per file name, and what it was read from: the file's mtime, or the listed modtime for one read through CPA. */
const cache = new Map<string, { stamp: string; prefix: string }>()

function authDir() {
  const dir = readCpaConfig()?.authDir
  if (!dir) return paths.auths
  const expanded = dir === '~' || dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(1)) : dir
  return path.isAbsolute(expanded) ? expanded : paths.auths
}

const prefixOf = (file: unknown) => {
  const p = (file as { prefix?: unknown } | null)?.prefix
  return typeof p === 'string' ? p.trim() : ''
}

/** Reads one file's prefix, from disk when it is there, otherwise through CPA (runtime-only or elsewhere). */
async function readPrefix(dir: string, f: { name: string; modtime?: string }) {
  // Only a plain file name: never a path out of the auth directory.
  if (path.basename(f.name) === f.name && f.name !== '.' && f.name !== '..') {
    const file = path.join(dir, f.name)
    let mtimeMs: number | undefined
    try {
      mtimeMs = fs.statSync(file).mtimeMs
    } catch {
      // Not on disk here: through CPA below.
    }
    if (mtimeMs !== undefined) {
      const stamp = `disk:${mtimeMs}`
      const hit = cache.get(f.name)
      if (hit?.stamp === stamp) return hit.prefix
      try {
        const prefix = prefixOf(JSON.parse(fs.readFileSync(file, 'utf8')))
        cache.set(f.name, { stamp, prefix })
        return prefix
      } catch {
        // Mid-write: the last prefix known, read again next time.
        return hit?.prefix ?? ''
      }
    }
  }
  const stamp = `api:${f.modtime ?? ''}`
  const hit = cache.get(f.name)
  if (hit?.stamp === stamp) return hit.prefix
  try {
    const prefix = prefixOf(await credentialFile(f.name))
    cache.set(f.name, { stamp, prefix })
    return prefix
  } catch {
    return hit?.prefix ?? ''
  }
}

/** Each listed credential's prefix, and whether CPA forces prefixes. */
export async function isolation(files: readonly { name: string; modtime?: string }[]): Promise<Isolation> {
  const dir = authDir()
  const prefixes: Record<string, string> = {}
  for (const f of files) {
    const prefix = await readPrefix(dir, f)
    if (prefix) prefixes[f.name] = prefix
  }
  const listed = new Set(files.map((f) => f.name))
  for (const name of cache.keys()) if (!listed.has(name)) cache.delete(name)
  last = { forceModelPrefix: readCpaConfig()?.forceModelPrefix ?? false, prefixes }
  return last
}

let last: Isolation | undefined

/** The isolation of the last pass, for readers that can't wait for one. */
export const lastIsolation = () => last

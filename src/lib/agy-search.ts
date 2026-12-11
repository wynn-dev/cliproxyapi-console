import type { ModelMapping, V8Config } from './types'

/**
 * agy's built-in web search calls gemini-3.1-flash-lite-preview, which Antigravity doesn't serve;
 * it serves web search on gemini-3.5-flash-lite. This alias, kept alongside the original model
 * (fork), lets the search reach it. server/cpa-config.ts writes the same entry into new configs.
 */
export const SEARCH_ALIAS = { name: 'gemini-3.5-flash-lite', alias: 'gemini-3.1-flash-lite-preview', fork: true } as const

const asList = (v: unknown): ModelMapping[] => (Array.isArray(v) ? v.filter((m) => m && typeof m === 'object') : [])

/** The config's Antigravity model aliases: oauth.model-alias from config-version 8, top-level oauth-model-alias before it. */
export function antigravityAliases(config: V8Config | undefined): ModelMapping[] {
  const v8 = config?.oauth?.['model-alias']?.antigravity
  return asList(v8 ?? config?.['oauth-model-alias']?.antigravity)
}

/**
 * The Antigravity alias list with the search alias added at the end, every other entry kept as is;
 * undefined when something already answers to gemini-3.1-flash-lite-preview (CPA matches aliases
 * case-insensitively).
 */
export function withSearchAlias(config: V8Config | undefined): ModelMapping[] | undefined {
  const list = antigravityAliases(config)
  const target = SEARCH_ALIAS.alias.toLowerCase()
  if (list.some((m) => String(m.alias ?? '').trim().toLowerCase() === target)) return undefined
  return [...list, { ...SEARCH_ALIAS }]
}

import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { consoleApi, mgmt } from './api'
import { fmtWhen } from './format'
import { hiddenByDefault, type LimitReading } from './limits'
import type { AgyStatus, ApiKeyGroup, ConsoleStatus, CredentialsList, Isolation, LimitChecks, LimitResetKind, MythosStatus, OrderStatus, ReleaseInfo, ReserveStatus, UsageFacets, UsageSummary, V8Config } from './types'

/** The Overview's gauge choice: gauges hidden by hand, and gauges hidden by default that were shown by hand. */
export interface GaugeChoice {
  hidden: string[]
  shown: string[]
}

export const queries = {
  status: () =>
    queryOptions({
      queryKey: ['console', 'status'],
      queryFn: () => consoleApi<ConsoleStatus>('/status'),
      refetchInterval: (q) => {
        const s = q.state.data
        const busy = s?.process.state === 'starting' || s?.process.state === 'stopping'
        const installing = s?.cpa.install && !['done', 'error'].includes(s.cpa.install.phase)
        return busy || installing ? 1000 : 5000
      },
    }),
  latestRelease: () =>
    queryOptions({
      queryKey: ['console', 'release'],
      queryFn: () => consoleApi<ReleaseInfo>('/release/latest'),
      staleTime: 30 * 60_000,
      retry: false,
    }),
  config: () =>
    queryOptions({
      queryKey: ['mgmt', 'config'],
      queryFn: () => mgmt<V8Config>('/config'),
    }),
  credentials: () =>
    queryOptions({
      queryKey: ['mgmt', 'credentials'],
      queryFn: () => mgmt<CredentialsList>('/credentials'),
      refetchInterval: 10_000,
    }),
  /** The console's own copy of each account's last limit reading, keyed by credential file name. */
  limits: () =>
    queryOptions({
      queryKey: ['console', 'limits'],
      queryFn: () => consoleApi<Record<string, LimitReading>>('/limits'),
      refetchInterval: 30_000,
    }),
  /** Accounts the account reserve holds back. The server updates it every 5 seconds; this keeps pace with credentials. */
  reserve: () =>
    queryOptions({
      queryKey: ['console', 'reserve'],
      queryFn: () => consoleApi<ReserveStatus>('/reserve'),
      refetchInterval: 10_000,
    }),
  /** Smart account order and where it put each account; updated with the reserve. */
  order: () =>
    queryOptions({
      queryKey: ['console', 'order'],
      queryFn: () => consoleApi<OrderStatus>('/order'),
      refetchInterval: 10_000,
    }),
  /**
   * Each credential's model prefix and whether CPA forces prefixes. Under the credentials key, so
   * credential and config writes (which invalidate ['mgmt']) refresh it.
   */
  isolation: () =>
    queryOptions({
      queryKey: ['mgmt', 'credentials', 'isolation'],
      queryFn: () => consoleApi<Isolation>('/isolation'),
      refetchInterval: 30_000,
    }),
  /** Mythos access per Claude account, and the model list the console keeps for CPA. */
  mythos: () =>
    queryOptions({
      queryKey: ['console', 'mythos'],
      queryFn: () => consoleApi<MythosStatus>('/mythos'),
    }),
  /** Limit checks for idle accounts: whether they are on, and each account's last check. */
  limitChecks: () =>
    queryOptions({
      queryKey: ['console', 'limit-checks'],
      queryFn: () => consoleApi<LimitChecks>('/limit-checks'),
      refetchInterval: 30_000,
    }),
  /** Antigravity quotas read through the Antigravity CLI: whether it can run, and each account's last read. */
  agy: () =>
    queryOptions({
      queryKey: ['console', 'agy'],
      queryFn: () => consoleApi<AgyStatus>('/agy'),
      refetchInterval: 30_000,
    }),
  /** Limit gauges the Overview leaves out, by gaugeKey. */
  gauges: () =>
    queryOptions({
      queryKey: ['console', 'gauges'],
      queryFn: () => consoleApi<GaugeChoice>('/gauges'),
    }),
  providerGroups: (provider: string) =>
    queryOptions({
      queryKey: ['mgmt', 'config', 'api-keys', provider],
      queryFn: async () => (await mgmt<ApiKeyGroup[] | null>(`/config/api-keys/${provider}`).catch(() => null)) ?? [],
    }),
}

/** Writes a config node (PUT replaces, PATCH merges) and refreshes everything derived from config. */
export function useConfigWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ path, value, method = 'PUT' }: { path: string; value: unknown; method?: 'PUT' | 'PATCH' | 'DELETE' }) =>
      mgmt(`/config${path}`, { method, body: method === 'DELETE' ? undefined : (value as object) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['mgmt'] })
      void qc.invalidateQueries({ queryKey: ['console', 'status'] })
    },
    onError: (err) => toast.error('Could not save', { description: err.message }),
  })
}

/** Sets the account reserve's percentages. */
export function useReserveWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (limits: Partial<ReserveStatus['limits']>) => consoleApi<ReserveStatus>('/reserve', { method: 'PUT', body: limits }),
    // A refetch already in flight would overwrite the saved limits with the old ones.
    onMutate: () => qc.cancelQueries({ queryKey: queries.reserve().queryKey }),
    onSuccess: (status) => qc.setQueryData(queries.reserve().queryKey, status),
    onError: (err) => toast.error('Could not save', { description: err.message }),
  })
}

/** Turns smart account order on or off. */
export function useOrderWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) => consoleApi<OrderStatus>('/order', { method: 'PUT', body: { enabled } }),
    onMutate: () => qc.cancelQueries({ queryKey: queries.order().queryKey }),
    onSuccess: (status) => qc.setQueryData(queries.order().queryKey, status),
    onError: (err) => toast.error('Could not save', { description: err.message }),
  })
}

/**
 * Shows or hides one of the Overview's limit gauges. Only that gauge is sent, so toggles in quick
 * succession each stick; each shows at once, and the saved list is read back once the last one is done.
 */
export function useGaugeToggle() {
  const qc = useQueryClient()
  const key = queries.gauges().queryKey
  const mutationKey = ['console', 'gauges', 'toggle']
  return useMutation({
    mutationKey,
    mutationFn: ({ gauge, shown }: { gauge: string; shown: boolean }) => consoleApi<GaugeChoice>('/gauges', { method: 'PATCH', body: { gauge, shown } }),
    onMutate: async ({ gauge, shown }) => {
      await qc.cancelQueries({ queryKey: key })
      qc.setQueryData(
        key,
        (d: GaugeChoice | undefined) =>
          d && {
            hidden: [...d.hidden.filter((g) => g !== gauge), ...(shown ? [] : [gauge])],
            shown: [...d.shown.filter((g) => g !== gauge), ...(shown && hiddenByDefault(gauge) ? [gauge] : [])],
          },
      )
    },
    onError: (err) => toast.error('Could not save', { description: err.message }),
    // An answer can arrive before an earlier one, so the list is only read back after the last.
    onSettled: () => (qc.isMutating({ mutationKey }) === 1 ? qc.invalidateQueries({ queryKey: key }) : undefined),
  })
}

/** Turns limit checks for idle accounts on or off. */
export function useLimitChecksWrite() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) => consoleApi<LimitChecks>('/limit-checks', { method: 'PUT', body: { enabled } }),
    onMutate: () => qc.cancelQueries({ queryKey: queries.limitChecks().queryKey }),
    onSuccess: (status) => qc.setQueryData(queries.limitChecks().queryKey, status),
    onError: (err) => toast.error('Could not save', { description: err.message }),
  })
}

/**
 * Uses a Claude account's limit reset, or one of its Fable resets, and says how it went. The
 * account's limits were read again by the time it answers.
 */
export function useLimitReset() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; kind: LimitResetKind }) =>
      consoleApi<{ ok: boolean; message: string; checks: LimitChecks }>('/limit-resets', { method: 'POST', body }),
    onSuccess: ({ ok, message, checks }, { name, kind }) => {
      qc.setQueryData(queries.limitChecks().queryKey, checks)
      void qc.invalidateQueries({ queryKey: queries.limits().queryKey })
      void qc.invalidateQueries({ queryKey: queries.reserve().queryKey })
      void qc.invalidateQueries({ queryKey: ['mgmt', 'credentials'] })
      const next = checks.resets[name]?.state === 'used' ? checks.resets[name].nextAvailableAt : undefined
      const left = checks.fableResets[name]?.state === 'available' ? checks.fableResets[name].left : undefined
      const description =
        kind === 'fable' ? (left ? `${left} Fable reset${left === 1 ? '' : 's'} left.` : undefined) : next ? `A reset is available again ${fmtWhen(next)}.` : undefined
      if (ok) toast.success(message, { description })
      else toast.error(message, { description })
    },
    onError: (err) => toast.error('Could not use the reset', { description: err.message }),
  })
}

export interface UsageParams {
  from: number
  to: number
  model?: string
  provider?: string
  authIndex?: string
  apiKey?: string
  status?: 'ok' | 'failed' | 'turned_away'
}

export const usageQueries = {
  summary: (p: UsageParams) =>
    queryOptions({
      queryKey: ['console', 'usage', 'summary', p],
      queryFn: () => consoleApi<UsageSummary>('/usage/summary', { query: { ...p, tz: new Date().getTimezoneOffset() } }),
      placeholderData: (prev) => prev,
      refetchInterval: 15_000,
    }),
  facets: (from: number, to: number) =>
    queryOptions({
      queryKey: ['console', 'usage', 'facets', from, to],
      queryFn: () => consoleApi<UsageFacets>('/usage/facets', { query: { from, to } }),
      placeholderData: (prev) => prev,
    }),
}

/** Maps auth_index → a human label, from OAuth credentials and config API keys. */
export function useCredentialLabels() {
  const creds = useQuery({ ...queries.credentials(), refetchInterval: false })
  const config = useQuery(queries.config())
  const map = new Map<string, { label: string; provider: string }>()
  for (const c of creds.data?.files ?? []) {
    map.set(c.auth_index, { label: c.email || c.label || c.name, provider: c.provider })
  }
  for (const [provider, groups] of Object.entries((config.data?.['api-keys'] ?? {}) as Record<string, ApiKeyGroup[]>)) {
    for (const g of groups ?? []) {
      if (g.auth_index) map.set(g.auth_index, { label: g.name || g['base-url'] || provider, provider })
      for (const k of g.keys ?? []) {
        if (k.auth_index) map.set(k.auth_index, { label: `${g.name || provider} · …${k['api-key'].slice(-4)}`, provider })
      }
    }
  }
  return map
}

/** Turns Mythos access on or off for a Claude account. */
export function useMythosToggle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: { name: string; enabled: boolean }) => consoleApi<MythosStatus>('/mythos', { method: 'PUT', body }),
    onSuccess: (status) => {
      qc.setQueryData(queries.mythos().queryKey, status)
      // The exclusions and models.catalog changed.
      void qc.invalidateQueries({ queryKey: ['mgmt'] })
    },
    onError: (err) => toast.error('Could not change Mythos access', { description: err.message }),
  })
}

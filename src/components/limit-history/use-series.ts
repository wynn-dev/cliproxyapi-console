import { queryOptions, useQuery } from '@tanstack/react-query'
import { consoleApi } from '@/lib/api'
import { useAccountNames } from '@/lib/insights'
import { limitSeries, type LimitSample, type LimitSeries } from '@/lib/limit-series'
import { gaugeKey, hiddenByDefault } from '@/lib/limits'
import { providerLabel } from '@/lib/providers'
import { queries } from '@/lib/queries'

const DAY = 86_400_000
/** Far enough back for the start of a running weekly window. */
const HISTORY_DAYS = 8

/** Limit history from `from` on, with each limit's last reading before it (for a window that started earlier). */
const historyQuery = (from: number) =>
  queryOptions({
    queryKey: ['console', 'limits', 'history', from],
    queryFn: () => consoleApi<LimitSample[]>('/limits/history', { query: { from, to: Date.now() + 3_600_000, previous: 1 } }),
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  })

const PROVIDER_ORDER = ['claude', 'codex', 'antigravity']
const rank = (p: string) => (PROVIDER_ORDER.includes(p) ? PROVIDER_ORDER.indexOf(p) : 9)

export interface Gauge {
  key: string
  provider: string
  label: string
  title: string
  series: LimitSeries[]
}

const gaugeTitle = (provider: string, label: string) => `${providerLabel(provider)} ${label.replace(/(^| · )5h$/, '$15-hour')}`

/** The empty tab for a limit with no readings, from its gaugeKey (`provider:label`). */
export function blankGauge(key: string): Gauge {
  const i = key.indexOf(':')
  const provider = key.slice(0, i)
  const label = key.slice(i + 1)
  return { key, provider, label, title: gaugeTitle(provider, label), series: [] }
}

/** History of every visible limit, by gauge (one provider's limit), in the Overview's order. */
export function useLimitSeries(now: number) {
  const credentials = useQuery(queries.credentials())
  // On the hour, so the range moves along without a new query per render.
  const from = Math.floor(now / 3_600_000) * 3_600_000 - HISTORY_DAYS * DAY
  const history = useQuery(historyQuery(from))
  const choice = useQuery(queries.gauges()).data
  const reserve = useQuery(queries.reserve()).data
  const name = useAccountNames()
  const files = (credentials.data?.files ?? []).filter((c) => !c.disabled || c.provider === 'claude')
  const providers = new Map(files.map((c) => [c.name, c.provider]))
  // Each account's place among its provider's: a tab shows one provider, so its lines take the first colors.
  const order = new Map<string, number>()
  const perProvider = new Map<string, number>()
  for (const c of [...files].sort((a, b) => rank(a.provider) - rank(b.provider) || (b.priority ?? 0) - (a.priority ?? 0) || a.name.localeCompare(b.name))) {
    const i = perProvider.get(c.provider) ?? 0
    order.set(c.name, i)
    perProvider.set(c.provider, i + 1)
  }
  const all = history.data ? limitSeries(history.data, providers, now, from) : []
  const hidden = (key: string) => choice?.hidden.includes(key) || (hiddenByDefault(key) && !choice?.shown.includes(key))
  const gauges = new Map<string, Gauge>()
  const labelRank = (l: string) => (l.endsWith('5h') ? 0 : l.endsWith('Weekly') ? 1 : 2) + (l.includes(' · ') ? 10 : 0)
  for (const s of [...all].sort((a, b) => rank(a.provider) - rank(b.provider) || labelRank(a.label) - labelRank(b.label) || order.get(a.name)! - order.get(b.name)!)) {
    const key = gaugeKey(s.provider, s.label)
    if (hidden(key)) continue
    const g = gauges.get(key) ?? { key, provider: s.provider, label: s.label, title: gaugeTitle(s.provider, s.label), series: [] }
    g.series.push(s)
    gauges.set(key, g)
  }
  const reserveOf = (label: string) => {
    const r = reserve?.limits
    if (!r) return 0
    return (label === '5h' ? r['5h'] : label === 'Weekly' ? r.weekly : label === 'Fable' ? r.fable : 0) / 100
  }
  return {
    loading: !history.data || !credentials.data,
    /** Every visible limit with readings, including ones whose windows all reset since (the chart tabs only those it's asked for). */
    gauges: [...gauges.values()],
    name,
    accountIndex: (name: string) => order.get(name) ?? 0,
    reserveOf,
  }
}

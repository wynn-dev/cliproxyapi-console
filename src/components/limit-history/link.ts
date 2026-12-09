/** What the chart shows when a link opens it: a limit (its gaugeKey) and, optionally, one account's line. */
export interface LimitChartRequest {
  gauge: string
  account?: string
}

const listeners = new Set<(r: LimitChartRequest) => void>()

/** Shows the Overview's chart on one limit, with that account's line picked out: where the account lines link to. */
export function showLimitChart(r: LimitChartRequest) {
  for (const show of listeners) show(r)
}

/** Called by the chart: `show` runs on each showLimitChart until the returned cleanup. */
export function onShowLimitChart(show: (r: LimitChartRequest) => void) {
  listeners.add(show)
  return () => void listeners.delete(show)
}

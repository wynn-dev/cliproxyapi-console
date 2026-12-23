import type { ShareSummary } from './types'

/**
 * What the wrapped images show beyond the summary itself, worked out in the browser from the hourly
 * series, so days, weekdays and hours are the viewer's own (DST included).
 */

/** Local hours of each part of the day; night wraps past midnight. */
const DAY_PARTS = [
  { range: '5 to 9 am', hours: [5, 6, 7, 8] },
  { range: '9 am to 5 pm', hours: [9, 10, 11, 12, 13, 14, 15, 16] },
  { range: '5 to 10 pm', hours: [17, 18, 19, 20, 21] },
  { range: '10 pm to 5 am', hours: [22, 23, 0, 1, 2, 3, 4] },
]

/** Calendar days from the day of `from` to the day of `t`, both local, DST or not. */
export function dayIndex(from: number, t: number) {
  const a = new Date(from)
  const b = new Date(t)
  return (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000
}

/** Day `i` of the wrapped, as a local date. */
export function dayDate(w: { from: number }, i: number) {
  const d = new Date(w.from)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + i)
}

/** `days` calendar days from the local midnight `from`: a month, or all time. */
export function deriveWrapped(s: ShareSummary, { from, days }: { from: number; days: number }) {
  const perDay = Array.from({ length: days }, () => 0)
  const byHour = Array.from({ length: 24 }, () => 0)
  // Monday first.
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  for (const h of s.hours) {
    const d = new Date(h.t)
    const day = dayIndex(from, h.t)
    if (day >= 0 && day < days) perDay[day] += h.tokens
    byHour[d.getHours()] += h.tokens
    grid[(d.getDay() + 6) % 7][d.getHours()] += h.tokens
  }
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  const total = sum(byHour)

  // The part of the day with the most tokens per hour, so the 8-hour day doesn't win by length.
  const parts = DAY_PARTS.map(({ range, hours }) => ({ range, hours: hours.length, tokens: sum(hours.map((h) => byHour[h])) }))
  const top = parts.reduce((a, b) => (b.tokens / b.hours > a.tokens / a.hours ? b : a))

  const first = new Date(from)
  const last = dayDate({ from }, days - 1)
  return {
    from,
    /** Calendar months the days touch, 1 for a month: what the plan cost over them is this many plan prices. */
    months: (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1,
    firstWeekday: (first.getDay() + 6) % 7,
    perDay,
    byHour,
    grid,
    activeDays: perDay.filter((n) => n > 0).length,
    dayPart: { range: top.range, share: total ? top.tokens / total : 0 },
    weekendShare: total ? (sum(grid[5]) + sum(grid[6])) / total : 0,
  }
}

export type Wrapped = ReturnType<typeof deriveWrapped>

import type { ShareSummary } from './types'

/**
 * What the wrapped images show beyond the summary itself, worked out in the browser from the hourly
 * series, so days, weekdays and hours are the viewer's own (DST included).
 */

/** "2026-09" → that month in the viewer's time zone, [from, to). */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number)
  return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), days: new Date(y, m, 0).getDate() }
}

/** How many days the month of `t` has. */
export const monthDays = (t: number) => new Date(new Date(t).getFullYear(), new Date(t).getMonth() + 1, 0).getDate()

/** The month before "2026-09", as "2026-08". */
function previousMonth(month: string) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 2, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export const monthName = (month: string) => new Date(`${month}-01T00:00`).toLocaleDateString('en', { month: 'long', year: 'numeric' })

/**
 * The two months "Month before" compares: `month` and the one before it, or for all time (no `month`) the
 * latest finished month that has one before it, else the current one. A month so far goes against the same
 * days of the month before, up to the same time, and both are named by those days.
 */
export function monthPair(months: string[], current: string | undefined, now: number, month?: string) {
  const pairs = months.filter((m) => months.includes(previousMonth(m)))
  const later = month ? pairs.find((m) => m === month) : (pairs.find((m) => m !== current) ?? pairs[0])
  if (!later) return
  const [a, b] = [monthRange(previousMonth(later)), monthRange(later)]
  if (later !== current) {
    const side = (m: string, { from, to, days }: typeof a) => ({ from, to, days, name: monthName(m).split(' ')[0], when: `in ${monthName(m).split(' ')[0]}` })
    return { title: monthName(later), before: side(previousMonth(later), a), now: side(later, b) }
  }
  const t = new Date(now)
  const first = new Date(a.from)
  const same = new Date(first.getFullYear(), first.getMonth(), t.getDate(), t.getHours(), t.getMinutes()).getTime()
  const side = (from: number, to: number, days: number) => {
    const name = `${new Date(from).toLocaleDateString('en', { month: 'short' })} 1${days > 1 ? `–${days}` : ''}`
    return { from, to, days, name, when: `on ${name}` }
  }
  return {
    title: `${monthName(later)} so far`,
    before: side(a.from, Math.min(same, a.to), Math.min(t.getDate(), a.days)),
    now: side(b.from, b.to, t.getDate()),
  }
}

/** The username to save for what was typed (undefined for nothing), or undefined when that is the one saved. */
export function editedUsername(typed: string | undefined, saved: string | null) {
  // People paste "@name" and the profile's address too.
  const value = typed?.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/^@|\/$/g, '')
  return value === (saved ?? '') ? undefined : value
}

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

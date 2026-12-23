import type { GitHubContributions, GitHubDay, ShareSummary } from '@/lib/types'
import type { Wrapped } from '@/lib/wrapped'
import { modelTotals } from './models.ts'
import type { LookData } from './types'

function localDay(from: number, offset: number) {
  const d = new Date(from)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset)
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface ModelRow {
  name: string
  tokens: number
  isOther?: boolean
}

/** Merge top models by proper display name, capping at 5 rows and adding an Other slice when meaningful. */
export function buildModelRows(s: ShareSummary): ModelRow[] {
  const rows: ModelRow[] = modelTotals(s).slice(0, 5)

  const shown = rows.reduce((sum, r) => sum + r.tokens, 0)
  const remainder = s.tokens - shown
  if (rows.length > 0 && s.tokens > 0 && remainder / s.tokens >= 0.005) {
    if (rows.length >= 5) {
      const last = rows.pop()!
      rows.push({ name: 'Other', tokens: remainder + last.tokens, isOther: true })
    } else {
      rows.push({ name: 'Other', tokens: remainder, isOther: true })
    }
  }
  return rows
}

/** Readable period title for Statement slides: "Oct – Dec 2026", "November 2026", or "December 2026 so far". */
export function formatStatementPeriod(w: Wrapped, period: LookData['period']): string {
  if (!period.allTime) return period.soFar ? `${period.name} so far` : period.name
  if (w.perDay.length === 0) return period.name
  const first = localDay(w.from, 0)
  const last = localDay(w.from, Math.max(0, w.perDay.length - 1))
  const m1 = first.toLocaleDateString('en', { month: 'short' })
  const m2 = last.toLocaleDateString('en', { month: 'short' })
  if (first.getFullYear() === last.getFullYear()) {
    if (first.getMonth() === last.getMonth()) return last.toLocaleDateString('en', { month: 'long', year: 'numeric' })
    return `${m1} – ${m2} ${last.getFullYear()}`
  }
  return `${m1} ${first.getFullYear()} – ${m2} ${last.getFullYear()}`
}

/** Label covering the exact GitHub contribution range (e.g. "2026 to date", "Jan – Nov 2026", or "2026"). */
export function formatGitHubPeriod(gh: GitHubContributions & { year: number; soFar: boolean }): string {
  if (gh.soFar) return `${gh.year} to date`
  const last = gh.days.at(-1)?.date
  if (!last || last.endsWith('-12-31')) return `${gh.year}`
  const mIdx = Number(last.slice(5, 7)) - 1
  const endMonth = MONTHS_SHORT[mIdx]
  if (!endMonth || mIdx === 0) return `Jan ${gh.year}`
  return `Jan – ${endMonth} ${gh.year}`
}

export interface CalendarCell {
  date: string
  level: 0 | 1 | 2 | 3 | 4
  count: number
  /** True for days of the calendar year after the last reported day (shown as quiet empty squares). */
  future: boolean
}

/**
 * Full calendar year (Jan 1 – Dec 31 of `year`) arranged into Sunday–Saturday week columns.
 * Days present in `gh.days` carry their real level/count; later days in the year stay quiet empty cells.
 */
export function buildFullYearWeeks(year: number, days: GitHubDay[]): (CalendarCell | null)[][] {
  const byDate = new Map<string, GitHubDay>()
  for (const d of days) byDate.set(d.date, d)

  const weeks: (CalendarCell | null)[][] = []
  let current: (CalendarCell | null)[] = Array(7).fill(null)

  const start = Date.UTC(year, 0, 1)
  const end = Date.UTC(year, 11, 31)
  for (let t = start; t <= end; t += 86_400_000) {
    const dt = new Date(t)
    const dow = dt.getUTCDay()
    if (dow === 0 && current.some((c) => c !== null)) {
      weeks.push(current)
      current = Array(7).fill(null)
    }
    const iso = dt.toISOString().slice(0, 10)
    const hit = byDate.get(iso)
    current[dow] = hit ? { date: iso, level: hit.level, count: hit.count, future: false } : { date: iso, level: 0, count: 0, future: true }
  }
  if (current.some((c) => c !== null)) weeks.push(current)
  return weeks
}

/** Month header positions for a slice of calendar weeks. */
export function monthMarkersFor(weeks: (CalendarCell | null)[][], minGapCols: number): { col: number; label: string }[] {
  const markers: { col: number; label: string }[] = []
  weeks.forEach((week, col) => {
    const firstOfMonth = week.find((d) => d && d.date.endsWith('-01'))
    if (firstOfMonth) {
      const mIdx = Number(firstOfMonth.date.slice(5, 7)) - 1
      const prev = markers.at(-1)
      if (!prev || col - prev.col >= minGapCols) {
        markers.push({ col, label: MONTHS_SHORT[mIdx] })
      }
    }
  })
  return markers
}

/** Format an hour (0–23) as "12 am", "9 am", "12 pm", "3 pm". */
export function fmtHourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '12 am'
  if (h < 12) return `${h} am`
  if (h === 12) return '12 pm'
  return `${h - 12} pm`
}

/** Signed percentage delta with true minus sign, e.g. "+21%", "−14%", "0%". */
export function fmtDeltaPct(current: number, previous: number): string {
  if (!previous) return '—'
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct > 0) return `+${pct}%`
  if (pct < 0) return `−${Math.abs(pct)}%`
  return '0%'
}

/** Signed percentage-point delta for rates (0–1), e.g. "+2.1 pts", "−0.8 pts". */
export function fmtDeltaPts(current: number, previous: number): string {
  const pts = (current - previous) * 100
  if (Math.abs(pts) < 0.05) return '0 pts'
  const abs = Math.abs(pts).toFixed(1)
  return pts > 0 ? `+${abs} pts` : `−${abs} pts`
}

export function fmtShare(part: number, total: number): string {
  if (!total || part <= 0) return '0%'
  const pct = (part / total) * 100
  if (pct < 0.5) return '<1%'
  return `${Math.round(pct)}%`
}

export function fmtDollars(n: number): string {
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n)
}

export function fmtPriceDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** Spell out a duration in plain English, e.g. "7 days 22 hours", "3 hours 15 minutes", "42 seconds". */
export function fmtLongDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const plural = (n: number, unit: string) => `${n} ${n === 1 ? unit : `${unit}s`}`

  if (days > 0) return hours > 0 ? `${plural(days, 'day')} ${plural(hours, 'hour')}` : plural(days, 'day')
  if (hours > 0) return minutes > 0 ? `${plural(hours, 'hour')} ${plural(minutes, 'minute')}` : plural(hours, 'hour')
  if (minutes > 0) return plural(minutes, 'minute')
  return plural(seconds, 'second')
}

export function fmtMultiple(ratio: number): string {
  if (ratio >= 10) return `${Math.round(ratio).toLocaleString('en-US')}×`
  return `${ratio.toFixed(1)}×`
}

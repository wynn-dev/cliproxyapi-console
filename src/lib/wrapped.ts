import type { ShareSummary } from './types'

/**
 * What the wrapped images show beyond the summary itself, worked out in the browser from the hourly
 * series, so days, weekdays and hours are the viewer's own (DST included).
 */

export type Personality = 'early-bird' | 'daytime' | 'evening' | 'night-owl'

/** Local hours of each part of the day; night wraps past midnight. */
export const DAY_PARTS: Record<Personality, { hours: number[]; title: string; when: string; line: (share: string) => string }> = {
  'early-bird': { hours: [5, 6, 7, 8], title: 'Early bird', when: 'Busiest from 5 to 9 am', line: (p) => `${p} of your tokens came between 5 and 9 am` },
  daytime: { hours: [9, 10, 11, 12, 13, 14, 15, 16], title: 'Daytime builder', when: 'Busiest from 9 am to 5 pm', line: (p) => `${p} of your tokens came between 9 am and 5 pm` },
  evening: { hours: [17, 18, 19, 20, 21], title: 'Evening hacker', when: 'Busiest from 5 to 10 pm', line: (p) => `${p} of your tokens came between 5 and 10 pm` },
  'night-owl': { hours: [22, 23, 0, 1, 2, 3, 4], title: 'Night owl', when: 'Busiest from 10 pm to 5 am', line: (p) => `${p} of your tokens came between 10 pm and 5 am` },
}

/** Rough sizes for the "by the numbers" comparisons. */
const TOKENS_PER_WORD = 4 / 3
/** A 90,000-word novel. */
const NOVEL_TOKENS = 90_000 * TOKENS_PER_WORD
/** War and Peace: about 587,000 words. */
const WAR_AND_PEACE_TOKENS = 587_000 * TOKENS_PER_WORD
const READING_WPM = 250

export interface Streak {
  days: number
  /** 0-based days of the wrapped. */
  start: number
  end: number
}

/** What a wrapped covers: `days` calendar days from the local midnight `from`, a month or all time. */
export interface Period {
  from: number
  days: number
  allTime?: boolean
}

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

export function deriveWrapped(s: ShareSummary, { from, days, allTime = false }: Period) {
  const perDay = Array.from({ length: days }, () => 0)
  const byHour = Array.from({ length: 24 }, () => 0)
  // Monday first.
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  let peak: { t: number; tokens: number } | null = null
  let weekend = 0
  for (const h of s.hours) {
    const d = new Date(h.t)
    const day = dayIndex(from, h.t)
    if (day >= 0 && day < days) perDay[day] += h.tokens
    byHour[d.getHours()] += h.tokens
    const weekday = (d.getDay() + 6) % 7
    grid[weekday][d.getHours()] += h.tokens
    if (weekday >= 5) weekend += h.tokens
    if (h.tokens > 0 && (!peak || h.tokens > peak.tokens)) peak = h
  }
  const total = byHour.reduce((a, b) => a + b, 0)
  const busiest = perDay.reduce((best, n, i) => (n > perDay[best] ? i : best), 0)

  let streak: Streak = { days: 0, start: 0, end: 0 }
  for (let i = 0, run = 0; i < days; i++) {
    run = perDay[i] > 0 ? run + 1 : 0
    if (run > streak.days) streak = { days: run, start: i - run + 1, end: i }
  }

  // The part of the day with the most tokens per hour, so the 8-hour day doesn't win by length.
  const parts = (Object.keys(DAY_PARTS) as Personality[]).map((id) => {
    const tokens = DAY_PARTS[id].hours.reduce((a, h) => a + byHour[h], 0)
    return { id, tokens, density: tokens / DAY_PARTS[id].hours.length }
  })
  const top = parts.reduce((a, b) => (b.density > a.density ? b : a))

  const words = s.tokens / TOKENS_PER_WORD
  const numbers = {
    novels: s.output / NOVEL_TOKENS,
    warAndPeace: s.tokens / WAR_AND_PEACE_TOKENS,
    /** Years for one person to read every token, nonstop. */
    readingYears: words / READING_WPM / 60 / 24 / 365,
    perActiveDay: s.requests / Math.max(1, perDay.filter((n) => n > 0).length),
  }

  const first = new Date(from)
  const last = dayDate({ from }, days - 1)
  return {
    from,
    allTime,
    /** Calendar months the days touch, 1 for a month: what the plan cost over them is this many plan prices. */
    months: (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1,
    firstWeekday: (first.getDay() + 6) % 7,
    perDay,
    busiest,
    byHour,
    grid,
    peak,
    activeDays: perDay.filter((n) => n > 0).length,
    streak,
    personality: { id: top.id, share: total ? top.tokens / total : 0 },
    weekendShare: total ? weekend / total : 0,
    numbers,
  }
}

export type Wrapped = ReturnType<typeof deriveWrapped>

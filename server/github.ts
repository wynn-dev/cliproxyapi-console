import * as z from 'zod'

export function isGitHubUsername(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 39 && /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(value)
}

type Day = { date: string; count: number; level: number }
const cache = new Map<number, { username: string; expires: number; days: Map<string, Day> }>()
const unreachable = { status: 503, error: 'Could not reach GitHub. Try again later.' } as const
const unreadable = { status: 502, error: 'Could not read the GitHub contribution calendar' } as const

/** GitHub lays out rows by weekday. Match each count by the tooltip's target, independent of order. */
function parseCalendar(html: string) {
  const counts = new Map<string, number>()
  for (const [, id, text] of html.matchAll(/<tool-tip\b[^>]*\sfor="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const label = /^\s*(No|\d+|\d{1,3}(?:,\d{3})+) contributions? on /.exec(text)?.[1]
    if (label) counts.set(id, label === 'No' ? 0 : Number(label.replaceAll(',', '')))
  }

  const days = new Map<string, Day>()
  for (const [cell, date] of html.matchAll(/<td\b[^>]*\sdata-date="([^"]+)"[^>]*>/g)) {
    const id = /\sid="([^"]+)"/.exec(cell)?.[1]
    const level = /\sdata-level="([0-4])"/.exec(cell)?.[1]
    if (!id || !level || days.has(date)) return
    const count = counts.get(id)
    if (count === undefined || !Number.isSafeInteger(count) || (count === 0) !== (level === '0')) return
    days.set(date, { date, count, level: Number(level) })
  }
  return days
}

async function calendar(username: string, year: number) {
  const hit = cache.get(year)
  if (hit?.username === username && hit.expires > Date.now()) return hit.days

  // GitHub returns the calendar year of "to", even for a shorter or cross-year range.
  const url = `https://github.com/users/${username}/contributions?from=${year}-01-01&to=${year}-12-31`
  let html: string
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'cliproxyui', 'Accept-Language': 'en' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 404) return { status: 404, error: 'GitHub user not found' } as const
    if (!res.ok) return unreachable
    html = await res.text()
  } catch {
    return unreachable
  }

  const days = parseCalendar(html)
  if (!days?.size) return unreadable
  cache.set(year, { username, expires: Date.now() + 3_600_000, days })
  return days
}

const date = z.iso.date()

/** Inclusive GitHub dates. Walk in UTC so a local clock change cannot skip or repeat a day. */
export async function githubContributions(username: string, from: string, to: string) {
  if (!date.safeParse(from).success || !date.safeParse(to).success || from > to) {
    return { status: 400, error: 'Use YYYY-MM-DD dates with from on or before to' } as const
  }
  const first = Number(from.slice(0, 4))
  const last = Number(to.slice(0, 4))
  // Bound the number of upstream calls to GitHub's lifetime, allowing for New Year across time zones.
  if (first < 2008 || last > new Date().getUTCFullYear() + 1) {
    return { status: 400, error: 'Dates are outside the GitHub calendar range' } as const
  }

  const days: Day[] = []
  let total = 0
  for (let year = first; year <= last; year++) {
    const result = await calendar(username, year)
    if ('error' in result) return result
    const start = Date.parse(year === first ? from : `${year}-01-01`)
    const end = Date.parse(year === last ? to : `${year}-12-31`)
    for (let t = start; t <= end; t += 86_400_000) {
      const day = result.get(new Date(t).toISOString().slice(0, 10))
      if (!day) {
        cache.delete(year)
        return unreadable
      }
      days.push(day)
      total += day.count
    }
  }
  return { username, total, days }
}

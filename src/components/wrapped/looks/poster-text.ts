import { fmtCompact, fmtNumber } from '../../../lib/format.ts'

/** Whole dollars, with cents only where they matter: "$43,907", "$0.57". */
export function usd(v: number) {
  const digits = v < 9.995 ? 2 : 0
  return v.toLocaleString('en', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export const UNITS = { M: 'million', B: 'billion', T: 'trillion' }

/** "77.6" and "B", from a million up; below it the exact number. Always three digits ("78.0", "1.24", "212"), so a short figure still fills its frame. */
export function compact(v: number): [string, keyof typeof UNITS | ''] {
  if (v < 1e6) return [fmtNumber(Math.round(v)), '']
  const text = fmtCompact(v)
  const unit = text.slice(-1)
  const n = v / 1000 ** ('KMBT'.indexOf(unit) + 1)
  return [n < 9.995 ? n.toFixed(2) : n < 99.95 ? n.toFixed(1) : text.slice(0, -1), unit as keyof typeof UNITS]
}

/** "59", "1.4", "1": one decimal under ten, where it still says something. */
export const short = (n: number) => (n < 9.95 ? String(Number(n.toFixed(1))) : fmtNumber(Math.round(n)))

/** "request" where the count beside it reads "1". */
export const requestWord = (n: number) => (short(n) === '1' ? 'request' : 'requests')
export const requestCount = (n: number) => `${short(n)} ${requestWord(n)}`

const WORDS: Record<string, string> = { gpt: 'GPT', oss: 'OSS', glm: 'GLM', deepseek: 'DeepSeek' }

/** "claude-opus-5-5" → "Claude Opus 5.5", "gpt-6.3-astra" → "GPT-6.3 Astra". */
export function modelName(id: string) {
  return id
    .split('/')
    .pop()!
    .replace(/-\d{6,8}$|-(minimal|low|medium|high|xhigh|tiered|preview)$/, '')
    .replace(/(?<=-\d{1,2})-(?=\d{1,2}(-|$))/g, '.')
    .split('-')
    .map((w) => WORDS[w] ?? (/^[a-z]?\d+b$/.test(w) ? w.toUpperCase() : /^o\d$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^GPT /, 'GPT-')
}

/** "+21%", "−8%", "0%". */
export function change(now: number, before: number) {
  const percent = Math.round((now / before - 1) * 100)
  return `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${Math.abs(percent).toLocaleString('en')}%`
}

/** "12 am", "5 pm". */
export const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`

/** What a GitHub total up to `last` ("2026-11-30") covers: "2026", "2026 so far", "January to November 2026". */
export function yearLabel(year: number, last: string, soFar: boolean) {
  if (soFar) return `${year} so far`
  const month = Number(last.slice(5, 7))
  if (month === 12) return String(year)
  const name = (m: number) => new Date(2000, m - 1, 1).toLocaleDateString('en', { month: 'long' })
  return `${month === 1 ? '' : `${name(1)} to `}${name(month)} ${year}`
}

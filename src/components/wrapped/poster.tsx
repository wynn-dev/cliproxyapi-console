import '@fontsource-variable/mona-sans/wdth.css'
import { useEffect, useState } from 'react'
import { fmtCompact, fmtNumber, fmtPercent } from '@/lib/format'
import type { ShareSummary } from '@/lib/types'
import { cn } from '@/lib/utils'

/**
 * The wrapped posters: one flat colour with black and white, one enormous figure per image, and a few
 * plain words. Each is composed for its format rather than scaled from another one.
 */

/** Mona Sans, by GitHub (SIL Open Font License 1.1), bundled. Its width axis lets every figure fill the frame. */
const FONT = '"Mona Sans Variable"'
const WEIGHT = 700

export type Format = 'wide' | 'portrait' | 'story'

/** `top` and `bottom` keep type inside; a story's clear the controls Instagram draws over it (250 and 340 px). */
export const FORMATS: Record<Format, { label: string; w: number; h: number; x: number; top: number; bottom: number; text: number }> = {
  wide: { label: 'Wide, for X', w: 1200, h: 675, x: 56, top: 50, bottom: 50, text: 40 },
  portrait: { label: 'Portrait, for Instagram and X', w: 1080, h: 1350, x: 60, top: 64, bottom: 64, text: 52 },
  story: { label: 'Story, for Instagram', w: 1080, h: 1920, x: 60, top: 274, bottom: 368, text: 56 },
}

const COLOR_VAR = { '--poster': '#ff4f1a' } as React.CSSProperties
const TONES = {
  color: { background: 'var(--poster)', color: '#000' },
  black: { background: '#000', color: 'var(--poster)' },
  white: { background: '#fff', color: '#000' },
}

/** The poster itself: everything in here ends up in the image. */
export function Poster({ ref, format, tone, children }: { ref?: React.Ref<HTMLDivElement>; format: Format; tone: keyof typeof TONES; children: React.ReactNode }) {
  const f = FORMATS[format]
  return (
    <div
      ref={ref}
      className="relative flex flex-col overflow-hidden"
      style={{ ...COLOR_VAR, ...TONES[tone], width: f.w, height: f.h, fontFamily: FONT, fontSize: f.text, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.01em' }}
    >
      {children}
    </div>
  )
}

interface Metrics {
  /** Ink edges from the origin and ink height above the baseline, at 100px, for widths 75, 100 and 125. */
  left: number[]
  right: number[]
  ascent: number
  /** How far a dollar sign stands above the digits, and how far it or a comma hangs below the baseline. */
  rise: number
  descent: number
}

const STRETCH = ['condensed', 'normal', 'expanded']
const SAMPLE = 100

function measure(text: string): Metrics {
  const ctx = document.createElement('canvas').getContext('2d')!
  const at = (stretch: string, t: string) => {
    ctx.font = `${stretch} ${WEIGHT} ${SAMPLE}px ${FONT}`
    return ctx.measureText(t)
  }
  const m = STRETCH.map((s) => at(s, text))
  const ascent = at('condensed', text.replace(/[$,]/g, '') || text).actualBoundingBoxAscent
  return {
    left: m.map((x) => -x.actualBoundingBoxLeft),
    right: m.map((x) => x.actualBoundingBoxRight),
    ascent,
    rise: Math.max(0, m[0].actualBoundingBoxAscent - ascent),
    descent: /[$,]/.test(text) ? at('condensed', text).actualBoundingBoxDescent : 0,
  }
}

/** Glyph metrics run straight between the font's masters, so the width in between can be solved. */
function fit(m: Metrics, max: number, maxHeight: number, fill: boolean) {
  const natural = ((m.right[0] - m.left[0]) * maxHeight) / m.ascent
  const width = fill ? max : Math.min(max, natural)
  let size = (maxHeight / m.ascent) * SAMPLE
  const ink = m.right.map((r, i) => ((r - m.left[i]) * size) / SAMPLE)
  if (ink[0] >= width) {
    size *= width / ink[0]
    return { size, width, stretch: 75, left: (m.left[0] * size) / SAMPLE, height: (m.ascent * size) / SAMPLE }
  }
  const i = ink[1] >= width ? 0 : 1
  const t = Math.min(1, (width - ink[i]) / (ink[i + 1] - ink[i]))
  return { size, width, stretch: 75 + 25 * (i + t), left: ((m.left[i] + (m.left[i + 1] - m.left[i]) * t) * size) / SAMPLE, height: maxHeight }
}

/**
 * One enormous figure, its ink filling `width` exactly: as tall as `maxHeight` allows, then as wide as it
 * needs. Without `fill` it keeps the narrow cut and `width` is only its limit. `clear` keeps the neighbours
 * off a hanging comma or a dollar sign.
 */
export function Figure({ text, width, maxHeight, fill = true, clear = false }: { text: string; width: number; maxHeight: number; fill?: boolean; clear?: boolean }) {
  const [metrics, setMetrics] = useState<Metrics>()
  useEffect(() => {
    let live = true
    Promise.all(STRETCH.map((s) => document.fonts.load(`${s} ${WEIGHT} ${SAMPLE}px ${FONT}`, text))).then(() => live && setMetrics(measure(text)))
    return () => {
      live = false
    }
  }, [text])
  if (!metrics) return <div style={{ width, height: maxHeight }} />
  const f = fit(metrics, width, maxHeight, fill)
  const rise = clear ? (metrics.rise * f.size) / SAMPLE : 0
  const descent = clear ? (metrics.descent * f.size) / SAMPLE : 0
  return (
    <svg width={f.width} height={rise + f.height + descent} className="block shrink-0 overflow-visible">
      <text x={-f.left} y={rise + f.height} fill="currentColor" style={{ fontFamily: FONT, fontWeight: WEIGHT, fontSize: f.size, fontStretch: `${f.stretch}%`, letterSpacing: 0 }}>
        {text}
      </text>
    </svg>
  )
}

/** Two short texts: at the outer corners of a wide frame, one above the other in a tall one. */
function Pair({ format, first, second, className }: { format: Format; first: React.ReactNode; second: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex whitespace-nowrap', format === 'wide' ? 'justify-between' : 'flex-col gap-3', className)}>
      <span>{first}</span>
      <span>{second}</span>
    </div>
  )
}

function Inset({ format, children }: { format: Format; children: React.ReactNode }) {
  const f = FORMATS[format]
  return (
    <div className="flex flex-1 flex-col justify-between" style={{ padding: `${f.top}px ${f.x}px ${f.bottom}px` }}>
      {children}
    </div>
  )
}

/** Whole dollars, with cents only where they matter: "$43,907", "$0.57". */
const usd = (v: number) => {
  const digits = v < 10 ? 2 : 0
  return v.toLocaleString('en', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const UNITS = { K: 'thousand', M: 'million', B: 'billion', T: 'trillion' }

/** "77.6B", and a second decimal under ten ("1.24B"), so a short figure still fills its frame. */
function compact(v: number): [string, keyof typeof UNITS | ''] {
  const text = fmtCompact(v)
  const unit = text.slice(-1)
  if (!(unit in UNITS)) return [text, '']
  const n = v / 1000 ** ('KMBT'.indexOf(unit) + 1)
  return [n < 9.995 ? n.toFixed(2) : text.slice(0, -1), unit as keyof typeof UNITS]
}

const WORDS: Record<string, string> = { gpt: 'GPT', glm: 'GLM', deepseek: 'DeepSeek' }

/** "claude-opus-5-5" → "Claude Opus 5.5", "gpt-6.3-astra" → "GPT-6.3 Astra". */
export function modelName(id: string) {
  return id
    .split('/')
    .pop()!
    .replace(/-\d{6,8}$|-(minimal|low|medium|high|xhigh|tiered|preview)$/, '')
    .replace(/(?<=-\d{1,2})-(?=\d{1,2}(-|$))/g, '.')
    .split('-')
    .map((w) => (WORDS[w] ?? (/^[a-z]?\d+b$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))))
    .join(' ')
    .replace(/^GPT /, 'GPT-')
}

/** A compact figure. A tall frame spells its unit out on a second line, which keeps both enormous. */
function Compact({ value, prefix = '', format }: { value: number; prefix?: string; format: Format }) {
  const f = FORMATS[format]
  const width = f.w - 2 * f.x
  const [figure, unit] = compact(value)
  if (format === 'wide' || !unit) return <Figure text={prefix + figure + unit} width={width} maxHeight={404} />
  return (
    <div className="flex flex-col gap-14">
      <Figure text={prefix + figure} width={width} maxHeight={prefix ? 400 : 480} clear />
      <Figure text={UNITS[unit]} width={width} maxHeight={400} />
    </div>
  )
}

export function CoverPoster({ s, period, format }: { s: ShareSummary; period: string; format: Format }) {
  return (
    <Inset format={format}>
      <Pair format={format} first="AI tokens" second={period} />
      <Compact value={s.tokens} format={format} />
      <Pair format={format} first={`${usd(s.value)} at API prices`} second={`${fmtNumber(s.requests)} requests`} />
    </Inset>
  )
}

/** Every model's share as a band across the whole frame: its height, and the figure in it, are the share. */
export function ModelsPoster({ s, period, format }: { s: ShareSummary; period: string; format: Format }) {
  const f = FORMATS[format]
  const wide = format === 'wide'
  const cap = f.text * 0.73
  const shares = new Map<string, number>()
  for (const m of s.topModels) shares.set(modelName(m.model), (shares.get(modelName(m.model)) ?? 0) + m.tokens / s.tokens)
  const rows = [...shares].map(([name, share]) => ({ name, share })).filter((r, i) => i === 0 || (i < 4 && r.share >= 0.01))
  const rest = 1 - rows.reduce((a, r) => a + r.share, 0)
  if (rest >= 0.01) rows.push({ name: 'Other models', share: rest })

  // The shares divide what the title leaves. A story keeps its title in a band of its own below Instagram's
  // controls and ends in the largest band, which runs on under them.
  const story = format === 'story'
  const title = f.top + f.text * (wide ? 1 : 2.3) + (story ? 56 : wide ? 0 : 16)
  const height = f.h - title - (story ? f.bottom - 36 : 0)
  // A band too thin for its name gets the room it takes, from the largest.
  const heights = rows.map((r) => Math.max(f.text + 18, Math.round(r.share * height)))
  heights[0] += height - heights.reduce((a, h) => a + h, 0)
  const tones = [TONES.color, { background: '#000', color: '#fff' }, TONES.white]

  const bands = rows.map((r, i) => {
    const h = heights[i]
    const pad = Math.min(36, (h - cap) / 2)
    const figure = h - 2 * pad - (wide ? 0 : cap + 32)
    const big = figure > cap * 1.6
    // A name shares its line with the figure, except under a big one in a tall frame, and never runs off it.
    const nameWidth = r.name.length * f.text * 0.57
    const room = f.w - 2 * f.x - (big ? 0 : f.text * 3)
    const extra = i === 0 ? f.h - (story ? title : 0) - heights.reduce((a, x) => a + x, 0) : 0
    return (
      <div
        key={r.name}
        className={cn('flex shrink-0', !big ? 'items-center justify-between gap-10' : wide ? 'items-end justify-between gap-10' : 'flex-col gap-8')}
        style={{ height: h + extra, padding: `${pad + (story ? 0 : extra)}px ${f.x}px ${pad + (story ? extra : 0)}px`, ...tones[i % 3] }}
      >
        {big ? <Figure text={fmtPercent(r.share, 0)} width={f.w - 2 * f.x - (wide ? nameWidth + 40 : 0)} maxHeight={figure} fill={false} /> : <Line cap={cap}>{fmtPercent(r.share, 0)}</Line>}
        <Line cap={cap} size={Math.floor(Math.min(1, room / nameWidth) * f.text)}>{r.name}</Line>
      </div>
    )
  })
  const heading = <Pair format={format} first="AI tokens by model" second={period} />
  if (story)
    return (
      <>
        <div style={{ height: title, padding: `${f.top}px ${f.x}px 0`, background: '#000', color: 'var(--poster)' }}>{heading}</div>
        {bands.reverse()}
      </>
    )
  return (
    <>
      <div className="absolute" style={{ top: f.top, left: f.x, right: f.x }}>
        {heading}
      </div>
      {bands}
    </>
  )
}

/** A line of text whose box is its capitals, so it sits on the same baseline as a figure beside it. */
function Line({ cap, size, children }: { cap: number; size?: number; children: React.ReactNode }) {
  return (
    <div className="shrink-0 whitespace-nowrap" style={{ height: cap, lineHeight: `${cap}px`, fontSize: size }}>
      {children}
    </div>
  )
}

export interface GitHubYear {
  username: string
  total: number
  days: { date: string; count: number; level: number }[]
}

const LEVELS = ['rgb(0 0 0 / 10%)', ...[45, 64, 82].map((p) => `color-mix(in srgb, #fff ${p}%, var(--poster))`), '#fff']

const weekday = (d: { date: string }) => new Date(`${d.date}T00:00`).getDay()

/** GitHub's own layout: a column per week from Sunday, months named above, `columns` weeks across `width`. */
function Weeks({ days, width, columns, text }: { days: GitHubYear['days']; width: number; columns: number; text: number }) {
  const first = weekday(days[0])
  const size = width / (columns + (columns - 1) * 0.2)
  const pitch = size * 1.2
  const top = text * 1.25
  const at = (i: number) => Math.floor((i + first) / 7) * pitch
  return (
    <svg width={width} height={top + pitch * 7 - (pitch - size)} className="block shrink-0 overflow-visible">
      {days.map((d, i) =>
        d.date.endsWith('-01') ? (
          <text key={d.date} x={at(i)} y={text * 0.75} fontSize={text} fill="currentColor">
            {new Date(`${d.date}T00:00`).toLocaleDateString('en', { month: 'short' })}
          </text>
        ) : null,
      )}
      {days.map((d, i) => (
        <rect key={d.date} x={at(i)} y={top + ((i + first) % 7) * pitch} width={size} height={size} rx={size * 0.16} style={{ fill: LEVELS[d.level] }} />
      ))}
    </svg>
  )
}

/** The year so far on GitHub. A tall frame splits the year in two, so the squares stay large. */
export function GitHubPoster({ github, today, format }: { github: GitHubYear; today: string; format: Format }) {
  const f = FORMATS[format]
  const width = f.w - 2 * f.x
  const year = today.slice(0, 4)
  const days = github.days.filter((d) => d.date <= today)
  const parts = format === 'wide' ? [days] : [days.filter((d) => d.date < `${year}-07`), days.filter((d) => d.date >= `${year}-07`)].filter((p) => p.length)
  return (
    <Inset format={format}>
      <Pair format={format} first="GitHub contributions" second={`${year} so far`} />
      <div style={{ marginBottom: format === 'wide' ? -30 : 0 }}>
        <Figure text={fmtNumber(github.total)} width={width} maxHeight={format === 'wide' ? 244 : 420} clear />
      </div>
      {parts.map((p) => (
        <Weeks key={p[0].date} days={p} width={width} columns={format === 'wide' ? Math.max(40, Math.ceil((weekday(p[0]) + p.length) / 7)) : 27} text={format === 'wide' ? 28 : 40} />
      ))}
    </Inset>
  )
}

export function ValuePoster({ s, period, days, format }: { s: ShareSummary; period: string; days: number; format: Format }) {
  return (
    <Inset format={format}>
      <Pair format={format} first="Value at API prices" second={period} />
      {format === 'wide' || s.value < 1000 ? <Figure text={usd(s.value)} width={FORMATS[format].w - 2 * FORMATS[format].x} maxHeight={format === 'wide' ? 330 : 404} clear /> : <Compact value={s.value} prefix="$" format={format} />}
      <Pair format={format} first={`${usd(s.value / days)} a day`} second={`${usd((s.value / s.tokens) * 1e6)} per million tokens`} />
    </Inset>
  )
}

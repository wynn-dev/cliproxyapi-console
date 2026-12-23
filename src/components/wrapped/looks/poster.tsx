import '@fontsource-variable/mona-sans/wdth.css'
import { useEffect, useState } from 'react'
import { fmtNumber, fmtPercent } from '@/lib/format'
import type { GitHubDay, ShareSummary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { dayIndex, type Wrapped } from '@/lib/wrapped'
import { hasValue, modelTotals } from './models'
import { UNITS, change, compact, hourName, requestCount, requestWord, short, usd, yearLabel } from './poster-text'
import { SIZES, type LookData, type Size, type WrappedLook } from './types'

/**
 * Poster: one flat colour with black and white, one enormous figure per image, and a few plain words.
 * Each is composed for its size rather than scaled from another one.
 */

/** Mona Sans, by GitHub (SIL Open Font License 1.1), bundled. Its width axis lets every figure fill the frame. */
const FONT = '"Mona Sans Variable"'
const WEIGHT = 700

/** `top` and `bottom` keep type inside; a story's clear the controls Instagram draws over it (250 and 340 px). */
const FRAME: Record<Size, { w: number; h: number; x: number; top: number; bottom: number; text: number }> = {
  wide: { ...SIZES.wide, x: 56, top: 50, bottom: 50, text: 40 },
  portrait: { ...SIZES.portrait, x: 60, top: 64, bottom: 64, text: 52 },
  story: { ...SIZES.story, x: 60, top: 274, bottom: 368, text: 56 },
}

const ORANGE = '#ff4f1a'
const TONES = {
  color: { background: ORANGE, color: '#000' },
  black: { background: '#000', color: ORANGE },
  white: { background: '#fff', color: '#000' },
  dark: { background: '#000', color: '#fff' },
}

/**
 * Flat bands from the top down, as one background. Separate boxes would show the colour under them as a hairline
 * wherever the page scales the image to a fraction of a pixel.
 */
function stripes(bands: { background: string; height: number }[]) {
  let y = 0
  return `linear-gradient(${bands.map((b) => `${b.background} ${y}px ${(y += b.height)}px`).join(', ')})`
}

/** The whole image, edge to edge. */
function Frame({ size, tone, bands, children }: { size: Size; tone: keyof typeof TONES; bands?: { background: string; height: number }[]; children: React.ReactNode }) {
  const f = FRAME[size]
  return (
    <div
      className="relative flex flex-col overflow-hidden"
      style={{ ...TONES[tone], ...(bands && { background: stripes(bands) }), width: f.w, height: f.h, fontFamily: FONT, fontSize: f.text, fontWeight: 600, lineHeight: 1, letterSpacing: '-0.01em' }}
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
  if (ink[2] < width) {
    // Short of the frame even at its widest: a little taller closes the last bit.
    const grow = Math.min(1.08, width / ink[2])
    return { size: size * grow, width, stretch: 125, left: (m.left[2] * size * grow) / SAMPLE, height: maxHeight * grow }
  }
  const i = ink[1] >= width ? 0 : 1
  const t = (width - ink[i]) / (ink[i + 1] - ink[i])
  return { size, width, stretch: 75 + 25 * (i + t), left: ((m.left[i] + (m.left[i + 1] - m.left[i]) * t) * size) / SAMPLE, height: maxHeight }
}

/**
 * One enormous figure, its ink filling `width` exactly: as tall as `maxHeight` allows, then as wide as it
 * needs. Without `fill` it keeps the narrow cut and `width` is only its limit. `clear` keeps the neighbours
 * off a hanging comma or a dollar sign.
 */
function Figure({ text, width, maxHeight, fill = true, clear = false }: { text: string; width: number; maxHeight: number; fill?: boolean; clear?: boolean }) {
  const [metrics, setMetrics] = useState<Metrics>()
  useEffect(() => {
    let live = true
    Promise.all(STRETCH.map((s) => document.fonts.load(`${s} ${WEIGHT} ${SAMPLE}px ${FONT}`, text)))
      .catch(() => {})
      .then(() => live && setMetrics(measure(text)))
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
function Pair({ size, first, second, className }: { size: Size; first: React.ReactNode; second: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex whitespace-nowrap', size === 'wide' ? 'justify-between' : 'flex-col gap-3', className)}>
      <span>{first}</span>
      <span>{second}</span>
    </div>
  )
}

function Inset({ size, children }: { size: Size; children: React.ReactNode }) {
  const f = FRAME[size]
  return (
    <div className="flex flex-1 flex-col justify-between" style={{ padding: `${f.top}px ${f.x}px ${f.bottom}px` }}>
      {children}
    </div>
  )
}

/** A compact figure. A tall frame spells its unit out on a second line, which keeps both enormous. */
function Compact({ value, prefix = '', size }: { value: number; prefix?: string; size: Size }) {
  const f = FRAME[size]
  const width = f.w - 2 * f.x
  const [figure, unit] = compact(value)
  if (size === 'wide' || !unit) return <Figure text={prefix + figure + unit} width={width} maxHeight={404} />
  return (
    <div className="flex flex-col gap-14">
      <Figure text={prefix + figure} width={width} maxHeight={480} clear />
      <Figure text={UNITS[unit]} width={width} maxHeight={400} />
    </div>
  )
}

function Cover({ s, period, size }: { s: ShareSummary; period: string; size: Size }) {
  return (
    <Frame size={size} tone="color">
      <Inset size={size}>
        <Pair size={size} first="AI tokens" second={period} />
        <Compact value={s.tokens} size={size} />
        <Pair size={size} first={hasValue(s) ? `${usd(s.value)} at API prices` : requestCount(s.requests)} second={hasValue(s) && requestCount(s.requests)} />
      </Inset>
    </Frame>
  )
}

/** Every model's share as a band across the whole frame: its height, and the figure in it, are the share. */
function Models({ s, period, size }: { s: ShareSummary; period: string; size: Size }) {
  const f = FRAME[size]
  const wide = size === 'wide'
  const cap = f.text * 0.73
  const rows = modelTotals(s)
    .map((m) => ({ name: m.name, share: m.tokens / s.tokens }))
    .filter((r, i) => i === 0 || (i < 4 && r.share >= 0.01))
  const rest = 1 - rows.reduce((a, r) => a + r.share, 0)
  if (rest >= 0.01) rows.push({ name: 'Other models', share: rest })

  // The shares divide what the title leaves. A story keeps its title in a band of its own below Instagram's
  // controls and ends in the largest band, which runs on under them.
  const story = size === 'story'
  const title = f.top + f.text * (wide ? 1 : 2.3) + (story ? 56 : wide ? 0 : 16)
  const height = f.h - title - (story ? f.bottom - 36 : 0)
  // A band too thin for its name gets the room it takes, from the largest.
  const heights = rows.map((r) => Math.max(f.text + 18, Math.round(r.share * height)))
  heights[0] += height - heights.reduce((a, h) => a + h, 0)
  const extra = f.h - (story ? title : 0) - heights.reduce((a, h) => a + h, 0)
  const tones = [TONES.color, TONES.dark, TONES.white]
  const fills = heights.map((h, i) => ({ background: tones[i % 3].background, height: h + (i === 0 ? extra : 0) }))

  const bands = rows.map((r, i) => {
    const h = heights[i]
    const pad = Math.min(36, (h - cap) / 2)
    const width = f.w - 2 * f.x
    const nameWidth = r.name.length * f.text * 0.57
    // A name goes under a big figure in a tall frame, or when it is long, and else shares its line. It never runs off.
    const under = !wide || nameWidth > width * 0.55
    const figure = h - 2 * pad - (under ? cap + 32 : 0)
    const big = figure > cap * 1.6
    const room = width - (big ? 0 : f.text * 3)
    const over = i === 0 ? extra : 0
    return (
      <div
        key={r.name}
        className={cn('flex shrink-0', !big ? 'items-center justify-between gap-10' : under ? 'flex-col justify-end gap-8' : 'items-end justify-between gap-10')}
        style={{ height: h + over, padding: `${pad + (story ? 0 : over)}px ${f.x}px ${pad + (story ? over : 0)}px`, color: tones[i % 3].color }}
      >
        {big ? <Figure text={fmtPercent(r.share, 0)} width={width - (under ? 0 : nameWidth + 40)} maxHeight={figure} fill={false} /> : <Line cap={cap}>{fmtPercent(r.share, 0)}</Line>}
        <Line cap={cap} size={Math.floor(Math.min(1, room / nameWidth) * f.text)}>
          {r.name}
        </Line>
      </div>
    )
  })
  const heading = <Pair size={size} first="AI tokens by model" second={period} />
  return (
    <Frame size={size} tone="color" bands={story ? [{ background: '#000', height: title }, ...fills.toReversed()] : fills}>
      {story ? (
        <>
          <div style={{ height: title, padding: `${f.top}px ${f.x}px 0`, color: ORANGE }}>{heading}</div>
          {bands.toReversed()}
        </>
      ) : (
        <>
          <div className="absolute" style={{ top: f.top, left: f.x, right: f.x }}>
            {heading}
          </div>
          {bands}
        </>
      )}
    </Frame>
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

/** GitHub's greens, none to most, a step brighter than its dark theme so a quiet day still shows at feed size. */
const LEVELS = ['#161b22', '#0a7a3a', '#1fa04a', '#3ccb5f', '#8df29a']

const localDate = (d: { date: string }) => new Date(`${d.date}T00:00`)

/** GitHub's own layout: a column per week from Sunday, months named above, `columns` weeks across `width`. */
function Weeks({ days, width, columns, text }: { days: (GitHubDay | { date: string; level: null })[]; width: number; columns: number; text: number }) {
  const first = localDate(days[0]).getDay()
  const size = width / (columns + (columns - 1) * 0.2)
  const pitch = size * 1.2
  const top = text * 1.25
  const at = (i: number) => Math.floor((i + first) / 7) * pitch
  return (
    <svg width={width} height={top + pitch * 7 - (pitch - size)} className="block shrink-0 overflow-visible">
      {days.map((d, i) =>
        d.date.endsWith('-01') ? (
          <text key={d.date} x={at(i)} y={text * 0.75} fontSize={text} fill="currentColor">
            {localDate(d).toLocaleDateString('en', { month: 'short' })}
          </text>
        ) : null,
      )}
      {days.map((d, i) => {
        // A day still to come is only an outline, so it doesn't read as a day without contributions.
        const line = d.level == null ? size * 0.08 : 0
        return (
          <rect
            key={d.date}
            x={at(i) + line / 2}
            y={top + ((i + first) % 7) * pitch + line / 2}
            width={size - line}
            height={size - line}
            rx={size * 0.16}
            fill={d.level == null ? 'none' : LEVELS[d.level]}
            stroke={LEVELS[0]}
            strokeWidth={line}
          />
        )
      })}
    </svg>
  )
}

/** The calendar year on GitHub. A tall frame splits it in two, so the squares stay large. */
function GitHub({ github, size }: { github: NonNullable<LookData['github']>; size: Size }) {
  const f = FRAME[size]
  const wide = size === 'wide'
  const width = f.w - 2 * f.x
  const { year } = github
  const known = new Map(github.days.map((d) => [d.date, d]))
  const days = Array.from({ length: new Date(year, 1, 29).getMonth() === 1 ? 366 : 365 }, (_, i) => {
    const date = new Date(Date.UTC(year, 0, 1 + i)).toISOString().slice(0, 10)
    return known.get(date) ?? { date, level: null }
  })
  const parts = wide ? [days] : [days.filter((d) => d.date < `${year}-07`), days.filter((d) => d.date >= `${year}-07`)]
  return (
    <Frame size={size} tone="dark">
      <Inset size={size}>
        <Pair size={size} first="GitHub contributions" second={yearLabel(year, github.days.at(-1)!.date, github.soFar)} />
        <div style={{ marginBottom: wide ? -30 : 0 }}>
          <Figure text={fmtNumber(github.total)} width={width} maxHeight={wide ? 244 : 420} clear />
        </div>
        {parts.map((p) => (
          <Weeks key={p[0].date} days={p} width={width} columns={Math.ceil((localDate(p[0]).getDay() + p.length) / 7)} text={wide ? 28 : 40} />
        ))}
      </Inset>
    </Frame>
  )
}

/** What the tokens would have cost at API prices, and what that makes a day or against the plan. */
function Value({ s, w, soFar, period, size }: { s: ShareSummary; w: Wrapped; soFar: boolean; period: string; size: Size }) {
  const width = FRAME[size].w - 2 * FRAME[size].x
  const days = soFar ? Math.min(w.perDay.length, dayIndex(w.from, Date.now()) + 1) : w.perDay.length
  const plan = s.planPrice && s.planPrice * w.months
  const times = plan ? s.value / plan : 0
  // Tokens of a model with no known price are in neither the value nor its rate.
  const priced = Math.max(1, s.tokens - s.unpricedTokens)
  const facts = [
    [usd(s.value / days), 'a day'],
    plan && times >= 1.05 ? [short(times), `times the ${usd(plan).replace('.00', '')} plan cost`] : [usd((s.value / priced) * 1e6), 'per million tokens'],
  ]
  const [day, second] = facts.map((x) => x.join(' '))
  const exact = s.value < 1e6
  return (
    <Frame size={size} tone="black">
      <Inset size={size}>
        <Pair size={size} first="Value at API prices" second={period} />
        {size === 'wide' || exact ? (
          <Figure text={usd(s.value)} width={width} maxHeight={330} clear />
        ) : (
          <Compact value={s.value} prefix="$" size={size} />
        )}
        {size === 'wide' || !exact ? (
          <Pair size={size} first={day} second={second} />
        ) : (
          <div className="flex flex-col gap-12">
            {facts.map(([figure, label]) => (
              <div key={label} className="flex flex-col gap-5 whitespace-nowrap">
                <Figure text={figure} width={width} maxHeight={140} fill={false} clear />
                <span>{label}</span>
              </div>
            ))}
          </div>
        )}
      </Inset>
    </Frame>
  )
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** The week as a skyline: a column per hour, Monday to Sunday, on the ground its days are named in. */
function Rhythm({ w, period, size }: { w: Wrapped; period: string; size: Size }) {
  const f = FRAME[size]
  const wide = size === 'wide'
  const totals = w.grid.map((day) => day.reduce((a, b) => a + b, 0))
  const all = totals.reduce((a, b) => a + b, 0)
  const best = totals.indexOf(Math.max(...totals))
  const hours = w.grid.flat()
  const max = Math.max(...hours)
  const top = hours.indexOf(max)
  const share = fmtPercent(totals[best] / all, 0)
  const label = `of AI tokens on ${WEEKDAYS[best]}s`
  const peak = `Busiest hour: ${WEEKDAYS[Math.floor(top / 24)]} ${hourName(top % 24)}`

  // A wide frame has the words beside the figure, which leaves them their width. Mona Sans sets up to 0.52 of its size a letter.
  const beside = wide ? 40 + Math.max(label.length, peak.length) * f.text * 0.53 : 0
  const ground = Math.round(f.text * 1.9) + (size === 'story' ? f.bottom - 48 : 0)
  const tall = wide ? 205 : size === 'portrait' ? 420 : 440
  const column = f.w / hours.length
  const day = f.w / 7
  const line = (from: number, to: number) =>
    `M${from * column},${tall}` + hours.slice(from, to).map((n, i) => `V${(tall * (1 - n / max)).toFixed(1)}H${((from + i + 1) * column).toFixed(2)}`).join('') + `V${tall + ground}H${from * column}Z`
  return (
    <Frame size={size} tone="white" bands={[{ background: '#fff', height: f.h - ground }, { background: '#000', height: ground }]}>
      <Inset size={size}>
        <Pair size={size} first="AI tokens by day and hour" second={period} />
      </Inset>
      <div className="absolute flex" style={{ left: f.x, right: f.x, top: f.top + f.text * (wide ? 2 : 3.4), flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'flex-end' : undefined, gap: 40 }}>
        <Figure text={share} width={f.w - 2 * f.x - beside} maxHeight={wide ? 210 : 360} fill={!wide} />
        <div className="flex flex-col gap-3 whitespace-nowrap">
          <span>{label}</span>
          <span>{peak}</span>
        </div>
      </div>
      <svg width={f.w} height={tall + ground} className="absolute bottom-0 left-0 block">
        <path d={line(0, 168)} fill="#000" />
        <path d={line(best * 24, best * 24 + 24)} fill={ORANGE} />
        {WEEKDAYS.map((d, i) => (
          <text key={d} x={(i + 0.5) * day} y={tall + f.text * 1.25} textAnchor="middle" fontSize={f.text * 0.9} fill={i === best ? '#000' : '#fff'}>
            {d.slice(0, 3)}
          </text>
        ))}
      </svg>
    </Frame>
  )
}

/** A month against the one before: the change, over a bar for each month to the same scale. */
function Versus({ versus: { title, before, now }, size }: { versus: NonNullable<LookData['versus']>; size: Size }) {
  const f = FRAME[size]
  const wide = size === 'wide'
  const width = f.w - 2 * f.x
  const max = Math.max(now.s.tokens, before.s.tokens)
  const bar = wide ? 92 : size === 'portrait' ? 300 : 280
  const rows = [
    { when: now.when, tokens: now.s.tokens, background: '#000', color: '#fff' },
    { when: before.when, tokens: before.s.tokens, background: '#fff', color: '#000' },
  ]
  const below = size === 'story' ? f.bottom - 40 : 0
  const fills = [
    { background: ORANGE, height: f.h - below - 2 * bar },
    ...rows.map((r) => ({ background: r.tokens === max ? r.background : ORANGE, height: bar })),
    { background: ORANGE, height: below },
  ]
  return (
    <Frame size={size} tone="color" bands={fills}>
      <div className="flex flex-1 flex-col justify-between" style={{ padding: `${f.top}px ${f.x}px ${wide ? 44 : 60}px` }}>
        <Pair size={size} first={`AI tokens compared with ${before.name}`} second={title.replace(' so far', '')} />
        <Figure text={change(now.s.tokens, before.s.tokens)} width={width} maxHeight={wide ? 312 : 480} clear />
      </div>
      <div className="flex flex-col" style={{ paddingBottom: below }}>
        {rows.map((r) => {
          const tokens = compact(r.tokens).join('')
          const length = (r.tokens / max) * f.w
          // A bar too short for its figure has it alongside.
          const inside = length > f.x + 440
          return (
            <div key={r.when} className="relative flex flex-col justify-center gap-7 whitespace-nowrap" style={{ height: bar, paddingLeft: inside ? f.x : Math.max(f.x, length + 32), color: inside ? r.color : '#000' }}>
              {r.tokens < max && <div className="absolute inset-y-0 left-0" style={{ width: length, background: r.background }} />}
              {wide ? (
                <span className="relative">{`${tokens} ${r.when}`}</span>
              ) : (
                <>
                  <div className="relative">
                    <Figure text={tokens} width={width} maxHeight={140} fill={false} clear />
                  </div>
                  <span className="relative">{r.when}</span>
                </>
              )}
            </div>
          )
        })}
      </div>
    </Frame>
  )
}

/** How many conversations there were, then the longest and the average one. */
function Conversations({ s, period, size }: { s: ShareSummary; period: string; size: Size }) {
  const f = FRAME[size]
  const width = f.w - 2 * f.x
  const { count, requests, longest } = s.sessions
  const mean = requests / count
  const heading = <Pair size={size} first="AI conversations" second={period} />
  if (size === 'wide')
    return (
      <Frame size={size} tone="white">
        <Inset size={size}>
          {heading}
          <div style={{ color: ORANGE }}>
            <Figure text={fmtNumber(count)} width={width} maxHeight={330} clear />
          </div>
          <Pair size={size} first={longest && `Longest: ${requestCount(longest.requests)}`} second={`Average: ${requestCount(mean)}`} />
        </Inset>
      </Frame>
    )
  const facts = [
    ...(longest ? [{ text: fmtNumber(longest.requests), label: `${requestWord(longest.requests)} in the longest`, ...TONES.dark }] : []),
    { text: short(mean), label: `${requestWord(mean)} on average`, ...TONES.color },
  ]
  const below = size === 'story' ? f.bottom - 50 : 0
  const heights = facts.map((_, i) => 290 + (i === facts.length - 1 ? below : 0))
  const fills = facts.map((x, i) => ({ background: x.background, height: heights[i] }))
  return (
    <Frame size={size} tone="white" bands={[{ background: '#fff', height: f.h - heights.reduce((a, h) => a + h, 0) }, ...fills]}>
      <div className="flex flex-1 flex-col justify-between" style={{ padding: `${f.top}px ${f.x}px 60px` }}>
        {heading}
        <div style={{ color: ORANGE }}>
          <Figure text={fmtNumber(count)} width={width} maxHeight={480} clear />
        </div>
      </div>
      {facts.map((x, i) => (
        <div
          key={x.label}
          className="flex flex-col justify-center gap-7 whitespace-nowrap"
          style={{ height: heights[i], padding: `0 ${f.x}px ${heights[i] - 290}px`, color: x.color }}
        >
          <Figure text={x.text} width={width} maxHeight={140} fill={false} />
          <span>{x.label}</span>
        </div>
      ))}
    </Frame>
  )
}

export const poster: WrappedLook = {
  id: 'poster',
  name: 'Poster',
  slides({ s, w, period, versus, github }) {
    const since = new Date(w.from).toLocaleDateString('en', { month: 'long', day: 'numeric', year: 'numeric' })
    const name = period.allTime ? `Since ${since}` : `${period.name}${period.soFar ? ' so far' : ''}`
    const slides: ReturnType<WrappedLook['slides']> = []
    if (s.tokens > 0) {
      slides.push({ id: 'cover', render: (size) => <Cover s={s} period={name} size={size} /> }, { id: 'models', render: (size) => <Models s={s} period={name} size={size} /> })
    }
    if (github?.days.length) slides.push({ id: 'github', render: (size) => <GitHub github={github} size={size} /> })
    if (s.tokens > 0) {
      if (hasValue(s)) slides.push({ id: 'value', render: (size) => <Value s={s} w={w} soFar={period.soFar} period={name} size={size} /> })
      slides.push({ id: 'rhythm', render: (size) => <Rhythm w={w} period={name} size={size} /> })
      if (versus) slides.push({ id: 'versus', render: (size) => <Versus versus={versus} size={size} /> })
    }
    if (s.sessions.count > 0) slides.push({ id: 'conversations', render: (size) => <Conversations s={s} period={name} size={size} /> })
    return slides
  },
}

import { Fragment } from 'react'
import { fmtCompact, fmtNumber, fmtPercent } from '@/lib/format'
import type { ShareSummary } from '@/lib/types'
import { dayDate, dayIndex, deriveWrapped, monthDays, type Wrapped } from '@/lib/wrapped'
import {
  FRAMES,
  GITHUB,
  INK,
  JOINT,
  PAPER,
  REST,
  TALK,
  TOKENS,
  VALUE,
  cell,
  figureWidth,
  fit,
  inkOn,
  layoutCount,
  layoutWeeks,
  levels,
  modelColors,
  span,
  textWidth,
  unitFor,
  sharedScale,
  type Box,
  type Frame,
  type Weeks,
} from './grid-geometry'
import { modelTotals } from './models'
import type { LookData, Size, SlideId, WrappedLook } from './types'

/**
 * The Grid look: the person's own days, hours, models and amounts as large squares, with a figure and a
 * line or two of type. Colours are its own, not the console theme's, so an image looks the same
 * wherever it was made. Wide images have the type at the left of the squares, tall ones above them.
 */

/** Geist's digits at line height 1: where the baseline falls, how tall they are, and the space before each. */
const BASE = 0.855
const CAP = 0.715
const BEARING: Record<string, number> = { $: 0.05, '2': 0.047, '4': 0.016, '5': 0.047, '7': 0.016 }
const bearing = (text: string, size: number) => size * (BEARING[text[0]] ?? 0.031)

const LEADING = 1.25
const MUTED = '#8C877E'

function Image({ f, children }: { f: Frame; children: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden font-medium" style={{ width: f.w, height: f.h, background: PAPER, color: INK, letterSpacing: '-0.02em' }}>
      {children}
    </div>
  )
}

/** Text on the baseline `base`, from `x` or up to `right` (from the image's right edge). */
function Text({ x, right, base, size, children, figure, color }: { x?: number; right?: number; base: number; size: number; children: string; figure?: boolean; color?: string }) {
  return (
    <div
      className={`absolute whitespace-nowrap ${figure ? 'font-semibold' : ''}`}
      style={{ left: x != null && figure ? x - bearing(children, size) : x, right, top: base - size * BASE, fontSize: size, lineHeight: 1, letterSpacing: figure ? '-0.005em' : undefined, color }}
    >
      {children}
    </div>
  )
}

/** A figure with its words after it, the last of them on the same baseline. */
function Line({ x, base, figure, size, words, wordSize }: { x: number; base: number; figure: string; size: number; words: string[]; wordSize: number }) {
  return (
    <div className="absolute flex whitespace-nowrap" style={{ left: x - bearing(figure, size), top: base - size * BASE, fontSize: size, lineHeight: 1, gap: wordSize * 0.7 }}>
      <span className="font-semibold" style={{ letterSpacing: '-0.005em' }}>
        {figure}
      </span>
      <div style={{ fontSize: wordSize, lineHeight: LEADING, height: size, position: 'relative' }}>
        <div style={{ position: 'absolute', left: 0, top: size * BASE - wordSize * (BASE + (LEADING - 1) / 2) - (words.length - 1) * wordSize * LEADING }}>
          {words.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      </div>
    </div>
  )
}

const Lines = ({ lines, x, base, size, color }: { lines: string[]; x: number; base: number; size: number; color?: string }) =>
  lines.map((line, i) => (
    <Text key={line} x={x} base={base + i * size * LEADING} size={size} color={color}>
      {line}
    </Text>
  ))

function Squares({ f, squares }: { f: Frame; squares: (Box & { fill: string })[] }) {
  return (
    <svg className="absolute inset-0" width={f.w} height={f.h} viewBox={`0 0 ${f.w} ${f.h}`} shapeRendering="crispEdges" aria-hidden>
      {squares.map((q, i) => (
        <rect key={i} x={q.x} y={q.y} width={q.w} height={q.h} fill={q.fill} />
      ))}
    </svg>
  )
}

/** A figure with its words after it, or under it on the baseline `last` in a tall image. */
function Headline({ wide, x, base, figure, size, words, wordSize, last }: { wide: boolean; x: number; base: number; figure: string; size: number; words: string; wordSize: number; last: number }) {
  if (wide) return <Line x={x} base={base} figure={figure} size={size} words={[words]} wordSize={wordSize} />
  return (
    <>
      <Text figure x={x} base={base} size={size}>
        {figure}
      </Text>
      <Text x={x} base={last} size={wordSize}>
        {words}
      </Text>
    </>
  )
}

const moved = (q: Box, x: number, y: number): Box => ({ ...q, x: q.x + x, y: q.y + y })

/** The five levels, as on GitHub, with their bottom edge on `base`. */
function Key({ f, x, right, base, colors, size = f.label }: { f: Frame; x?: number; right?: number; base: number; colors: string[]; size?: number }) {
  const s = Math.round(size)
  return (
    <div className="absolute flex items-center whitespace-nowrap" style={{ left: x, right, top: base - s, height: s, fontSize: size, lineHeight: 1, gap: size * 0.4 }}>
      <span>Less</span>
      <span className="flex" style={{ gap: JOINT }}>
        {colors.map((c) => (
          <span key={c} style={{ width: s, height: s, background: c }} />
        ))}
      </span>
      <span>More</span>
    </div>
  )
}

const keyWidth = (size: number) => 5 * (size + JOINT) + size * 5.4

/** The type and the room it leaves: a column at the left of a wide image, the top of a tall one. */
function heading(f: Frame, figure: string, lines: string[], { most = f.size === 'wide' ? 96 : 340, least = 0 }: { most?: number; /** Width of what else goes in the column of a wide image, to leave room for. */ least?: number } = {}) {
  const { x, y, w, h } = f.area
  const { words } = f
  // As large as there's room for: a longer figure sets smaller.
  const size = Math.min(most, w / figureWidth(figure, 1))
  const base = y + size * CAP
  // Clear of the tail of a comma or a dollar sign.
  const first = base + Math.max(words * 1.65, /[$,]/.test(figure) ? size * 0.16 + words * 1.1 : 0)
  const last = first + (lines.length - 1) * words * LEADING
  const column = Math.max(least, figureWidth(figure, size), ...lines.map((l) => textWidth(l, words)))
  const node = (
    <>
      <Text figure x={x} base={base} size={size}>
        {figure}
      </Text>
      <Lines lines={lines} x={x} base={first} size={words} />
    </>
  )
  const room: Box =
    f.size === 'wide' ? { x: x + column + 44, y, w: w - column - 44, h } : { x, y: last + words * 1.3, w, h: y + h - last - words * 1.3 }
  return { node, room, last, column }
}

/** Where a picture `w` by `h` goes in its room: against the right edge, and the bottom of a tall image unless that leaves a hole above it. */
const place = (f: Frame, room: Box, w: number, h: number) => ({
  x: room.x + room.w - w,
  y: room.y + (f.size === 'wide' ? 0 : Math.min(room.h - h, (room.h - h) / 2 + 24)),
})

const monthDay = (d: Date) => d.toLocaleDateString('en', { month: 'long', day: 'numeric', year: 'numeric' })

/** "in November 2026", as the lines after a figure. Tall images have the width for one. */
function when(f: Frame, what: string, { period, w }: Pick<LookData, 'period' | 'w'>) {
  if (period.allTime) return f.size === 'wide' ? [`${what} since`, monthDay(dayDate(w, 0))] : [`${what} since ${monthDay(dayDate(w, 0))}`]
  const end = period.soFar ? ' so far' : ''
  return f.size === 'wide' ? [`${what} in`, `${period.name}${end}`] : [`${what} in ${period.name}${end}`]
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** Month names above the weeks they start in, as on GitHub. */
function Months({ f, weeks: { pitch, squares, bands, w }, x, y, dates }: { f: Frame; weeks: Weeks; x: number; y: number; dates: Date[] }) {
  return bands
    .flatMap((b, k) => {
      const until = bands[k + 1]?.first ?? dates.length
      const starts = dates.slice(b.first, until).flatMap((d, j) => (d.getDate() === 1 ? [b.first + j] : []))
      // Each row starts with the month it's in, unless the next one starts right after.
      const near = starts.length > 0 && squares[starts[0]].x < pitch * 2
      return [...(near ? [] : [b.first]), ...starts].map((i) => ({ i, x: near || i !== b.first ? squares[i].x : 0, base: b.y - f.label * 0.42, name: dates[i].toLocaleDateString('en', { month: 'short' }) }))
    })
    .filter((l) => l.x + textWidth(l.name, f.label) <= w)
    .map((l) => (
      <Text key={l.i} x={x + l.x} base={y + l.base} size={f.label}>
        {l.name}
      </Text>
    ))
}

/** Space above each row of weeks for its month names. */
const monthGap = (f: Frame) => Math.round(f.label * (CAP + (f.size === 'wide' ? 0.72 : 0.95)))

/** The rows of a month on a calendar page. */
const weekRows = (w: Wrapped) => Math.ceil((w.perDay.length + w.firstWeekday) / 7)

/** A month as a calendar page: a square per day, with its date in the corner. */
function calendar(w: Wrapped, x: number, y: number, pitch: number, level: number[], shown = w.perDay.length) {
  const squares = w.perDay.map((_, i) => ({
    ...cell(x + ((i + w.firstWeekday) % 7) * pitch, y + Math.floor((i + w.firstWeekday) / 7) * pitch, pitch),
    fill: TOKENS[level[i]],
  }))
  const size = Math.max(20, Math.round(pitch * 0.23))
  const inset = pitch * 0.1
  const dates = squares.map((q, i) => (
    <Text key={i} x={q.x + inset} base={q.y + inset + size * CAP} size={size} color={i < shown ? inkOn(q.fill) : MUTED}>
      {String(i + 1)}
    </Text>
  ))
  return { squares, dates }
}

/** Tokens for the period, and its days. A month under way shows its days ahead as empty. */
function Cover({ f, data }: { f: Frame; data: LookData }) {
  const { s, w, period } = data
  const wide = f.size === 'wide'
  const level = levels(w.perDay)
  const lines = when(f, 'tokens', data)
  // Under the squares of a tall image, which leave it the room.
  const under = wide ? 0 : f.label * 2
  const key = (end: number) => <Key f={f} x={f.area.x} base={wide ? f.area.y + f.area.h : end + under} colors={TOKENS} />

  if (!period.allTime) {
    const rows = weekRows(w)
    const head = Math.round(f.label * (CAP + 0.55))
    const high = (pitch: number) => head + span(rows, pitch)
    // Above a month of six weeks the figure gives way, so the weeks still go from edge to edge.
    const { node, room, pitch } = largest(
      (wide ? [96] : [340, 310, 280, 250, 220]).map((most) => {
        const h = heading(f, fmtCompact(s.tokens), lines, { most })
        return { ...h, pitch: fit(7, rows, h.room.w, h.room.h - head - under) }
      }),
    )
    const { x, y } = place(f, room, span(7, pitch), high(pitch) + under)
    // Days ahead have nothing to show yet: the last hour with tokens is as far as the month got.
    const shown = period.soFar ? Math.max(0, ...s.hours.map((h) => dayIndex(w.from, h.t) + 1)) : undefined
    const { squares, dates } = calendar(w, x, y + head, pitch, level, shown)
    return (
      <Image f={f}>
        <Squares f={f} squares={squares} />
        {dates}
        {WEEKDAYS.map((d, i) => (
          <Text key={d} x={x + i * pitch} base={y + f.label * CAP} size={f.label}>
            {d.slice(0, 3)}
          </Text>
        ))}
        {node}
        {key(y + high(pitch))}
      </Image>
    )
  }

  const { node, room, weeks } = withWeeks(f, fmtCompact(s.tokens), lines, w.perDay.length, w.firstWeekday, { under, least: keyWidth(f.label) })
  const { x, y } = place(f, room, weeks.w, weeks.h + under)
  return (
    <Image f={f}>
      <Squares f={f} squares={weeks.squares.map((q, i) => ({ ...moved(q, x, y), fill: TOKENS[level[i]] }))} />
      <Months f={f} weeks={weeks} x={x} y={y} dates={w.perDay.map((_, i) => dayDate(w, i))} />
      {node}
      {key(y + weeks.h)}
    </Image>
  )
}

/** The first of `tries` with squares about as large as any of them. */
const largest = <T extends { pitch: number }>(tries: T[]) => tries.find((t) => t.pitch >= Math.max(...tries.map((o) => o.pitch)) * 0.985)!

/** A heading and columns of weeks, the figure of a wide image smaller where that makes the squares larger. */
function withWeeks(f: Frame, figure: string, lines: string[], days: number, offset: number, { under = 0, least = 0 } = {}) {
  const tries = (f.size === 'wide' ? [96, 84, 72, 60, 52] : [340]).map((most) => {
    const h = heading(f, figure, lines, { most, least })
    const weeks = layoutWeeks({ days, offset, w: h.room.w, h: h.room.h - under, gap: monthGap(f) })
    return { ...h, weeks, pitch: weeks.pitch }
  })
  return largest(tries)
}

/** The person's GitHub graph for the year, its weeks stacked in rows so the squares stay large. */
function GitHub({ f, github: { days, total, year, soFar } }: { f: Frame; github: NonNullable<LookData['github']> }) {
  const wide = f.size === 'wide'
  const dates = days.map((d) => new Date(`${d.date}T00:00`))
  const end = dates[dates.length - 1]
  const until = soFar ? [`in ${year} so far`] : end.getMonth() === 11 ? [`in ${year}`] : ['January to', `${end.toLocaleDateString('en', { month: 'long' })} ${year}`]
  const figure = fmtNumber(total)
  // Sunday first, as on GitHub.
  const offset = dates[0].getDay()
  const squares = (weeks: Weeks, x: number, y: number) => <Squares f={f} squares={weeks.squares.map((q, i) => ({ ...moved(q, x, y), fill: GITHUB[days[i].level] }))} />

  if (wide) {
    const { node, room, weeks } = withWeeks(f, figure, ['contributions', 'on GitHub', ...until], days.length, offset, { least: keyWidth(20) })
    const { x, y } = place(f, room, weeks.w, weeks.h)
    return (
      <Image f={f}>
        {squares(weeks, x, y)}
        <Months f={f} weeks={weeks} x={x} y={y} dates={dates} />
        {node}
        <Key f={f} x={f.area.x} base={f.area.y + f.area.h} colors={GITHUB} size={20} />
      </Image>
    )
  }

  // Tall: the words beside the figure, so the year gets the height, and the weekdays at the left.
  const a = f.area
  const size = Math.min(f.size === 'story' ? 116 : 92, (a.w * 0.5) / figureWidth(figure, 1))
  const base = a.y + size * CAP
  const words = f.size === 'story' ? 34 : 30
  const side = f.label * 2.4
  const top = base + f.label
  const weeks = layoutWeeks({ days: days.length, offset, w: a.w - side, h: a.y + a.h - top, gap: monthGap(f) })
  const x = a.x + a.w - weeks.w
  const y = a.y + a.h - weeks.h
  return (
    <Image f={f}>
      {squares(weeks, x, y)}
      <Months f={f} weeks={weeks} x={x} y={y} dates={dates} />
      <Line x={a.x} base={base} figure={figure} size={size} words={['contributions on GitHub', until.join(' ')]} wordSize={words} />
      {weeks.bands.flatMap((b) =>
        ['Mon', 'Wed', 'Fri'].map((d, k) => (
          <Text key={`${b.y}${d}`} x={a.x} base={y + b.y + (2 * k + 1) * weeks.pitch + (weeks.pitch - JOINT + f.label * CAP) / 2} size={f.label}>
            {d}
          </Text>
        )),
      )}
    </Image>
  )
}

/** The models with half a percent of the tokens or more, at most five lines with the rest as one. */
function modelRows(s: ShareSummary) {
  const seen = modelTotals(s).filter((m) => m.tokens / s.tokens >= 0.005)
  const rest = (n: number) => s.tokens - seen.slice(0, n).reduce((a, m) => a + m.tokens, 0)
  const top = seen.slice(0, seen.length >= 5 && rest(5) / s.tokens >= 0.005 ? 4 : 5)
  const colors = modelColors(top.map((m) => m.name))
  const rows = top.map((m, i) => ({ ...m, color: colors[i] }))
  if (rest(top.length) / s.tokens >= 0.005) rows.push({ name: 'Other models', tokens: rest(top.length), color: REST })
  return rows.map((r) => ({ ...r, share: r.tokens / s.tokens }))
}

/** What the tokens went to: ten columns of squares are all of them, and each model fills its share. */
function Models({ f, data }: { f: Frame; data: LookData }) {
  const { s } = data
  const a = f.area
  const wide = f.size === 'wide'
  const rows = modelRows(s)
  const total = fmtCompact(s.tokens)
  const line = when({ ...f, size: 'portrait' }, 'tokens', data)[0]
  const big = Math.min({ wide: 60, portrait: 210, story: 280 }[f.size], a.w / figureWidth(total, 1))
  const base = a.y + big * CAP
  const last = wide ? base : base + f.words * 1.65
  const top = last + (wide ? 40 : f.words * 1.5)
  const h = a.y + a.h - top
  // Wide: the name at the left of its squares. Tall: above them.
  const figure = wide ? 52 : 60
  const names = wide ? Math.min(430, Math.max(200, ...rows.map((r) => textWidth(r.name, f.words) + 28))) : 0
  const above = wide ? 0 : figure * CAP + 20
  let pitch = Math.min((a.w - names + JOINT) / 10, wide ? (h + JOINT) / rows.length : Infinity)
  let deep = Math.max(1, Math.floor((h / rows.length - above - (wide ? 0 : 24)) / pitch))
  if (wide) {
    // One row of squares more for each, if they stay nearly as large.
    const smaller = (h + JOINT - (rows.length - 1) * 40) / (rows.length * (deep + 1))
    if (smaller >= pitch * 0.85) [deep, pitch] = [deep + 1, Math.min(pitch, smaller)]
  }
  const block = deep * pitch + above
  const between = rows.length > 1 ? Math.min(wide ? 40 : 80, (h + JOINT - rows.length * block) / (rows.length - 1)) : 0
  const x = a.x + a.w - span(10, pitch)
  return (
    <Image f={f}>
      <Squares
        f={f}
        squares={rows.flatMap((r, i) =>
          Array.from({ length: 10 * deep }, (_, k) => {
            // By the percentage beside it, so no sliver of a square shows for the rest of a percent.
            const tenths = Math.max(1, Math.round(r.share * 100)) / 10
            const q = cell(x + (k % 10) * pitch, top + i * (block + between) + above + Math.floor(k / 10) * pitch, pitch)
            const full = Math.round(Math.min(1, Math.max(0, tenths - (k % 10))) * q.w)
            return [
              { ...q, fill: TOKENS[0] },
              { ...q, w: full, fill: r.color },
            ]
          }).flat(),
        )}
      />
      <Headline wide={wide} x={a.x} base={base} figure={total} size={big} words={line} wordSize={f.words} last={last} />
      {rows.map((r, i) => {
        const y = top + i * (block + between)
        const share = `${Math.round(r.share * 100)}%`
        const size = Math.min(f.words, (wide ? names - 24 : a.w - figureWidth('100%', figure)) / textWidth(r.name, 1))
        return (
          <Fragment key={r.name}>
            <Text figure x={a.x} base={y + figure * CAP} size={figure}>
              {share}
            </Text>
            <Text x={wide ? a.x : a.x + figureWidth(share, figure) + 14} base={y + figure * CAP + (wide ? f.words * 1.35 : 0)} size={size}>
              {r.name}
            </Text>
          </Fragment>
        )
      })}
    </Image>
  )
}

const usd = (n: number) => n.toLocaleString('en', { style: 'currency', currency: 'USD', maximumFractionDigits: n < 100 ? 2 : 0, minimumFractionDigits: n < 100 && n % 1 ? 2 : 0 })

/** What one square stands for, on the baseline `base`. */
function Unit({ f, x, base, color, children, size = f.words }: { f: Frame; x: number; base: number; color: string; children: string; size?: number }) {
  const s = Math.round(size * 0.9)
  return (
    <>
      <div className="absolute" style={{ left: x, top: Math.round(base - size * (CAP / 2) - s / 2), width: s, height: s, background: color }} />
      <Text x={x + s + size * 0.4} base={base} size={size}>
        {children}
      </Text>
    </>
  )
}

const unitWidth = (text: string, size: number) => textWidth(text, size) + size * 1.3

/** The usage at API prices, in squares of a round amount. */
function Value({ f, data }: { f: Frame; data: LookData }) {
  const { s, w, period } = data
  const wide = f.size === 'wide'
  const priced = s.tokens - s.unpricedTokens
  const cost = s.planPrice && s.planPrice * w.months
  const times = cost && s.value / cost
  const facts = [
    priced > 0 && s.value / priced >= 5e-9 && `${usd((s.value / priced) * 1e6)} per million tokens`,
    s.cacheHitRate != null && `${fmtPercent(s.cacheHitRate)} of input came from cache`,
    s.planPrice && times && times >= 0.1 && `${times >= 10 ? fmtNumber(Math.round(times)) : times.toFixed(1)} times a ${usd(s.planPrice)} plan${period.allTime && w.months > 1 ? ` for ${w.months} months` : ''}`,
  ].filter((l) => typeof l === 'string')
  const unit = unitFor(s.value, 0.01)
  const key = `One square is ${usd(unit)}`
  const { node, room, last } = heading(f, usd(s.value), when(f, 'at API prices', data), { least: Math.max(unitWidth(key, f.label), ...facts.map((l) => textWidth(l, f.label))) })
  const n = Math.max(1, Math.round(s.value / unit))
  const small = wide ? f.label : f.label + 4
  const under = wide ? 0 : (facts.length + 1) * small * 1.45 + 10
  const grid = layoutCount(n, room.w, room.h - under, wide ? 'h' : 'w')
  const at = place(f, room, grid.w, grid.h + under)
  const [x, y] = [wide ? at.x : f.area.x, at.y]
  const first = wide ? last + small * 2.6 : y + grid.h + small * 1.9
  return (
    <Image f={f}>
      <Squares f={f} squares={Array.from({ length: n }, (_, i) => ({ ...cell(x + (i % grid.cols) * grid.pitch, y + Math.floor(i / grid.cols) * grid.pitch, grid.pitch), fill: VALUE }))} />
      {node}
      {facts.map((l, i) => (
        <Text key={l} x={f.area.x} base={first + (wide ? i : i + 1) * small * 1.45} size={small}>
          {l}
        </Text>
      ))}
      <Unit f={f} x={f.area.x} base={wide ? f.area.y + f.area.h - 2 : first} color={VALUE} size={small}>{key}</Unit>
    </Image>
  )
}

/** When in the week the tokens came, three hours to a square. */
function Rhythm({ f, data }: { f: Frame; data: LookData }) {
  const { w, period } = data
  const wide = f.size === 'wide'
  const level = levels(w.grid.flatMap((row) => Array.from({ length: 8 }, (_, i) => row[3 * i] + row[3 * i + 1] + row[3 * i + 2])))
  const sums = w.grid.map((row) => row.reduce((a, b) => a + b, 0))
  const top = sums.indexOf(Math.max(...sums))
  const share = Math.round((sums[top] / (sums.reduce((a, b) => a + b, 0) || 1)) * 100)
  const month = period.allTime ? 'all tokens' : `${period.name} tokens`
  const lines = wide ? [period.allTime ? 'of all tokens' : `of ${period.name}`, `${period.allTime ? '' : 'tokens '}came on`, `${WEEKDAYS[top]}s`] : [`of ${month} came on ${WEEKDAYS[top]}s`]
  const { node, room } = heading(f, `${share}%`, lines, { most: wide ? 96 : f.size === 'story' ? 250 : 170 })
  const hours = ['Midnight', '3 am', '6 am', '9 am', 'Noon', '3 pm', '6 pm', '9 pm']
  const head = Math.round(f.label * (CAP + 0.55))
  const side = textWidth(wide ? 'Wednesday' : 'Midnight', f.label) + 22
  const [cols, rows] = wide ? [8, 7] : [7, 8]
  const pitch = fit(cols, rows, room.w - side, room.h - head)
  const { x, y } = place(f, room, span(cols, pitch), span(rows, pitch) + head)
  const heads = wide ? hours.map((h, i) => (i % 2 ? '' : h)) : WEEKDAYS.map((d) => d.slice(0, 3))
  const sides = wide ? WEEKDAYS : hours
  return (
    <Image f={f}>
      <Squares
        f={f}
        squares={level.map((l, k) => {
          const [day, part] = [Math.floor(k / 8), k % 8]
          return { ...cell(x + (wide ? part : day) * pitch, y + head + (wide ? day : part) * pitch, pitch), fill: TOKENS[l] }
        })}
      />
      {heads.map((t, i) => (
        <Text key={i} x={x + i * pitch} base={y + f.label * CAP} size={f.label}>
          {t}
        </Text>
      ))}
      {sides.map((t, i) => (
        <Text key={t} x={wide ? x - side : f.area.x} base={y + head + i * pitch + (pitch - JOINT + f.label * CAP) / 2} size={f.label}>
          {t}
        </Text>
      ))}
      {node}
      <Key f={f} {...(wide ? { x: f.area.x } : { right: f.area.x })} base={wide ? f.area.y + f.area.h : f.area.y + 170 * CAP} colors={TOKENS} />
    </Image>
  )
}

/** A month and the one before as two calendar pages, coloured on one scale. Of a month so far both show the same days. */
function Versus({ f, versus: { before, now } }: { f: Frame; versus: NonNullable<LookData['versus']> }) {
  const a = f.area
  const wide = f.size === 'wide'
  const pages = [before, now].map((m) => ({ ...m, tokens: m.s.tokens, w: deriveWrapped(m.s, { from: m.s.from, days: monthDays(m.s.from) }) }))
  const level = levels(pages.flatMap((m) => m.w.perDay))
  const change = now.s.tokens / before.s.tokens - 1
  const pct = Math.round(Math.abs(change) * 100)
  const figure = change >= 2 ? `${change >= 9 ? fmtCompact(Math.round(change + 1)) : (change + 1).toFixed(1)} times` : `${pct}%`
  const words = change >= 2 ? `the tokens of ${before.name}` : pct === 0 ? `change in tokens from ${before.name}` : `${change < 0 ? 'fewer' : 'more'} tokens than ${before.when}`
  const months = pages.map((m, i) => ({ ...m, level: i ? level.slice(pages[0].w.perDay.length) : level.slice(0, m.w.perDay.length) }))
  const rows = Math.max(...months.map((m) => weekRows(m.w)))
  const big = wide ? 60 : Math.min(f.size === 'story' ? 200 : 150, a.w / figureWidth(figure, 1))
  const base = a.y + big * CAP
  const last = wide ? base : base + f.words * 1.65
  const under = last + (wide ? 38 : f.words * 1.7)
  const h = a.y + a.h - under
  const between = 40
  const label = wide ? 34 : 0
  const pitch = wide ? fit(7, rows, (a.w - between) / 2, h - label) : fit(7, rows, a.w * 0.62, (h - between) / 2)
  const top = under + (wide ? Math.min(24, (h - label - span(rows, pitch)) / 2) : 0)
  return (
    <Image f={f}>
      <Headline wide={wide} x={a.x} base={base} figure={figure} size={big} words={words} wordSize={f.words} last={last} />
      {wide && <Key f={f} right={a.x} base={base} colors={TOKENS} />}
      {months.map((m, i) => {
        const x = wide ? a.x + i * (a.w - span(7, pitch)) : a.x + a.w - span(7, pitch)
        const y = top + (wide ? label : i * (rows * pitch + between))
        const { squares, dates } = calendar(m.w, x, y, pitch, m.level, m.days)
        const tokens = fmtCompact(m.tokens)
        const room = a.w - span(7, pitch) - 24
        const size = Math.min(124, room / figureWidth(tokens, 1))
        return (
          <Fragment key={m.name}>
            <Squares f={f} squares={squares} />
            {dates}
            {wide ? (
              <Text x={x} base={y - 14} size={f.words}>{`${tokens} ${m.when}`}</Text>
            ) : (
              <>
                <Text figure x={a.x} base={y + size * CAP} size={size}>
                  {tokens}
                </Text>
                <Text x={a.x} base={y + size * CAP + f.words * 1.4} size={f.words}>{m.when}</Text>
              </>
            )}
          </Fragment>
        )
      })}
    </Image>
  )
}

/** How many conversations, and the longest one next to the average one, drawn to one scale. */
function Conversations({ f, data }: { f: Frame; data: LookData }) {
  const { count, requests, longest } = data.s.sessions
  const wide = f.size === 'wide'
  const most = longest?.requests ?? 0
  const average = Math.max(1, Math.round(requests / count))
  const many = (k: number) => `${fmtNumber(k)} ${k === 1 ? 'request' : 'requests'}`
  const unit = unitFor(most, 1)
  const key = `One square is ${many(unit)}`
  const { node, room, last } = heading(f, fmtNumber(count), when(f, count === 1 ? 'conversation' : 'conversations', data), { least: Math.max(unitWidth(key, f.label), textWidth(`The average: ${many(average)}`, f.label)) })
  const n = Math.max(1, Math.round(most / unit))
  const small = wide ? f.label : f.label + 4
  const head = small * CAP + 14
  const bottom = f.area.y + f.area.h
  const alone = count === 1
  // The average is one square of its own, on the same scale: where it needs more room, everything gets smaller.
  const ratio = alone ? 0 : Math.sqrt(average / unit)
  const under = wide ? 0 : alone ? (unit > 1 ? small * 2.4 : 0) : small * 4.6
  const largest = layoutCount(n, room.w, room.h - head - under, wide ? 'h' : 'w')
  const gap = small * 2.1 + 14
  const averageTop = last + small * 3 + 14
  const grid = alone
    ? largest
    : sharedScale(largest, ratio, wide ? { side: Math.min(room.x - 44 - f.area.x, bottom - (unit > 1 ? small * 2 : 0) - averageTop) } : { stack: room.h - head - gap })
  const side = Math.max(6, Math.floor(ratio * (grid.pitch - JOINT)))
  const at = place(f, room, grid.w, grid.h + head + Math.max(under, wide || alone ? 0 : gap + side))
  const [x, y] = [wide ? at.x : f.area.x, at.y]
  const averageBase = wide ? averageTop - 14 : y + head + grid.h + small * 2.1
  return (
    <Image f={f}>
      <Squares f={f} squares={Array.from({ length: n }, (_, i) => ({ ...cell(x + (i % grid.cols) * grid.pitch, y + head + Math.floor(i / grid.cols) * grid.pitch, grid.pitch), fill: TALK }))} />
      {node}
      <Text x={x} base={y + small * CAP} size={small}>{count > 1 ? `The longest: ${many(most)}` : many(most)}</Text>
      {count > 1 && (
        <>
          <Text x={f.area.x} base={averageBase} size={small}>{`The average: ${many(average)}`}</Text>
          <div className="absolute" style={{ left: f.area.x, top: Math.floor(averageBase + 14), width: side, height: side, background: TALK }} />
        </>
      )}
      {unit > 1 &&
        (wide ? (
          <Unit f={f} x={f.area.x} base={bottom - 2} color={TALK} size={small}>{key}</Unit>
        ) : (
          <Text right={f.area.x} base={averageBase} size={small}>{key}</Text>
        ))}
    </Image>
  )
}

export const grid: WrappedLook = {
  id: 'grid',
  name: 'Grid',
  slides(data) {
    const { s, versus, github } = data
    const slides: [SlideId, unknown, (f: Frame) => React.ReactNode][] = [
      ['cover', s.tokens > 0, (f) => <Cover f={f} data={data} />],
      ['models', s.tokens > 0 && s.topModels.length > 0, (f) => <Models f={f} data={data} />],
      ['github', github?.days.length, (f) => <GitHub f={f} github={github!} />],
      ['value', s.value >= 0.01, (f) => <Value f={f} data={data} />],
      ['rhythm', s.tokens > 0, (f) => <Rhythm f={f} data={data} />],
      ['versus', versus, (f) => <Versus f={f} versus={versus!} />],
      ['conversations', s.sessions.count > 0 && s.sessions.longest, (f) => <Conversations f={f} data={data} />],
    ]
    return slides.filter(([, has]) => has).map(([id, , draw]) => ({ id, render: (size: Size) => draw(FRAMES[size]) }))
  },
}

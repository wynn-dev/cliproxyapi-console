import { fmtCompact, fmtNumber } from '@/lib/format'
import {
  GITHUB,
  INK,
  JOINT,
  PAPER,
  TOKENS,
  figureWidth,
  inkOn,
  largestBlock,
  layoutDays,
  levels,
  modelColors,
  modelTitle,
  shareOut,
  snakeCol,
  textWidth,
  type Format,
  type Layout,
} from '@/lib/poster'
import type { ShareSummary } from '@/lib/types'
import { dayDate, type Wrapped } from '@/lib/wrapped'

/**
 * The wrapped posters: the person's own days, hours and models as large squares, with one line or two
 * of type. Colours are their own, not the console theme's, so an image looks the same wherever it was made.
 */

export interface PosterPeriod {
  /** "December", with its year unless it's this one. */
  month: string
  soFar: boolean
  /** All time instead: the day it starts on. */
  since?: string
}
const periodWords = (p: PosterPeriod) => (p.since ? `since ${p.since}` : `in ${p.month}${p.soFar ? ' so far' : ''}`)

function Poster({ f, children }: { f: Format; children: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden font-medium" style={{ width: f.w, height: f.h, background: PAPER, color: INK, letterSpacing: '-0.02em' }}>
      {children}
    </div>
  )
}

/** Geist's digits at line height 1: where the baseline falls, how tall they are, and the space before each. */
const BASE = 0.855
const CAP = 0.715
const BEARING: Record<string, number> = { '2': 0.047, '4': 0.016, '5': 0.047, '7': 0.016 }

/** Text on the baseline `base`, from `x` or up to `right`. */
function Text({ x, right, base, size, children, figure, color }: { x?: number; right?: number; base: number; size: number; children: string; figure?: boolean; color?: string }) {
  const left = x != null && figure ? x - size * (BEARING[children[0]] ?? 0.031) : x
  return (
    <div
      className={`absolute whitespace-nowrap ${figure ? 'font-semibold' : ''}`}
      style={{ left, right, top: base - size * BASE, fontSize: size, lineHeight: 1, letterSpacing: figure ? '-0.005em' : undefined, color }}
    >
      {children}
    </div>
  )
}

/** A figure and the words after it on one baseline. */
function Line({ x, base, figure, words, size, wordSize, color }: { x: number; base: number; figure: string; words: string; size: number; wordSize: number; color?: string }) {
  return (
    <div className="absolute flex items-baseline whitespace-nowrap" style={{ left: x - size * (BEARING[figure[0]] ?? 0.031), top: base - size * BASE, fontSize: size, lineHeight: 1, gap: wordSize * 0.42, color }}>
      <span className="font-semibold" style={{ letterSpacing: '-0.005em' }}>
        {figure}
      </span>
      <span style={{ fontSize: wordSize }}>{words}</span>
    </div>
  )
}

function Squares({ f, children }: { f: Format; children: React.ReactNode }) {
  return (
    <svg className="absolute inset-0" width={f.w} height={f.h} viewBox={`0 0 ${f.w} ${f.h}`} shapeRendering="crispEdges" aria-hidden>
      {children}
    </svg>
  )
}

/** The five levels, as on GitHub, on a line of text. */
function Key({ x, right, base, size, colors }: { x?: number; right?: number; base: number; size: number; colors: string[] }) {
  const s = Math.round(size)
  return (
    <div className="absolute flex items-center whitespace-nowrap" style={{ left: x, right, top: base - size * (CAP / 2) - s / 2, height: s, fontSize: size, lineHeight: 1, gap: size * 0.45 }}>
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

/** Space above each row of weeks for its month names. */
const monthGap = (f: Format) => Math.round(f.label * 1.5)

/** Month names above the weeks they start in, as on GitHub. */
function Months({ f, layout: { pitch, squares, bands, x }, dates }: { f: Format; layout: Layout; dates: Date[] }) {
  return bands
    .flatMap((b, k) => {
      const until = bands[k + 1]?.first ?? dates.length
      const starts = dates.slice(b.first, until).flatMap((d, j) => (d.getDate() === 1 ? [b.first + j] : []))
      // Each row starts with the month it's in, unless the next one starts right after.
      const near = starts.length > 0 && squares[starts[0]].x - x < pitch * 2
      return [...(near ? [] : [b.first]), ...starts].map((i) => ({ i, x: near || i !== b.first ? squares[i].x : x, base: b.y - f.label * 0.42, name: dates[i].toLocaleDateString('en', { month: 'short' }) }))
    })
    .filter((l) => l.x + textWidth(l.name, f.label) <= f.w - f.label * 0.5)
    .map((l) => (
      <Text key={l.i} x={l.x} base={l.base} size={f.label}>
        {l.name}
      </Text>
    ))
}

/** Tokens for the period, and its days. A month under way shows its days ahead as empty. */
export function CoverPoster({ f, s, w, period }: { f: Format; s: ShareSummary; w: Wrapped; period: PosterPeriod }) {
  const wide = f.id === 'wide'
  const total = fmtCompact(s.tokens)
  // As large as the shape has room for: a longer total sets smaller.
  const figure = Math.min(f.figure, (f.w - 2 * f.m) / figureWidth(total, 1))
  const base = f.top + figure * CAP
  const words = base + f.words * 1.6
  // Beside the squares there's room for the figure, not for a long line under it.
  const lines = wide && period.soFar ? [`tokens in ${period.month}`, 'so far'] : [`tokens ${periodWords(period)}`]
  const end = words + (lines.length - 1) * f.words * 1.25
  const beside = f.m + Math.max(figureWidth(total, figure), ...lines.map((l) => textWidth(l, f.words))) + 12
  // One month says its name in words; a longer time has it above the weeks.
  const layout = layoutDays({ days: w.perDay.length, offset: w.firstWeekday, format: f, text: { w: beside, h: end + f.words }, gap: period.since ? monthGap(f) : 0 })
  const level = levels(w.perDay)
  return (
    <Poster f={f}>
      <Squares f={f}>
        {layout.squares.map((q, i) => (
          <rect key={i} x={q.x} y={q.y} width={q.w} height={q.h} fill={TOKENS[level[i]]} />
        ))}
      </Squares>
      {period.since && !layout.turned && <Months f={f} layout={layout} dates={w.perDay.map((_, i) => dayDate(w, i))} />}
      <Text figure x={f.m} base={base} size={figure}>
        {total}
      </Text>
      {lines.map((line, i) => (
        <Text key={line} x={f.m} base={words + i * f.words * 1.25} size={f.words}>
          {line}
        </Text>
      ))}
      <Key {...(wide ? { x: f.m } : { right: f.m })} base={wide ? f.bottom : end} size={wide ? 21 : f.label} colors={TOKENS} />
    </Poster>
  )
}

/** Squares across and down each shape: whole ones, exactly. */
const MODEL_GRID = { wide: [16, 9], portrait: [8, 10], story: [9, 16] } as const

/** The models with room for their name in the squares they get, and the rest as one. */
function modelAreas(s: ShareSummary, cols: number, total: number, cell: number, label: number) {
  for (let n = s.topModels.length; n > 0; n--) {
    const top = s.topModels.slice(0, n)
    const colors = modelColors(top.map((m) => m.model))
    const parts = [
      ...top.map((m, i) => ({ name: modelTitle(m.model), tokens: m.tokens, color: colors[i] })),
      { name: 'Other models', tokens: Math.max(0, s.tokens - top.reduce((a, m) => a + m.tokens, 0)), color: TOKENS[0] },
    ]
    const counts = shareOut(parts.map((p) => p.tokens), total)
    let from = 0
    const areas = parts
      .map((p, i) => {
        const block = largestBlock(from, from + counts[i], cols)
        const share = Math.round((p.tokens / s.tokens) * 100)
        return { ...p, share, from, to: (from += counts[i]), block, fits: counts[i] > 0 && textWidth(`${share}% ${p.name}`, label) + label * 1.6 <= block.cols * cell }
      })
      // Less than half a square of everything else goes unsaid.
      .filter((a, i) => i < n || a.to > a.from)
    if (n === 1 || areas.every((a) => a.fits)) return areas
  }
  return []
}

/** What the tokens went to: the whole image shared out in squares, each model a solid area. */
export function ModelsPoster({ f, s, period }: { f: Format; s: ShareSummary; period: PosterPeriod }) {
  const [cols, rows] = MODEL_GRID[f.id]
  const cell = f.w / cols
  const total = cols * rows
  const areas = modelAreas(s, cols, total, cell, f.label)
  const owner = (col: number, row: number) => areas.findIndex((a) => row * cols + snakeCol(row * cols + col, cols) < a.to)
  return (
    <Poster f={f}>
      <Squares f={f}>
        {Array.from({ length: total }, (_, k) => {
          const [col, row] = [k % cols, Math.floor(k / cols)]
          const me = owner(col, row)
          const same = (c: number, r: number) => c >= cols || r >= rows || owner(c, r) === me
          // The joint is filled between squares of one model and left open between two.
          const [right, below] = [same(col + 1, row), same(col, row + 1)]
          const [x, y] = [col * cell, row * cell]
          return (
            <g key={k} fill={areas[me].color}>
              <rect x={x} y={y} width={right ? cell : cell - JOINT} height={cell - JOINT} />
              {below && <rect x={x} y={y + cell - JOINT} width={right && same(col + 1, row + 1) ? cell : cell - JOINT} height={JOINT} />}
            </g>
          )
        })}
      </Squares>
      {areas.map((a, i) => {
        const { block: b } = a
        const color = inkOn(a.color)
        const x = b.col === 0 ? f.m : b.col * cell + f.label * 0.8
        const top = b.row * cell
        if (b.rows >= 3) {
          const base = top + f.top + f.figure * CAP
          return [
            <Text key={a.name} figure x={x} base={base} size={f.figure} color={color}>{`${a.share}%`}</Text>,
            <Text key={`${a.name} name`} x={x} base={base + f.words * 1.6} size={f.words} color={color}>
              {a.name}
            </Text>,
          ]
        }
        const size = b.rows === 2 ? f.figure * 0.58 : f.label
        const middle = top + (b.rows === 2 ? b.rows : 1) * (cell / 2) - (i === areas.length - 1 || top + b.rows * cell >= f.h ? 0 : JOINT / 2)
        return <Line key={a.name} x={x} base={middle + (size * CAP) / 2} figure={a.share < 1 ? 'Under 1%' : `${a.share}%`} words={a.name} size={size} wordSize={b.rows === 2 ? f.words : f.label} color={color} />
      })}
      <Text right={f.m} base={f.top + f.words * CAP} size={f.words} color={inkOn(areas[0].color)}>
        {`${fmtCompact(s.tokens)} tokens ${periodWords(period)}`}
      </Text>
    </Poster>
  )
}

export interface GitHubDay {
  /** "2026-12-23" */
  date: string
  /** 0 to 4, GitHub's own. */
  level: number
  count: number
}

/** The person's GitHub graph for the year so far, its weeks stacked in rows so the squares stay large. */
export function GitHubPoster({ f, days, year }: { f: Format; days: GitHubDay[]; year: number }) {
  const figure = { wide: 60, portrait: 122, story: f.figure }[f.id]
  const base = f.id === 'wide' ? 72 : f.top + figure * CAP
  const words = `contributions on GitHub in ${year}`
  const stacked = f.id === 'story'
  const end = stacked ? base + f.words * 1.6 : base
  const layout = layoutDays({
    days: days.length,
    // Sunday first, as on GitHub.
    offset: new Date(`${days[0].date}T00:00Z`).getUTCDay(),
    format: f,
    text: { w: f.w, h: end + figure * (stacked ? 0 : 0.12) + f.label * 0.4 },
    gap: monthGap(f),
    columnsOnly: true,
  })
  const { pitch, squares, bands, x } = layout
  return (
    <Poster f={f}>
      <Squares f={f}>
        {squares.map((q, i) => (
          <rect key={i} x={q.x} y={q.y} width={q.w} height={q.h} fill={GITHUB[days[i].level]} />
        ))}
      </Squares>
      {stacked ? (
        <>
          <Text figure x={f.m} base={base} size={figure}>
            {fmtNumber(days.reduce((a, d) => a + d.count, 0))}
          </Text>
          <Text x={f.m} base={end} size={f.words}>
            {words}
          </Text>
        </>
      ) : (
        <Line x={f.m} base={base} figure={fmtNumber(days.reduce((a, d) => a + d.count, 0))} words={words} size={figure} wordSize={f.id === 'wide' ? f.words : 38} />
      )}
      {f.id === 'wide' && <Key right={f.m} base={base} size={f.label} colors={GITHUB} />}
      <Months f={f} layout={layout} dates={days.map((d) => new Date(`${d.date}T00:00`))} />
      {x >= f.m + f.label * 2.2 &&
        bands.flatMap((b) =>
          ['Mon', 'Wed', 'Fri'].map((d, k) => (
            <Text key={`${b.y}${d}`} x={f.m} base={b.y + (2 * k + 1) * pitch + (pitch - JOINT + f.label * CAP) / 2} size={f.label}>
              {d}
            </Text>
          )),
        )}
    </Poster>
  )
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** When in the week the tokens came, two hours to a square. */
export function RhythmPoster({ f, w, period }: { f: Format; w: Wrapped; period: PosterPeriod }) {
  const level = levels(w.grid.flatMap((row) => Array.from({ length: 12 }, (_, i) => row[2 * i] + row[2 * i + 1])))
  const sums = w.grid.map((row) => row.reduce((a, b) => a + b, 0))
  const top = sums.indexOf(Math.max(...sums))
  const share = Math.round((sums[top] / (sums.reduce((a, b) => a + b, 0) || 1)) * 100)
  const pitch = 75
  const [x, y] = [f.w + JOINT - 12 * pitch, f.h + JOINT - 7 * pitch]
  return (
    <Poster f={f}>
      <Squares f={f}>
        {level.map((l, k) => (
          <rect key={k} x={x + (k % 12) * pitch} y={y + Math.floor(k / 12) * pitch} width={pitch - JOINT} height={pitch - JOINT} fill={TOKENS[l]} />
        ))}
      </Squares>
      <Line x={f.m} base={72} figure={`${share}%`} words={`of ${period.since ? '' : `${period.month} `}tokens came on ${WEEKDAYS[top]}s`} size={60} wordSize={f.words} />
      <Key right={f.m} base={72} size={f.label} colors={TOKENS} />
      {WEEKDAYS.map((d, i) => (
        <Text key={d} x={f.m} base={y + i * pitch + (pitch - JOINT + f.label * CAP) / 2} size={f.label}>
          {d}
        </Text>
      ))}
      {['Midnight', '6 am', 'Noon', '6 pm'].map((t, i) => (
        <Text key={t} x={x + i * 3 * pitch} base={y - f.label * 0.5} size={f.label}>
          {t}
        </Text>
      ))}
    </Poster>
  )
}

/** The day all time starts on, "October 10", with its year when that isn't this one. */
export const sinceDay = (w: Wrapped) => {
  const d = dayDate(w, 0)
  return d.toLocaleDateString('en', { month: 'long', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

import { SIZES, type Size } from './types.ts'

/**
 * Geometry and colour for the Grid look: the person's days, hours, models and amounts drawn as whole
 * squares, as large as the shape allows, one JOINT apart and clear of every edge by the same margin.
 */

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Frame {
  size: Size
  w: number
  h: number
  /** Where type and squares may go: inside the margin, and in a story clear of Instagram's own controls. */
  area: Box
  /** Font sizes: the words beside a figure, and labels on the picture. */
  words: number
  label: number
}

const frame = (size: Size, m: number, top: number, bottom: number, words: number, label: number): Frame => {
  const { w, h } = SIZES[size]
  return { size, w, h, area: { x: m, y: top, w: w - 2 * m, h: bottom - top }, words, label }
}

export const FRAMES: Record<Size, Frame> = {
  wide: frame('wide', 40, 40, 635, 26, 24),
  portrait: frame('portrait', 56, 56, 1294, 42, 30),
  story: frame('story', 56, 262, 1580, 42, 30),
}

export const JOINT = 4

export const INK = '#141414'
export const PAPER = '#FFFFFF'
/** None, then a quarter each of the days (or hours) with tokens, quietest to busiest. */
export const TOKENS = ['#EFECE6', '#FFC61A', '#FF8A00', '#FF3D0A', '#7A0C2E']
/** GitHub's five levels, none to most. */
export const GITHUB = ['#EFECE6', '#8BE69B', '#2CC564', '#0C8F42', '#06401F']

/** The level of each value among the others that aren't 0: 0 for none, then 1 to 4 by quarter. */
export function levels(values: number[]) {
  const sorted = values.filter((n) => n > 0).sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
  const [a, b, c] = [at(0.25), at(0.5), at(0.75)]
  return values.map((n) => (n <= 0 ? 0 : n >= c ? 4 : n >= b ? 3 : n >= a ? 2 : 1))
}

/** Every edge lands on a whole pixel of the image and stays crisp. */
const snap = Math.round

/** The square in the cell at `x`, `y`, short of the joint after it. */
export function cell(x: number, y: number, pitch: number): Box {
  const [l, t] = [snap(x), snap(y)]
  return { x: l, y: t, w: snap(x + pitch) - JOINT - l, h: snap(y + pitch) - JOINT - t }
}

/** The largest pitch at which `cols` by `rows` squares fit in `w` by `h`. */
export const fit = (cols: number, rows: number, w: number, h: number) => Math.min((w + JOINT) / cols, (h + JOINT) / rows)

/** How far `n` squares reach. */
export const span = (n: number, pitch: number) => n * pitch - JOINT

export interface Weeks {
  pitch: number
  w: number
  h: number
  /** Squares from the top left corner of the block. */
  squares: Box[]
  /** The top and first day of each stacked row of weeks. */
  bands: { y: number; first: number }[]
}

/**
 * Days as columns of weeks, as on GitHub, stacked in as many rows as makes the squares largest. Each
 * row has `gap` above it for its month names. Height left over goes between the rows.
 */
export function layoutWeeks({ days, offset, w, h, gap }: { days: number; /** Weekday of the first day, 0 for the first of the week. */ offset: number; w: number; h: number; gap: number }): Weeks {
  const weeks = Math.ceil((days + offset) / 7)
  const { pitch, bands, cols } = Array.from({ length: 8 }, (_, i) => {
    const cols = Math.ceil(weeks / (i + 1))
    return { bands: i + 1, cols, pitch: fit(cols, 7 * (i + 1), w, h - (i + 1) * gap) }
  }).reduce((a, b) => (b.pitch > a.pitch ? b : a))
  const spare = bands > 1 ? Math.min(gap * 1.5, (h - bands * (gap + 7 * pitch) + JOINT) / (bands - 1)) : 0
  const step = 7 * pitch + gap + spare
  return {
    pitch,
    w: span(cols, pitch),
    h: (bands - 1) * step + gap + span(7, pitch),
    squares: Array.from({ length: days }, (_, i) => {
      const week = Math.floor((i + offset) / 7)
      return cell((week % cols) * pitch, gap + Math.floor(week / cols) * step + ((i + offset) % 7) * pitch, pitch)
    }),
    bands: Array.from({ length: bands }, (_, b) => ({ y: gap + b * step, first: Math.max(0, b * cols * 7 - offset) })),
  }
}

/** `n` squares read row by row, about as large as they get, and filling the room's `along` side where that costs little and leaves no lone square or two at the end. */
export function layoutCount(n: number, w: number, h: number, along: 'w' | 'h') {
  const tries = Array.from({ length: n }, (_, i) => {
    const [cols, rows] = [i + 1, Math.ceil(n / (i + 1))]
    const pitch = fit(cols, rows, w, h)
    return { cols, rows, pitch, w: span(cols, pitch), h: span(rows, pitch) }
  })
  const largest = Math.max(...tries.map((t) => t.pitch))
  const near = tries.filter((t) => t.pitch >= largest * 0.88)
  const even = near.filter((t) => n - (t.rows - 1) * t.cols >= t.cols / 3)
  return (even.length ? even : near).reduce((a, b) => (b[along] > a[along] + 1 || (b[along] > a[along] - 1 && b.pitch > a.pitch) ? b : a))
}

/**
 * A layout next to one more square, `ratio` times as wide as its own: smaller where that one would be wider
 * than `side`, or the two on top of each other higher than `stack`.
 */
export function sharedScale<T extends { cols: number; rows: number; pitch: number }>(layout: T, ratio: number, { side = Infinity, stack = Infinity }: { side?: number; stack?: number }) {
  const { cols, rows } = layout
  const pitch = Math.min(layout.pitch, side / ratio + JOINT, (stack + JOINT * (1 + ratio)) / (rows + ratio))
  return { ...layout, pitch, w: span(cols, pitch), h: span(rows, pitch) }
}

/** A round amount for one square to stand for, so `total` takes at most 60 of them. `least` is the smallest amount there is. */
export function unitFor(total: number, least: number) {
  for (let ten = least; ; ten *= 10) for (const n of [1, 2, 5]) if (total / (n * ten) <= 60) return n * ten
}

/** Everything after the named models. */
export const REST = '#B9B4AA'
const FAMILIES: [RegExp, string[]][] = [
  [/claude/i, ['#FF3D0A', '#FFC61A', '#FF9CC2', '#7A0C2E', '#FF8A00']],
  [/gpt|codex|^o\d/i, ['#141414', '#6B6B6B', '#3D3D3D', '#8A8A8A', '#555555']],
  [/gemini/i, ['#2459FF', '#8FB6FF', '#0B2A8C', '#5C8BFF', '#14389E']],
]
const OTHERS = ['#0C8F42', '#8BE69B', '#06401F', '#0C8F42', '#8BE69B']

/** A colour per model: its maker's, in another shade for each further model of the same maker. */
export function modelColors(names: string[]) {
  const seen = new Map<string[], number>()
  return names.map((name) => {
    const shades = FAMILIES.find(([re]) => re.test(name))?.[1] ?? OTHERS
    const n = seen.get(shades) ?? 0
    seen.set(shades, n + 1)
    return shades[n % shades.length]
  })
}

/** Amounts of money, and conversations: one colour each, theirs alone. */
export const VALUE = '#2459FF'
export const TALK = '#7B3FF2'

/** Black or white, whichever reads better on `hex`. */
export function inkOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return 1.05 / (l + 0.05) > (l + 0.05) / 0.0557 ? '#FFFFFF' : INK
}

/** Roughly how wide `text` sets in Geist Medium, on the safe side. */
export const textWidth = (text: string, size: number) => text.length * size * 0.54

/** The same for a figure like "987.6M", set tight in semibold. */
export const figureWidth = (text: string, size: number) => [...text].reduce((a, c) => a + (/[.,]/.test(c) ? 0.26 : c === 'M' ? 0.88 : c === '%' ? 0.86 : c === ' ' ? 0.24 : c === '1' ? 0.42 : /\d/.test(c) ? 0.61 : 0.66), 0) * size

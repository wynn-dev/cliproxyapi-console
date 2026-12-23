/**
 * Geometry and colour for the wrapped posters: the person's days, hours and models drawn as whole
 * squares, as large as the shape allows. Every square sits flush with the image edge or clear of it by
 * the margin, never cut off, and neighbours are always one JOINT apart.
 */

export type FormatId = 'wide' | 'portrait' | 'story'

export interface Format {
  id: FormatId
  w: number
  h: number
  /** Margin for text, and the least space between a picture and an edge it doesn't touch. */
  m: number
  /** Where text may start and must end; Instagram draws its own controls over the rest of a story. */
  top: number
  bottom: number
  /** Font sizes: the figure, the words beside it, and labels on the picture. */
  figure: number
  words: number
  label: number
}

export const FORMATS: Record<FormatId, Format> = {
  wide: { id: 'wide', w: 1200, h: 675, m: 40, top: 40, bottom: 635, figure: 96, words: 26, label: 24 },
  portrait: { id: 'portrait', w: 1080, h: 1350, m: 56, top: 56, bottom: 1294, figure: 340, words: 44, label: 30 },
  story: { id: 'story', w: 1080, h: 1920, m: 56, top: 262, bottom: 1580, figure: 148, words: 42, label: 30 },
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

export interface Square {
  x: number
  y: number
  w: number
  h: number
}

export interface Layout {
  /** A square and the joint after it. */
  pitch: number
  x: number
  y: number
  squares: Square[]
  /** The top and first day of each stacked row of weeks. */
  bands: { y: number; first: number }[]
  /** Weeks as rows, like a calendar page. */
  turned: boolean
}

/** Half pixels are whole ones in the 2× image, so every edge lands on one and stays crisp. */
export const snap = (n: number) => Math.round(n * 2) / 2

/** `pitch`, or less: `n` squares either fill `size` exactly or leave at least the margin, never a sliver. */
const clear = (pitch: number, n: number, size: number, m: number, inset = false) => {
  const flush = (size + JOINT) / n
  if (pitch >= flush && !inset) return flush
  const aligned = (size + JOINT - m) / n
  // A hair short of the margin looks like a mistake, so it takes the last pixels from the space by the text.
  return pitch > aligned * 0.985 ? aligned : pitch
}

/**
 * Days as squares by week, against the right and bottom edges, as large as they get around the text
 * in the top left corner. Tries weeks as columns, in one row or stacked in several, and weeks as rows
 * like a calendar page.
 */
export function layoutDays({
  days,
  offset,
  format: f,
  text,
  gap = 0,
  columnsOnly = false,
}: {
  days: number
  /** Weekday of the first day, 0 for the first of the week. */
  offset: number
  format: Format
  /** Right and bottom edge of the text. */
  text: { w: number; h: number }
  /** Space above each row of weeks for its month names, which then start clear of the left edge. */
  gap?: number
  /** Weeks as columns, as on GitHub. */
  columnsOnly?: boolean
}): Layout {
  const weeks = Math.ceil((days + offset) / 7)
  const options: { bands: number; cols: number; rows: number; turned: boolean }[] = [1, 2, 3, 4].map((bands) => ({ bands, cols: Math.ceil(weeks / bands), rows: 7, turned: false }))
  if (!columnsOnly) options.push({ bands: 1, cols: 7, rows: weeks, turned: true })
  const sized = options.map((o) => {
    const extra = o.turned ? 0 : o.bands * gap
    const high = o.bands * o.rows
    const below = clear((f.h - text.h - extra + JOINT) / high, o.cols, f.w, f.m, gap > 0 && !o.turned)
    const beside = clear((f.w - text.w + JOINT) / o.cols, high, f.h - extra, f.m)
    return { ...o, pitch: Math.max(below, beside) }
  })
  const best = sized.reduce((a, b) => (b.pitch > a.pitch ? b : a))
  const { pitch, cols, rows, bands, turned } = best
  const x = f.w + JOINT - cols * pitch
  const step = rows * pitch + gap
  const y = f.h + JOINT - rows * pitch - (bands - 1) * step
  const square = (left: number, top: number): Square => {
    const [l, t] = [snap(left), snap(top)]
    return { x: l, y: t, w: snap(left + pitch) - JOINT - l, h: snap(top + pitch) - JOINT - t }
  }
  return {
    pitch,
    x,
    y,
    turned,
    squares: Array.from({ length: days }, (_, i) => {
      const day = (i + offset) % 7
      const week = Math.floor((i + offset) / 7)
      return turned
        ? square(x + day * pitch, y + week * pitch)
        : square(x + (week % cols) * pitch, y + Math.floor(week / cols) * step + day * pitch)
    }),
    bands: Array.from({ length: bands }, (_, b) => ({ y: y + b * step, first: Math.max(0, b * cols * 7 - offset) })),
  }
}

/** `total` whole squares shared out by value, largest remainders first, so they always add up. */
export function shareOut(values: number[], total: number) {
  const sum = values.reduce((a, b) => a + b, 0) || 1
  const exact = values.map((v) => (v / sum) * total)
  const out = exact.map(Math.floor)
  const left = total - out.reduce((a, b) => a + b, 0)
  exact
    .map((e, i) => ({ i, rest: e - out[i] }))
    .sort((a, b) => b.rest - a.rest)
    .slice(0, left)
    .forEach(({ i }) => out[i]++)
  return out
}

/**
 * Squares read row by row, every other row backwards, so a run of them never breaks at the end of a
 * row. The column of square `k`.
 */
export const snakeCol = (k: number, cols: number) => (Math.floor(k / cols) % 2 ? cols - 1 - (k % cols) : k % cols)

/** The largest whole block among squares `from` to `to` of the snake, as columns and rows. */
export function largestBlock(from: number, to: number, cols: number) {
  let best = { col: 0, row: 0, cols: 0, rows: 0 }
  const last = Math.floor((to - 1) / cols)
  for (let a = Math.floor(from / cols); a <= last; a++) {
    let [l, r] = [0, cols]
    for (let b = a; b <= last; b++) {
      const ends = [snakeCol(Math.max(from, b * cols), cols), snakeCol(Math.min(to, (b + 1) * cols) - 1, cols)]
      l = Math.max(l, Math.min(...ends))
      r = Math.min(r, Math.max(...ends) + 1)
      if (r > l && (r - l) * (b - a + 1) > best.cols * best.rows) best = { col: l, row: a, cols: r - l, rows: b - a + 1 }
    }
  }
  return best
}

const WORDS: Record<string, string> = { gpt: 'GPT', claude: 'Claude', gemini: 'Gemini', glm: 'GLM', xhigh: 'xHigh' }

/** A model id as people write it: "claude-opus-5-5" is "Claude Opus 5.5", "gpt-6.3-astra" "GPT-6.3 Astra". */
export function modelTitle(id: string) {
  const name = id
    .replace(/^.*\//, '')
    .replace(/-20\d{6}$/, '')
    .replace(/(\d)-(?=\d)/g, '$1.')
    .split('-')
    .map((w) => WORDS[w] ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
  return name.replace(/^GPT (?=\d)/, 'GPT-')
}

const FAMILIES: [RegExp, string[]][] = [
  [/claude/, ['#FF3D0A', '#FFC61A', '#FF9CC2', '#7A0C2E', '#FF8A00']],
  [/gpt|codex|^o\d/, ['#141414', '#6B6B6B', '#A8A49C', '#6B6B6B', '#A8A49C']],
  [/gemini/, ['#2459FF', '#8FB6FF', '#0B2A8C', '#8FB6FF', '#0B2A8C']],
]
const OTHERS = ['#0C8F42', '#8BE69B', '#06401F', '#0C8F42', '#8BE69B']

/** A colour per model: its maker's, in another shade for each further model of the same maker. */
export function modelColors(ids: string[]) {
  const seen = new Map<string[], number>()
  return ids.map((id) => {
    const shades = FAMILIES.find(([re]) => re.test(id))?.[1] ?? OTHERS
    const n = seen.get(shades) ?? 0
    seen.set(shades, n + 1)
    return shades[n % shades.length]
  })
}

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
export const figureWidth = (text: string, size: number) => [...text].reduce((a, c) => a + (/[.,]/.test(c) ? 0.26 : c === 'M' ? 0.88 : /\d/.test(c) ? 0.61 : 0.66), 0) * size

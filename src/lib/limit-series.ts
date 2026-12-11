// Limit history as lines of share left: each account's limit split into its windows (start to
// reset), cleaned of readings two sources disagree on, and the running one projected to its reset.
// No imports, so the tests run it as is.

/** One row of limit history, as /console/api/limits/history returns it (server/limit-history.ts). */
export interface LimitSample {
  name: string
  window: string
  label: string
  ts: number
  used: number | null
  resetsAt: number | null
  status: string
}

const DAY = 86_400_000

/** How long a window lasts, from the label limitWindows gives it ("5h", "Weekly", "Fable", "Claude and GPT · 5h", "2d"). */
export function windowSpan(label: string): number | undefined {
  const span = label.split(' · ').pop()!.trim()
  if (span === 'Weekly' || span === 'Fable') return 7 * DAY
  const m = /^(\d+)(m|h|d)$/.exec(span)
  if (!m) return undefined
  return Number(m[1]) * { m: 60_000, h: 3_600_000, d: DAY }[m[2] as 'm' | 'h' | 'd']
}

export interface Point {
  t: number
  /** Share left, 0 to 1. */
  left: number
}

export interface Window {
  start: number
  resetsAt: number
  points: Point[]
}

export interface Projection {
  /** Share used per hour since the window started; 0 when nothing was used in it. */
  perHour: number
  /** Too little of the window has passed to tell where it ends: no run-out, no line. */
  tooEarly?: boolean
  /** When the limit runs out at that pace, if before the reset. */
  runsOutAt?: number
  /** Share left at the reset at that pace, when it lasts. */
  leftAtReset?: number
}

export interface LimitSeries {
  key: string
  name: string
  provider: string
  windowId: string
  label: string
  span: number
  /** The window running now, if the limit has one (a limit that reset since is full and has none). */
  current?: Window
  left: number
  projection?: Projection
}

/** Readings whose reset times differ by less than this belong to one window (Codex's drift by seconds). */
const SAME_RESET_MS = 10 * 60_000
/** A gap this long between readings was idle: hold the level, then drop at the next reading. */
const IDLE_GAP_MS = 30 * 60_000
/** No forecast until this share of a window has passed (a day of a week)... */
const SETTLE_SHARE = 1 / 7
/** ...unless this much of the limit is already used. */
const SETTLE_USED = 0.25
/** Past half the limit used, the last day's pace warns too: a surge late in the window. */
const SURGE_USED = 0.5
/** A run-out closer to the reset than this share of the window (7 hours of a week) reads as lasting. */
const MARGIN_SHARE = 1 / 24

const leftOf = (s: LimitSample) => (s.status === 'exhausted' ? 0 : 1 - Math.min(1, Math.max(0, s.used ?? 0)))

/**
 * Share left only falls within a window, so a reading above the level is noise (two sources a few
 * seconds apart) unless the readings after it agree: a reset granted mid-window.
 */
function steady(raw: Point[]) {
  const out: Point[] = []
  let level = 1
  raw.forEach((p, i) => {
    const confirmed = p.left - level > 0.2 && raw.slice(i + 1, i + 3).every((q) => q.left > level + 0.2)
    if (p.left > level && !confirmed) return
    level = p.left
    out.push(p)
  })
  return out
}

function toWindows(samples: LimitSample[], span: number, from: number): Window[] {
  const out: Window[] = []
  for (const s of samples) {
    if (s.used === null || !s.resetsAt) continue
    let w = out[out.length - 1]
    if (!w || Math.abs(w.resetsAt - s.resetsAt) > SAME_RESET_MS) {
      if (w && s.resetsAt < w.resetsAt) continue
      w = { start: s.resetsAt - span, resetsAt: s.resetsAt, points: [] }
      out.push(w)
    }
    w.points.push({ t: s.ts, left: leftOf(s) })
  }
  for (const w of out) {
    // A window starts full; one that started before the history asked for starts at its first reading.
    const pts: Point[] = w.start >= from ? [{ t: w.start, left: 1 }] : []
    for (const p of steady(w.points)) {
      const prev = pts[pts.length - 1]
      if (!prev) {
        pts.push(p)
        continue
      }
      // Readings only come while the account is in use: a long gap was idle, so hold the level until just before the next.
      if (p.t - prev.t > IDLE_GAP_MS && p.left !== prev.left) pts.push({ t: p.t - 5 * 60_000, left: prev.left })
      pts.push(p)
    }
    w.points = pts
  }
  return out
}

/**
 * The pace so far: share used since the window started over the time since, projected to the reset.
 * A burst moves it a little and a pause slows it, so it doesn't swing within a day. Until a seventh
 * of the window has passed, or a quarter of the limit is used, it is too early to tell. Past half
 * used, the last day's pace warns too, if it is faster. A run-out only a few hours before the reset
 * (a 24th of the window) reads as lasting, so an account used right at its budget doesn't flip.
 */
function project(w: Window, now: number, span: number): Projection {
  const left = w.points[w.points.length - 1].left
  const elapsed = now - w.start
  // Every drop since the window started full, so use before a reset granted mid-window counts too.
  let used = 0
  let prev = 1
  for (const p of w.points) {
    used += Math.max(0, prev - p.left)
    prev = p.left
  }
  const perHour = elapsed > 0 ? used / (elapsed / 3_600_000) : 0
  if (left <= 0) return { perHour, runsOutAt: w.points.find((p) => p.left <= 0)?.t }
  if (perHour <= 0) return { perHour: 0, leftAtReset: left }
  if (elapsed < span * SETTLE_SHARE && used < SETTLE_USED) return { perHour, tooEarly: true }
  const recent = used >= SURGE_USED ? lastDayPace(w, now, elapsed) : 0
  const pace = Math.max(perHour, recent)
  const runsOutAt = now + (left / pace) * 3_600_000
  if (runsOutAt < w.resetsAt - span * MARGIN_SHARE) return { perHour: pace, runsOutAt }
  return { perHour, leftAtReset: Math.max(0, left - perHour * ((w.resetsAt - now) / 3_600_000)) }
}

/** Share used per hour over the last day (all of the window, if it is younger). */
function lastDayPace(w: Window, now: number, elapsed: number) {
  const lookback = Math.min(elapsed, DAY)
  let used = 0
  let prev: number | undefined
  for (const p of w.points) {
    if (p.t >= now - lookback && prev !== undefined) used += Math.max(0, prev - p.left)
    prev = p.left
  }
  return used / (lookback / 3_600_000)
}

/**
 * Every account's limits as windows of share left over time, with the running window projected to
 * its reset. `providers` names the accounts to include; `from` is where the history starts.
 */
export function limitSeries(samples: LimitSample[], providers: Map<string, string>, now: number, from: number): LimitSeries[] {
  const groups = new Map<string, LimitSample[]>()
  for (const s of samples) {
    if (s.window === 'account' || !providers.has(s.name)) continue
    // Group by label so history stays one series if a provider moves a window between slots/ids (e.g. Codex Weekly).
    const key = `${s.name}\n${s.label || s.window}`
    const rows = groups.get(key)
    if (rows) rows.push(s)
    else groups.set(key, [s])
  }
  const out: LimitSeries[] = []
  for (const [key, rows] of groups) {
    rows.sort((a, b) => a.ts - b.ts)
    const last = rows[rows.length - 1]
    const span = windowSpan(last.label)
    if (!span) continue
    const windows = toWindows(rows, span, from)
    const open = windows[windows.length - 1]
    const current = open && open.resetsAt > now ? open : undefined
    if (current) current.points.push({ t: now, left: current.points[current.points.length - 1].left })
    const provider = providers.get(last.name)!
    out.push({
      key,
      name: last.name,
      provider,
      windowId: last.window,
      label: last.label,
      span,
      current,
      left: current ? current.points[current.points.length - 1].left : 1,
      projection: current ? project(current, now, span) : undefined,
    })
  }
  return out
}

/** Where the running window is headed: the end of its projection, at run-out or at the reset. */
export function projectionEnd(s: LimitSeries): Point | undefined {
  const w = s.current
  const p = s.projection
  if (!w || !p || p.tooEarly || s.left <= 0) return undefined
  if (p.runsOutAt) return { t: p.runsOutAt, left: 0 }
  return { t: w.resetsAt, left: Math.max(0, p.leftAtReset ?? s.left) }
}

/** The projected share left at `t`, between now and the reset. */
export function projectedAt(s: LimitSeries, now: number, t: number) {
  const end = projectionEnd(s)
  if (!end || t < now || t > s.current!.resetsAt) return undefined
  if (t >= end.t) return end.left
  return s.left + ((end.left - s.left) * (t - now)) / (end.t - now)
}

/** The share left at `t` along a window's points: the last reading at or before it. */
export function leftAt(pts: Point[], t: number) {
  let v: number | undefined
  for (const p of pts) {
    if (p.t > t) break
    v = p.left
  }
  return v
}

/**
 * The chart's tabs: every limit with a running window, and the one asked for (a gaugeKey) even when
 * its windows all reset since, or it has no readings at all (`blank` makes its empty tab). Shown:
 * the one asked for, else the first.
 */
export function chartTabs<G extends { key: string; series: { current?: unknown }[] }>(gauges: G[], pick: string | undefined, blank: (key: string) => G) {
  const tabs = gauges.filter((g) => g.key === pick || g.series.some((s) => s.current))
  if (pick && !tabs.some((g) => g.key === pick)) tabs.push(blank(pick))
  return { tabs, shown: tabs.find((g) => g.key === pick) ?? tabs[0] }
}

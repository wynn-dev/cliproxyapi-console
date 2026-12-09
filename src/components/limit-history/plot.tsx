import { addDays, addHours, format, startOfDay, startOfHour } from 'date-fns'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Point } from '@/lib/limit-series'
import { cn } from '@/lib/utils'

export interface Scales {
  x: (t: number) => number
  y: (left: number) => number
  t: (px: number) => number
  width: number
  height: number
  left: number
  right: number
  top: number
  bottom: number
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(Math.round(el.getBoundingClientRect().width))
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

/** An SVG plot of share left (1 at the top, 0 at the bottom) over the times [x0, x1], as wide as its container. */
export function Plot({
  x0,
  x1,
  height,
  pad,
  children,
  overlay,
  onHover,
  label,
}: {
  x0: number
  x1: number
  height: number
  pad: { l: number; r: number; t: number; b: number }
  children: (s: Scales) => ReactNode
  /** HTML over the plot, such as a tooltip. */
  overlay?: (s: Scales) => ReactNode
  /** The time under the pointer, or undefined once it leaves the plot area. */
  onHover?: (t: number | undefined) => void
  label: string
}) {
  const [ref, width] = useWidth()
  const w = Math.max(1, width - pad.l - pad.r)
  const h = Math.max(1, height - pad.t - pad.b)
  const s: Scales = {
    x: (t) => pad.l + ((t - x0) / (x1 - x0 || 1)) * w,
    y: (left) => pad.t + (1 - left) * h,
    t: (px) => x0 + ((px - pad.l) / w) * (x1 - x0),
    width,
    height,
    left: pad.l,
    right: pad.l + w,
    top: pad.t,
    bottom: pad.t + h,
  }
  return (
    <div ref={ref} className={cn('relative', onHover && 'touch-pan-y')} style={{ height }}>
      {width > 0 && (
        <>
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={label}
            className="block overflow-visible"
            onPointerMove={
              onHover &&
              ((e) => {
                const px = e.clientX - e.currentTarget.getBoundingClientRect().left
                onHover(px < s.left || px > s.right ? undefined : s.t(px))
              })
            }
            onPointerLeave={onHover && (() => onHover(undefined))}
          >
            {children(s)}
          </svg>
          {overlay?.(s)}
        </>
      )}
    </div>
  )
}

export const linePath = (pts: Point[], s: Scales) => pts.map((p, i) => `${i ? 'L' : 'M'}${s.x(p.t).toFixed(1)},${s.y(p.left).toFixed(1)}`).join('')

/** Recessive hairlines at 100%, 50% and 0% left, labelled on the left. */
export function Grid({ s }: { s: Scales }) {
  return (
    <g>
      {[1, 0.5, 0].map((v) => (
        <g key={v}>
          <line x1={s.left} x2={s.right} y1={s.y(v)} y2={s.y(v)} stroke="var(--border)" strokeWidth={1} shapeRendering="crispEdges" />
          <text x={s.left - 8} y={s.y(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10.5px] tabular">
            {v === 0 ? '0' : `${v * 100}%`}
          </text>
        </g>
      ))}
    </g>
  )
}

/** Time ticks at least `minPx` apart: hours within a day and a half, days beyond. */
export function timeTicks(x0: number, x1: number, s: Scales, minPx = 56) {
  const span = x1 - x0
  const px = s.right - s.left
  const out: { t: number; label: string }[] = []
  if (span <= 36 * 3_600_000) {
    const step = [1, 2, 3, 6, 12].find((h) => (px / span) * h * 3_600_000 >= minPx) ?? 12
    for (let t = startOfHour(x0).getTime(); t <= x1; t = addHours(t, 1).getTime()) {
      if (t >= x0 && new Date(t).getHours() % step === 0) out.push({ t, label: format(t, 'HH:mm') })
    }
  } else {
    const dayPx = (px / span) * 86_400_000
    const every = dayPx >= minPx ? 1 : dayPx * 2 >= minPx ? 2 : 7
    let i = 0
    for (let t = startOfDay(x0).getTime(); t <= x1; t = addDays(t, 1).getTime(), i++) {
      if (t >= x0 && i % every === 0) out.push({ t, label: format(t, dayPx >= 40 ? 'EEE d' : 'd') })
    }
  }
  return out
}

export function TimeAxis({ s, x0, x1 }: { s: Scales; x0: number; x1: number }) {
  return (
    <g>
      {timeTicks(x0, x1, s).map(({ t, label }) => (
        <text key={t} x={s.x(t)} y={s.bottom + 15} textAnchor="middle" className="fill-muted-foreground text-[10.5px] tabular">
          {label}
        </text>
      ))}
    </g>
  )
}

/** A vertical hairline at now, labelled above the plot. */
export function NowLine({ s, now }: { s: Scales; now: number }) {
  const x = s.x(now)
  return (
    <g>
      <line x1={x} x2={x} y1={s.top - 4} y2={s.bottom} stroke="var(--foreground)" strokeOpacity={0.28} strokeWidth={1} shapeRendering="crispEdges" />
      <text x={x} y={s.top - 8} textAnchor="middle" className="fill-muted-foreground text-[10.5px]">
        now
      </text>
    </g>
  )
}

/** The reserve the console keeps back, as an amber hairline across the plot. */
export function ReserveLine({ s, at }: { s: Scales; at: number }) {
  if (!at) return null
  return (
    <g>
      <line x1={s.left} x2={s.right} y1={s.y(at)} y2={s.y(at)} stroke="var(--warning)" strokeOpacity={0.55} strokeWidth={1} shapeRendering="crispEdges" />
      <text x={s.right} y={s.y(at) - 4} textAnchor="end" className="fill-muted-foreground text-[10px]">
        reserve {Math.round(at * 100)}%
      </text>
    </g>
  )
}

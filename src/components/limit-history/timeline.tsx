import { format } from 'date-fns'
import { useEffect, useRef, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/use-now'
import { fmtAbout, fmtAt } from '@/lib/insights'
import { chartTabs, leftAt, projectedAt, projectionEnd, type LimitSeries, type Point } from '@/lib/limit-series'
import { cn } from '@/lib/utils'
import { onShowLimitChart } from './link'
import { Grid, NowLine, Plot, ReserveLine, TimeAxis, type Scales } from './plot'
import { blankGauge, useLimitSeries } from './use-series'

/** Account colors, in a fixed order by the account's place among its provider's (checked apart for color blindness, light and dark). */
const ACCOUNT_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-7)', 'var(--chart-5)', 'var(--chart-4)']
/** Past a provider's sixth account, a neutral line rather than a color used twice: the legend names it. */
const accountColor = (index: number) => ACCOUNT_COLORS[index] ?? 'var(--muted-foreground)'

const linePath = (pts: Point[], s: Scales) => pts.map((p, i) => `${i ? 'L' : 'M'}${s.x(p.t).toFixed(1)},${s.y(p.left).toFixed(1)}`).join('')

const pct = (left: number) => `${Math.round(left * 100)}%`

/**
 * The Overview's chart of limits going down: one limit at a time, every account a line through its
 * current window, projected at its pace so far to the run-out or the reset.
 */
export function LimitTimeline() {
  const now = useNow(60_000)
  const { gauges, name, accountIndex, reserveOf, loading } = useLimitSeries(now)
  const [pick, setPick] = useState<string>()
  // The account a link picked out, and the one under the pointer, which wins while there is one.
  const [picked, setPicked] = useState<string>()
  const [hovered, setHovered] = useState<string>()
  const [off, setOff] = useState<string[]>([])
  const [hover, setHover] = useState<number>()
  const mobile = useIsMobile()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(
    () =>
      onShowLimitChart((r) => {
        setPick(r.gauge)
        setPicked(r.account)
        setOff([])
        ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }),
    [],
  )

  // A tab per limit with a running window, and the one a link asked for even if it has none.
  const { tabs, shown: g } = chartTabs(gauges, pick, blankGauge)
  const color = (s: LimitSeries) => accountColor(accountIndex(s.name))
  const shown = g ? g.series.filter((s) => s.current && !off.includes(s.key)) : []
  // From the earliest window's start to the latest reset, and at least an hour either side of now.
  const x0 = Math.min(...shown.map((s) => s.current!.start), now - 3_600_000)
  const x1 = Math.max(...shown.map((s) => s.current!.resetsAt), now + 3_600_000)
  // No reserve covers Antigravity accounts, whose limits share the 5-hour and weekly labels.
  const reserve = g && g.provider !== 'antigravity' ? reserveOf(g.label) : 0
  // Only a drawn line can be picked out: one that reset since isn't, and fading the rest would leave none.
  const focusKey = hovered ?? (picked && g?.series.find((s) => s.name === picked)?.key)
  const focus = shown.some((s) => s.key === focusKey) ? focusKey : undefined
  const dim = (s: LimitSeries) => (focus && focus !== s.key ? 0.18 : 1)

  return (
    <Card ref={ref} id="limits-over-time" className="scroll-mt-16">
      <CardHeader>
        <CardTitle>Limits over time</CardTitle>
        <CardDescription>What each account has left, through its current window to the reset.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <Skeleton className="h-64 w-full" />
        ) : !g ? (
          <p className="text-sm text-muted-foreground">No limit readings yet: they build up as accounts serve requests.</p>
        ) : (
          <>
            <div role="tablist" className="-mt-1 flex flex-wrap gap-x-5 gap-y-1 border-b">
              {tabs.map((x) => (
                <button
                  key={x.key}
                  type="button"
                  role="tab"
                  aria-selected={x.key === g.key}
                  onClick={() => (setPick(x.key), setPicked(undefined))}
                  className={cn(
                    '-mb-px border-b-[1.5px] pb-2 text-[0.8rem] transition-colors',
                    x.key === g.key ? 'border-foreground font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {x.title}
                </button>
              ))}
            </div>
            {!g.series.some((x) => x.current) ? (
              <p className="grid place-items-center text-sm text-muted-foreground" style={{ height: mobile ? 190 : 230 }}>
                {g.series.length ? 'No window running: every account is full since its reset.' : 'No readings yet: they build up as this limit is used.'}
              </p>
            ) : (
              <Plot
                label={`${g.title}: share left per account over time`}
                x0={x0}
                x1={x1}
                height={mobile ? 190 : 230}
                pad={{ l: 34, r: 6, t: 20, b: 22 }}
                onHover={setHover}
                overlay={(s) => hover !== undefined && <Tip s={s} t={hover} now={now} series={shown} name={name} color={color} />}
              >
                {(s) => (
                  <>
                    <Grid s={s} />
                    <TimeAxis s={s} x0={x0} x1={x1} />
                    <ReserveLine s={s} at={reserve} />
                    <NowLine s={s} now={now} />
                    {shown.map((x) => {
                      const w = x.current!
                      const end = projectionEnd(x)
                      return (
                        <g key={x.key} opacity={dim(x)} onPointerEnter={() => setHovered(x.key)} onPointerLeave={() => setHovered(undefined)}>
                          {/* The reset: back to full. */}
                          <line x1={s.x(w.resetsAt)} x2={s.x(w.resetsAt)} y1={s.y(end?.t === w.resetsAt ? end.left : 0)} y2={s.y(1)} stroke={color(x)} strokeOpacity={0.45} strokeWidth={1} />
                          <circle cx={s.x(w.resetsAt)} cy={s.y(1)} r={2.5} fill={color(x)} />
                          {end && <path d={`M${s.x(now)},${s.y(x.left)}L${s.x(end.t)},${s.y(end.left)}`} stroke={color(x)} strokeWidth={1.5} strokeDasharray="3 3" fill="none" />}
                          <path d={linePath(w.points, s)} stroke={color(x)} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
                          {/* A wider, invisible stroke to hover. */}
                          <path d={linePath(w.points, s)} stroke="transparent" strokeWidth={12} fill="none" />
                          {end?.left === 0 && <circle cx={s.x(end.t)} cy={s.y(0)} r={4} fill={color(x)} stroke="var(--background)" strokeWidth={2} />}
                          <circle cx={s.x(now)} cy={s.y(x.left)} r={4} fill={color(x)} stroke="var(--background)" strokeWidth={2} />
                        </g>
                      )
                    })}
                    {hover !== undefined && <line x1={s.x(hover)} x2={s.x(hover)} y1={s.top} y2={s.bottom} stroke="var(--foreground)" strokeOpacity={0.4} strokeWidth={1} shapeRendering="crispEdges" />}
                  </>
                )}
              </Plot>
            )}
            <ul className={cn('divide-y', g.series.length > 0 && 'border-t')}>
              {g.series.map((x) => {
                const o = outcome(x, now)
                const hidden = off.includes(x.key)
                return (
                  <li key={x.key}>
                    <button
                      type="button"
                      onPointerEnter={() => setHovered(x.key)}
                      onPointerLeave={() => setHovered(undefined)}
                      onClick={() => (setOff((v) => (hidden ? v.filter((k) => k !== x.key) : [...v, x.key])), setPicked(undefined))}
                      aria-pressed={!hidden}
                      title={hidden ? 'Show this line' : 'Hide this line'}
                      className={cn(
                        'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-3 py-2 text-left text-[0.84rem] sm:grid-cols-[14px_minmax(0,14rem)_3.5rem_minmax(0,1fr)]',
                        hidden && 'opacity-40',
                      )}
                    >
                      <span aria-hidden className="h-0.5 w-3.5 rounded-full" style={{ background: color(x) }} />
                      <span className="truncate">{name(x.name)}</span>
                      <span className={cn('text-right font-medium tabular', x.current && x.left <= 0 && 'text-critical')}>{pct(x.left)}</span>
                      <span className="col-start-2 col-end-4 flex min-w-0 items-center gap-2 text-xs text-muted-foreground sm:col-start-4 sm:col-end-5 sm:pl-4">
                        <ToneDot tone={o.tone} />
                        <span className="truncate">{o.text}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  )
}

type Tone = 'bad' | 'warn' | 'ok' | 'idle'

/** How the window ends, in a few words: "Runs out Thu ~14:00 · 13h early". */
function outcome(s: LimitSeries, now: number): { text: string; tone: Tone } {
  const w = s.current
  const p = s.projection
  if (!w || !p) return { text: 'Full · unused since it reset', tone: 'idle' }
  const reset = fmtAt(w.resetsAt, now)
  if (s.left <= 0) return { text: `Out until ${reset}`, tone: 'bad' }
  if (p.tooEarly) return { text: `Too early to forecast · resets ${reset}`, tone: 'idle' }
  if (p.runsOutAt) {
    const h = Math.round((w.resetsAt - p.runsOutAt) / 3_600_000)
    return { text: `Runs out ${fmtAbout(p.runsOutAt, now)}${h >= 1 ? ` · ${h >= 48 ? `${Math.round(h / 24)}d` : `${h}h`} early` : ''}`, tone: 'warn' }
  }
  if (p.perHour <= 0) return { text: `Idle · resets ${reset}`, tone: 'idle' }
  return { text: `Lasts · ~${pct(p.leftAtReset ?? 0)} left · resets ${reset}`, tone: 'ok' }
}

function ToneDot({ tone }: { tone: Tone }) {
  const color = tone === 'bad' ? 'bg-critical' : tone === 'warn' ? 'bg-warning' : tone === 'ok' ? 'bg-success' : 'bg-muted-foreground/40'
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', color)} />
}

/** Every shown account at the time under the pointer: its reading, or where its pace takes it. */
function Tip({ s, t, now, series, name, color }: { s: Scales; t: number; now: number; series: LimitSeries[]; name: (n: string) => string; color: (s: LimitSeries) => string }) {
  const rows = series
    .map((x) => ({ x, v: t <= now ? (t >= x.current!.start ? leftAt(x.current!.points, t) : undefined) : projectedAt(x, now, t) }))
    .filter((r) => r.v !== undefined)
  if (!rows.length) return null
  const left = s.x(t)
  const flip = left > s.width - 220
  return (
    <div
      className="pointer-events-none absolute z-10 min-w-44 rounded-md border bg-popover px-2.5 py-2 text-xs shadow-sm"
      style={{ top: s.top, left: flip ? undefined : left + 10, right: flip ? s.width - left + 10 : undefined }}
    >
      <div className="mb-1 text-muted-foreground">
        {format(t, 'EEE d MMM, HH:mm')}
        {t > now && ' · at the pace so far'}
      </div>
      {rows.map(({ x, v }) => (
        <div key={x.key} className="flex items-center gap-2 py-0.5">
          <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: color(x) }} />
          <span className="min-w-0 flex-1 truncate">{name(x.name)}</span>
          <span className="font-medium tabular">{pct(v!)}</span>
        </div>
      ))}
    </div>
  )
}

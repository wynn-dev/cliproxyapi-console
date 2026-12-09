import { useQuery } from '@tanstack/react-query'
import { Countdown } from '@/components/credentials/status'
import { holdLabel, reserveHold } from '@/components/credentials/lib'
import { showLimitChart, type LimitChartRequest } from '@/components/limit-history/link'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { fmtAgo, fmtWhen } from '@/lib/format'
import { RESERVE_WINDOWS, gaugeKey, limitWindows, type LimitReading, type LimitWindow, type PoolLimit } from '@/lib/limits'
import { providerLabel } from '@/lib/providers'
import { queries } from '@/lib/queries'
import type { AgyStatus, Credential, ReserveStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

function fmtUntil(ms: number) {
  const m = Math.max(1, Math.round(ms / 60_000))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (d) return `${d}d ${h}h`
  return h ? `${h}h ${m % 60}m` : `${m}m`
}

/**
 * Limits every model shares. A reading can lack the others (a limit check has Fable only when the
 * provider's answer lists it), which then come from an older reading. The stored reading already
 * keeps the last Fable window known (FABLE_READ_AT), with its own time.
 */
const SHARED_WINDOWS = new Set(['5h', '7d', ':primary', ':secondary'])

/** An account's limits: those of its newest reading, and model-scoped ones kept from an older one. */
export function accountWindows(provider: string, reading: LimitReading | undefined, older: LimitReading | undefined, now: number) {
  const fresh = limitWindows(provider, reading, now)
  const kept = limitWindows(provider, older, now).filter((w) => !SHARED_WINDOWS.has(w.id) && !fresh.some((f) => f.id === w.id))
  return { fresh, kept }
}

/** Why an Antigravity account shows no limits: its quota is read through agy (server/agy.ts). */
function antigravityNote(agy: AgyStatus | undefined, c: Credential) {
  if (c.disabled) return "No limits: agy doesn't read this account's quota while it's turned off."
  if (agy?.state === 'unsupported') return 'No limits: Antigravity quotas are read through the Antigravity CLI (agy), which the console only runs on Linux.'
  if (agy?.state === 'missing') return "No limits: install the Antigravity CLI (agy) on the console's machine to see this account's quota."
  const error = agy?.accounts[c.name]?.error
  return error ? `No limits: agy couldn't read this account's quota: ${error}` : 'Reading the quota through the Antigravity CLI (agy)…'
}

/** An account's limit meters, captioned with the reserve hold when there is one. */
export function AccountMeters({
  account: c,
  reading,
  older,
  checkedAt,
  reserve,
  now,
  detailed,
  hidden,
  lines,
  expected,
  className,
}: {
  account: Credential
  reading?: LimitReading
  /** An older reading, for model-scoped limits (Fable) the newer one lacks. */
  older?: LimitReading
  /** When a limit check last read this account, to tell its readings from live ones. */
  checkedAt?: number
  reserve?: ReserveStatus
  now: number
  /** Spell out what the tooltip says, for places a tap must reach it (the account panel). */
  detailed?: boolean
  /** Gauges left out, by gaugeKey (the Overview's choice). */
  hidden?: ReadonlySet<string>
  /** One line per limit (label, percent, bar, reset), for the Overview's account rows. */
  lines?: boolean
  /**
   * Limits the account has but may never have reported, to say so on a line of their own: Claude's
   * Fable limit, shown once any account shows one.
   */
  expected?: string[]
  className?: string
}) {
  const agy = useQuery({ ...queries.agy(), enabled: c.provider === 'antigravity' }).data
  const observedAt = reading?.observed_at ? Date.parse(reading.observed_at) : undefined
  const olderAt = older?.observed_at ? Date.parse(older.observed_at) : undefined
  // A check stores its reading with its own time, so equal times mean the reading came from it.
  const checked = !!observedAt && observedAt === checkedAt
  const { fresh, kept } = accountWindows(c.provider, reading, older, now)
  // A window read before the rest of its reading (a Fable limit kept from an earlier one) says when.
  const all = [
    ...fresh.map((w) => (w.observedAt ? { w, at: w.observedAt, checked: false, kept: true } : { w, at: observedAt, checked, kept: false })),
    ...kept.map((w) => ({ w, at: w.observedAt ?? olderAt, checked: false, kept: true })),
  ]
  const meters = all.filter((m) => !hidden?.has(gaugeKey(c.provider, m.w.label)))
  const windows = meters.map((m) => m.w)
  const hold = reserveHold(c, reserve)
  // The caption goes on the limits that tripped the hold, or on all of them when none of them did.
  const tripped = (w: LimitWindow) => !!hold && (hold.reason === 'extra-usage' ? hold.windows.includes(w.label) : hold.windows.includes(RESERVE_WINDOWS[w.label]!))
  // A needed sign-in has no end to count down to; the status says it.
  const held = hold && !hold.overridden && hold.reason !== 'signed-out' ? { label: holdLabel(hold), until: hold.until } : undefined
  const heldOn = windows.some(tripped) ? tripped : () => true
  // The Fable reserve holds only the Fable models, on its own meter; this is the console's own hold,
  // whichever reading the meter shows.
  const fable = reserve?.fable?.[c.name]
  const fableHeld = fable && { label: fable.billing ? 'Paid extra usage' : 'Reserved', until: fable.until }

  // Limits it should have but never reported, other than those left out.
  const unreported = (expected ?? []).filter((l) => !all.some((m) => m.w.label === l) && !hidden?.has(gaugeKey(c.provider, l)))
  // Every gauge it has is left out.
  if (!windows.length && !unreported.length && all.length) return null
  if (!windows.length && !unreported.length) {
    return (
      <p className={cn('text-xs text-muted-foreground', lines && 'pt-0.5', className)}>
        {c.provider === 'antigravity'
          ? antigravityNote(agy, c)
          : ['claude', 'codex'].includes(c.provider)
            ? "No reading yet. Limits appear after this account's next request."
            : 'This provider does not report usage limits.'}
      </p>
    )
  }
  const meter = ({ w, at, checked, kept }: (typeof meters)[number]) => {
    // No reserve covers Antigravity accounts, whose Gemini limits share the 5-hour and weekly labels.
    const id = c.provider === 'antigravity' ? undefined : RESERVE_WINDOWS[w.label]
    const isFable = c.provider === 'claude' && w.label === 'Fable'
    return (
      <LimitMeter
        key={w.id}
        window={w}
        now={now}
        observedAt={at}
        checked={checked}
        older={kept}
        reserve={id ? reserve?.limits[id] : isFable ? reserve?.limits.fable : undefined}
        held={held && heldOn(w) ? held : isFable ? fableHeld : undefined}
        detailed={detailed}
        line={lines}
        chart={lines ? { gauge: gaugeKey(c.provider, w.label), account: c.name } : undefined}
      />
    )
  }
  if (lines) {
    return (
      <div className={cn('min-w-0 space-y-1.5', className)}>
        {meters.map(meter)}
        {unreported.map((label) => (
          <NotReported key={label} label={label} />
        ))}
      </div>
    )
  }
  return <div className={cn('grid grid-cols-2 gap-x-6 gap-y-3', className)}>{meters.map(meter)}</div>
}

/** A limit the account has but has never reported, on its line. */
function NotReported({ label }: { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex min-w-0 cursor-default items-center gap-2 text-[0.8rem] text-muted-foreground">
          <LineLabel label={label} />
          <span>Not reported</span>
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        No {label} limit reading yet. Anthropic reports it only with replies from {label} models, so it shows after this account
        serves one.
      </TooltipContent>
    </Tooltip>
  )
}

/** How a limit is named at the start of its line: the 5-hour limit spelled out. */
const lineLabel = (label: string) => label.replace(/(^| · )5h$/, '$15-hour')

/** The label, which opens the chart of this limit over time when it has one. */
function LineLabel({ label, chart }: { label: string; chart?: LimitChartRequest }) {
  const text = lineLabel(label)
  const className = 'w-36 shrink-0 truncate text-left text-xs text-muted-foreground md:w-38'
  if (!chart) {
    return (
      <span className={className} title={text}>
        {text}
      </span>
    )
  }
  return (
    <button
      type="button"
      title={`${text}: chart over time`}
      aria-label={`Chart ${text} over time`}
      className={cn(className, 'rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50')}
      onClick={(e) => {
        // Not the account row's own click, which opens the account panel.
        e.stopPropagation()
        showLimitChart(chart)
      }}
    >
      {text}
    </button>
  )
}

/**
 * One limit on one line: its label, the percent left, the bar, and the reset or hold. Every line has
 * the same widths, so the bars of all accounts line up into one column.
 */
function MeterLine({
  label,
  pct,
  tone,
  reserve,
  pctClass,
  end,
  endClass,
  chart,
  ...props
}: React.ComponentProps<'div'> & {
  label: string
  /** The chart its label opens. */
  chart?: LimitChartRequest
  pct: number
  tone: { track: string; fill: string }
  reserve?: number
  pctClass?: string | false
  end?: React.ReactNode
  endClass?: string
}) {
  // The rest are the tooltip trigger's handlers and ref, which it passes to its child.
  return (
    <div className="flex min-w-0 cursor-default items-center gap-2 text-[0.8rem]" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} {...props}>
      <LineLabel label={label} chart={chart} />
      <span className={cn('w-8 shrink-0 font-medium tabular', pctClass)}>{pct}%</span>
      <div className="relative min-w-8 flex-1">
        <div className={cn('h-1 overflow-hidden rounded-[1px]', tone.track)}>
          <div className={cn('h-full', tone.fill)} style={{ width: `${pct}%`, minWidth: pct > 0 ? 2 : 0 }} />
        </div>
        {!!reserve && <div aria-hidden className="absolute -inset-y-[3px] w-px bg-foreground/60" style={{ left: `${reserve}%` }} />}
      </div>
      <span className={cn('w-20 shrink-0 truncate text-right text-xs tabular md:w-22', endClass ?? 'text-muted-foreground')}>{end}</span>
    </div>
  )
}

// The track is a lighter step of the fill's own color, so the state reads across the whole bar.
const METER_TONE = {
  ok: { track: 'bg-foreground/8', fill: 'bg-meter' },
  warning: { track: 'bg-foreground/8', fill: 'bg-warning' },
  exhausted: { track: 'bg-critical/15', fill: 'bg-critical' },
}
const STALE_TONE = { track: 'bg-foreground/8', fill: 'bg-foreground/25' }
/** How old a meter kept from an earlier reading gets before it is muted. */
const STALE_MS = 3_600_000

function LimitMeter({
  window: w,
  now,
  observedAt,
  checked,
  older,
  reserve,
  held,
  detailed,
  line,
  chart,
}: {
  window: LimitWindow
  now: number
  observedAt?: number
  /** The reading came from a limit check rather than live traffic. */
  checked?: boolean
  /** From an older reading than the account's other meters. */
  older?: boolean
  /** Percent kept back for direct use, marked with a tick on the bar. */
  reserve?: number
  /** The console holds the account back because of this limit. */
  held?: { label: string; until: number }
  detailed?: boolean
  /** One line: label, percent, bar, then the reset or hold. */
  line?: boolean
  /** On a line, the chart its label opens. */
  chart?: LimitChartRequest
}) {
  const pct = Math.round(w.left * 100)
  // Kept from an earlier reading an hour or more ago: muted, so it doesn't pass for a fresh one.
  const stale = !!older && !!observedAt && now - observedAt >= STALE_MS
  const tone = stale ? STALE_TONE : METER_TONE[w.level]
  const resets = w.resetsAt ? `resets in ${fmtUntil(w.resetsAt - now)}` : undefined
  // The same countdown as the account's status, so the two never disagree.
  const caption = held ? (
    <>
      {held.label} · back in <Countdown until={held.until} endLabel="a moment" />
    </>
  ) : w.reset ? (
    'Reset since the last reading'
  ) : w.level === 'exhausted' ? (
    ['Limit reached', resets].filter(Boolean).join(' · ')
  ) : (
    resets
  )

  const short = held ? (
    <>
      {held.label === 'Reserved' ? 'Held' : held.label} <Countdown until={held.until} endLabel="a moment" />
    </>
  ) : w.reset ? (
    'Reset'
  ) : w.resetsAt ? (
    fmtUntil(w.resetsAt - now)
  ) : undefined
  const trigger = line ? (
    <MeterLine
      label={w.label}
      pct={pct}
      tone={tone}
      reserve={reserve}
      pctClass={stale ? 'text-muted-foreground' : w.level === 'exhausted' && 'text-critical'}
      end={short}
      endClass={held ? 'font-medium text-foreground' : undefined}
      chart={chart}
      aria-label={`${w.label} limit left`}
    />
  ) : undefined
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {trigger ?? <div className="min-w-0 cursor-default space-y-1.5" role="meter" aria-label={`${w.label} limit left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate text-muted-foreground">{w.label}</span>
            <span className="font-medium tabular">
              {pct}% <span className="font-normal text-muted-foreground">left</span>
            </span>
          </div>
          <div className="relative">
            <div className={cn('h-1 overflow-hidden rounded-[1px]', tone.track)}>
              <div className={cn('h-full', tone.fill)} style={{ width: `${pct}%`, minWidth: pct > 0 ? 2 : 0 }} />
            </div>
            {!!reserve && (
              <div aria-hidden className="absolute -inset-y-[3px] w-px bg-foreground/60" style={{ left: `${reserve}%` }} />
            )}
          </div>
          <div className={cn('text-[11px] first-letter:uppercase', held ? 'font-medium text-foreground' : 'text-muted-foreground')}>{caption ?? ' '}</div>
          {detailed && (
            <div className="space-y-0.5 text-[11px] text-muted-foreground">
              {w.resetsAt && <div>Resets {fmtWhen(w.resetsAt)}</div>}
              {!!reserve && <div>{reserve}% kept in reserve (the tick)</div>}
              {older && observedAt && <div>Reported {fmtAgo(observedAt)}</div>}
            </div>
          )}
        </div>}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <div className="font-medium">
          {w.label}: {pct}% left
        </div>
        <div>{Math.round(w.used * 100)}% used</div>
        {w.resetsAt && <div>Resets {fmtWhen(w.resetsAt)}</div>}
        {!!reserve && <div>{reserve}% kept in reserve for direct use (the tick)</div>}
        {w.reset && <div>This window has reset since the last reading.</div>}
        {observedAt && (
          <div className="opacity-80">
            {checked ? 'Checked' : 'Reported'} {fmtAgo(observedAt)}
            {older && `: the account's newer readings have no ${w.label} limit`}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** One of a provider's limits (weekly, or Claude's Fable) added up over its accounts, as one meter. */
export function PoolMeter({ pool: p, reserve, now, line }: { pool: PoolLimit; reserve?: number; now: number; line?: boolean }) {
  const share = p.left / p.accounts
  const pct = Math.round(share * 100)
  const tone = METER_TONE[share <= 0 ? 'exhausted' : share <= 0.2 ? 'warning' : 'ok']
  const weekly = p.label === 'Weekly'
  // The weekly meter goes by its provider; any other by its limit, as on the accounts' own meters.
  const name = weekly ? providerLabel(p.provider) : p.label
  const limit = weekly ? 'weekly' : p.label
  const gain = p.nextReset && Math.round((p.nextReset.gain / p.accounts) * 100)
  const reset = p.nextReset && `next reset in ${fmtUntil(p.nextReset.at - now)}${gain ? `, +${gain}%` : ''}`

  const trigger = line ? (
    <MeterLine
      label={p.label}
      pct={pct}
      tone={tone}
      reserve={reserve}
      end={p.nextReset ? fmtUntil(p.nextReset.at - now) : undefined}
      chart={{ gauge: gaugeKey(p.provider, p.label) }}
      aria-label={`${providerLabel(p.provider)} ${limit} limit left, all accounts`}
    />
  ) : undefined
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {trigger ?? <div className="min-w-0 cursor-default space-y-1.5" role="meter" aria-label={`${providerLabel(p.provider)} ${limit} limit left, all accounts`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate text-muted-foreground">
              <span className="font-medium text-foreground">{name}</span> · {p.accounts} accounts
            </span>
            <span className="font-medium tabular">
              {pct}% <span className="font-normal text-muted-foreground">left</span>
            </span>
          </div>
          <div className="relative">
            <div className={cn('h-1 overflow-hidden rounded-[1px]', tone.track)}>
              <div className={cn('h-full', tone.fill)} style={{ width: `${pct}%`, minWidth: pct > 0 ? 2 : 0 }} />
            </div>
            {!!reserve && (
              <div aria-hidden className="absolute -inset-y-[3px] w-px bg-foreground/60" style={{ left: `${reserve}%` }} />
            )}
          </div>
          <div className="text-[11px] text-muted-foreground first-letter:uppercase">{reset ?? ' '}</div>
        </div>}
      </TooltipTrigger>
      <TooltipContent className="max-w-72 flex-col items-start gap-0.5">
        <div className="font-medium">
          {providerLabel(p.provider)} {limit}, all accounts: {pct}% left
        </div>
        <div>
          {+p.left.toFixed(1)} of {p.accounts} accounts' {limit} limits left
        </div>
        {p.nextReset && (
          <div>
            Next reset {fmtWhen(p.nextReset.at)}
            {gain ? `, gives back ${gain}%` : ''}
          </div>
        )}
        {!!reserve && <div>{reserve}% of each account kept in reserve for direct use (the tick)</div>}
        {p.unread > 0 && (
          <div>
            {p.unread} account{p.unread === 1 ? " hasn't" : "s haven't"} reported {p.unread === 1 ? 'its' : 'their'} limits yet and count
            {p.unread === 1 ? 's' : ''} as unused.
          </div>
        )}
        <div className="opacity-80">Every account counts the same, whatever its plan. Turned-off and signed-out accounts are left out.</div>
      </TooltipContent>
    </Tooltip>
  )
}

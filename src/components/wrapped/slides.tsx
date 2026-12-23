import { fmtCompact, fmtNumber, fmtPercent, fmtUsd } from '@/lib/format'
import { PRICES_AS_OF } from '@/lib/prices'
import type { ShareSummary } from '@/lib/types'
import type { Wrapped } from '@/lib/wrapped'
import type { GitHubContributionDay, GitHubContributions } from './github-fixture'
import { STATEMENT, type SlideRatio } from './statement'

/**
 * Design C ("A printed statement") slides, composed natively for three ratios:
 *   - Wide     (1200×675):  248px left gutter + 48px gap + 792px main stage
 *   - Portrait (1080×1350): 936px vertical editorial sheet with Ledger left-column labels
 *   - Story    (1080×1920): 936×1300 vertical editorial sheet strictly inside IG safe zone
 *
 * One signature spot colour (STATEMENT.spot) is used once per slide.
 */

const fmtDollars = (n: number) =>
  new Intl.NumberFormat('en', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n)

/** Format an ISO date like "2026-10-12" into plain English "Oct 2026". */
function fmtPriceDate(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function fmtShare(part: number, total: number) {
  if (!total || part <= 0) return '0%'
  const pct = (part / total) * 100
  if (pct < 0.5) return '<1%'
  return `${Math.round(pct)}%`
}

function fmtMultiple(ratio: number) {
  if (ratio >= 10) return `${Math.round(ratio)}×`
  return `${ratio.toFixed(1)}×`
}

function GutterHeader({ title, period }: { title: string; period: string }) {
  return (
    <div>
      <div className="text-[32px] font-medium leading-[1.12] tracking-[-0.025em]" style={{ color: STATEMENT.ink }}>
        {title}
      </div>
      <div className="mt-[10px] text-[22px] leading-[1.2]" style={{ color: STATEMENT.muted }}>
        {period}
      </div>
    </div>
  )
}

function VerticalMasthead({ title, period }: { title: string; period: string }) {
  return (
    <div className="flex items-baseline justify-between gap-[24px]">
      <div className="text-[34px] font-medium leading-none tracking-[-0.025em]" style={{ color: STATEMENT.ink }}>
        {title}
      </div>
      <div className="text-[26px] leading-none" style={{ color: STATEMENT.muted }}>
        {period}
      </div>
    </div>
  )
}

/**
 * 1. Cover: total tokens for the period, plus the key facts worth posting.
 * Single spot colour: the API value figure.
 */
export function SummarySlide({ s, period, ratio = 'wide' }: { s: ShareSummary; period: string; ratio?: SlideRatio }) {
  const tokenText = fmtCompact(s.tokens)
  const valueText = fmtUsd(s.value)
  const topShare = s.topModel && s.tokens ? fmtShare(s.topModel.tokens, s.tokens) : null

  if (ratio !== 'wide') {
    const isStory = ratio === 'story'
    const heroSize = tokenText.length >= 7 ? 188 : tokenText.length >= 6 ? (isStory ? 228 : 220) : isStory ? 256 : 246
    const rowValueSize = valueText.length >= 10 ? 68 : valueText.length >= 8 ? 82 : 94

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <VerticalMasthead title="Usage statement" period={period} />
          <div style={{ marginTop: isStory ? 92 : 76 }}>
            <div
              className="font-semibold leading-[0.86] tracking-[-0.055em] tabular"
              style={{ fontSize: heroSize, color: STATEMENT.ink }}
            >
              {tokenText}
            </div>
            <div className="mt-[26px] text-[34px] leading-none tracking-[-0.015em]" style={{ color: STATEMENT.muted }}>
              tokens processed
            </div>
          </div>
        </div>

        <div className="flex flex-col pb-[12px]" style={{ gap: isStory ? 54 : 44 }}>
          <div className="flex items-baseline justify-between gap-[36px]">
            <div className="shrink-0 text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
              At API prices
            </div>
            <div
              className="text-right font-semibold leading-[0.9] tracking-[-0.045em] tabular"
              style={{ fontSize: rowValueSize, color: STATEMENT.spot }}
            >
              {valueText}
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-[36px]">
            <div className="shrink-0 text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
              Requests
            </div>
            <div
              className="text-right font-semibold leading-[0.9] tracking-[-0.045em] tabular"
              style={{ fontSize: rowValueSize, color: STATEMENT.ink }}
            >
              {fmtCompact(s.requests)}
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-[36px]">
            <div className="shrink-0 text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
              {s.cacheHitRate != null ? 'Cached input' : 'Output tokens'}
            </div>
            <div
              className="text-right font-semibold leading-[0.9] tracking-[-0.045em] tabular"
              style={{ fontSize: rowValueSize, color: STATEMENT.ink }}
            >
              {s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)}
            </div>
          </div>

          {s.topModel && (
            <div className="flex items-start justify-between gap-[40px]">
              <div className="shrink-0 pt-[8px] text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
                Top model
              </div>
              <div className="min-w-0 max-w-[660px] text-right">
                <div
                  className="line-clamp-2 break-words text-[44px] font-medium leading-[1.12] tracking-[-0.025em]"
                  style={{ color: STATEMENT.ink }}
                >
                  {s.topModel.model}
                </div>
                {topShare && (
                  <div className="mt-[10px] text-[25px] leading-none tabular" style={{ color: STATEMENT.muted }}>
                    {topShare} of tokens
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const heroSize = tokenText.length >= 7 ? 168 : 202
  const statSize = valueText.length >= 10 ? 48 : valueText.length >= 9 ? 54 : 66

  return (
    <div className="grid h-full grid-cols-[248px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between pb-[8px]">
        <GutterHeader title="Usage statement" period={period} />
        {s.topModel && (
          <div className="min-w-0">
            <div className="text-[20px] leading-none" style={{ color: STATEMENT.muted }}>
              Top model
            </div>
            <div
              className="mt-[10px] line-clamp-2 break-words text-[25px] font-medium leading-[1.18] tracking-[-0.02em]"
              style={{ color: STATEMENT.ink }}
            >
              {s.topModel.model}
            </div>
            {topShare && (
              <div className="mt-[8px] text-[20px] leading-none tabular" style={{ color: STATEMENT.muted }}>
                {topShare} of tokens
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col justify-between pb-[8px]">
        <div className="pt-[2px]">
          <div
            className="font-semibold leading-[0.85] tracking-[-0.055em] tabular"
            style={{ fontSize: heroSize, color: STATEMENT.ink }}
          >
            {tokenText}
          </div>
          <div className="mt-[22px] text-[28px] leading-none tracking-[-0.015em]" style={{ color: STATEMENT.muted }}>
            tokens processed
          </div>
        </div>

        <div className="grid grid-cols-[1.35fr_1fr_1fr] gap-x-[28px]">
          <div className="min-w-0">
            <div
              className="font-semibold leading-[0.94] tracking-[-0.04em] tabular"
              style={{ fontSize: statSize, color: STATEMENT.spot }}
            >
              {valueText}
            </div>
            <div className="mt-[12px] text-[21px] leading-none" style={{ color: STATEMENT.muted }}>
              at API prices
            </div>
          </div>

          <div className="min-w-0">
            <div
              className="font-semibold leading-[0.94] tracking-[-0.04em] tabular"
              style={{ fontSize: statSize, color: STATEMENT.ink }}
            >
              {fmtCompact(s.requests)}
            </div>
            <div className="mt-[12px] text-[21px] leading-none" style={{ color: STATEMENT.muted }}>
              requests
            </div>
          </div>

          <div className="min-w-0">
            <div
              className="font-semibold leading-[0.94] tracking-[-0.04em] tabular"
              style={{ fontSize: statSize, color: STATEMENT.ink }}
            >
              {s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)}
            </div>
            <div className="mt-[12px] text-[21px] leading-none" style={{ color: STATEMENT.muted }}>
              {s.cacheHitRate != null ? 'cached input' : 'output tokens'}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 2. Models: what the tokens went to.
 * Flat architectural ink bars directly on archival paper (no background tracks);
 * single spot colour on the #1 model bar.
 */
export function ModelsSlide({ s, period, ratio = 'wide' }: { s: ShareSummary; period: string; ratio?: SlideRatio }) {
  const models = s.topModels.slice(0, 5)
  const total = s.tokens || 1
  const lead = models[0]
  const leadShare = lead ? fmtShare(lead.tokens, total) : '—'

  if (ratio !== 'wide') {
    const isStory = ratio === 'story'
    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <VerticalMasthead title="Models" period={period} />
          {lead && (
            <div style={{ marginTop: isStory ? 64 : 52 }}>
              <div
                className="text-[156px] font-semibold leading-[0.86] tracking-[-0.055em] tabular"
                style={{ color: STATEMENT.ink }}
              >
                {leadShare}
              </div>
              <div className="mt-[22px] text-[28px] leading-snug" style={{ color: STATEMENT.muted }}>
                of {fmtCompact(s.tokens)} tokens went to{' '}
                <span className="font-medium" style={{ color: STATEMENT.ink }}>
                  {lead.model}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col pb-[16px]" style={{ gap: isStory ? 44 : 38 }}>
          {models.map((m, i) => {
            const share = m.tokens / total
            const barPct = Math.max(1.2, Math.min(100, share * 100))
            return (
              <div key={m.model} className="min-w-0">
                <div className="flex items-baseline justify-between gap-[24px]">
                  <span
                    className={
                      i === 0
                        ? 'min-w-0 flex-1 truncate text-[32px] font-semibold leading-[1.15] tracking-[-0.02em]'
                        : 'min-w-0 flex-1 truncate text-[30px] font-medium leading-[1.15] tracking-[-0.02em]'
                    }
                    style={{ color: STATEMENT.ink }}
                  >
                    {m.model}
                  </span>
                  <div className="flex shrink-0 items-baseline gap-[24px] tabular">
                    <span className="text-[30px] font-medium leading-none" style={{ color: STATEMENT.ink }}>
                      {fmtCompact(m.tokens)}
                    </span>
                    <span className="w-[82px] text-right text-[30px] leading-none" style={{ color: STATEMENT.muted }}>
                      {fmtShare(m.tokens, total)}
                    </span>
                  </div>
                </div>
                <div className="mt-[14px] h-[28px] w-full">
                  <div
                    className="h-full rounded-[3px]"
                    style={{
                      width: `${barPct}%`,
                      minWidth: 12,
                      backgroundColor: i === 0 ? STATEMENT.spot : STATEMENT.ink,
                    }}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="grid h-full grid-cols-[248px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between pb-[8px]">
        <GutterHeader title="Models" period={period} />
        {lead && (
          <div className="min-w-0">
            <div
              className="text-[98px] font-semibold leading-[0.86] tracking-[-0.055em] tabular"
              style={{ color: STATEMENT.ink }}
            >
              {leadShare}
            </div>
            <div className="mt-[16px] text-[22px] leading-[1.2]" style={{ color: STATEMENT.muted }}>
              top model share
            </div>
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col justify-between py-[4px]">
        {models.map((m, i) => {
          const share = m.tokens / total
          const barPct = Math.max(1.2, Math.min(100, share * 100))
          return (
            <div key={m.model} className="min-w-0">
              <div className="flex items-baseline justify-between gap-[24px]">
                <span
                  className={
                    i === 0
                      ? 'min-w-0 flex-1 truncate text-[29px] font-semibold leading-[1.15] tracking-[-0.02em]'
                      : 'min-w-0 flex-1 truncate text-[27px] font-medium leading-[1.15] tracking-[-0.02em]'
                  }
                  style={{ color: STATEMENT.ink }}
                >
                  {m.model}
                </span>
                <div className="flex shrink-0 items-baseline gap-[24px] tabular">
                  <span className="text-[26px] font-medium leading-none" style={{ color: STATEMENT.ink }}>
                    {fmtCompact(m.tokens)}
                  </span>
                  <span className="w-[74px] text-right text-[26px] leading-none" style={{ color: STATEMENT.muted }}>
                    {fmtShare(m.tokens, total)}
                  </span>
                </div>
              </div>
              <div className="mt-[12px] h-[24px] w-full">
                <div
                  className="h-full rounded-[2px]"
                  style={{
                    width: `${barPct}%`,
                    minWidth: 10,
                    backgroundColor: i === 0 ? STATEMENT.spot : STATEMENT.ink,
                  }}
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function buildCalendarWeeks(days: GitHubContributionDay[]) {
  const weeks: (GitHubContributionDay | null)[][] = []
  let current: (GitHubContributionDay | null)[] = Array(7).fill(null)

  for (const day of days) {
    const dow = new Date(`${day.date}T00:00:00Z`).getUTCDay() // 0 = Sun .. 6 = Sat
    if (dow === 0 && current.some((c) => c !== null)) {
      weeks.push(current)
      current = Array(7).fill(null)
    }
    current[dow] = day
  }
  if (current.some((c) => c !== null)) weeks.push(current)
  return weeks
}

function monthMarkersFor(weeks: (GitHubContributionDay | null)[][], minGapCols: number) {
  const markers: { col: number; label: string }[] = []
  weeks.forEach((week, col) => {
    const firstOfMonth = week.find((d) => d && d.date.endsWith('-01'))
    if (firstOfMonth) {
      const mIdx = Number(firstOfMonth.date.slice(5, 7)) - 1
      const prev = markers.at(-1)
      if (!prev || col - prev.col >= minGapCols) {
        markers.push({ col, label: MONTHS_SHORT[mIdx] })
      }
    }
  })
  return markers
}

/**
 * 3. GitHub: year-to-date contribution calendar in the same Ledger visual system,
 * paired pixel-for-pixel with weekly token volume directly underneath.
 *
 * - Wide (1200×675): single 52/53-week horizontal band (16px cells) + aligned weekly token bars.
 * - Portrait (1080×1350) & Story (1080×1920): split cleanly at the mid-year Sunday boundary into
 *   two 26-week half-year bands (Jan–Jun over Jul–Dec) so every square is a huge, crisp 29×29px
 *   with zero cut-off cells and unmistakable GitHub geometry.
 */
export function GitHubSlide({
  s,
  gh,
  ratio = 'wide',
}: {
  s: ShareSummary
  gh: GitHubContributions
  ratio?: SlideRatio
}) {
  const weeks = buildCalendarWeeks(gh.days)

  const tokensByDate = new Map<string, number>()
  for (const h of s.hours) {
    const d = new Date(h.t)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    tokensByDate.set(key, (tokensByDate.get(key) ?? 0) + h.tokens)
  }

  const weekTokens = weeks.map((week) =>
    week.reduce((sum, cell) => sum + (cell ? (tokensByDate.get(cell.date) ?? 0) : 0), 0),
  )
  const maxWeekTokens = Math.max(1, ...weekTokens)
  const alignedTokens = weekTokens.reduce((a, b) => a + b, 0)
  const showTokens = alignedTokens > 0
  const totalText = fmtNumber(gh.total)

  if (ratio !== 'wide') {
    const isStory = ratio === 'story'
    // Split on the exact Sunday week boundary nearest July 1 (26 + 26 for 2026 YTD, 26 + 27 for 53-week years).
    const julIdx = weeks.findIndex((w) => w.some((d) => d && d.date.slice(5, 7) === '07'))
    const splitAt = julIdx > 0 ? julIdx : Math.ceil(weeks.length / 2)
    const halves = [
      { key: 'h1', weeks: weeks.slice(0, splitAt), tokens: weekTokens.slice(0, splitAt) },
      { key: 'h2', weeks: weeks.slice(splitAt), tokens: weekTokens.slice(splitAt) },
    ]
    const maxCols = Math.max(halves[0].weeks.length, halves[1].weeks.length)
    // Live width = 936px. For 26 cols: labelW 45 + labelGap 12 + (26*29 + 25*5 = 879) = 936px EXACTLY.
    const gap = 5
    const labelW = maxCols >= 27 ? 42 : 45
    const labelGap = 12
    const gridAvail = 936 - labelW - labelGap
    const cell = Math.floor((gridAvail - (maxCols - 1) * gap) / maxCols)
    const step = cell + gap
    const heroSize = totalText.length >= 8 ? 116 : 144
    const barHeight = isStory ? 96 : 84

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <VerticalMasthead title="GitHub" period={`${gh.year} to date`} />
          <div className="flex items-end justify-between gap-[32px]" style={{ marginTop: isStory ? 60 : 44 }}>
            <div className="min-w-0">
              <div
                className="font-semibold leading-[0.86] tracking-[-0.05em] tabular"
                style={{ fontSize: heroSize, color: STATEMENT.ink }}
              >
                {totalText}
              </div>
              <div className="mt-[18px] text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
                contributions
              </div>
            </div>

            {showTokens && (
              <div className="shrink-0 text-right">
                <div
                  className="text-[68px] font-semibold leading-[0.9] tracking-[-0.04em] tabular"
                  style={{ color: STATEMENT.ink }}
                >
                  {fmtCompact(alignedTokens)}
                </div>
                <div className="mt-[14px] text-[24px] leading-none" style={{ color: STATEMENT.muted }}>
                  tokens
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col" style={{ gap: isStory ? 56 : 42 }}>
          {halves.map((half, idx) => {
            const halfW = half.weeks.length * cell + (half.weeks.length - 1) * gap
            const markers = monthMarkersFor(half.weeks, 2)
            const halfHasTokens = half.tokens.some((n) => n > 0)
            const isSecond = idx === 1
            return (
              <div key={half.key} className="flex flex-col">
                {/* Month labels */}
                <div className="relative mb-[12px] h-[24px]" style={{ marginLeft: labelW + labelGap, width: halfW }}>
                  {markers.map((m) => (
                    <span
                      key={`${m.col}-${m.label}`}
                      className="absolute top-0 text-[21px] leading-none"
                      style={{ left: m.col * step, color: STATEMENT.muted }}
                    >
                      {m.label}
                    </span>
                  ))}
                </div>

                {/* 7-row × 26-week emerald grid */}
                <div className="flex items-start" style={{ gap: labelGap }}>
                  <div className="flex shrink-0 flex-col" style={{ width: labelW, gap }}>
                    {['', 'Mon', '', 'Wed', '', 'Fri', ''].map((label, r) => (
                      <div
                        key={r}
                        className="flex items-center text-[18px] leading-none"
                        style={{ height: cell, color: STATEMENT.muted }}
                      >
                        {label}
                      </div>
                    ))}
                  </div>

                  <div className="flex" style={{ gap }}>
                    {half.weeks.map((week, k) => (
                      <div key={k} className="flex flex-col" style={{ width: cell, gap }}>
                        {week.map((day, r) =>
                          day ? (
                            <div
                              key={r}
                              style={{
                                width: cell,
                                height: cell,
                                borderRadius: 5,
                                backgroundColor: STATEMENT.github[day.level],
                              }}
                            />
                          ) : (
                            <div key={r} style={{ width: cell, height: cell }} />
                          ),
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Synchronized weekly token bars under each half with tokens (or clean baseline ticks when quiet) */}
                {showTokens && (halfHasTokens || isSecond) && (
                  <div className="mt-[28px]" style={{ marginLeft: labelW + labelGap, width: halfW }}>
                    <div
                      className="mb-[24px] flex items-baseline justify-between text-[20px] leading-none"
                      style={{ color: STATEMENT.muted }}
                    >
                      <span>Tokens per week</span>
                      {isSecond && <span className="tabular">Peak {fmtCompact(maxWeekTokens)} in one week</span>}
                    </div>
                    <div className="flex items-end" style={{ height: barHeight, gap }}>
                      {half.tokens.map((n, k) => (
                        <div
                          key={k}
                          style={{
                            width: cell,
                            height: n > 0 ? Math.max(6, Math.round((n / maxWeekTokens) * barHeight)) : 3,
                            borderRadius: n > 0 ? '3px 3px 0 0' : 0,
                            backgroundColor: n > 0 ? STATEMENT.ink : STATEMENT.tick,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  // Wide (1200×675) layout:
  // 52 weeks -> 16px cell + 4px gap = 1036px; left label col = 44px + 8px gap = 52px; total = 1088px.
  // 53 weeks -> 16px cell + 4px gap = 1056px; left label col = 28px + 4px gap = 32px; total = 1088px.
  const gap = 4
  const labelW = weeks.length >= 53 ? 28 : 44
  const labelGap = weeks.length >= 53 ? 4 : 8
  const gridAvail = 1088 - labelW - labelGap
  const cell = Math.floor((gridAvail - (weeks.length - 1) * gap) / weeks.length)
  const step = cell + gap
  const gridW = weeks.length * cell + (weeks.length - 1) * gap
  const monthMarkers = monthMarkersFor(weeks, 3)
  const heroSize = totalText.length >= 8 ? 102 : 122
  const barHeight = 74

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="grid grid-cols-[248px_1fr] items-start gap-x-[48px]">
        <GutterHeader title="GitHub" period={`${gh.year} to date`} />

        <div className="flex min-w-0 items-end justify-between gap-[32px]">
          <div className="min-w-0">
            <div
              className="font-semibold leading-[0.86] tracking-[-0.05em] tabular"
              style={{ fontSize: heroSize, color: STATEMENT.ink }}
            >
              {totalText}
            </div>
            <div className="mt-[14px] text-[24px] leading-none" style={{ color: STATEMENT.muted }}>
              contributions
            </div>
          </div>

          {showTokens && (
            <div className="shrink-0 text-right">
              <div
                className="text-[58px] font-semibold leading-[0.9] tracking-[-0.04em] tabular"
                style={{ color: STATEMENT.ink }}
              >
                {fmtCompact(alignedTokens)}
              </div>
              <div className="mt-[12px] text-[22px] leading-none" style={{ color: STATEMENT.muted }}>
                tokens
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col">
        <div className="relative mb-[8px] h-[20px]" style={{ marginLeft: labelW + labelGap, width: gridW }}>
          {monthMarkers.map((m) => (
            <span
              key={`${m.col}-${m.label}`}
              className="absolute top-0 text-[18px] leading-none"
              style={{ left: m.col * step, color: STATEMENT.muted }}
            >
              {m.label}
            </span>
          ))}
        </div>

        <div className="flex items-start" style={{ gap: labelGap }}>
          <div className="flex shrink-0 flex-col" style={{ width: labelW, gap }}>
            {['', 'Mon', '', 'Wed', '', 'Fri', ''].map((label, r) => (
              <div
                key={r}
                className="flex items-center text-[16px] leading-none"
                style={{ height: cell, color: STATEMENT.muted }}
              >
                {label}
              </div>
            ))}
          </div>

          <div className="flex" style={{ gap }}>
            {weeks.map((week, k) => (
              <div key={k} className="flex flex-col" style={{ width: cell, gap }}>
                {week.map((day, r) =>
                  day ? (
                    <div
                      key={r}
                      style={{
                        width: cell,
                        height: cell,
                        borderRadius: 3,
                        backgroundColor: STATEMENT.github[day.level],
                      }}
                    />
                  ) : (
                    <div key={r} style={{ width: cell, height: cell }} />
                  ),
                )}
              </div>
            ))}
          </div>
        </div>

        {showTokens && (
          <div className="mt-[24px]" style={{ marginLeft: labelW + labelGap, width: gridW }}>
            <div
              className="mb-[18px] flex items-baseline justify-between text-[18px] leading-none"
              style={{ color: STATEMENT.muted }}
            >
              <span>Tokens per week</span>
              <span className="tabular">Peak {fmtCompact(maxWeekTokens)} in one week</span>
            </div>
            <div className="flex items-end" style={{ height: barHeight, gap }}>
              {weekTokens.map((n, k) => (
                <div
                  key={k}
                  style={{
                    width: cell,
                    height: n > 0 ? Math.max(4, Math.round((n / maxWeekTokens) * barHeight)) : 2,
                    borderRadius: n > 0 ? '2px 2px 0 0' : 0,
                    backgroundColor: n > 0 ? STATEMENT.ink : STATEMENT.tick,
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 4. Value: API list value compared at true proportional scale against what the plan cost.
 * Single spot colour: the full API list value monolith bar.
 */
export function ValueSlide({
  s,
  w,
  period,
  ratio = 'wide',
}: {
  s: ShareSummary
  w: Wrapped
  period: string
  ratio?: SlideRatio
}) {
  const planCost = s.planPrice ? s.planPrice * w.months : null
  const valueText = fmtUsd(s.value)
  const planCostText = planCost != null ? fmtDollars(planCost) : null
  const multiple = planCost && planCost > 0 && s.value > 0 ? s.value / planCost : null
  const maxVal = Math.max(s.value, planCost ?? 0, 1)
  const apiBarPct = (s.value / maxVal) * 100
  const planBarPct = planCost ? (planCost / maxVal) * 100 : 0
  const priceDate = fmtPriceDate(PRICES_AS_OF)

  const planCaption =
    s.planPrice != null
      ? w.months > 1
        ? `Plan cost (${w.months} months at ${fmtDollars(s.planPrice)}/mo)`
        : `Plan cost (${fmtDollars(s.planPrice)}/mo)`
      : null

  if (ratio !== 'wide') {
    const isStory = ratio === 'story'
    const heroSize = valueText.length >= 9 ? 164 : isStory ? 212 : 204
    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <VerticalMasthead title="Value" period={period} />
          <div style={{ marginTop: isStory ? 84 : 72 }}>
            <div
              className="font-semibold leading-[0.86] tracking-[-0.055em] tabular"
              style={{ fontSize: heroSize, color: STATEMENT.ink }}
            >
              {valueText}
            </div>
            <div className="mt-[26px] text-[32px] leading-none" style={{ color: STATEMENT.muted }}>
              at public API list prices
            </div>
          </div>
        </div>

        {planCost != null && planCostText ? (
          <div className="flex flex-col pb-[16px]" style={{ gap: isStory ? 48 : 40 }}>
            {multiple != null && multiple >= 1 && (
              <div>
                <div
                  className="text-[128px] font-semibold leading-[0.88] tracking-[-0.05em] tabular"
                  style={{ color: STATEMENT.ink }}
                >
                  {fmtMultiple(multiple)}
                </div>
                <div className="mt-[16px] text-[28px] leading-none" style={{ color: STATEMENT.muted }}>
                  the plan cost
                </div>
              </div>
            )}

            <div className="space-y-[32px]">
              <div>
                <div className="flex items-baseline justify-between gap-[16px]">
                  <span className="text-[26px] font-medium leading-none" style={{ color: STATEMENT.ink }}>
                    API list value
                  </span>
                  <span className="text-[30px] font-semibold leading-none tabular" style={{ color: STATEMENT.ink }}>
                    {valueText}
                  </span>
                </div>
                <div className="mt-[14px] h-[64px] w-full">
                  <div
                    className="h-full rounded-[4px]"
                    style={{ width: `${apiBarPct}%`, minWidth: 10, backgroundColor: STATEMENT.spot }}
                  />
                </div>
              </div>

              <div>
                <div className="flex items-baseline justify-between gap-[16px]">
                  <span className="truncate text-[26px] leading-none" style={{ color: STATEMENT.muted }}>
                    {planCaption}
                  </span>
                  <span className="shrink-0 text-[30px] font-semibold leading-none tabular" style={{ color: STATEMENT.ink }}>
                    {planCostText}
                  </span>
                </div>
                <div className="mt-[14px] h-[64px] w-full">
                  <div
                    className="h-full rounded-[4px]"
                    style={{ width: `${planBarPct}%`, minWidth: 10, backgroundColor: STATEMENT.ink }}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  const heroSize = valueText.length >= 9 ? 148 : 182

  return (
    <div className="grid h-full grid-cols-[248px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between pb-[6px]">
        <GutterHeader title="Value" period={period} />

        <div>
          {multiple != null && multiple >= 1 && (
            <div className="mb-[28px]">
              <div
                className="text-[98px] font-semibold leading-[0.86] tracking-[-0.055em] tabular"
                style={{ color: STATEMENT.ink }}
              >
                {fmtMultiple(multiple)}
              </div>
              <div className="mt-[14px] text-[22px] leading-[1.2]" style={{ color: STATEMENT.muted }}>
                the plan cost
              </div>
            </div>
          )}

          <div className="text-[18px] leading-[1.35]" style={{ color: STATEMENT.muted }}>
            API prices as of {priceDate}
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-col justify-between pb-[6px]">
        <div className="pt-[2px]">
          <div
            className="font-semibold leading-[0.85] tracking-[-0.055em] tabular"
            style={{ fontSize: heroSize, color: STATEMENT.ink }}
          >
            {valueText}
          </div>
          <div className="mt-[22px] text-[26px] leading-none tracking-[-0.015em]" style={{ color: STATEMENT.muted }}>
            at public API list prices
          </div>
        </div>

        {planCost != null && planCostText ? (
          <div className="space-y-[26px]">
            <div>
              <div className="flex items-baseline justify-between gap-[16px]">
                <span className="text-[22px] font-medium leading-none" style={{ color: STATEMENT.ink }}>
                  API list value
                </span>
                <span className="text-[27px] font-semibold leading-none tabular" style={{ color: STATEMENT.ink }}>
                  {valueText}
                </span>
              </div>
              <div className="mt-[12px] h-[54px] w-full">
                <div
                  className="h-full rounded-[3px]"
                  style={{
                    width: `${apiBarPct}%`,
                    minWidth: 8,
                    backgroundColor: STATEMENT.spot,
                  }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-[16px]">
                <span className="truncate text-[22px] leading-none" style={{ color: STATEMENT.muted }}>
                  {planCaption}
                </span>
                <span className="shrink-0 text-[27px] font-semibold leading-none tabular" style={{ color: STATEMENT.ink }}>
                  {planCostText}
                </span>
              </div>
              <div className="mt-[12px] h-[54px] w-full">
                <div
                  className="h-full rounded-[3px]"
                  style={{
                    width: `${planBarPct}%`,
                    minWidth: 8,
                    backgroundColor: STATEMENT.ink,
                  }}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-[36px]">
            <div>
              <div className="text-[56px] font-semibold leading-[0.95] tracking-[-0.04em] tabular" style={{ color: STATEMENT.spot }}>
                {fmtCompact(s.input)}
              </div>
              <div className="mt-[12px] text-[21px] leading-none" style={{ color: STATEMENT.muted }}>
                input tokens
              </div>
            </div>
            <div>
              <div className="text-[56px] font-semibold leading-[0.95] tracking-[-0.04em] tabular" style={{ color: STATEMENT.ink }}>
                {fmtCompact(s.output)}
              </div>
              <div className="mt-[12px] text-[21px] leading-none" style={{ color: STATEMENT.muted }}>
                output tokens
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

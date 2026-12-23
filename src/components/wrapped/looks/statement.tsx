import { fmtCompact, fmtNumber, fmtPercent, fmtUsd } from '@/lib/format'
import { PRICES_AS_OF } from '@/lib/prices'
import {
  buildFullYearWeeks,
  buildModelRows,
  DAY_PART_RANGE,
  fmtDeltaPct,
  fmtDeltaPts,
  fmtDollars,
  fmtHourLabel,
  fmtLongDuration,
  fmtMultiple,
  fmtPriceDate,
  fmtShare,
  formatGitHubPeriod,
  formatModelName,
  formatStatementPeriod,
  monthMarkersFor,
} from './statement-helpers'
import { SIZES, type LookData, type Size, type SlideId, type WrappedLook } from './types'

/**
 * "Statement" look: a printed editorial financial statement built on the console's Ledger grammar.
 * Warm archival uncoated paper, deep carbon ink, high-contrast graphite, and one flat spot colour
 * (Ledger Emerald) used once per image. Zero repo footer, zero rules/cards/pills, proportional
 * display figures with optical left alignment, tabular figures strictly in aligned columns.
 */
const INK = {
  paper: '#F5F3EC',
  ink: '#10100F',
  muted: '#4A473F',
  empty: '#E4E0D3',
  future: '#EDEAE0',
  spot: '#0B8A45',
  /** 5-level GitHub calendar scale from archival stone to deep Ledger Emerald. */
  github: ['#E4E0D3', '#9BD7B3', '#44B473', '#0B8A45', '#065229'] as const,
  /** Flat architectural ink ramp for the single full-width Models stacked ribbon. */
  segments: ['#0B8A45', '#10100F', '#5C584F', '#9A9589', '#CFCAC0'] as const,
}

const SHEET_PADDING: Record<Size, string> = {
  wide: '48px 56px 46px 56px',
  portrait: '68px 72px 68px 72px',
  // Strictly clears Instagram Story top 250px and bottom 340px overlays while paper bleeds full-frame.
  story: '268px 72px 358px 72px',
}

/** Proportional figures with optical left-edge alignment for standalone hero numbers. */
const PROP_NUMS: React.CSSProperties = { fontVariantNumeric: 'proportional-nums' }
const TAB_NUMS: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' }

/** Fit a standalone proportional display figure cleanly to its column width (accounting for narrow 1s/dots and wide Ms). */
function heroFontSize(text: string, size: Size, cap?: number): number {
  let emWidth = 0
  for (const ch of text) {
    if (ch === '.' || ch === ',') emWidth += 0.28
    else if (ch === '1') emWidth += 0.44
    else if (ch === 'M' || ch === 'W' || ch === '%') emWidth += 0.84
    else if (ch === 'B' || ch === 'K' || ch === 'T' || ch === '$' || ch === '+') emWidth += 0.66
    else emWidth += 0.62
  }
  const avail = size === 'wide' ? 760 : 916
  const maxPx = size === 'wide' ? 256 : size === 'story' ? 326 : 318
  const fitted = Math.floor(avail / Math.max(1.5, emWidth))
  const upper = cap != null ? Math.min(maxPx, cap) : maxPx
  return Math.max(96, Math.min(upper, fitted))
}

function Sheet({ size, children }: { size: Size; children: React.ReactNode }) {
  const { w, h } = SIZES[size]
  return (
    <div
      className="flex flex-col select-none"
      style={{
        width: w,
        height: h,
        backgroundColor: INK.paper,
        color: INK.ink,
        padding: SHEET_PADDING[size],
        fontFamily: "'Geist Variable', sans-serif",
      }}
    >
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}

function WideGutterTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[34px] font-medium leading-[1.12] tracking-[-0.02em]" style={{ color: INK.ink }}>
        {title}
      </div>
      {subtitle && (
        <div className="mt-[10px] text-[24px] leading-[1.2]" style={{ color: INK.muted }}>
          {subtitle}
        </div>
      )}
    </div>
  )
}

function TallMasthead({ title, right }: { title: string; right?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-[24px]">
      <div className="text-[36px] font-medium leading-none tracking-[-0.02em]" style={{ color: INK.ink }}>
        {title}
      </div>
      {right && (
        <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
          {right}
        </div>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 1. COVER — period as title, monumental token figure filling its column, single emerald API value
 * -----------------------------------------------------------------------------------------------*/

function CoverSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, w, period } = data
  const periodTitle = formatStatementPeriod(w, period)
  const tokenText = fmtCompact(s.tokens)
  const valueText = fmtUsd(s.value)
  const topName = s.topModel ? formatModelName(s.topModel.model) : null
  const topShare = s.topModel && s.tokens ? fmtShare(s.topModel.tokens, s.tokens) : null

  if (size !== 'wide') {
    const isStory = size === 'story'
    const heroSize = heroFontSize(tokenText, size)
    const valHeroSize = valueText.length >= 10 ? 104 : valueText.length >= 8 ? 118 : isStory ? 136 : 126
    const rowNumSize = isStory ? 84 : 78

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title={periodTitle} />
          <div style={{ marginTop: isStory ? 60 : 48 }}>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.04em', color: INK.ink }}
            >
              {tokenText}
            </div>
            <div className="mt-[22px] text-[38px] leading-none tracking-[-0.01em]" style={{ color: INK.muted }}>
              tokens
            </div>
          </div>
        </div>

        <div>
          <div
            className="whitespace-nowrap font-semibold leading-[0.88] tracking-[-0.012em]"
            style={{ ...PROP_NUMS, fontSize: valHeroSize, marginLeft: '-0.03em', color: INK.spot }}
          >
            {valueText}
          </div>
          <div className="mt-[18px] text-[32px] leading-none" style={{ color: INK.muted }}>
            at public API prices
          </div>
        </div>

        <div className="flex flex-col" style={{ gap: isStory ? 50 : 40 }}>
          <div className="flex items-baseline justify-between gap-[32px]">
            <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
              Requests
            </div>
            <div
              className="whitespace-nowrap text-right font-semibold leading-[0.9] tracking-[-0.015em]"
              style={{ ...TAB_NUMS, fontSize: rowNumSize, color: INK.ink }}
            >
              {fmtCompact(s.requests)}
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-[32px]">
            <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
              {s.cacheHitRate != null ? 'Cached input' : 'Output tokens'}
            </div>
            <div
              className="whitespace-nowrap text-right font-semibold leading-[0.9] tracking-[-0.015em]"
              style={{ ...TAB_NUMS, fontSize: rowNumSize, color: INK.ink }}
            >
              {s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)}
            </div>
          </div>

          {topName && (
            <div className="flex items-start justify-between gap-[36px]">
              <div className="shrink-0 pt-[10px] text-[30px] leading-none" style={{ color: INK.muted }}>
                Top model
              </div>
              <div className="min-w-0 max-w-[660px] text-right">
                <div
                  className="line-clamp-2 break-words text-[46px] font-medium leading-[1.1] tracking-[-0.02em]"
                  style={{ color: INK.ink }}
                >
                  {topName}
                </div>
                {topShare && (
                  <div className="mt-[12px] text-[28px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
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

  // Wide (1200×675): 256px left gutter + 48px gap + 784px main stage.
  const heroSize = heroFontSize(tokenText, 'wide')
  const reqText = fmtCompact(s.requests)
  const thirdText = s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)
  const totalStatChars = valueText.length + reqText.length + thirdText.length
  const statSize = totalStatChars >= 21 ? 48 : totalStatChars >= 18 ? 58 : 68

  return (
    <div className="grid h-full grid-cols-[256px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between">
        <WideGutterTitle title={periodTitle} />
        {topName && (
          <div className="min-w-0">
            <div className="text-[24px] leading-none" style={{ color: INK.muted }}>
              Top model
            </div>
            <div
              className="mt-[12px] line-clamp-2 break-words text-[30px] font-medium leading-[1.15] tracking-[-0.02em]"
              style={{ color: INK.ink }}
            >
              {topName}
            </div>
            {topShare && (
              <div className="mt-[10px] text-[24px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
                {topShare} of tokens
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <div
            className="whitespace-nowrap font-semibold leading-[0.84] tracking-[-0.015em]"
            style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.04em', color: INK.ink }}
          >
            {tokenText}
          </div>
          <div className="mt-[22px] text-[34px] leading-none tracking-[-0.01em]" style={{ color: INK.muted }}>
            tokens
          </div>
        </div>

        <div className="flex items-end justify-between gap-[32px]">
          <div className="min-w-0">
            <div
              className="whitespace-nowrap font-semibold leading-[0.94] tracking-[-0.012em]"
              style={{ ...PROP_NUMS, fontSize: statSize, marginLeft: '-0.025em', color: INK.spot }}
            >
              {valueText}
            </div>
            <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
              at API prices
            </div>
          </div>

          <div className="min-w-0">
            <div
              className="whitespace-nowrap font-semibold leading-[0.94] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: statSize, marginLeft: '-0.025em', color: INK.ink }}
            >
              {reqText}
            </div>
            <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
              requests
            </div>
          </div>

          <div className="min-w-0">
            <div
              className="whitespace-nowrap font-semibold leading-[0.94] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: statSize, marginLeft: '-0.025em', color: INK.ink }}
            >
              {thirdText}
            </div>
            <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
              {s.cacheHitRate != null ? 'cached input' : 'output tokens'}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 2. MODELS — one bold full-width stacked ribbon + Swiss tabular breakdown; share stated once
 * -----------------------------------------------------------------------------------------------*/

function StackedRibbon({ rows, total, height }: { rows: ReturnType<typeof buildModelRows>; total: number; height: number }) {
  return (
    <div className="flex w-full gap-[4px]" style={{ height }}>
      {rows.map((r, i) => {
        const share = total > 0 ? r.tokens / total : 0
        return (
          <div
            key={r.name}
            style={{
              flexGrow: Math.max(0.015, share),
              flexBasis: 0,
              minWidth: 16,
              height: '100%',
              borderRadius: 4,
              backgroundColor: INK.segments[Math.min(i, INK.segments.length - 1)],
            }}
          />
        )
      })}
    </div>
  )
}

function ModelsSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, w, period } = data
  const periodTitle = formatStatementPeriod(w, period)
  const rows = buildModelRows(s)
  const total = s.tokens || 1
  const lead = rows[0]

  if (size !== 'wide') {
    const isStory = size === 'story'
    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title="Models" right={periodTitle} />
          {lead && (
            <div style={{ marginTop: isStory ? 60 : 48 }}>
              <div
                className="line-clamp-2 break-words font-semibold leading-[0.98] tracking-[-0.03em]"
                style={{ fontSize: lead.name.length > 22 ? 64 : 84, color: INK.ink }}
              >
                {lead.name}
              </div>
              <div className="mt-[20px] text-[32px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
                {fmtCompact(lead.tokens)} of {fmtCompact(s.tokens)} tokens
              </div>
            </div>
          )}
        </div>

        <StackedRibbon rows={rows} total={total} height={isStory ? 92 : 84} />

        <div className="flex flex-col" style={{ gap: isStory ? 44 : 36 }}>
          {rows.map((r, i) => (
            <div key={r.name} className="flex items-baseline justify-between gap-[24px]">
              <div className="flex min-w-0 flex-1 items-center gap-[18px]">
                <span
                  className="shrink-0"
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 3,
                    backgroundColor: INK.segments[Math.min(i, INK.segments.length - 1)],
                  }}
                />
                <span
                  className={
                    i === 0
                      ? 'min-w-0 flex-1 truncate text-[34px] font-semibold leading-[1.15] tracking-[-0.02em]'
                      : 'min-w-0 flex-1 truncate text-[32px] font-medium leading-[1.15] tracking-[-0.02em]'
                  }
                  style={{ color: INK.ink }}
                >
                  {r.name}
                </span>
              </div>

              <div className="flex shrink-0 items-baseline gap-[28px]" style={TAB_NUMS}>
                <span className="text-[32px] font-medium leading-none" style={{ color: INK.ink }}>
                  {fmtCompact(r.tokens)}
                </span>
                <span className="w-[88px] text-right text-[32px] leading-none" style={{ color: INK.muted }}>
                  {fmtShare(r.tokens, total)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Wide (1200×675): Masthead → monumental full-width 74px stacked ribbon → crisp 5-row ledger.
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-baseline justify-between gap-[32px]">
        <div className="flex items-baseline gap-[24px]">
          <div className="text-[38px] font-medium leading-none tracking-[-0.02em]" style={{ color: INK.ink }}>
            Models
          </div>
          <div className="text-[26px] leading-none" style={{ color: INK.muted }}>
            {periodTitle}
          </div>
        </div>
        <div className="shrink-0 text-[26px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
          {fmtCompact(s.tokens)} tokens
        </div>
      </div>

      <StackedRibbon rows={rows} total={total} height={74} />

      <div className="flex flex-col gap-[24px]">
        {rows.map((r, i) => (
          <div key={r.name} className="flex items-baseline justify-between gap-[28px]">
            <div className="flex min-w-0 flex-1 items-center gap-[18px]">
              <span
                className="shrink-0"
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 3,
                  backgroundColor: INK.segments[Math.min(i, INK.segments.length - 1)],
                }}
              />
              <span
                className={
                  i === 0
                    ? 'min-w-0 flex-1 truncate text-[32px] font-semibold leading-[1.15] tracking-[-0.02em]'
                    : 'min-w-0 flex-1 truncate text-[30px] font-medium leading-[1.15] tracking-[-0.02em]'
                }
                style={{ color: INK.ink }}
              >
                {r.name}
              </span>
            </div>

            <div className="flex shrink-0 items-baseline gap-[32px]" style={TAB_NUMS}>
              <span className="text-[30px] font-medium leading-none" style={{ color: INK.ink }}>
                {fmtCompact(r.tokens)}
              </span>
              <span className="w-[82px] text-right text-[30px] leading-none" style={{ color: INK.muted }}>
                {fmtShare(r.tokens, total)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 3. GITHUB — full calendar year (future days quiet empty), blank empty token weeks, exact period
 * -----------------------------------------------------------------------------------------------*/

function GitHubSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, period, github: gh } = data
  if (!gh) return null

  const weeks = buildFullYearWeeks(gh.year, gh.days)
  const validDates = new Set(gh.days.map((d) => d.date))

  const tokensByDate = new Map<string, number>()
  for (const h of s.hours) {
    const d = new Date(h.t)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    if (validDates.has(key)) tokensByDate.set(key, (tokensByDate.get(key) ?? 0) + h.tokens)
  }

  const weekTokens = weeks.map((week) =>
    week.reduce((sum, cell) => sum + (cell && !cell.future ? (tokensByDate.get(cell.date) ?? 0) : 0), 0),
  )
  const maxWeekTokens = Math.max(1, ...weekTokens)
  const alignedTokens = weekTokens.reduce((a, b) => a + b, 0)
  const showTokens = alignedTokens > 0

  const ghPeriodLabel = formatGitHubPeriod(gh)
  const totalText = fmtNumber(gh.total)
  const monthOnlyWord = period.name.split(' ')[0]
  // Keep totals and labels 100% period-honest: on single months, tokens only cover that month.
  const tokenCaption = period.allTime ? 'tokens' : `${monthOnlyWord} tokens`
  const tokenBarHeading = period.allTime ? 'Tokens per week' : `${monthOnlyWord} tokens per week`

  if (size !== 'wide') {
    const isStory = size === 'story'
    const julIdx = weeks.findIndex((w) => w.some((d) => d && d.date.slice(5, 7) === '07'))
    const splitAt = julIdx > 0 ? julIdx : Math.ceil(weeks.length / 2)
    const halves = [
      { key: 'h1', weeks: weeks.slice(0, splitAt), tokens: weekTokens.slice(0, splitAt) },
      { key: 'h2', weeks: weeks.slice(splitAt), tokens: weekTokens.slice(splitAt) },
    ]
    const h1HasTokens = halves[0].tokens.some((n) => n > 0)
    const h2HasTokens = halves[1].tokens.some((n) => n > 0)
    const bothHalvesHaveTokens = showTokens && h1HasTokens && h2HasTokens

    // Live width = 936px. Max 27 cols: 27*27 + 26*5 = 859px + 13px gap + 64px day labels = 936px.
    const maxCols = Math.max(halves[0].weeks.length, halves[1].weeks.length)
    const gap = 5
    const labelW = 64
    const labelGap = 13
    const gridAvail = 936 - labelW - labelGap
    const cell = Math.floor((gridAvail - (maxCols - 1) * gap) / maxCols)
    const step = cell + gap
    const heroSize = totalText.length >= 8 ? 112 : 136
    const barHeight = bothHalvesHaveTokens ? (isStory ? 74 : 58) : isStory ? 96 : 84

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title="GitHub" right={ghPeriodLabel} />
          <div className="flex items-end justify-between gap-[28px]" style={{ marginTop: bothHalvesHaveTokens ? 30 : isStory ? 54 : 40 }}>
            <div className="min-w-0">
              <div
                className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.ink }}
              >
                {totalText}
              </div>
              <div className="mt-[16px] text-[30px] leading-none" style={{ color: INK.muted }}>
                contributions
              </div>
            </div>

            {showTokens && (
              <div className="shrink-0 text-right">
                <div
                  className="whitespace-nowrap text-[72px] font-semibold leading-[0.9] tracking-[-0.015em]"
                  style={{ ...PROP_NUMS, color: INK.ink }}
                >
                  {fmtCompact(alignedTokens)}
                </div>
                <div className="mt-[14px] text-[28px] leading-none" style={{ color: INK.muted }}>
                  {tokenCaption}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col" style={{ gap: bothHalvesHaveTokens ? (isStory ? 36 : 26) : isStory ? 52 : 38 }}>
          {halves.map((half, idx) => {
            const halfW = half.weeks.length * cell + (half.weeks.length - 1) * gap
            const markers = monthMarkersFor(half.weeks, 2)
            const halfHasTokens = half.tokens.some((n) => n > 0)
            const showHalfBars = showTokens && halfHasTokens
            const peakHalfLabel =
              (!bothHalvesHaveTokens && showHalfBars) || (bothHalvesHaveTokens && idx === 1)
                ? `Peak ${fmtCompact(maxWeekTokens)}`
                : null

            return (
              <div key={half.key} className="flex flex-col">
                <div className="relative mb-[10px] h-[30px]" style={{ marginLeft: labelW + labelGap, width: halfW }}>
                  {markers.map((m) => (
                    <span
                      key={`${m.col}-${m.label}`}
                      className="absolute top-0 text-[28px] leading-none"
                      style={{ left: m.col * step, color: INK.muted }}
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
                        className="flex items-center text-[26px] leading-none"
                        style={{ height: cell, color: INK.muted }}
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
                                backgroundColor: day.future ? INK.future : INK.github[day.level],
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

                {showHalfBars && (
                  <div style={{ marginTop: bothHalvesHaveTokens ? 16 : 26, marginLeft: labelW + labelGap, width: halfW }}>
                    <div
                      className="flex items-baseline justify-between text-[28px] leading-none"
                      style={{ marginBottom: bothHalvesHaveTokens ? 12 : 20, color: INK.muted }}
                    >
                      <span>{idx === 0 || !bothHalvesHaveTokens ? tokenBarHeading : ''}</span>
                      {peakHalfLabel && <span style={PROP_NUMS}>{peakHalfLabel}</span>}
                    </div>
                    <div className="flex items-end" style={{ height: barHeight, gap }}>
                      {half.tokens.map((n, k) => (
                        <div
                          key={k}
                          style={{
                            width: cell,
                            height: n > 0 ? Math.max(6, Math.round((n / maxWeekTokens) * barHeight)) : 0,
                            borderRadius: n > 0 ? '3px 3px 0 0' : 0,
                            backgroundColor: n > 0 ? INK.ink : 'transparent',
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

  // Wide (1200×675): full 52/53-week year. 53 × 16 + 52 × 3 = 1004px + 14px gap + 68px day labels = 1086px (fits 1088px).
  const gap = 3
  const labelW = 68
  const labelGap = 14
  const gridAvail = 1088 - labelW - labelGap
  const cell = Math.floor((gridAvail - (weeks.length - 1) * gap) / weeks.length)
  const step = cell + gap
  const gridW = weeks.length * cell + (weeks.length - 1) * gap
  const monthMarkers = monthMarkersFor(weeks, 3)
  const heroSize = totalText.length >= 8 ? 104 : 124
  const barHeight = 84

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="grid grid-cols-[256px_1fr] items-start gap-x-[48px]">
        <WideGutterTitle title="GitHub" subtitle={ghPeriodLabel} />

        <div className="flex min-w-0 items-end justify-between gap-[32px]">
          <div className="min-w-0">
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.ink }}
            >
              {totalText}
            </div>
            <div className="mt-[16px] text-[26px] leading-none" style={{ color: INK.muted }}>
              contributions
            </div>
          </div>

          {showTokens && (
            <div className="shrink-0 text-right">
              <div
                className="whitespace-nowrap text-[64px] font-semibold leading-[0.9] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, color: INK.ink }}
              >
                {fmtCompact(alignedTokens)}
              </div>
              <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
                {tokenCaption}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col">
        <div className="relative mb-[10px] h-[26px]" style={{ marginLeft: labelW + labelGap, width: gridW }}>
          {monthMarkers.map((m) => (
            <span
              key={`${m.col}-${m.label}`}
              className="absolute top-0 text-[24px] leading-none"
              style={{ left: m.col * step, color: INK.muted }}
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
                className="flex items-center text-[24px] leading-none"
                style={{ height: cell, color: INK.muted }}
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
                        backgroundColor: day.future ? INK.future : INK.github[day.level],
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
          <div className="mt-[28px]" style={{ marginLeft: labelW + labelGap, width: gridW }}>
            <div className="mb-[18px] flex items-baseline justify-between text-[24px] leading-none" style={{ color: INK.muted }}>
              <span>{tokenBarHeading}</span>
              <span style={PROP_NUMS}>Peak {fmtCompact(maxWeekTokens)} in one week</span>
            </div>
            <div className="flex items-end" style={{ height: barHeight, gap }}>
              {weekTokens.map((n, k) => (
                <div
                  key={k}
                  style={{
                    width: cell,
                    height: n > 0 ? Math.max(5, Math.round((n / maxWeekTokens) * barHeight)) : 0,
                    borderRadius: n > 0 ? '3px 3px 0 0' : 0,
                    backgroundColor: n > 0 ? INK.ink : 'transparent',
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

/* -------------------------------------------------------------------------------------------------
 * 4. VALUE — pure typographic statement (no stray plan sliver); looks complete with or without plan
 * -----------------------------------------------------------------------------------------------*/

function ValueSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, w, period } = data
  const periodTitle = formatStatementPeriod(w, period)
  const valueText = fmtUsd(s.value)
  const planCost = s.planPrice ? s.planPrice * w.months : null
  const planCostText = planCost != null ? fmtDollars(planCost) : null
  const multiple = planCost && planCost > 0 && s.value > 0 ? s.value / planCost : null
  const priceDate = fmtPriceDate(PRICES_AS_OF)
  const unpricedNote = s.unpricedTokens > 0 ? `Excludes ${fmtCompact(s.unpricedTokens)} unpriced tokens` : null

  const pricedTokens = Math.max(1, s.tokens - s.unpricedTokens)
  const perMillion = s.value / (pricedTokens / 1e6)
  const planDetail =
    s.planPrice != null
      ? w.months > 1
        ? `${w.months} months at ${fmtDollars(s.planPrice)} a month`
        : `${fmtDollars(s.planPrice)} a month`
      : null

  if (size !== 'wide') {
    const isStory = size === 'story'
    const heroSize = heroFontSize(valueText, size, isStory ? 228 : 218)
    const hasPlan = planCost != null && planCostText != null

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title="Value" right={periodTitle} />
          <div style={{ marginTop: isStory ? 60 : 48 }}>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.012em]"
              style={{
                ...PROP_NUMS,
                fontSize: heroSize,
                marginLeft: '-0.035em',
                color: hasPlan ? INK.ink : INK.spot,
              }}
            >
              {valueText}
            </div>
            <div className="mt-[22px] text-[34px] leading-snug" style={{ color: INK.muted }}>
              at public API prices, {priceDate}
            </div>
          </div>
        </div>

        {hasPlan ? (
          <>
            <div>
              {multiple != null && multiple >= 1 ? (
                <>
                  <div
                    className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
                    style={{
                      ...PROP_NUMS,
                      fontSize: isStory ? 184 : 168,
                      marginLeft: '-0.035em',
                      color: INK.spot,
                    }}
                  >
                    {fmtMultiple(multiple)}
                  </div>
                  <div className="mt-[20px] text-[34px] leading-none" style={{ color: INK.muted }}>
                    the plan cost
                  </div>
                </>
              ) : (
                <>
                  <div
                    className="whitespace-nowrap font-semibold leading-[0.88] tracking-[-0.012em]"
                    style={{
                      ...PROP_NUMS,
                      fontSize: isStory ? 148 : 136,
                      marginLeft: '-0.03em',
                      color: INK.spot,
                    }}
                  >
                    {fmtUsd(perMillion)}
                  </div>
                  <div className="mt-[20px] text-[34px] leading-none" style={{ color: INK.muted }}>
                    per million tokens
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-col" style={{ gap: isStory ? 38 : 32 }}>
              <div className="flex items-start justify-between gap-[32px]">
                <div className="shrink-0 pt-[10px] text-[30px] leading-none" style={{ color: INK.muted }}>
                  Plan cost
                </div>
                <div className="text-right">
                  <div
                    className="whitespace-nowrap text-[92px] font-semibold leading-[0.9] tracking-[-0.015em]"
                    style={{ ...PROP_NUMS, color: INK.ink }}
                  >
                    {planCostText}
                  </div>
                  {planDetail && (
                    <div className="mt-[14px] text-[28px] leading-none" style={{ color: INK.muted }}>
                      {planDetail}
                    </div>
                  )}
                </div>
              </div>

              {unpricedNote && (
                <div className="text-[28px] leading-snug" style={{ ...PROP_NUMS, color: INK.muted }}>
                  {unpricedNote}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div>
              <div
                className="whitespace-nowrap font-semibold leading-[0.88] tracking-[-0.012em]"
                style={{
                  ...PROP_NUMS,
                  fontSize: isStory ? 148 : 136,
                  marginLeft: '-0.03em',
                  color: INK.ink,
                }}
              >
                {fmtUsd(perMillion)}
              </div>
              <div className="mt-[20px] text-[34px] leading-none" style={{ color: INK.muted }}>
                per million tokens
              </div>
            </div>

            <div className="flex flex-col" style={{ gap: isStory ? 44 : 36 }}>
              <div className="flex items-baseline justify-between gap-[32px]">
                <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
                  Tokens
                </div>
                <div
                  className="whitespace-nowrap text-right text-[84px] font-semibold leading-[0.9] tracking-[-0.015em]"
                  style={{ ...TAB_NUMS, color: INK.ink }}
                >
                  {fmtCompact(s.tokens)}
                </div>
              </div>

              <div className="flex items-baseline justify-between gap-[32px]">
                <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
                  {s.cacheHitRate != null ? 'Cached input' : 'Output tokens'}
                </div>
                <div
                  className="whitespace-nowrap text-right text-[84px] font-semibold leading-[0.9] tracking-[-0.015em]"
                  style={{ ...TAB_NUMS, color: INK.ink }}
                >
                  {s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)}
                </div>
              </div>

              {unpricedNote && (
                <div className="text-[28px] leading-snug" style={{ ...PROP_NUMS, color: INK.muted }}>
                  {unpricedNote}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  // Wide (1200×675)
  const heroSize = heroFontSize(valueText, 'wide', 200)
  const hasPlan = planCost != null && planCostText != null

  return (
    <div className="grid h-full grid-cols-[256px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between">
        <WideGutterTitle title="Value" subtitle={periodTitle} />
        {unpricedNote && (
          <div className="text-[24px] leading-[1.3]" style={{ ...PROP_NUMS, color: INK.muted }}>
            {unpricedNote}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <div
            className="whitespace-nowrap font-semibold leading-[0.84] tracking-[-0.012em]"
            style={{
              ...PROP_NUMS,
              fontSize: heroSize,
              marginLeft: '-0.035em',
              color: hasPlan ? INK.ink : INK.spot,
            }}
          >
            {valueText}
          </div>
          <div className="mt-[22px] text-[28px] leading-none" style={{ color: INK.muted }}>
            at public API prices, {priceDate}
          </div>
        </div>

        {hasPlan ? (
          <div className="grid grid-cols-2 gap-x-[40px]">
            {multiple != null && multiple >= 1 ? (
              <div className="min-w-0">
                <div
                  className="whitespace-nowrap text-[112px] font-semibold leading-[0.88] tracking-[-0.015em]"
                  style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.spot }}
                >
                  {fmtMultiple(multiple)}
                </div>
                <div className="mt-[16px] text-[26px] leading-none" style={{ color: INK.muted }}>
                  the plan cost
                </div>
              </div>
            ) : (
              <div className="min-w-0">
                <div
                  className="whitespace-nowrap text-[96px] font-semibold leading-[0.9] tracking-[-0.012em]"
                  style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.spot }}
                >
                  {fmtUsd(perMillion)}
                </div>
                <div className="mt-[16px] text-[26px] leading-none" style={{ color: INK.muted }}>
                  per million tokens
                </div>
              </div>
            )}

            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[112px] font-semibold leading-[0.88] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {planCostText}
              </div>
              <div className="mt-[16px] text-[26px] leading-none" style={{ color: INK.muted }}>
                {planDetail}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-x-[28px]">
            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[68px] font-semibold leading-[0.94] tracking-[-0.012em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {fmtUsd(perMillion)}
              </div>
              <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
                per million tokens
              </div>
            </div>
            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[68px] font-semibold leading-[0.94] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {fmtCompact(s.tokens)}
              </div>
              <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
                tokens
              </div>
            </div>
            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[68px] font-semibold leading-[0.94] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {s.cacheHitRate != null ? fmtPercent(s.cacheHitRate) : fmtCompact(s.output)}
              </div>
              <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
                {s.cacheHitRate != null ? 'cached input' : 'output tokens'}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 5. RHYTHM — 24-hour distribution, peak hour in Ledger Emerald, calm factual window shares
 * -----------------------------------------------------------------------------------------------*/

function RhythmSlide({ data, size }: { data: LookData; size: Size }) {
  const { w, period } = data
  const periodTitle = formatStatementPeriod(w, period)
  const peakHour = w.byHour.reduce((best, n, h) => (n > w.byHour[best] ? h : best), 0)
  const maxHour = Math.max(1, ...w.byHour)
  const windowLabel = DAY_PART_RANGE[w.personality.id]
  const windowShare = `${Math.round(w.personality.share * 100)}%`
  const weekendShare = `${Math.round(w.weekendShare * 100)}%`

  const ticks = [
    { hour: 0, label: '12 am', align: 'left' as const },
    { hour: 6, label: '6 am', align: 'center' as const },
    { hour: 12, label: '12 pm', align: 'center' as const },
    { hour: 18, label: '6 pm', align: 'center' as const },
    { hour: 23, label: '11 pm', align: 'right' as const },
  ]

  if (size !== 'wide') {
    const isStory = size === 'story'
    const chartH = isStory ? 340 : 284

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title="Daily rhythm" right={periodTitle} />
          <div style={{ marginTop: isStory ? 64 : 50 }}>
            <div
              className="whitespace-nowrap text-[196px] font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, marginLeft: '-0.035em', color: INK.ink }}
            >
              {fmtHourLabel(peakHour)}
            </div>
            <div className="mt-[20px] text-[34px] leading-none" style={{ color: INK.muted }}>
              peak hour
            </div>
          </div>
        </div>

        <div className="w-full">
          <div className="flex w-full items-end gap-[7px]" style={{ height: chartH }}>
            {w.byHour.map((n, h) => (
              <div
                key={h}
                className="min-w-0 flex-1"
                style={{
                  height: n > 0 ? Math.max(10, Math.round((n / maxHour) * chartH)) : 0,
                  borderRadius: n > 0 ? '4px 4px 0 0' : 0,
                  backgroundColor: h === peakHour ? INK.spot : n > 0 ? INK.ink : 'transparent',
                }}
              />
            ))}
          </div>
          <div className="relative mt-[18px] h-[30px] w-full">
            {ticks.map((t) => (
              <span
                key={t.hour}
                className="absolute top-0 whitespace-nowrap text-[28px] leading-none"
                style={{
                  color: INK.muted,
                  left: t.align === 'right' ? undefined : t.align === 'center' ? `${((t.hour + 0.5) / 24) * 100}%` : 0,
                  right: t.align === 'right' ? 0 : undefined,
                  transform: t.align === 'center' ? 'translateX(-50%)' : undefined,
                }}
              >
                {t.label}
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-col" style={{ gap: isStory ? 54 : 44 }}>
          <div className="grid grid-cols-2 gap-x-[36px]">
            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[92px] font-semibold leading-[0.88] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {windowShare}
              </div>
              <div className="mt-[16px] text-[28px] leading-snug" style={{ color: INK.muted }}>
                of tokens, {windowLabel}
              </div>
            </div>

            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[92px] font-semibold leading-[0.88] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {weekendShare}
              </div>
              <div className="mt-[16px] text-[28px] leading-snug" style={{ color: INK.muted }}>
                of tokens on weekends
              </div>
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-[32px]">
            <div className="text-[30px] leading-none" style={{ color: INK.muted }}>
              Active days
            </div>
            <div
              className="whitespace-nowrap text-right text-[78px] font-semibold leading-[0.9] tracking-[-0.015em]"
              style={{ ...TAB_NUMS, color: INK.ink }}
            >
              {w.activeDays}
            </div>
          </div>
        </div>
      </div>
    )
  }

  // Wide (1200×675): full-width 24-hour bars aligned flush with the masthead and figures above.
  const chartH = 248

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-baseline justify-between gap-[32px]">
        <div className="text-[36px] font-medium leading-none tracking-[-0.02em]" style={{ color: INK.ink }}>
          Daily rhythm
        </div>
        <div className="shrink-0 text-[26px] leading-none" style={{ color: INK.muted }}>
          {periodTitle}
        </div>
      </div>

      <div className="flex items-end justify-between gap-[32px]">
        <div>
          <div
            className="whitespace-nowrap text-[120px] font-semibold leading-[0.86] tracking-[-0.015em]"
            style={{ ...PROP_NUMS, marginLeft: '-0.035em', color: INK.ink }}
          >
            {fmtHourLabel(peakHour)}
          </div>
          <div className="mt-[14px] text-[26px] leading-none" style={{ color: INK.muted }}>
            peak hour
          </div>
        </div>

        <div className="flex shrink-0 items-end gap-[56px]">
          <div className="text-right">
            <div className="whitespace-nowrap text-[64px] font-semibold leading-[0.9] tracking-[-0.015em]" style={{ ...PROP_NUMS, color: INK.ink }}>
              {windowShare}
            </div>
            <div className="mt-[14px] whitespace-nowrap text-[24px] leading-none" style={{ color: INK.muted }}>
              of tokens, {windowLabel}
            </div>
          </div>
          <div className="text-right">
            <div className="whitespace-nowrap text-[64px] font-semibold leading-[0.9] tracking-[-0.015em]" style={{ ...PROP_NUMS, color: INK.ink }}>
              {weekendShare}
            </div>
            <div className="mt-[14px] whitespace-nowrap text-[24px] leading-none" style={{ color: INK.muted }}>
              of tokens on weekends
            </div>
          </div>
        </div>
      </div>

      <div className="w-full">
        <div className="flex w-full items-end gap-[7px]" style={{ height: chartH }}>
          {w.byHour.map((n, h) => (
            <div
              key={h}
              className="min-w-0 flex-1"
              style={{
                height: n > 0 ? Math.max(8, Math.round((n / maxHour) * chartH)) : 0,
                borderRadius: n > 0 ? '4px 4px 0 0' : 0,
                backgroundColor: h === peakHour ? INK.spot : n > 0 ? INK.ink : 'transparent',
              }}
            />
          ))}
        </div>
        <div className="relative mt-[16px] h-[26px] w-full">
          {ticks.map((t) => (
            <span
              key={t.hour}
              className="absolute top-0 whitespace-nowrap text-[24px] leading-none"
              style={{
                color: INK.muted,
                left: t.align === 'right' ? undefined : t.align === 'center' ? `${((t.hour + 0.5) / 24) * 100}%` : 0,
                right: t.align === 'right' ? 0 : undefined,
                transform: t.align === 'center' ? 'translateX(-50%)' : undefined,
              }}
            >
              {t.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 6. VERSUS — month-over-month financial statement, single emerald headline delta
 * -----------------------------------------------------------------------------------------------*/

function VersusSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, prev, prevName, period } = data
  if (!prev || prev.tokens <= 0) return null

  const currentShort = period.name.split(' ')[0]
  const priorShort = prevName ?? 'Previous'
  const deltaText = fmtDeltaPct(s.tokens, prev.tokens)
  const deltaDirection = s.tokens > prev.tokens ? `more tokens than ${priorShort}` : s.tokens < prev.tokens ? `fewer tokens than ${priorShort}` : `same tokens as ${priorShort}`

  const rows: { label: string; before: string; now: string; delta: string }[] = [
    { label: 'Tokens', before: fmtCompact(prev.tokens), now: fmtCompact(s.tokens), delta: fmtDeltaPct(s.tokens, prev.tokens) },
    { label: 'API value', before: fmtUsd(prev.value), now: fmtUsd(s.value), delta: fmtDeltaPct(s.value, prev.value) },
    { label: 'Requests', before: fmtCompact(prev.requests), now: fmtCompact(s.requests), delta: fmtDeltaPct(s.requests, prev.requests) },
  ]
  if (s.cacheHitRate != null && prev.cacheHitRate != null) {
    rows.push({
      label: 'Cached input',
      before: fmtPercent(prev.cacheHitRate),
      now: fmtPercent(s.cacheHitRate),
      delta: fmtDeltaPts(s.cacheHitRate, prev.cacheHitRate),
    })
  }

  const tokenMax = Math.max(prev.tokens, s.tokens, 1)
  const prevPct = Math.max(6, Math.round((prev.tokens / tokenMax) * 100))
  const currPct = Math.max(6, Math.round((s.tokens / tokenMax) * 100))

  if (size !== 'wide') {
    const isStory = size === 'story'
    const heroSize = deltaText.length >= 6 ? 184 : isStory ? 248 : 236
    const detailRows = rows.slice(1)
    const maxValLen = Math.max(...detailRows.map((r) => Math.max(r.before.length, r.now.length)))
    const colFont = maxValLen >= 10 ? 34 : maxValLen >= 9 ? 38 : 44

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title={`Compared with ${priorShort}`} right={period.name} />
          <div style={{ marginTop: isStory ? 60 : 48 }}>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.spot }}
            >
              {deltaText}
            </div>
            <div className="mt-[22px] text-[34px] leading-none" style={{ color: INK.muted }}>
              {deltaDirection}
            </div>
          </div>
        </div>

        {/* Two proportional token bars anchoring the vertical center without repeating +delta */}
        <div className="flex flex-col" style={{ gap: isStory ? 34 : 28 }}>
          <div>
            <div className="mb-[14px] flex items-baseline justify-between text-[30px] leading-none">
              <span style={{ color: INK.muted }}>{priorShort}</span>
              <span className="font-medium" style={{ ...TAB_NUMS, color: INK.muted }}>
                {fmtCompact(prev.tokens)}
              </span>
            </div>
            <div
              style={{
                width: `${prevPct}%`,
                height: isStory ? 50 : 44,
                borderRadius: 5,
                backgroundColor: INK.segments[4],
              }}
            />
          </div>

          <div>
            <div className="mb-[14px] flex items-baseline justify-between text-[30px] leading-none">
              <span className="font-semibold" style={{ color: INK.ink }}>
                {currentShort}
              </span>
              <span className="font-semibold" style={{ ...TAB_NUMS, color: INK.ink }}>
                {fmtCompact(s.tokens)}
              </span>
            </div>
            <div
              style={{
                width: `${currPct}%`,
                height: isStory ? 50 : 44,
                borderRadius: 5,
                backgroundColor: INK.spot,
              }}
            />
          </div>
        </div>

        <div className="flex flex-col" style={{ gap: isStory ? 44 : 36 }}>
          <div className="grid grid-cols-[1.15fr_1fr_1fr_0.9fr] items-baseline gap-x-[16px] text-[28px] leading-none" style={{ color: INK.muted }}>
            <span />
            <span className="text-right">{priorShort}</span>
            <span className="text-right font-medium" style={{ color: INK.ink }}>
              {currentShort}
            </span>
            <span className="text-right">Change</span>
          </div>

          {detailRows.map((r) => (
            <div key={r.label} className="grid grid-cols-[1.15fr_1fr_1fr_0.9fr] items-baseline gap-x-[16px]">
              <span className="whitespace-nowrap text-[28px] leading-none" style={{ color: INK.muted }}>
                {r.label}
              </span>
              <span className="whitespace-nowrap text-right leading-none" style={{ ...TAB_NUMS, fontSize: colFont - 4, color: INK.muted }}>
                {r.before}
              </span>
              <span className="whitespace-nowrap text-right font-semibold leading-none" style={{ ...TAB_NUMS, fontSize: colFont, color: INK.ink }}>
                {r.now}
              </span>
              <span className="whitespace-nowrap text-right text-[30px] font-medium leading-none" style={{ ...TAB_NUMS, color: INK.muted }}>
                {r.delta}
              </span>
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Wide (1200×675): Dominant +21% figure, two proportional token bars, and two concise lines (API value, Requests).
  const wideLines = rows.slice(1, 3)
  const heroSize = deltaText.length >= 6 ? 132 : 162
  const maxValLen = Math.max(...wideLines.map((r) => Math.max(r.before.length, r.now.length)))
  const lineFont = maxValLen >= 10 ? 28 : 34

  return (
    <div className="grid h-full grid-cols-[256px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between">
        <WideGutterTitle title={`Compared with ${priorShort}`} subtitle={period.name} />
      </div>

      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <div
            className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
            style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.spot }}
          >
            {deltaText}
          </div>
          <div className="mt-[16px] text-[28px] leading-none" style={{ color: INK.muted }}>
            {deltaDirection}
          </div>
        </div>

        <div className="flex flex-col gap-[22px]">
          <div>
            <div className="mb-[10px] flex items-baseline justify-between text-[24px] leading-none">
              <span style={{ color: INK.muted }}>{priorShort}</span>
              <span className="font-medium" style={{ ...TAB_NUMS, color: INK.muted }}>
                {fmtCompact(prev.tokens)}
              </span>
            </div>
            <div
              style={{
                width: `${prevPct}%`,
                height: 36,
                borderRadius: 4,
                backgroundColor: INK.segments[4],
              }}
            />
          </div>

          <div>
            <div className="mb-[10px] flex items-baseline justify-between text-[24px] leading-none">
              <span className="font-semibold" style={{ color: INK.ink }}>
                {currentShort}
              </span>
              <span className="font-semibold" style={{ ...TAB_NUMS, color: INK.ink }}>
                {fmtCompact(s.tokens)}
              </span>
            </div>
            <div
              style={{
                width: `${currPct}%`,
                height: 36,
                borderRadius: 4,
                backgroundColor: INK.spot,
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-[22px]">
          {wideLines.map((r) => (
            <div key={r.label} className="grid grid-cols-[1.05fr_1fr_1fr_0.75fr] items-baseline gap-x-[16px]">
              <span className="whitespace-nowrap text-[24px] leading-none" style={{ color: INK.muted }}>
                {r.label}
              </span>
              <span className="whitespace-nowrap text-right leading-none" style={{ ...TAB_NUMS, fontSize: lineFont - 4, color: INK.muted }}>
                {r.before}
              </span>
              <span className="whitespace-nowrap text-right font-semibold leading-none" style={{ ...TAB_NUMS, fontSize: lineFont, color: INK.ink }}>
                {r.now}
              </span>
              <span className="whitespace-nowrap text-right text-[26px] font-medium leading-none" style={{ ...TAB_NUMS, color: INK.muted }}>
                {r.delta}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * 7. CONVERSATIONS — count hero + longest conversation (measured by requests) in Ledger Emerald
 * -----------------------------------------------------------------------------------------------*/

function ConversationsSlide({ data, size }: { data: LookData; size: Size }) {
  const { s, w, period } = data
  const { sessions } = s
  if (sessions.count <= 0) return null

  const periodTitle = formatStatementPeriod(w, period)
  const countText = fmtNumber(sessions.count)
  const avgRequests = Math.max(1, Math.round(sessions.requests / sessions.count))
  const longest = sessions.longest
  const longestSpan = longest && longest.ms > 0 ? fmtLongDuration(longest.ms) : null

  if (size !== 'wide') {
    const isStory = size === 'story'
    const heroSize = heroFontSize(countText, size, isStory ? 236 : 224)

    return (
      <div className="flex h-full flex-col justify-between">
        <div>
          <TallMasthead title={periodTitle} />
          <div style={{ marginTop: isStory ? 60 : 48 }}>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.ink }}
            >
              {countText}
            </div>
            <div className="mt-[22px] text-[36px] leading-none" style={{ color: INK.muted }}>
              {sessions.count === 1 ? 'conversation' : 'conversations'}
            </div>
          </div>
        </div>

        {longest ? (
          <div>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: isStory ? 168 : 154, marginLeft: '-0.03em', color: INK.spot }}
            >
              {fmtNumber(longest.requests)}
            </div>
            <div className="mt-[18px] text-[34px] leading-snug" style={{ color: INK.muted }}>
              requests in the longest conversation
            </div>
            {longestSpan && (
              <div className="mt-[10px] text-[30px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
                over {longestSpan}
              </div>
            )}
          </div>
        ) : (
          <div>
            <div
              className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
              style={{ ...PROP_NUMS, fontSize: isStory ? 168 : 154, marginLeft: '-0.03em', color: INK.spot }}
            >
              {fmtCompact(sessions.requests)}
            </div>
            <div className="mt-[18px] text-[34px] leading-none" style={{ color: INK.muted }}>
              requests across conversations
            </div>
          </div>
        )}

        <div className="flex flex-col" style={{ gap: isStory ? 50 : 40 }}>
          {longest && (
            <div className="flex items-baseline justify-between gap-[32px]">
              <div className="shrink-0 text-[30px] leading-none" style={{ color: INK.muted }}>
                Tokens in longest
              </div>
              <div
                className="whitespace-nowrap text-right text-[88px] font-semibold leading-[0.9] tracking-[-0.015em]"
                style={{ ...TAB_NUMS, color: INK.ink }}
              >
                {fmtCompact(longest.tokens)}
              </div>
            </div>
          )}

          <div className="flex items-start justify-between gap-[32px]">
            <div className="shrink-0 pt-[10px] text-[30px] leading-none" style={{ color: INK.muted }}>
              Average length
            </div>
            <div className="text-right">
              <div
                className="whitespace-nowrap text-[88px] font-semibold leading-[0.9] tracking-[-0.015em]"
                style={{ ...TAB_NUMS, color: INK.ink }}
              >
                {fmtNumber(avgRequests)}
              </div>
              <div className="mt-[12px] text-[28px] leading-none" style={{ color: INK.muted }}>
                {avgRequests === 1 ? 'request per conversation' : 'requests per conversation'}
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // Wide (1200×675)
  const heroSize = heroFontSize(countText, 'wide', 208)

  return (
    <div className="grid h-full grid-cols-[256px_1fr] gap-x-[48px]">
      <div className="flex min-w-0 flex-col justify-between">
        <WideGutterTitle title={periodTitle} />
        <div>
          <div className="text-[24px] leading-none" style={{ color: INK.muted }}>
            Average length
          </div>
          <div
            className="mt-[14px] whitespace-nowrap text-[58px] font-semibold leading-[0.94] tracking-[-0.015em]"
            style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
          >
            {fmtNumber(avgRequests)}
          </div>
          <div className="mt-[10px] text-[24px] leading-snug" style={{ color: INK.muted }}>
            {avgRequests === 1 ? 'request per conversation' : 'requests per conversation'}
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-col justify-between">
        <div>
          <div
            className="whitespace-nowrap font-semibold leading-[0.86] tracking-[-0.015em]"
            style={{ ...PROP_NUMS, fontSize: heroSize, marginLeft: '-0.035em', color: INK.ink }}
          >
            {countText}
          </div>
          <div className="mt-[22px] text-[32px] leading-none" style={{ color: INK.muted }}>
            {sessions.count === 1 ? 'conversation' : 'conversations'}
          </div>
        </div>

        {longest ? (
          <div className="grid grid-cols-[1.35fr_1fr] gap-x-[40px]">
            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[74px] font-semibold leading-[0.92] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.spot }}
              >
                {fmtNumber(longest.requests)}
              </div>
              <div className="mt-[14px] text-[24px] leading-snug" style={{ color: INK.muted }}>
                requests in the longest conversation
              </div>
              {longestSpan && (
                <div className="mt-[6px] text-[24px] leading-none" style={{ ...PROP_NUMS, color: INK.muted }}>
                  over {longestSpan}
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div
                className="whitespace-nowrap text-[74px] font-semibold leading-[0.92] tracking-[-0.015em]"
                style={{ ...PROP_NUMS, marginLeft: '-0.025em', color: INK.ink }}
              >
                {fmtCompact(longest.tokens)}
              </div>
              <div className="mt-[14px] text-[24px] leading-snug" style={{ color: INK.muted }}>
                tokens in that conversation
              </div>
            </div>
          </div>
        ) : (
          <div>
            <div className="whitespace-nowrap text-[74px] font-semibold leading-[0.92] tracking-[-0.015em]" style={{ ...PROP_NUMS, color: INK.spot }}>
              {fmtCompact(sessions.requests)}
            </div>
            <div className="mt-[14px] text-[24px] leading-none" style={{ color: INK.muted }}>
              requests across conversations
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------------------------------
 * EXPORTED LOOK
 * -----------------------------------------------------------------------------------------------*/

export const statement: WrappedLook = {
  id: 'statement',
  name: 'Statement',
  slides(data) {
    if (data.s.tokens <= 0) return []
    const out: { id: SlideId; render(size: Size): React.ReactNode }[] = []

    const add = (id: SlideId, body: (size: Size) => React.ReactNode) => {
      out.push({
        id,
        render: (size) => <Sheet size={size}>{body(size)}</Sheet>,
      })
    }

    add('cover', (size) => <CoverSlide data={data} size={size} />)

    if (data.s.topModels.some((m) => m.tokens > 0)) {
      add('models', (size) => <ModelsSlide data={data} size={size} />)
    }

    if (data.github && data.github.days.length > 0) {
      add('github', (size) => <GitHubSlide data={data} size={size} />)
    }

    if (data.s.value > 0) {
      add('value', (size) => <ValueSlide data={data} size={size} />)
    }

    if (data.w.byHour.some((n) => n > 0)) {
      add('rhythm', (size) => <RhythmSlide data={data} size={size} />)
    }

    if (data.prev && data.prev.tokens > 0) {
      add('versus', (size) => <VersusSlide data={data} size={size} />)
    }

    if (data.s.sessions.count > 0) {
      add('conversations', (size) => <ConversationsSlide data={data} size={size} />)
    }

    return out
  },
}

import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { DownloadIcon, GiftIcon, ImageIcon, LinkIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { PageHeader } from '@/components/common'
import { PlanPriceField, ShareLink, useShareActions } from '@/components/share-card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { SlideCanvas } from '@/components/wrapped/canvas'
import { GITHUB_FIXTURE_2026 } from '@/components/wrapped/github-fixture'
import { GitHubSlide, ModelsSlide, SummarySlide, ValueSlide } from '@/components/wrapped/slides'
import { formatStatementPeriod, RATIO_SPECS, STATEMENT, type SlideRatio } from '@/components/wrapped/statement'
import { StoryPlayer } from '@/components/wrapped/story'
import { consoleApi } from '@/lib/api'
import { fmtCompact } from '@/lib/format'
import type { ShareSummary } from '@/lib/types'
import { dayIndex, deriveWrapped } from '@/lib/wrapped'

export const Route = createFileRoute('/_app/wrapped')({ component: WrappedPage })

/** "2026-09" → that month in the viewer's time zone, [from, to). */
function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number)
  return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), days: new Date(y, m, 0).getDate() }
}

/** The picker's choice for every month with usage at once. */
const ALL = 'all'

const monthName = (month: string) => new Date(`${month}-01T00:00`).toLocaleDateString('en', { month: 'long', year: 'numeric' })

function lastCompleteMonth() {
  const d = new Date()
  d.setDate(0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function initialRatio(): SlideRatio {
  if (typeof window === 'undefined') return 'wide'
  const r = new URLSearchParams(window.location.search).get('ratio')
  return r === 'portrait' || r === 'story' ? r : 'wide'
}

function WrappedPage() {
  const months = useQuery({
    queryKey: ['console', 'share', 'months'],
    queryFn: () => consoleApi<{ months: string[] }>('/share/months', { query: { tz: new Date().getTimezoneOffset() } }),
  })
  const initialParam = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('period') ?? undefined : undefined
  const [picked, setPicked] = useState<string | undefined>(initialParam)
  const [ratio, setRatio] = useState<SlideRatio>(initialRatio)
  const list = months.data?.months ?? []
  const fallback = lastCompleteMonth()
  const month = picked ?? (list.includes(fallback) ? fallback : list[0])
  const current = lastCompleteMonth() < (list[0] ?? '') ? list[0] : undefined

  return (
    <>
      <PageHeader
        title="Wrapped"
        description="Design C (a printed statement): editorial pages composed for wide (1200×675), portrait (1080×1350) and story (1080×1920)."
        actions={
          list.length > 0 && (
            <div className="flex items-center gap-2">
              <Select value={ratio} onValueChange={(v) => setRatio(v as SlideRatio)}>
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="wide">{RATIO_SPECS.wide.label}</SelectItem>
                  <SelectItem value="portrait">{RATIO_SPECS.portrait.label}</SelectItem>
                  <SelectItem value="story">{RATIO_SPECS.story.label}</SelectItem>
                </SelectContent>
              </Select>
              <Select value={month} onValueChange={setPicked}>
                <SelectTrigger className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All time</SelectItem>
                  {list.map((m) => (
                    <SelectItem key={m} value={m}>
                      {monthName(m)}
                      {m === current && ' (so far)'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )
        }
      />
      {months.error ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Could not load the months with usage</AlertTitle>
          <AlertDescription>{months.error.message}</AlertDescription>
        </Alert>
      ) : months.isPending ? (
        <Skeleton className="aspect-video w-full max-w-[1200px]" />
      ) : !month ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <GiftIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing to wrap yet</EmptyTitle>
            <EmptyDescription>Once requests go through the proxy, each month with usage shows up here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Recap key={`${month}-${ratio}`} month={month} oldest={list.at(-1)!} inProgress={month === current} ratio={ratio} />
      )}
    </>
  )
}

/** `month` is "2026-09", or ALL: from the start of `oldest`, the first month with usage, to now. */
function Recap({ month, oldest, inProgress, ratio }: { month: string; oldest: string; inProgress: boolean; ratio: SlideRatio }) {
  const allTime = month === ALL
  const [{ tz, now }] = useState(() => ({ tz: new Date().getTimezoneOffset(), now: Date.now() }))
  const { from, to, days } = allTime ? { ...monthRange(oldest), to: now } : monthRange(month)
  const summary = useQuery({
    queryKey: ['console', 'share', 'summary', from, to],
    queryFn: () => consoleApi<ShareSummary>('/share/summary', { query: { from, to, tz } }),
  })
  const [price, setPrice] = useState<number | null>()
  const [playing, setPlaying] = useState(false)
  const share = useShareActions()
  const cover = useRef<HTMLDivElement>(null)

  if (summary.error) {
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>Could not load {allTime ? 'all time' : monthName(month)}</AlertTitle>
        <AlertDescription>{summary.error.message}</AlertDescription>
      </Alert>
    )
  }
  if (!summary.data) return <Skeleton className="aspect-video w-full max-w-[1200px]" />

  const s = { ...summary.data, planPrice: price === undefined ? summary.data.planPrice : price }
  const name = allTime ? 'All time' : monthName(month)
  const file = (slide: string) => `cpa-wrapped-${allTime ? 'all-time' : month}-${ratio}-${slide}.png`
  const start = allTime && s.hours.length ? new Date(s.hours[0].t).setHours(0, 0, 0, 0) : from
  const w = deriveWrapped(s, allTime ? { from: start, days: dayIndex(start, now) + 1, allTime } : { from, days })
  const period = formatStatementPeriod(w, name, inProgress)
  const activeGitHubDays = GITHUB_FIXTURE_2026.days.filter((d) => d.count > 0).length
  const unpricedFootnote = s.unpricedTokens > 0 ? `Excludes ${fmtCompact(s.unpricedTokens)} unpriced tokens` : undefined

  const slides: { id: string; accent: string; footnote?: string; content: React.ReactNode }[] = [
    { id: 'cover', accent: STATEMENT.spot, content: <SummarySlide s={s} period={period} ratio={ratio} /> },
    {
      id: 'models',
      accent: STATEMENT.spot,
      footnote: `${fmtCompact(s.tokens)} tokens total`,
      content: <ModelsSlide s={s} period={period} ratio={ratio} />,
    },
    {
      id: 'github',
      accent: STATEMENT.spot,
      footnote: `${activeGitHubDays} active days`,
      content: <GitHubSlide s={s} gh={GITHUB_FIXTURE_2026} ratio={ratio} />,
    },
    {
      id: 'value',
      accent: STATEMENT.spot,
      footnote: unpricedFootnote,
      content: <ValueSlide s={s} w={w} period={period} ratio={ratio} />,
    },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-y py-4">
        <PlanPriceField
          planPrice={s.planPrice}
          onChange={(v) => {
            setPrice(v)
            share.reset()
          }}
        />
        <div className="flex gap-2">
          <Button variant="outline" disabled={!!share.busy} onClick={(e) => share.copyLink(cover.current!, e.currentTarget)}>
            {share.busy === 'link' ? <Spinner /> : <LinkIcon />}
            Copy link
          </Button>
          <Button onClick={() => setPlaying(true)}>
            <PlayIcon />
            Play
          </Button>
        </div>
        {share.link && (
          <div className="w-full">
            <ShareLink link={share.link} />
          </div>
        )}
      </div>

      {slides.map((slide, i) => (
        <SlideFrame
          key={slide.id}
          ref={i === 0 ? cover : undefined}
          ratio={ratio}
          month={name}
          accent={slide.accent}
          footnote={slide.footnote}
          busy={share.busy}
          id={slide.id}
          onCopy={(node) => share.copyImage(node, file(slide.id), `copy-${slide.id}`)}
          onDownload={(node) => share.download(node, file(slide.id), `download-${slide.id}`)}
        >
          {slide.content}
        </SlideFrame>
      ))}

      {playing && <StoryPlayer slides={slides} month={name} ratio={ratio} onClose={() => setPlaying(false)} />}
    </div>
  )
}

/**
 * One slide at its real pixel dimensions, scaled down to fit the page. The scale sits on a wrapper,
 * so the captured element (and the exported 2× PNG) stays full size.
 */
function SlideFrame({
  ref,
  id,
  ratio,
  month,
  accent,
  footnote,
  busy,
  onCopy,
  onDownload,
  children,
}: {
  ref?: React.RefObject<HTMLDivElement | null>
  id: string
  ratio: SlideRatio
  month: string
  accent: string
  footnote?: string
  busy?: string
  onCopy: (node: HTMLElement) => void
  onDownload: (node: HTMLElement) => void
  children: React.ReactNode
}) {
  const spec = RATIO_SPECS[ratio]
  const box = useRef<HTMLDivElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const node = ref ?? own
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / spec.width)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [spec.width])

  const maxWidthClass = ratio === 'wide' ? 'max-w-[1200px]' : ratio === 'portrait' ? 'max-w-[540px]' : 'max-w-[420px]'

  return (
    <section className={`${maxWidthClass} space-y-2`} data-slide-id={id}>
      <div ref={box} className="overflow-hidden rounded-md border" style={{ height: spec.height * scale }}>
        <div style={{ width: spec.width, height: spec.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
          <SlideCanvas ref={node} ratio={ratio} accent={accent} month={month} footnote={footnote}>
            {children}
          </SlideCanvas>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" data-download-slide={id} disabled={!!busy} onClick={() => onDownload(node.current!)}>
          {busy === `download-${id}` ? <Spinner /> : <DownloadIcon />}
          Download
        </Button>
        <Button size="sm" disabled={!!busy} onClick={() => onCopy(node.current!)}>
          {busy === `copy-${id}` ? <Spinner /> : <ImageIcon />}
          Copy image
        </Button>
      </div>
    </section>
  )
}

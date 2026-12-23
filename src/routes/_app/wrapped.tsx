import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { DownloadIcon, GiftIcon, ImageIcon, LinkIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { PageHeader } from '@/components/common'
import { PlanPriceField, ShareLink, useShareActions } from '@/components/share-card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { SlideCanvas } from '@/components/wrapped/canvas'
import github from '@/components/wrapped/github-fixture.json'
import { CoverPoster, GitHubPoster, ModelsPoster, RhythmPoster, sinceDay, type PosterPeriod } from '@/components/wrapped/posters'
import {
  AccountsSlide,
  AwardsSlide,
  BusiestDaySlide,
  CacheSlide,
  CalendarSlide,
  ConversationsSlide,
  ModelsSlide,
  NumbersSlide,
  RhythmSlide,
  StackSlide,
  SummarySlide,
  ValueSlide,
  VersusSlide,
} from '@/components/wrapped/slides'
import { StoryPlayer } from '@/components/wrapped/story'
import { consoleApi } from '@/lib/api'
import { FORMATS, type FormatId } from '@/lib/poster'
import { useCredentialLabels } from '@/lib/queries'
import { accountNames } from '@/lib/share'
import type { ShareSummary } from '@/lib/types'
import { accentFor, awards, dayIndex, deriveWrapped, H, W } from '@/lib/wrapped'

export const Route = createFileRoute('/_app/wrapped')({ component: WrappedPage })

/** "2026-09" → that month in the viewer's time zone, [from, to). */
function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number)
  return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), days: new Date(y, m, 0).getDate() }
}

/** The month before "2026-09", as "2026-08". */
function previousMonth(month: string) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 2, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** The picker's choice for every month with usage at once. */
const ALL = 'all'

const monthName = (month: string) => new Date(`${month}-01T00:00`).toLocaleDateString('en', { month: 'long', year: 'numeric' })

function lastCompleteMonth() {
  const d = new Date()
  d.setDate(0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function WrappedPage() {
  const months = useQuery({
    queryKey: ['console', 'share', 'months'],
    queryFn: () => consoleApi<{ months: string[] }>('/share/months', { query: { tz: new Date().getTimezoneOffset() } }),
  })
  const [picked, setPicked] = useState<string>()
  const list = months.data?.months ?? []
  const fallback = lastCompleteMonth()
  const month = picked ?? (list.includes(fallback) ? fallback : list[0])
  const current = lastCompleteMonth() < (list[0] ?? '') ? list[0] : undefined

  return (
    <>
      <PageHeader
        title="Wrapped"
        description="A month of traffic, or all of it, as slides to post, or to play as a story. Each one is a 1200×675 image; account names stay hidden unless you show them."
        actions={
          list.length > 0 && (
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
        <Recap key={month} month={month} oldest={list.at(-1)!} inProgress={month === current} hasPrevious={month !== ALL && list.includes(previousMonth(month))} />
      )}
    </>
  )
}

/** `month` is "2026-09", or ALL: from the start of `oldest`, the first month with usage, to now. */
function Recap({ month, oldest, inProgress, hasPrevious }: { month: string; oldest: string; inProgress: boolean; hasPrevious: boolean }) {
  const allTime = month === ALL
  // Fixed for the page's life: the zone for the queries, today's date for a month so far, and now for all time.
  const [{ tz, today, now }] = useState(() => ({ tz: new Date().getTimezoneOffset(), today: new Date().getDate(), now: Date.now() }))
  const { from, to, days } = allTime ? { ...monthRange(oldest), to: now } : monthRange(month)
  const summary = useQuery({
    queryKey: ['console', 'share', 'summary', from, to],
    queryFn: () => consoleApi<ShareSummary>('/share/summary', { query: { from, to, tz } }),
  })
  const before = allTime ? { from, to } : monthRange(previousMonth(month))
  const previous = useQuery({
    queryKey: ['console', 'share', 'summary', before.from, before.to],
    queryFn: () => consoleApi<ShareSummary>('/share/summary', { query: { from: before.from, to: before.to, tz } }),
    // A month so far against a whole one would always look like a drop.
    enabled: hasPrevious && !inProgress,
  })
  const labels = useCredentialLabels()
  const [showNames, setShowNames] = useState(false)
  const [price, setPrice] = useState<number | null>()
  const [playing, setPlaying] = useState(false)
  const [size, setSize] = useState<FormatId>('wide')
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
  const names = accountNames(s.accounts.map((a) => a.key), labels, showNames)
  const name = allTime ? 'All time' : monthName(month)
  const file = (slide: string) => `cpa-wrapped-${allTime ? 'all-time' : month}-${slide}.png`
  // All time starts on the first day with traffic, not the 1st of its month, and ends today.
  const start = allTime && s.hours.length ? new Date(s.hours[0].t).setHours(0, 0, 0, 0) : from
  const w = deriveWrapped(s, allTime ? { from: start, days: dayIndex(start, now) + 1, allTime } : { from, days })
  const earned = awards(s, w)
  // A month of failed requests has rows but no tokens: only the slides that still say something.
  const tokens = s.tokens > 0
  // Not from the query alone: a disabled query still hands back the month cached from viewing it.
  // All time has no month before it to compare with.
  const prev = !allTime && !inProgress && previous.data && previous.data.tokens > 0 ? previous.data : undefined

  // Design branch: the new posters, above the slides they would replace. GitHub's days are a fixture.
  const f = FORMATS[size]
  const thisYear = String(new Date(now).getFullYear())
  const period: PosterPeriod = { month: name.replace(` ${thisYear}`, ''), soFar: inProgress, since: allTime ? sinceDay(w) : undefined }
  const todayDate = new Date(now).toLocaleDateString('sv')
  const contributions = (github.days as [string, number, number][]).filter(([date]) => date <= todayDate).map(([date, level, count]) => ({ date, level, count }))
  const posters = tokens
    ? [
        { id: 'cover', content: <CoverPoster f={f} s={s} w={w} period={period} /> },
        { id: 'github', content: <GitHubPoster f={f} days={contributions} year={Number(todayDate.slice(0, 4))} /> },
        size === 'wide' && { id: 'models-poster', content: <ModelsPoster f={f} s={s} period={period} /> },
        size === 'wide' && { id: 'rhythm-poster', content: <RhythmPoster f={f} w={w} period={period} /> },
      ].filter((p) => !!p)
    : []

  const slides = (
    [
      { id: 'summary', content: <SummarySlide s={s} w={w} /> },
      prev && { id: 'versus', content: <VersusSlide s={s} prev={prev} prevName={monthName(previousMonth(month)).split(' ')[0]} /> },
      { id: 'value', content: <ValueSlide s={s} w={w} name={name} /> },
      tokens && { id: 'models', content: <ModelsSlide s={s} /> },
      (s.providers.length > 1 || s.clients.some((c) => c.name !== 'Other')) && { id: 'stack', content: <StackSlide s={s} /> },
      s.cacheHitRate != null && { id: 'cache', content: <CacheSlide s={s} /> },
      tokens && { id: 'busiest-day', content: <BusiestDaySlide w={w} /> },
      tokens && { id: 'rhythm', content: <RhythmSlide w={w} /> },
      tokens && { id: 'calendar', content: <CalendarSlide w={w} of={inProgress ? Math.max(today, w.activeDays) : w.perDay.length} /> },
      s.sessions.count > 0 && { id: 'conversations', content: <ConversationsSlide s={s} /> },
      tokens && { id: 'numbers', content: <NumbersSlide s={s} w={w} /> },
      s.accounts.length > 0 && { id: 'accounts', content: <AccountsSlide s={s} names={names} /> },
      earned.length > 0 && { id: 'awards', content: <AwardsSlide awards={earned} allTime={allTime} /> },
    ].filter(Boolean) as { id: string; content: React.ReactNode }[]
  ).map((slide) => ({ ...slide, accent: accentFor(slide.id) }))

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-y py-4">
        <div className="flex items-center gap-2">
          <Switch
            id="wrapped-names"
            checked={showNames}
            onCheckedChange={(v) => {
              setShowNames(v)
              share.reset()
            }}
          />
          <Label htmlFor="wrapped-names">Show account names</Label>
        </div>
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

      <div className="flex items-center gap-2">
        <Label htmlFor="wrapped-size">Size</Label>
        <Select value={size} onValueChange={(v) => setSize(v as FormatId)}>
          <SelectTrigger id="wrapped-size" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="wide">Wide, 1200×675</SelectItem>
            <SelectItem value="portrait">Portrait, 1080×1350</SelectItem>
            <SelectItem value="story">Story, 1080×1920</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {posters.map((p) => (
        <SlideFrame
          key={p.id}
          w={f.w}
          h={f.h}
          busy={share.busy}
          id={p.id}
          onCopy={(node) => share.copyImage(node, file(`${p.id}-${size}`), `copy-${p.id}`)}
          onDownload={(node) => share.download(node, file(`${p.id}-${size}`), `download-${p.id}`)}
        >
          {p.content}
        </SlideFrame>
      ))}

      {slides.map((slide, i) => (
        <SlideFrame
          key={slide.id}
          ref={i === 0 ? cover : undefined}
          month={name}
          accent={slide.accent}
          busy={share.busy}
          id={slide.id}
          onCopy={(node) => share.copyImage(node, file(slide.id), `copy-${slide.id}`)}
          onDownload={(node) => share.download(node, file(slide.id), `download-${slide.id}`)}
        >
          {slide.content}
        </SlideFrame>
      ))}

      {playing && <StoryPlayer slides={slides} month={name} onClose={() => setPlaying(false)} />}
    </div>
  )
}

/**
 * One slide at its real 1200×675, scaled down to fit the page. The scale sits on a wrapper, so the
 * captured element (and the image) stays full size.
 */
function SlideFrame({
  ref,
  id,
  month,
  accent,
  w = W,
  h = H,
  busy,
  onCopy,
  onDownload,
  children,
}: {
  ref?: React.RefObject<HTMLDivElement | null>
  id: string
  /** Set for the old slides; a poster is the whole image itself. */
  month?: string
  accent?: string
  w?: number
  h?: number
  busy?: string
  onCopy: (node: HTMLElement) => void
  onDownload: (node: HTMLElement) => void
  children: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const node = ref ?? own
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / w)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [w])

  return (
    <section className="max-w-[1200px] space-y-2">
      <div ref={box} className="overflow-hidden rounded-md border" style={{ height: h * scale }}>
        <div style={{ width: w, height: h, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
          {month && accent ? (
            <SlideCanvas ref={node} accent={accent} month={month}>
              {children}
            </SlideCanvas>
          ) : (
            <div ref={node} style={{ width: w, height: h, background: '#fff' }}>
              {children}
            </div>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={!!busy} onClick={() => onDownload(node.current!)}>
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

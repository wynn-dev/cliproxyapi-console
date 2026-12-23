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
import { GITHUB_FIXTURE } from '@/components/wrapped/github-fixture'
import { CoverPoster, FORMATS, GitHubPoster, ModelsPoster, Poster, ValuePoster, type Format } from '@/components/wrapped/poster'
import { StoryPlayer, type StorySlide } from '@/components/wrapped/story'
import { consoleApi } from '@/lib/api'
import type { ShareSummary } from '@/lib/types'
import { dayIndex } from '@/lib/wrapped'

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
        description="A month of traffic, or all of it, as slides to post, or to play as a story. Pick the size for where you post them."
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
        <Recap key={month} month={month} oldest={list.at(-1)!} inProgress={month === current} />
      )}
    </>
  )
}

/** `month` is "2026-09", or ALL: from the start of `oldest`, the first month with usage, to now. */
function Recap({ month, oldest, inProgress }: { month: string; oldest: string; inProgress: boolean }) {
  const allTime = month === ALL
  // Fixed for the page's life: the zone for the queries, today's date for a month so far, and now for all time.
  const [{ tz, today, now }] = useState(() => ({ tz: new Date().getTimezoneOffset(), today: new Date().getDate(), now: Date.now() }))
  const { from, to, days } = allTime ? { ...monthRange(oldest), to: now } : monthRange(month)
  const summary = useQuery({
    queryKey: ['console', 'share', 'summary', from, to],
    queryFn: () => consoleApi<ShareSummary>('/share/summary', { query: { from, to, tz } }),
  })
  const [format, setFormat] = useState<Format>('wide')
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
  const file = (slide: string) => `cpa-wrapped-${allTime ? 'all-time' : month}-${slide}-${format}.png`
  // All time starts on the first day with traffic, not the 1st of its month, and ends today.
  const start = allTime && s.hours.length ? new Date(s.hours[0].t).setHours(0, 0, 0, 0) : from
  const since = new Date(start).toLocaleDateString('en', { month: 'long', day: 'numeric', year: 'numeric' })
  const period = allTime ? `Since ${since}` : `${monthName(month)}${inProgress ? ' so far' : ''}`
  const elapsed = allTime ? dayIndex(start, now) + 1 : inProgress ? today : days
  const date = new Date(now)
  const todayIso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

  const slides: StorySlide[] = [
    { id: 'cover', tone: 'color', content: <CoverPoster s={s} period={period} format={format} /> },
    ...(s.tokens > 0 ? [{ id: 'models', tone: 'color' as const, content: <ModelsPoster s={s} period={period} format={format} /> }] : []),
    { id: 'github', tone: 'color', content: <GitHubPoster github={GITHUB_FIXTURE} today={todayIso} format={format} /> },
    { id: 'value', tone: 'black', content: <ValuePoster s={s} period={period} days={elapsed} format={format} /> },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-y py-4">
        <Select value={format} onValueChange={(v) => setFormat(v as Format)}>
          <SelectTrigger className="w-64" aria-label="Image size">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FORMATS).map(([id, f]) => (
              <SelectItem key={id} value={id}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
          format={format}
          tone={slide.tone}
          busy={share.busy}
          id={slide.id}
          onCopy={(node) => share.copyImage(node, file(slide.id), `copy-${slide.id}`)}
          onDownload={(node) => share.download(node, file(slide.id), `download-${slide.id}`)}
        >
          {slide.content}
        </SlideFrame>
      ))}

      {playing && <StoryPlayer slides={slides} format={format} onClose={() => setPlaying(false)} />}
    </div>
  )
}

/**
 * One slide at its real size, scaled down to fit the page. The scale sits on a wrapper, so the
 * captured element (and the image) stays full size.
 */
function SlideFrame({
  ref,
  id,
  format,
  tone,
  busy,
  onCopy,
  onDownload,
  children,
}: {
  ref?: React.RefObject<HTMLDivElement | null>
  id: string
  format: Format
  tone: StorySlide['tone']
  busy?: string
  onCopy: (node: HTMLElement) => void
  onDownload: (node: HTMLElement) => void
  children: React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const own = useRef<HTMLDivElement>(null)
  const node = ref ?? own
  const [scale, setScale] = useState(1)
  const { w: W, h: H } = FORMATS[format]
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / W)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [W])

  return (
    <section className="space-y-2" style={{ maxWidth: format === 'wide' ? W : 540 }}>
      <div ref={box} className="overflow-hidden " style={{ height: H * scale }}>
        <div style={{ width: W, height: H, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
          <Poster ref={node} format={format} tone={tone}>
            {children}
          </Poster>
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

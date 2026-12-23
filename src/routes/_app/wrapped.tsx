import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { DownloadIcon, GiftIcon, ImageIcon, LinkIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { PageHeader } from '@/components/common'
import { PlanPriceField, ShareLink, useShareActions } from '@/components/share-card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ImageFrame } from '@/components/wrapped/frame'
import { GITHUB_USERNAME_KEY, GitHubField } from '@/components/wrapped/github-field'
import { LOOKS } from '@/components/wrapped/looks'
import type { LookData, Size, SlideId } from '@/components/wrapped/looks/types'
import { StoryPlayer } from '@/components/wrapped/story'
import { consoleApi } from '@/lib/api'
import type { GitHubContributions, GitHubUsername, ShareSummary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { dayIndex, deriveWrapped } from '@/lib/wrapped'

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
        description="A month of traffic, or all of it, as images to post, or to play as a story. They never show account names."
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

const SIZE_NAMES: { id: Size; name: string }[] = [
  { id: 'wide', name: 'Wide' },
  { id: 'portrait', name: 'Portrait' },
  { id: 'story', name: 'Story' },
]

/** As many across as stay readable, so a tall image is never metres high. */
const COLUMNS: Record<Size, string> = {
  wide: '@3xl/main:grid-cols-2',
  portrait: '@xl/main:grid-cols-2 @4xl/main:grid-cols-3',
  story: '@xl/main:grid-cols-2 @3xl/main:grid-cols-3 @5xl/main:grid-cols-4',
}

const SLIDE_NAMES: Record<SlideId, string> = {
  cover: 'Cover',
  models: 'Models',
  github: 'GitHub',
  value: 'Value',
  rhythm: 'Rhythm',
  versus: 'Month before',
  conversations: 'Conversations',
}

/** One of `options`, by id, remembered in this browser. */
function useChoice<T extends { id: string }>(key: string, options: T[]) {
  const [id, setId] = useState(() => localStorage.getItem(key))
  const choose = (next: string) => {
    localStorage.setItem(key, next)
    setId(next)
  }
  return [options.find((o) => o.id === id) ?? options[0], choose] as const
}

function Choice({ label, options, value, onChange }: { label: string; options: { id: string; name: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">{label}</span>
      <ToggleGroup type="single" aria-label={label} spacing={0.5} value={value} onValueChange={(v) => v && onChange(v)}>
        {options.map((o) => (
          <ToggleGroupItem key={o.id} value={o.id}>
            {o.name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** The GitHub graph for the calendar year of `end`, up to that day. */
function useGitHub(end: Date) {
  const username = useQuery({ queryKey: GITHUB_USERNAME_KEY, queryFn: () => consoleApi<GitHubUsername>('/share/github-username') })
  const name = username.data?.githubUsername ?? null
  const [from, to] = [`${end.getFullYear()}-01-01`, isoDate(end)]
  const graph = useQuery({
    queryKey: ['console', 'share', 'github', name, from, to],
    queryFn: () => consoleApi<GitHubContributions>('/share/github', { query: { from, to } }),
    enabled: !!name,
    staleTime: 3_600_000,
    // The field says what went wrong and offers to try again.
    retry: false,
  })
  return { username, name, graph }
}

/** `month` is "2026-09", or ALL: from the start of `oldest`, the first month with usage, to now. */
function Recap({ month, oldest, inProgress, hasPrevious }: { month: string; oldest: string; inProgress: boolean; hasPrevious: boolean }) {
  const allTime = month === ALL
  // Fixed for the page's life: the zone for the queries, and now for all time.
  const [{ tz, now }] = useState(() => ({ tz: new Date().getTimezoneOffset(), now: Date.now() }))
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
  const soFar = allTime || inProgress
  const github = useGitHub(new Date(soFar ? now : to - 1))
  const [look, setLook] = useChoice('cpa-console.wrapped-look', LOOKS)
  const [{ id: size }, setSize] = useChoice('cpa-console.wrapped-size', SIZE_NAMES)
  const [price, setPrice] = useState<number | null>()
  const [playing, setPlaying] = useState(false)
  const share = useShareActions()
  const nodes = useRef(new Map<SlideId, HTMLDivElement>())

  if (summary.error) {
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>Could not load {allTime ? 'all time' : monthName(month)}</AlertTitle>
        <AlertDescription>{summary.error.message}</AlertDescription>
      </Alert>
    )
  }
  if (!summary.data) return <Skeleton className="aspect-video w-full" />

  const s = { ...summary.data, planPrice: price === undefined ? summary.data.planPrice : price }
  const name = allTime ? 'All time' : monthName(month)
  // All time starts on the first day with traffic, not the 1st of its month, and ends today.
  const start = allTime && s.hours.length ? new Date(s.hours[0].t).setHours(0, 0, 0, 0) : from
  // Not from the query alone: a disabled query still hands back the month cached from viewing it.
  // All time has no month before it to compare with.
  const prev = !allTime && !inProgress && previous.data && previous.data.tokens > 0 ? previous.data : undefined
  const data: LookData = {
    s,
    w: deriveWrapped(s, allTime ? { from: start, days: dayIndex(start, now) + 1, allTime } : { from, days }),
    period: { name, soFar: inProgress, allTime },
    prev,
    prevName: prev && monthName(previousMonth(month)).split(' ')[0],
    github: github.graph.data && { ...github.graph.data, year: new Date(soFar ? now : from).getFullYear(), soFar },
  }
  const slides = look.slides(data)
  const file = (slide: SlideId) => `cpa-wrapped-${allTime ? 'all-time' : month}-${slide}-${look.id}-${size}.png`
  // A link already made shows the image as it was.
  const changed = <T,>(set: (value: T) => void) => (value: T) => {
    set(value)
    share.reset()
  }

  return (
    <div className="space-y-6">
      <div className="space-y-4 border-b pb-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <Choice label="Look" options={LOOKS} value={look.id} onChange={changed(setLook)} />
          <Choice label="Size" options={SIZE_NAMES} value={size} onChange={changed(setSize)} />
          <div className="ml-auto flex gap-2">
            <Button variant="outline" disabled={!!share.busy} onClick={(e) => share.copyLink(nodes.current.get(slides[0].id)!, e.currentTarget)}>
              {share.busy === 'link' ? <Spinner /> : <LinkIcon />}
              Copy link
            </Button>
            <Button onClick={() => setPlaying(true)}>
              <PlayIcon />
              Play
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <PlanPriceField planPrice={s.planPrice} onChange={changed(setPrice)} />
          {/* Last, so its note has the room beside it. */}
          {!github.username.isPending && (
            <GitHubField
              username={github.name}
              loading={github.graph.isFetching || github.username.isFetching}
              error={github.username.error ?? github.graph.error}
              onRetry={() => (github.username.error ? github.username : github.graph).refetch()}
              onChange={share.reset}
            />
          )}
        </div>
        <ShareLink link={share.link} />
      </div>

      <div className={cn('grid gap-x-5 gap-y-7', COLUMNS[size])}>
        {slides.map((slide) => (
          <section key={slide.id} aria-label={SLIDE_NAMES[slide.id]} className="min-w-0 space-y-1.5">
            <ImageFrame
              size={size}
              ref={(node) => {
                if (node) nodes.current.set(slide.id, node)
                return () => void nodes.current.delete(slide.id)
              }}
            >
              {slide.render(size)}
            </ImageFrame>
            <div className="-mx-2 flex">
              <Button variant="ghost" size="sm" disabled={!!share.busy} onClick={() => share.copyImage(nodes.current.get(slide.id)!, file(slide.id), `copy-${slide.id}`)}>
                {share.busy === `copy-${slide.id}` ? <Spinner /> : <ImageIcon />}
                Copy image
              </Button>
              <Button variant="ghost" size="sm" disabled={!!share.busy} onClick={() => share.download(nodes.current.get(slide.id)!, file(slide.id), `download-${slide.id}`)}>
                {share.busy === `download-${slide.id}` ? <Spinner /> : <DownloadIcon />}
                Download
              </Button>
            </div>
          </section>
        ))}
      </div>

      {playing && <StoryPlayer slides={slides} size={size} name={name} onClose={() => setPlaying(false)} />}
    </div>
  )
}

import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, mock, test } from 'node:test'
import type { ViteDevServer } from 'vite'
import type { LookData, Size, WrappedLook } from '../src/components/wrapped/looks/types.ts'
import type { GitHubContributions, ShareSummary } from '../src/lib/types.ts'
import { deriveWrapped, editedUsername, monthPair, monthRange } from '../src/lib/wrapped.ts'

/** The Wrapped page and its looks, rendered to HTML with the page's own components. Buttons and the PNG export are stubs that say how they were used. */
const seen = globalThis as unknown as { buttons: Record<string, { disabled?: boolean; onClick: (e: object) => void }>; exported: { pixelRatio: number }[] }
const STUBS: Record<string, string> = {
  '@/components/ui/button': `import { createElement } from 'react'
    export const Button = (p) => {
      const text = [p.children].flat(9).filter((c) => typeof c === 'string').join('')
      if (text) (globalThis.buttons ??= {})[text] = p
      return createElement('button', { disabled: p.disabled }, p.children)
    }`,
  'html-to-image': `export const toBlob = async (_, options) => (globalThis.exported.push(options), new Blob())`,
}

let vite: ViteDevServer
let looks: WrappedLook[]
let html: (node: unknown) => string
let page: (summary: (from: number, to: number) => ShareSummary, months: string[], open?: { period: string; look: string; github: GitHubContributions }) => string

before(async () => {
  const { createServer } = await import('vite')
  vite = await createServer({
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { noExternal: ['html-to-image'] },
    resolve: { alias: [{ find: /^@\/(?!components\/ui\/button$)/, replacement: `${path.resolve('src')}/` }] },
    plugins: [{
      name: 'stubs', enforce: 'pre',
      resolveId: (id) => (id in STUBS ? `\0${id}` : undefined),
      load: (id) => STUBS[id.slice(1)],
      // Nobody can pick a period in HTML, so the page starts on the one the test asks for.
      transform: (code, id) => (id.endsWith('/_app/wrapped.tsx') ? code.replace('useState<string>()', 'useState<string>(globalThis.period)') : undefined),
    }],
  })
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  html = (node) => renderToStaticMarkup(node as never)
  looks = (await vite.ssrLoadModule('/src/components/wrapped/looks/index.ts')).LOOKS
  const { Route } = await vite.ssrLoadModule('/src/routes/_app/wrapped.tsx')
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem() {} }, getComputedStyle: () => ({ backgroundColor: '#fff' }), exported: [], buttons: {} })
  page = (summary, months, open) => {
    Object.assign(globalThis, { period: open?.period, localStorage: { getItem: (key: string) => (key === 'cpa-console.wrapped-look' ? (open?.look ?? null) : null), setItem() {} } })
    const client = new QueryClient()
    // Every summary the page asks for is there at once.
    const get = client.getQueryCache().build.bind(client.getQueryCache())
    client.getQueryCache().build = ((c: never, options: { queryKey: unknown[] }, state: never) => {
      const query = get(c, options as never, state)
      const [, , kind, from, to] = options.queryKey
      const data = kind === 'months' ? { months } : kind === 'github-username' ? { githubUsername: open ? 'example' : null } : kind === 'github' ? open?.github : kind === 'summary' && typeof from === 'number' ? summary(from, to as number) : undefined
      if (data && query.state.data === undefined) query.setData(data as never)
      return query
    }) as never
    return html(createElement(QueryClientProvider, { client }, createElement(Route.options.component)))
  }
})
after(() => vite.close())

function usage(from: number, to: number, tokens = 1_000_000, over: Partial<ShareSummary> = {}): ShareSummary {
  const hours = tokens ? [{ t: from + 9 * 3_600_000, tokens }] : []
  return {
    from, to, tokens, hours, requests: 10, value: tokens / 1e6, unpricedTokens: 0, unpricedModels: [], topModel: null, topModels: tokens ? [{ model: 'gpt-6.3-astra', tokens }] : [],
    cacheHitRate: 0.9, accounts: [], input: tokens * 0.9, output: tokens * 0.1, cached: 0, avgTtft: null, providers: [], clients: [], planPrice: null,
    sessions: { count: 0, requests: 0, compactions: 0, longest: null }, ...over,
  }
}

const MONTHS = ['2026-12', '2026-11', '2026-10']
const NOW = new Date(2026, 11, 23, 15, 30).getTime()
const SIZES: Size[] = ['wide', 'portrait', 'story']

/** November against October. */
function november(tokens: number, over: Partial<ShareSummary> = {}, october = 1_000_000): LookData {
  const range = monthRange('2026-11')
  const s = usage(range.from, range.to, tokens, over)
  const pair = monthPair(MONTHS, '2026-12', NOW, '2026-11')!
  const versus = { title: pair.title, before: { ...pair.before, s: usage(pair.before.from, pair.before.to, october) }, now: { ...pair.now, s } }
  return { s, w: deriveWrapped(s, range), period: { name: 'November 2026', soFar: false, allTime: false }, versus }
}

const draw = (look: string, data: LookData, id: string, size: Size) => {
  const slide = looks.find((l) => l.id === look)!.slides(data).find((x) => x.id === id)
  return slide && html(slide.render(size))
}

test('a month whose requests all failed says so, with nothing to copy or play', () => {
  const lastMonth = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 15)
  const month = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, '0')}`
  const out = page((from, to) => usage(from, to, 0), [month])
  assert.match(out, /No images for /)
  assert.equal(seen.buttons['Copy link'].disabled, true)
  assert.equal(seen.buttons.Play.disabled, true)
})

test('copies, downloads and links images at exactly their size, not twice it', async () => {
  const month = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
  assert.match(page((from, to) => usage(from, to), [month]), /aria-label="Cover"/)
  for (const name of ['Copy image', 'Download', 'Copy link']) {
    assert.ok(!seen.buttons[name].disabled)
    seen.exported.length = 0
    seen.buttons[name].onClick({ currentTarget: null })
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(seen.exported.map((o) => o.pixelRatio), [1], name)
  }
})

test('leaving the GitHub field untouched never saves anything', () => {
  // As drawn afresh while the first save was underway: nothing typed, then the username arrives.
  assert.equal(editedUsername(undefined, null), undefined)
  assert.equal(editedUsername(undefined, 'example'), undefined)
  assert.equal(editedUsername('example', 'example'), undefined)
  assert.equal(editedUsername('', 'example'), '')
  assert.equal(editedUsername(' https://github.com/example/ ', null), 'example')
  assert.equal(editedUsername('@example', 'other'), 'example')
})

test('compares a finished month, the same days of a month so far, and the latest finished pair for all time', () => {
  const names = (p: ReturnType<typeof monthPair>) => p && [p.title, p.before.name, p.now.name]
  assert.deepEqual(names(monthPair(MONTHS, '2026-12', NOW, '2026-11')), ['November 2026', 'October', 'November'])
  assert.deepEqual(names(monthPair(MONTHS, '2026-12', NOW, '2026-12')), ['December 2026 so far', 'Nov 1–23', 'Dec 1–23'])
  assert.equal(monthPair(MONTHS, '2026-12', NOW, '2026-12')!.before.to, new Date(2026, 10, 23, 15, 30).getTime())
  assert.deepEqual(names(monthPair(MONTHS, '2026-12', NOW)), ['November 2026', 'October', 'November'])
  assert.deepEqual(names(monthPair(['2026-12', '2026-11'], '2026-12', NOW)), ['December 2026 so far', 'Nov 1–23', 'Dec 1–23'])
  assert.equal(monthPair(MONTHS, '2026-12', NOW, '2026-10'), undefined)
  assert.equal(monthPair(['2026-12', '2026-10'], '2026-12', NOW), undefined)
  // The 31st goes against all of a shorter month, and the 1st against one day.
  const end = monthPair(MONTHS, '2026-12', new Date(2026, 11, 31, 9).getTime(), '2026-12')!
  assert.deepEqual([end.before.name, end.before.to], ['Nov 1–30', new Date(2026, 11, 1).getTime()])
  assert.equal(monthPair(MONTHS, '2026-12', new Date(2026, 11, 1, 9).getTime(), '2026-12')!.before.name, 'Nov 1')
})

test('all time goes back to the latest two months in a row that both used tokens', () => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  try {
    const tokens: Record<string, number> = { '2026-12': 1_000_000, '2026-11': 0, '2026-10': 100_000, '2026-09': 500 }
    const summary = (from: number, to: number) => {
      const hours = Object.keys(tokens).map((m) => ({ t: monthRange(m).from + 9 * 3_600_000, tokens: tokens[m] })).filter((h) => h.tokens && h.t >= from && h.t < to)
      return usage(from, to, hours.reduce((a, h) => a + h.tokens, 0), { hours, sessions: { count: 4, requests: 4, compactions: 0, longest: { requests: 1, tokens: 1, ms: 1 } } })
    }
    const github: GitHubContributions = { username: 'example', total: 3, days: [{ date: '2026-12-01', count: 3, level: 1 }] }
    for (const { id: look } of looks) {
      const out = page(summary, Object.keys(tokens), { period: 'all', look, github })
      assert.deepEqual([...out.matchAll(/<section aria-label="([^"]+)"/g)].map((x) => x[1]).sort(), ['Conversations', 'Cover', 'GitHub', 'Models', 'Month before', 'Rhythm', 'Value'], look)
      const versus = out.match(/<section aria-label="Month before".*?<\/section>/)![0]
      assert.match(versus, /September/, look)
      assert.match(versus, /October/, look)
      assert.doesNotMatch(versus, /November|December/, look)
    }
  } finally {
    mock.timers.reset()
  }
})

test('every look compares a month so far and all time with the month before', () => {
  for (const month of ['2026-12', undefined]) {
    const pair = monthPair(MONTHS, '2026-12', NOW, month)!
    const range = month ? { ...monthRange(month), to: NOW } : { from: monthRange('2026-10').from, to: NOW }
    const s = usage(range.from, range.to)
    const side = (x: typeof pair.now) => ({ ...x, s: usage(x.from, x.to) })
    const data: LookData = {
      s, w: deriveWrapped(s, range), period: { name: month ? 'December 2026' : 'All time', soFar: !!month, allTime: !month },
      versus: { title: pair.title, before: side(pair.before), now: side(pair.now) },
    }
    for (const look of looks)
      for (const size of SIZES) assert.match(draw(look.id, data, 'versus', size) ?? '', month ? /Nov 1–23/ : /October/, `${look.id} ${size}`)
  }
})

/** Right and bottom edges of everything the Grid look places itself. */
function edges(markup: string) {
  const squares = [...markup.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(([, x, y, w, h]) => [+x + +w, +y + +h])
  const boxes = [...markup.matchAll(/left:([\d.]+)px;top:([\d.]+)px;width:([\d.]+)px;height:([\d.]+)px/g)].map(([, x, y, w, h]) => [+x + +w, +y + +h])
  const baselines = [...markup.matchAll(/top:([\d.]+)px;font-size:([\d.]+)px/g)].map(([, y, size]) => [0, +y + +size * 0.855])
  return [...squares, ...boxes, ...baselines]
}

test("Grid's conversations stay inside for any number of them", () => {
  const sessions = [[2, 2, 1], [1, 150, 150], [1, 1, 1], [2, 19, 10], [2, 240, 120], [3, 400, 300], [9000, 40_000, 1200]]
  for (const [count, requests, most] of sessions)
    for (const [size, right, bottom] of [['wide', 1160, 635], ['portrait', 1024, 1294], ['story', 1024, 1580]] as const) {
      const out = draw('grid', november(1e6, { sessions: { count, requests, compactions: 0, longest: { requests: most, tokens: 1, ms: 1 } } }), 'conversations', size)!
      for (const [x, y] of edges(out)) assert.ok(x <= right + 1 && y <= bottom + 1, `${size}, ${count} conversations: ${x}, ${y}`)
    }
})

test("Grid's month before keeps a long multiple on the image", () => {
  for (const [tokens, figure] of [[100_000, '200 times'], [1e9, '2M times']] as const)
    for (const size of ['portrait', 'story'] as const) {
      const out = draw('grid', november(tokens, {}, 500), 'versus', size)!
      const px = Number(out.match(new RegExp(`font-size:([\\d.]+)px[^>]*>${figure}<`))![1])
      // Geist sets "200 times" 4.65 times its size wide.
      assert.ok(px * (figure.length * 0.52) <= 968, `${size}: ${figure} at ${px}px`)
    }
})

test("Poster's busiest hour has the width it needs beside the figure", () => {
  const range = monthRange('2026-11')
  const s = usage(range.from, range.to, 1e6, { hours: [{ t: new Date(2026, 10, 4).getTime(), tokens: 1e6 }] })
  const out = draw('poster', { ...november(1e6), s, w: deriveWrapped(s, range) }, 'rhythm', 'wide')!
  assert.match(out, /Busiest hour: Wednesday 12 am/)
  // "Busiest hour: Wednesday 12 am" is 597 px wide, 40 from a figure that starts at 56.
  assert.ok(Number(out.match(/<div style="width:([\d.]+)px;height:210px"/)![1]) <= 1144 - 597 - 40 - 56)
})

test('usage without any known price is never shown as free', () => {
  const data = november(1_000_000, { value: 0, unpricedTokens: 1_000_000 })
  for (const look of looks)
    for (const slide of look.slides(data)) {
      assert.notEqual(slide.id, 'value', look.id)
      for (const size of SIZES) assert.doesNotMatch(html(slide.render(size)), /\$0|API price/, `${look.id} ${slide.id} ${size}`)
    }
})

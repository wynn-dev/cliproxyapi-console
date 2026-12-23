import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-github-test-'))
process.env.CPA_CONSOLE_DATA = data
fs.writeFileSync(path.join(data, 'config.yaml'), 'management:\n  secret-key: test-key\n')
const { app } = await import('../server/app.ts')
after(() => fs.rmSync(data, { recursive: true, force: true }))

// Trimmed GitHub cells with sample counts and two tooltips out of order.
const previous = fs.readFileSync(new URL('./fixtures/github-2025.html', import.meta.url), 'utf8')
const current = fs.readFileSync(new URL('./fixtures/github-2026.html', import.meta.url), 'utf8')
const node = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 50000, remoteFamily: 'IPv4' } } }
const base = '/console/api/share/github'
const headers = { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' }
const save = (githubUsername: unknown) => app.request(base + '-username', { method: 'PUT', headers, body: JSON.stringify({ githubUsername }) }, node)
const read = () => app.request(base + '-username', { headers }, node)
const graph = (from = '2026-01-01', to = '2026-01-02') => app.request(`${base}?from=${from}&to=${to}`, { headers }, node)

describe('Wrapped GitHub contributions', () => {
  test('requires console authentication for the profile and calendar', async () => {
    assert.equal((await app.request(base + '-username', {}, node)).status, 401)
    assert.equal((await app.request(base + '-username', { method: 'PUT' }, node)).status, 401)
    assert.equal((await app.request(base, {}, node)).status, 401)
  })

  test('saves a valid username, rejects invalid changes and clears it with null', async () => {
    const name = 'A-7' + 'x'.repeat(36)
    assert.deepEqual(await (await save(name)).json(), { githubUsername: name })
    for (const bad of [undefined, 42, '', '-name', 'name-', 'a--b', 'a_b', 'a/b', 'a?b', '@name', name + 'x']) {
      assert.equal((await save(bad)).status, 400)
    }
    assert.deepEqual(await (await read()).json(), { githubUsername: name })
    assert.deepEqual(await (await save(null)).json(), { githubUsername: null })
    assert.deepEqual(await (await read()).json(), { githubUsername: null })
    const response = await graph()
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /No GitHub username saved/)
  })

  test('rejects invalid and reversed calendar dates before fetching', async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response())
    await save('dates')
    for (const [from, to] of [
      ['', ''],
      ['2026-02-29', '2026-03-01'],
      ['2026-01-02', '2026-01-01'],
      ['0001-01-01', '9999-12-31'],
    ]) {
      assert.equal((await graph(from, to)).status, 400)
    }
    assert.equal(fetch.mock.callCount(), 0)
  })

  test('requests whole years anonymously and totals just the inclusive range in calendar order', async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => new Response(url.includes('from=2025') ? previous : current))
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23) })
    await save('Example-1')
    const response = await graph('2025-12-31', '2026-01-03')
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      username: 'Example-1',
      total: 1320,
      days: [
        { date: '2025-12-31', count: 1234, level: 4 },
        { date: '2026-01-01', count: 0, level: 0 },
        { date: '2026-01-02', count: 1, level: 1 },
        { date: '2026-01-03', count: 85, level: 3 },
      ],
    })
    assert.deepEqual(fetch.mock.calls.map((call) => call.arguments[0]), [
      'https://github.com/users/Example-1/contributions?from=2025-01-01&to=2025-12-31',
      'https://github.com/users/Example-1/contributions?from=2026-01-01&to=2026-12-31',
    ])
    for (const { arguments: [, init] } of fetch.mock.calls) {
      assert.deepEqual(init.headers, { 'User-Agent': 'cliproxyui', 'Accept-Language': 'en' })
      assert.equal(init.redirect, 'error')
      assert.ok(init.signal instanceof AbortSignal)
    }
    assert.equal((await (await graph('2026-01-04', '2026-01-04')).json()).total, 24)
    assert.equal(fetch.mock.callCount(), 2)
    t.mock.timers.tick(3_600_000)
    assert.equal((await graph()).status, 200)
    assert.equal(fetch.mock.callCount(), 3)
    await save('other')
    assert.equal((await graph()).status, 200)
    assert.equal(fetch.mock.callCount(), 4)
  })

  test('distinguishes a missing GitHub user from a failed fetch and retries failures', async (t) => {
    await save('missing')
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }))
    const missing = await graph()
    assert.equal(missing.status, 404)
    assert.match((await missing.json()).error, /GitHub user not found/)
    fetch.mock.mockImplementation(async () => { throw new Error('offline') })
    const offline = await graph()
    assert.equal(offline.status, 503)
    assert.match((await offline.json()).error, /Could not reach GitHub/)
    fetch.mock.mockImplementation(async () => new Response(null, { status: 429 }))
    assert.equal((await graph()).status, 503)
  })

  test('rejects changed markup, mismatched tooltips and missing days instead of reporting zero', async (t) => {
    await save('changed')
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(current))
    for (const html of [
      '<html></html>',
      current.replace('No contributions', 'Unknown'),
      current.replace('for="contribution-day-component-5-0"', 'for="other"'),
      current.replace('1 contribution on', 'No contributions on'),
      current.replace('2026-01-02', '2026-01-05'),
    ]) {
      fetch.mock.mockImplementation(async () => new Response(html))
      const response = await graph()
      assert.equal(response.status, 502)
      assert.match((await response.json()).error, /Could not read the GitHub contribution calendar/)
    }
    fetch.mock.mockImplementation(async () => new Response(current))
    assert.equal((await (await graph()).json()).total, 1)
  })
})

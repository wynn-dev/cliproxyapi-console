import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, mock, test } from 'node:test'

// paths and the download URL are fixed when the server modules load, so set them before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-console-latest-test-'))
process.env.CPA_CONSOLE_DATA = data
process.env.CPA_CONSOLE_DOWNLOAD_URL = 'https://edge.test/download'
fs.writeFileSync(path.join(data, 'config.yaml'), 'management:\n  secret-key: test-key\n')
fs.writeFileSync(path.join(data, 'console.json'), JSON.stringify({ managementKey: 'test-key', autostart: false }))
mock.method(console, 'error', () => {})
mock.method(console, 'log', () => {})

// The edge release's VERSION file, as the console fetches it; anything else the server fetches fails.
let published = '0.1.0-edge.6'
const checks: RequestInit[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  if (String(input) !== 'https://edge.test/download/VERSION') throw new Error(`unexpected fetch: ${String(input)}`)
  checks.push(init ?? {})
  return new Response(`${published}\n`)
}) as typeof fetch

const { app } = await import('../server/app.ts')
after(() => {
  globalThis.fetch = realFetch
  mock.timers.reset()
  fs.rmSync(data, { recursive: true, force: true })
})

/** What @hono/node-server gives a request, which the console reads the client's address from. */
const node = { incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 50000, remoteFamily: 'IPv4' } } }

async function latest(query = '') {
  const res = await app.request(`/console/api/console/latest${query}`, { headers: { Authorization: 'Bearer test-key' } }, node)
  assert.equal(res.status, 200)
  return ((await res.json()) as { latest: string }).latest
}

describe('GET /console/api/console/latest', () => {
  test('reuses a check for 5 minutes, checks again after, and ?force=1 checks at once', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 })

    assert.equal(await latest(), '0.1.0-edge.6')
    assert.equal(checks.length, 1)
    assert.equal(checks[0].cache, 'no-store')

    // Published since: within the 5 minutes the cached answer stands.
    published = '0.1.0-edge.7'
    mock.timers.tick(4 * 60_000)
    assert.equal(await latest(), '0.1.0-edge.6')
    assert.equal(checks.length, 1)

    // A forced check sees it at once, and later plain checks reuse what it found.
    assert.equal(await latest('?force=1'), '0.1.0-edge.7')
    assert.equal(checks.length, 2)
    assert.equal(await latest(), '0.1.0-edge.7')
    assert.equal(checks.length, 2)

    // Past 5 minutes since the forced check, a plain request checks again.
    published = '0.1.0-edge.8'
    mock.timers.tick(5 * 60_000 + 1)
    assert.equal(await latest(), '0.1.0-edge.8')
    assert.equal(checks.length, 3)
  })
})

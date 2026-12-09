import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { serve } from '@hono/node-server'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

// paths are fixed when env.ts loads, so point the data dir at a scratch dir before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-mcp-test-'))
process.env.CPA_CONSOLE_DATA = data
const KEY = 'sk-test-client-key-aaaaaaaaaaaaaaaa'
const OTHER = 'sk-test-client-key-bbbbbbbbbbbbbbbb'
fs.writeFileSync(
  path.join(data, 'config.yaml'),
  `management:\n  secret-key: "management-key-123"\naccess:\n  api-keys:\n    - "${KEY}"\n    - "${OTHER}"\nrouting:\n  strategy: fill-first\n  session-affinity: true\n`,
)
const { authenticateClient } = await import('../server/auth.ts')
const { callerTraffic, myLimits, allLimits, myLimitsText, clientKey, LOOKBACK_MS } = await import('../server/mcp.ts')
const { recordCredentialLimits } = await import('../server/limit-history.ts')
const { saveRow, removeRow } = await import('../server/reserve.ts')
const { db } = await import('../server/usage.ts')

after(() => fs.rmSync(data, { recursive: true, force: true }))

const M = 60_000
const H = 60 * M
const now = Date.parse('2026-12-09T12:00:00Z')
const P = 'anthropic-ratelimit-unified-'

/** A Claude reading taken `ago` before now: 5h and weekly share left. */
function claude(fiveLeft: number, weeklyLeft: number, ago = 2 * M) {
  return {
    observed_at: new Date(now - ago).toISOString(),
    signals: {
      [`${P}5h-utilization`]: String(1 - fiveLeft),
      [`${P}5h-reset`]: String(Math.floor((now + 2 * H) / 1000)),
      [`${P}7d-utilization`]: String(1 - weeklyLeft),
      [`${P}7d-reset`]: String(Math.floor((now + 50 * H) / 1000)),
    },
  }
}
const codex = {
  observed_at: new Date(now - 10 * M).toISOString(),
  signals: { 'x-codex-primary-used-percent': '30', 'x-codex-primary-window-minutes': '300', 'x-codex-secondary-used-percent': '60', 'x-codex-secondary-window-minutes': '10080' },
}

const files = [
  { name: 'claude-a.json', provider: 'claude', auth_index: 'ia', quota: claude(0.6, 0.4) },
  { name: 'claude-b.json', provider: 'claude', auth_index: 'ib', quota: claude(0.9, 0.8) },
  { name: 'codex-c.json', provider: 'codex', auth_index: 'ic', quota: codex },
]
// Gives the auth_index → account names the usage records are matched with: claude-a had another
// auth_index before CPA restarted.
recordCredentialLimits([{ name: 'claude-a.json', provider: 'claude', auth_index: 'ia-old' }])
recordCredentialLimits(files)

const insert = db.prepare('INSERT INTO requests (ts, model, alias, provider, auth_index, api_key, failed) VALUES (?, ?, ?, ?, ?, ?, ?)')
function request(ago: number, authIndex: string, { key = KEY, model = 'claude-opus-5-5', failed = false, at = now } = {}) {
  insert.run(at - ago, model, model, model.startsWith('gpt') ? 'codex' : 'claude', authIndex, key, failed ? 1 : 0)
}

const snap = (over: Partial<Parameters<typeof myLimits>[0]> = {}) => ({
  now,
  credentials: files,
  stored: {},
  holds: new Map(),
  fable: {},
  reserve: { '5h': 5, weekly: 5, fable: 5 },
  routing: { strategy: 'fill-first', sessionAffinity: true },
  ...over,
})

describe('which account serves a client key', () => {
  beforeEach(() => db.exec('DELETE FROM requests'))

  test("the account that answered the key's newest request is current, with its limits and pool", () => {
    request(3 * H, 'ib')
    request(40 * M, 'ia')
    request(5 * M, 'ia')
    const traffic = callerTraffic(KEY, now)
    assert.deepEqual(
      traffic.map((t) => [t.account, t.requests]),
      [
        ['claude-a.json', 2],
        ['claude-b.json', 1],
      ],
    )
    const r = myLimits(snap(), traffic)
    assert.equal(r.mapping, 'recent-requests')
    // claude-b last served it hours before: not where the key's traffic goes now.
    assert.deepEqual(
      r.accounts.map((a) => [a.account, a.current]),
      [['claude-a.json', true]],
    )
    const five = r.accounts[0].limits.find((l) => l.limit === '5h')!
    assert.equal(five.leftPercent, 60)
    assert.equal(five.readingAgeSeconds, 120)
    assert.equal(five.resetsAt, new Date(now + 2 * H).toISOString())
    assert.equal(five.reservePercent, 5)
    assert.equal(five.leftBeforeReservePercent, 55)
    assert.equal(five.heldByReserve, false)
    // Only the provider it uses, with the weekly limit added up over both Claude accounts.
    assert.deepEqual(
      r.pools.map((p) => [p.provider, p.available, p.accounts]),
      [['claude', 2, 2]],
    )
    assert.deepEqual(
      r.pools[0].limits.map((l) => [l.limit, l.leftPercent, l.accountsLeft]),
      [['Weekly', 60, 1.2]],
    )
    assert.match(myLimitsText(r, now), /Current, last request 5m ago.*\n.*claude-a\.json: takes requests\n {2}- 5h: 60% left, 55% before the 5% reserve; resets in 2h 0m/)
  })

  test('other keys, failed requests and requests past the lookback are not counted', () => {
    request(M, 'ib', { key: OTHER })
    request(M, 'ib', { failed: true })
    request(LOOKBACK_MS + M, 'ia')
    assert.deepEqual(callerTraffic(KEY, now), [])
    const r = myLimits(snap(), [])
    assert.equal(r.mapping, 'unknown')
    assert.match(r.explanation, /No request with this client key was answered in the last 6 hours.*can't be known.*each provider's pool/)
    assert.deepEqual(
      r.pools.map((p) => p.provider),
      ['claude', 'codex'],
    )
    // And the pool's accounts, each with its own limits.
    assert.deepEqual(
      r.poolAccounts?.map((a) => [a.account, a.limits.length]),
      [
        ['claude-a.json', 2],
        ['claude-b.json', 2],
        ['codex-c.json', 2],
      ],
    )
  })

  test('an unknown caller asking for a model gets that provider’s pool', () => {
    request(M, 'ia')
    const r = myLimits(snap(), callerTraffic(KEY, now, 'gpt-5.5-codex'), 'gpt-5.5-codex')
    assert.equal(r.mapping, 'unknown')
    assert.deepEqual(
      r.pools.map((p) => p.provider),
      ['codex'],
    )
  })

  test('a model narrows it to the account serving that model', () => {
    request(M, 'ia')
    request(2 * M, 'ic', { model: 'gpt-5.5-codex' })
    assert.deepEqual(
      myLimits(snap(), callerTraffic(KEY, now)).accounts.map((a) => [a.account, a.current]),
      [
        ['claude-a.json', true],
        ['codex-c.json', true],
      ],
    )
    const r = myLimits(snap(), callerTraffic(KEY, now, 'GPT-5.5-codex'), 'GPT-5.5-codex')
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ['codex-c.json'],
    )
    assert.deepEqual(
      r.accounts[0].limits.map((l) => [l.limit, l.leftPercent]),
      [
        ['5h', 70],
        ['Weekly', 40],
      ],
    )
  })

  test('an account whose auth_index changed counts as one', () => {
    request(30 * M, 'ia-old')
    request(M, 'ia')
    assert.deepEqual(
      callerTraffic(KEY, now).map((t) => [t.account, t.requests]),
      [['claude-a.json', 2]],
    )
  })

  test('several accounts in the same minutes are all listed, and the caller is told the key is shared', () => {
    request(M, 'ia')
    request(4 * M, 'ib')
    const r = myLimits(snap(), callerTraffic(KEY, now))
    assert.deepEqual(
      r.accounts.map((a) => [a.account, a.current]),
      [
        ['claude-a.json', true],
        ['claude-b.json', false],
      ],
    )
    assert.match(r.explanation, /other sessions or agents share the key/)
  })

  test('an account held back by the reserve says so, and that requests move on', () => {
    request(M, 'ia')
    const holds = new Map([['claude-a.json', { name: 'claude-a.json', until: now + 2 * H, windows: ['5h'], overridden: false, pending: false, reason: 'reserve' as const }]])
    const r = myLimits(snap({ holds, reserve: { '5h': 70, weekly: 5, fable: 5 } }), callerTraffic(KEY, now))
    const a = r.accounts[0]
    assert.equal(a.state, 'reserved')
    assert.equal(a.stateUntil, new Date(now + 2 * H).toISOString())
    assert.equal(a.limits.find((l) => l.limit === '5h')!.heldByReserve, true)
    assert.equal(a.limits.find((l) => l.limit === 'Weekly')!.heldByReserve, false)
    assert.match(r.explanation, /claude-a\.json no longer takes requests \(reserved\): your next requests go to another account/)
    assert.deepEqual(
      [r.pools[0].available, r.pools[0].unavailable],
      [1, { reserved: { count: 1, until: new Date(now + 2 * H).toISOString() } }],
    )
  })

  test('an account no longer in CPA is left out, and the caller is told', () => {
    request(M, 'ia')
    const r = myLimits(snap({ credentials: files.slice(1) }), callerTraffic(KEY, now))
    assert.equal(r.mapping, 'unknown')
    assert.match(r.explanation, /no longer in CLIProxyAPI/)
  })

  test('pool_limits lists every account, turned-off ones aside', () => {
    const r = allLimits(snap({ credentials: [...files, { name: 'claude-off.json', provider: 'claude', disabled: true }] }))
    assert.deepEqual(
      r.accounts.map((a) => a.account),
      ['claude-a.json', 'claude-b.json', 'codex-c.json'],
    )
    assert.deepEqual(
      allLimits(snap(), 'codex').pools.map((p) => p.provider),
      ['codex'],
    )
  })
})

describe('client key authentication', () => {
  test('takes CPA client keys, not the management key or anything else', () => {
    assert.deepEqual(authenticateClient('10.0.0.1', KEY), { ok: true })
    assert.deepEqual(authenticateClient('10.0.0.1', OTHER), { ok: true })
    assert.equal(authenticateClient('10.0.0.2', 'management-key-123').ok, false)
    assert.deepEqual(authenticateClient('10.0.0.2', undefined), { ok: false, status: 401, error: 'Missing client API key' })
    assert.deepEqual(authenticateClient('10.0.0.2', `${KEY}x`), { ok: false, status: 401, error: 'Invalid client API key' })
  })

  test('locks an address out after five wrong keys, even with a right one in between', () => {
    for (let i = 0; i < 4; i++) authenticateClient('10.0.0.3', `wrong-${i}`)
    // A right client key doesn't reset the count, so it can't be used to keep guessing.
    assert.deepEqual(authenticateClient('10.0.0.3', KEY), { ok: true })
    assert.equal(authenticateClient('10.0.0.3', 'wrong-4').ok, false)
    const r = authenticateClient('10.0.0.3', KEY)
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.status, 403)
  })

  test('reads the key from a Bearer token or X-Api-Key', () => {
    assert.equal(clientKey(new Headers({ authorization: `Bearer ${KEY}` })), KEY)
    assert.equal(clientKey(new Headers({ 'x-api-key': KEY })), KEY)
    assert.equal(clientKey(new Headers()), undefined)
  })
})

describe('over HTTP with an MCP client', () => {
  let url: URL
  let server: ReturnType<typeof serve>
  before(async () => {
    const { app } = await import('../server/app.ts')
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    await new Promise((resolve) => server.once('listening', resolve))
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/console/mcp`)
  })
  after(() => server.close())

  const connect = async (headers: Record<string, string>) => {
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
    return client
  }

  test('a client with a CPA client key lists the read-only tools and gets its own limits', async () => {
    db.exec('DELETE FROM requests')
    request(M, 'ib', { at: Date.now() })
    saveRow({ name: 'claude-b.json', until: Date.now() + H, windows: ['weekly'], overridden: false, pending: false, reason: 'reserve' })
    try {
      const client = await connect({ 'X-Api-Key': KEY })
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), ['my_limits', 'pool_limits'])
      assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true))

      const mine = await client.callTool({ name: 'my_limits', arguments: {} })
      const out = mine.structuredContent as { mapping: string; accounts: { account: string; current: boolean; state: string }[] }
      assert.equal(out.mapping, 'recent-requests')
      assert.deepEqual(
        out.accounts.map((a) => [a.account, a.current, a.state]),
        [['claude-b.json', true, 'reserved']],
      )
      const text = (mine.content as { type: string; text: string }[])[0].text
      assert.match(text, /claude account claude-b\.json: held back by the reserve until/)

      // Another key with no traffic is told it can't be known, and gets the pools.
      const other = await connect({ Authorization: `Bearer ${OTHER}` })
      const theirs = (await other.callTool({ name: 'my_limits', arguments: {} })).structuredContent as { mapping: string; pools: unknown[] }
      assert.equal(theirs.mapping, 'unknown')
      assert.equal(theirs.pools.length, 2)
      await Promise.all([client.close(), other.close()])
    } finally {
      removeRow('claude-b.json')
    }
  })

  test('refuses a request without a client key, or with the management key', async () => {
    const init = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' }
    assert.equal((await fetch(url, init)).status, 401)
    assert.equal((await fetch(url, { ...init, headers: { ...init.headers, authorization: 'Bearer management-key-123' } })).status, 401)
    await assert.rejects(connect({ Authorization: 'Bearer sk-not-a-key' }))
  })
})

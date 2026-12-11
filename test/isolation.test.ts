import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, mock, test } from 'node:test'

// Prefix-isolated accounts: with routing.force-model-prefix on, a Claude account with a prefix
// (say cyber/) only serves requests for cyber/<model>. It must not count as shared headroom, keep
// the API key fallback out, stop a release when every shared account is held, or take a place in
// the smart order.

// CPA's management API, as much of it as the stages below use.
const cpa = {
  priorities: [] as [string, number][],
  enabled: [] as [string, boolean][],
  groups: [] as Record<string, unknown>[],
  groupWrites: [] as Record<string, unknown>[][],
}
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const route = `${req.method} ${url.pathname.replace('/v8/management', '')}`
    const sent = body ? JSON.parse(body) : {}
    const answer = (json: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
    if (route === 'PATCH /credentials/fields') {
      cpa.priorities.push([sent.name, sent.priority])
      return answer({ status: 'ok' })
    }
    if (route === 'PATCH /credentials/status') {
      cpa.enabled.push([sent.name, !sent.disabled])
      return answer({ status: 'ok' })
    }
    if (route === 'GET /config/api-keys/claude') return answer(cpa.groups)
    if (route === 'PUT /config/api-keys/claude') {
      cpa.groupWrites.push(sent)
      return answer({ status: 'ok' })
    }
    answer({ error: `no ${route}` }, 404)
  })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
after(() => server.close())

// paths are fixed when env.ts loads, so point the data dir at a scratch dir before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-isolation-test-'))
process.env.CPA_CONSOLE_DATA = data
const configPath = path.join(data, 'config.yaml')
/** Writes config.yaml with force-model-prefix on or off; a new mtime so the cached summary is read again. */
function writeConfig(force: boolean) {
  fs.writeFileSync(configPath, `management:\n  secret-key: test-key\nrouting:\n  strategy: fill-first\n  force-model-prefix: ${force}\n`)
  const t = new Date(Date.now() + Math.random() * 1e6)
  fs.utimesSync(configPath, t, t)
}
writeConfig(true)
fs.writeFileSync(path.join(data, 'console.json'), JSON.stringify({ managementKey: 'test-key', releaseWhenAllHeld: true }))
const auths = path.join(data, 'auths')
fs.mkdirSync(auths)
mock.method(console, 'log', () => {})
mock.method(console, 'error', () => {})

const { isolation, isIsolated, isolatedNames } = await import('../server/prefixes.ts')
const { poolAvailability } = await import('../server/availability.ts')
const { poolLimits } = await import('../server/pools.ts')
const { applyFallback, keyId } = await import('../server/fallback.ts')
const { applyRelease } = await import('../server/release.ts')
const { applyOrder, orderStatus } = await import('../server/order.ts')
const { allLimits, allLimitsText, myLimits, myLimitsText, providerOfModel } = await import('../server/mcp.ts')
const { rows, saveRow } = await import('../server/reserve.ts')
const { updateState } = await import('../server/state.ts')
const { supervisor } = await import('../server/supervisor.ts')
const { db } = await import('../server/usage.ts')
supervisor.state = 'running'
supervisor.port = (server.address() as AddressInfo).port
after(() => fs.rmSync(data, { recursive: true, force: true }))

const M = 60_000
const H = 60 * M
const now = Date.parse('2026-12-10T12:00:00Z')
const P = 'anthropic-ratelimit-unified-'

/** A Claude reading: weekly share left, resetting in two days unless `resetIn` says otherwise. */
const weekly = (left: number, resetIn = 48 * H) => ({
  observed_at: new Date(now - 2 * M).toISOString(),
  signals: { [`${P}7d-utilization`]: String(1 - left), [`${P}7d-reset`]: String(Math.floor((now + resetIn) / 1000)) },
})

/** An auth file as CPA writes it: tokens and all, which the console must never keep or return. */
function authFile(name: string, fields: Record<string, unknown>) {
  fs.writeFileSync(path.join(auths, name), JSON.stringify({ type: 'claude', email: name, access_token: 'secret-access', refresh_token: 'secret-refresh', ...fields }))
}

describe('which accounts are isolated', () => {
  test('a non-blank prefix isolates an account only while force-model-prefix is on', async () => {
    authFile('cyber.json', { prefix: ' cyber ' })
    authFile('blank.json', { prefix: '   ' })
    authFile('plain.json', {})
    const files = [{ name: 'cyber.json' }, { name: 'blank.json' }, { name: 'plain.json' }, { name: '../escape.json' }]
    const iso = await isolation(files)
    // Only the prefix, trimmed: nothing else of the files.
    assert.deepEqual(iso, { forceModelPrefix: true, prefixes: { 'cyber.json': 'cyber' } })
    assert.doesNotMatch(JSON.stringify(iso), /secret/)
    assert.deepEqual([...isolatedNames(iso)], ['cyber.json'])

    writeConfig(false)
    const off = await isolation(files)
    assert.equal(off.prefixes['cyber.json'], 'cyber')
    assert.equal(isIsolated(off, 'cyber.json'), false)
    writeConfig(true)
  })

  test('a changed file is read again', async () => {
    authFile('later.json', {})
    assert.equal((await isolation([{ name: 'later.json' }])).prefixes['later.json'], undefined)
    authFile('later.json', { prefix: 'team' })
    const t = new Date(Date.now() + 5_000)
    fs.utimesSync(path.join(auths, 'later.json'), t, t)
    assert.equal((await isolation([{ name: 'later.json' }])).prefixes['later.json'], 'team')
  })
})

describe('shared pools', () => {
  test('availability and the weekly total leave isolated accounts out', () => {
    const accounts = [
      { name: 'a.json', provider: 'claude' },
      { name: 'b.json', provider: 'claude', disabled: true },
      { name: 'cyber.json', provider: 'claude', isolated: true },
    ]
    const [claude] = poolAvailability(accounts, () => undefined, now)
    assert.deepEqual([claude.total, claude.available], [2, 1])
    const pools = poolLimits(
      [
        { provider: 'claude', reading: weekly(0.5) },
        { provider: 'claude', reading: weekly(0.3) },
        { provider: 'claude', reading: weekly(1), isolated: true },
      ],
      now,
    )
    const week = pools.find((p) => p.label === 'Weekly')!
    assert.deepEqual([week.accounts, Math.round(week.left * 10) / 10], [2, 0.8])
    // A provider with only isolated accounts has no shared pool at all.
    assert.deepEqual(poolAvailability([{ name: 'cyber.json', provider: 'claude', isolated: true }], () => undefined, now), [])
  })
})

describe('API key fallback', () => {
  beforeEach(() => {
    cpa.groupWrites = []
    cpa.groups = [{ priority: -1, 'excluded-models': ['*'], keys: [{ 'api-key': 'test-fallback-key', auth_index: 'k1' }] }]
    updateState({ apiKeys: { [keyId('test-fallback-key')]: { fallback: true, provider: 'claude' } } })
  })

  test('goes into rotation when only an isolated account is still available', async () => {
    const files = [
      { name: 'a.json', provider: 'claude', disabled: true, priority: 0 },
      { name: 'cyber.json', provider: 'claude', priority: 0, isolated: true },
    ]
    await applyFallback(files, now)
    assert.equal(cpa.groupWrites.length, 1)
    assert.deepEqual(cpa.groupWrites[0][0]['excluded-models'], [])
  })

  test('stays out while a shared account is available', async () => {
    await applyFallback([{ name: 'a.json', provider: 'claude', priority: 0 }, { name: 'cyber.json', provider: 'claude', priority: 0, isolated: true }], now)
    assert.equal(cpa.groupWrites.length, 0)
  })
})

describe('release when every account is held', () => {
  beforeEach(() => {
    db.exec('DELETE FROM reserve')
    cpa.enabled = []
  })
  const held = (name: string) => saveRow({ name, until: now + 48 * H, windows: ['weekly'], overridden: false, pending: false, reason: 'reserve' })

  test('an available isolated account does not keep the shared pool going, and is never the one released', async () => {
    held('a.json')
    held('cyber-held.json')
    const files = [
      { name: 'a.json', provider: 'claude', disabled: true },
      // Isolated and held with more left: still not released for the shared pool.
      { name: 'cyber-held.json', provider: 'claude', disabled: true, isolated: true },
      { name: 'cyber.json', provider: 'claude', isolated: true },
    ]
    const readings = { 'a.json': weekly(0.04), 'cyber-held.json': weekly(0.08), 'cyber.json': weekly(0.9) }
    await applyRelease(files, readings, now)
    assert.deepEqual(cpa.enabled, [])
    await applyRelease(files, readings, now + 3 * M)
    assert.deepEqual(cpa.enabled, [['a.json', true]])
    assert.equal(rows().get('a.json')?.released, true)
    assert.equal(rows().get('cyber-held.json')?.released, false)
  })
})

describe('smart account order', () => {
  beforeEach(() => {
    db.exec('DELETE FROM account_order')
    cpa.priorities = []
  })

  test('ranks only shared accounts, and gives an account that becomes isolated its own priority back', async () => {
    const files = (isolated: boolean, priorities: Record<string, number> = {}) => [
      { name: 'a.json', provider: 'claude', priority: priorities['a.json'] ?? 5 },
      { name: 'b.json', provider: 'claude', priority: priorities['b.json'] ?? 5 },
      { name: 'cyber.json', provider: 'claude', priority: priorities['cyber.json'] ?? 5, isolated },
    ]
    // cyber's week resets soonest, so it goes first and is moved off its own priority.
    const readings = { 'a.json': weekly(0.5), 'b.json': weekly(0.6), 'cyber.json': weekly(0.9, 24 * H) }
    await applyOrder(files(false), readings, now)
    assert.equal(orderStatus().accounts['cyber.json']?.rank, 1)
    const set = Object.fromEntries(cpa.priorities)
    assert.equal(set['cyber.json'], 7)

    cpa.priorities = []
    await applyOrder(files(true, set), readings, now + M)
    assert.deepEqual(Object.keys(orderStatus().accounts).sort(), ['a.json', 'b.json'])
    assert.deepEqual(
      cpa.priorities.filter(([n]) => n === 'cyber.json'),
      [['cyber.json', 5]],
    )
    assert.equal(orderStatus().own['cyber.json'], undefined)
  })
})

describe('MCP pool_limits', () => {
  test('the shared pool leaves the isolated account out, which is listed with its prefix and labelled', () => {
    const credentials = [
      { name: 'a.json', provider: 'claude', quota: weekly(0.4) },
      { name: 'b.json', provider: 'claude', quota: weekly(0.2) },
      { name: 'cyber.json', provider: 'claude', quota: weekly(1) },
    ]
    const snap = {
      now,
      credentials,
      stored: {},
      holds: new Map(),
      fable: {},
      reserve: { '5h': 5, weekly: 5, fable: 5 },
      isolation: { forceModelPrefix: true, prefixes: { 'cyber.json': 'cyber' } },
    }
    const r = allLimits(snap, 'claude')
    const [pool] = r.pools
    assert.deepEqual([pool.accounts, pool.available, pool.isolatedAccounts], [2, 2, 1])
    assert.deepEqual(
      pool.limits.map((l) => [l.limit, l.accountsLeft]),
      [['Weekly', 0.6]],
    )
    const cyber = r.accounts.find((a) => a.account === 'cyber.json')!
    assert.deepEqual([cyber.prefix, cyber.isolated], ['cyber', true])
    assert.equal(r.accounts.find((a) => a.account === 'b.json')!.prefix, undefined)
    const text = allLimitsText(r, now)
    assert.match(text, /claude pool: 2 of 2 accounts take requests\n {2}\(1 isolated account with its own model prefix not counted here\)/)
    assert.match(text, /account cyber\.json \[ISOLATED\]: takes requests\n {2}Isolated: reached only as cyber\/<model>/)

    // Without force-model-prefix the prefix is only an alias: the account stays in the pool.
    const open = allLimits({ ...snap, isolation: { forceModelPrefix: false, prefixes: { 'cyber.json': 'cyber' } } }, 'claude')
    assert.deepEqual([open.pools[0].accounts, open.pools[0].isolatedAccounts], [3, undefined])
    const alias = open.accounts.find((a) => a.account === 'cyber.json')!
    assert.deepEqual([alias.prefix, alias.isolated], ['cyber', undefined])
    assert.doesNotMatch(allLimitsText(open, now), /ISOLATED/)
  })

  test('a provider with only an isolated account lists it under the Claude reserve, not as no accounts', () => {
    const snap = {
      now,
      credentials: [{ name: 'cyber.json', provider: 'claude' }],
      stored: {},
      holds: new Map(),
      fable: {},
      reserve: { '5h': 5, weekly: 5, fable: 5 },
      isolation: { forceModelPrefix: true, prefixes: { 'cyber.json': 'cyber' } },
    }
    const all = allLimitsText(allLimits(snap, 'claude'), now)
    const mine = myLimitsText(myLimits(snap, [], 'claude-opus-4-6'), now)
    for (const text of [all, mine]) {
      assert.match(text, /account cyber\.json \[ISOLATED\]/)
      assert.match(text, /Reserve: the console takes a Claude or Codex account out of rotation/)
      assert.doesNotMatch(text, /No accounts\.|Antigravity/)
    }
  })

  test('Mythos models run on Claude', () => {
    assert.equal(providerOfModel('claude-mythos-5-1'), 'claude')
    assert.equal(providerOfModel('cyber/claude-mythos-5'), 'claude')
  })
})

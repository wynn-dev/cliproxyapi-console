import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, mock, test } from 'node:test'

/**
 * Antigravity quotas read through the Antigravity CLI's `agy usage --json`. The tests run a script
 * standing in for agy (CPA_CONSOLE_AGY), so they never reach Google.
 */

/** What `agy usage --json` printed for a real account (agy 2026-12). */
const REPORT = {
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t42%\t2026-12-14T15:54:08Z\n',
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit and a 5-hour limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.4226633310317993, reset_time: '2026-12-14T15:54:08Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.5378636717796326, reset_time: '2026-12-09T15:21:53Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0, reset_time: '2026-12-09T16:00:00Z' },
          ],
        },
      ],
    },
  },
}

// CPA's management API: the credential list and each auth file.
const cpa = { files: [] as Record<string, unknown>[], auths: {} as Record<string, Record<string, unknown>> }
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const route = url.pathname.replace('/v8/management', '')
  const send = (status: number, json: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
  if (route === '/credentials') return send(200, { files: cpa.files })
  if (route === '/credentials/download') {
    const auth = cpa.auths[url.searchParams.get('name') ?? '']
    return auth ? send(200, auth) : send(404, { error: 'not found' })
  }
  send(404, { error: `no ${route}` })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
after(() => server.close())

// paths are fixed when the server modules load, so set them before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-agy-test-'))
process.env.CPA_CONSOLE_DATA = data
fs.writeFileSync(path.join(data, 'config.yaml'), 'management:\n  secret-key: test-key\n')
fs.writeFileSync(path.join(data, 'console.json'), JSON.stringify({ managementKey: 'test-key' }))
after(() => fs.rmSync(data, { recursive: true, force: true }))

/** The stand-in for agy: prints `$AGY_OUT`'s file (or fails with `$AGY_FAIL`) and notes how it was run. */
const bin = path.join(data, 'fake-agy')
const out = path.join(data, 'agy-out.json')
const runs = path.join(data, 'agy-runs')
fs.writeFileSync(
  bin,
  `#!/bin/sh
{ echo "args=$*"; echo "HOME=$HOME"; echo "DBUS=$DBUS_SESSION_BUS_ADDRESS"; echo "SECRET=$CPA_TEST_SECRET"; echo "token=$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")"; } > "${runs}"
if [ -f "${data}/fail" ]; then echo "Error: Please sign in to view account usage." >&2; exit 1; fi
cat "${out}"
`,
  { mode: 0o755 },
)
process.env.CPA_CONSOLE_AGY = bin
process.env.CPA_TEST_SECRET = 'not for agy'

mock.method(console, 'error', () => {})
mock.method(console, 'log', () => {})
const { agyError, agySignals, agyStatus, findAgy, readNext } = await import('../server/agy.ts')
const { limitReadings } = await import('../server/limits.ts')
const { limitHistory } = await import('../server/limit-history.ts')
const { supervisor } = await import('../server/supervisor.ts')
const { limitWindows, poolLimits } = await import('../src/lib/limits.ts')

supervisor.state = 'running'
supervisor.port = (server.address() as AddressInfo).port

const NOW = Date.parse('2026-12-09T15:00:00Z')

describe('agy usage --json', () => {
  test('becomes a 5-hour and a weekly limit for Gemini, and its own limits for each other model group', () => {
    const signals = agySignals(JSON.stringify(REPORT))
    const windows = limitWindows('antigravity', { observed_at: new Date(NOW).toISOString(), signals }, NOW)
    assert.deepEqual(
      windows.map((w) => [w.label, Math.round(w.left * 100), w.level, w.resetsAt && new Date(w.resetsAt).toISOString()]),
      [
        ['5h', 54, 'ok', '2026-12-09T15:21:53.000Z'],
        ['Weekly', 42, 'ok', '2026-12-14T15:54:08.000Z'],
        ['Claude and GPT · 5h', 0, 'exhausted', '2026-12-09T16:00:00.000Z'],
        // An unused bucket resets at the epoch: no reset pending, not "reset since the reading".
        ['Claude and GPT · Weekly', 100, 'ok', undefined],
      ],
    )
    assert.equal(windows[1]!.reset, false)
    assert.equal(windows[3]!.reset, false)
  })

  test('a window whose reset passed since agy read it shows as reset', () => {
    const signals = agySignals(JSON.stringify(REPORT))
    const later = Date.parse('2026-12-09T15:30:00Z')
    const w = limitWindows('antigravity', { observed_at: new Date(NOW).toISOString(), signals }, later).find((x) => x.label === '5h')!
    assert.equal(w.reset, true)
    assert.equal(w.left, 1)
  })

  test('is refused when it is not a usage report', () => {
    assert.throws(() => agySignals('Gemini Models\tWeekly Limit Remaining\t42%'), /not JSON/)
    assert.throws(() => agySignals(JSON.stringify({ status: 'ERROR', response: 'quota service unavailable' })), /agy said: quota service unavailable/)
    assert.throws(() => agySignals(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } })), /no quota/)
    assert.throws(() => agySignals(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{ buckets: [{ id: 'x' }] }] } } })), /no quota/)
  })

  test("its error is agy's own Error: line", () => {
    assert.equal(agyError('I1209 log line\nError: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n', 1), 'Please sign in to view account usage. Launch the CLI without arguments to sign in.')
    assert.equal(agyError('', 2), 'agy exited with code 2')
  })

  test('signals of anything else give no limits, and Antigravity accounts are not added up', () => {
    assert.deepEqual(limitWindows('antigravity', { signals: { 'x-anything': '1' } }, NOW), [])
    assert.deepEqual(poolLimits([{ provider: 'antigravity' }, { provider: 'antigravity' }], NOW), [])
  })
})

describe('Reading Antigravity accounts through agy', { skip: process.platform !== 'linux' && 'agy is only run on Linux' }, () => {
  const name = 'antigravity-a@example.com.json'
  beforeEach(() => {
    fs.rmSync(path.join(data, 'fail'), { force: true })
    fs.writeFileSync(out, JSON.stringify(REPORT))
    cpa.files = [{ name, provider: 'antigravity', email: 'a@example.com' }, { name: 'claude-a.json', provider: 'claude' }]
    cpa.auths = { [name]: { type: 'antigravity', email: 'a@example.com', access_token: 'access-1', refresh_token: 'refresh-1', expired: '2026-12-09T16:00:00Z', expires_in: 3599 } }
  })

  test("runs agy with a home of the account's own, holding its access token only and none of the console's environment", async () => {
    await readNext(NOW)
    const run = Object.fromEntries(fs.readFileSync(runs, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    assert.equal(run.args, 'usage --json')
    assert.ok(run.HOME!.startsWith(path.join(data, 'agy') + path.sep))
    // The keychain would hand agy the person's own login.
    assert.match(run.DBUS!, /^unix:path=.*no-bus$/)
    assert.equal(run.SECRET, '')
    assert.deepEqual(JSON.parse(run.token!), {
      // No refresh token: agy can't refresh or rotate CPA's sign-in.
      token: { access_token: 'access-1', token_type: 'Bearer', expiry: '2026-12-09T16:00:00.000Z' },
      auth_method: 'consumer',
      id_token_email: 'a@example.com',
    })
    assert.equal((fs.statSync(path.join(run.HOME!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')).mode & 0o777).toString(8), '600')

    const status = agyStatus()
    assert.equal(status.state, 'ready')
    assert.ok(status.accounts[name]?.okAt)
    assert.equal(status.accounts[name]?.error, undefined)
    const reading = limitReadings()[name]!
    assert.equal(Date.parse(reading.observed_at!), status.accounts[name]!.okAt)
    assert.equal(reading.signals['agy-gemini-weekly-left'], '0.4226633310317993')
    // Kept over time as well, for the Overview's chart of limits going down.
    const weekly = limitHistory(0, Date.now() + 60_000, name).find((s) => s.window === 'gemini-weekly')
    assert.equal(weekly?.label, 'Weekly')
    assert.equal(weekly?.ts, status.accounts[name]!.okAt)
    assert.ok(Math.abs(weekly!.used! - (1 - 0.4226633310317993)) < 1e-9)
  })

  test("gives agy CPA's newest access token, and doesn't run it while that token has expired", async () => {
    const tokenFile = path.join(fs.readFileSync(runs, 'utf8').match(/^HOME=(.*)$/m)![1]!, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    cpa.auths[name]!.access_token = 'access-2'
    await readNext(NOW + 5 * 60_000)
    assert.match(fs.readFileSync(tokenFile, 'utf8'), /access-2/)
    assert.doesNotMatch(fs.readFileSync(tokenFile, 'utf8'), /refresh/)

    fs.rmSync(runs)
    cpa.auths[name]!.expired = new Date(NOW + 10 * 60_000 + 30_000).toISOString()
    await readNext(NOW + 10 * 60_000)
    assert.equal(fs.existsSync(runs), false)
    assert.equal(agyStatus().accounts[name]?.error, "waiting for CLIProxyAPI to refresh this account's sign-in")
  })

  test('reads each account every 5 minutes, not more often', async () => {
    await readNext(NOW + 10 * 60_000 + 60_000)
    assert.equal(fs.existsSync(runs), false)
    await readNext(NOW + 15 * 60_000)
    assert.equal(fs.existsSync(runs), true)
  })

  test('says why when agy fails, keeping the last reading', async () => {
    fs.writeFileSync(path.join(data, 'fail'), '')
    const before = limitReadings()[name]
    await readNext(NOW + 20 * 60_000)
    const a = agyStatus().accounts[name]!
    assert.equal(a.error, 'Please sign in to view account usage.')
    assert.ok(a.okAt)
    assert.deepEqual(limitReadings()[name], before)
  })

  test("deletes the agy homes of accounts CPA no longer lists", async () => {
    const stale = path.join(data, 'agy', '0123456789abcdef')
    fs.mkdirSync(stale, { recursive: true })
    const own = fs.readdirSync(path.join(data, 'agy')).filter((d) => d !== '0123456789abcdef')
    await readNext(NOW + 2 * 3_600_000)
    assert.equal(fs.existsSync(stale), false)
    assert.deepEqual(fs.readdirSync(path.join(data, 'agy')), own)
    cpa.files = []
    await readNext(NOW + 2 * 3_600_000)
    assert.deepEqual(fs.readdirSync(path.join(data, 'agy')), [])
  })

  test('says agy is missing when it is not installed', async () => {
    process.env.CPA_CONSOLE_AGY = path.join(data, 'no-such-agy')
    try {
      assert.equal(findAgy(), undefined)
      await readNext(NOW + 3 * 3_600_000)
      assert.equal(agyStatus().state, 'missing')
    } finally {
      process.env.CPA_CONSOLE_AGY = bin
    }
  })
})

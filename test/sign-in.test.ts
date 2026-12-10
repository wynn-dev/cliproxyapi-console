import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, describe, mock, test } from 'node:test'
import { serve } from '@hono/node-server'

// CPA's management API, as much of it as "Sign in again" uses. A sign-in completes when the test
// says so, by rewriting the account's file the way CPA's OAuth flow does.
const cpa = {
  files: [] as Record<string, unknown>[],
  disk: {} as Record<string, Record<string, unknown>>,
  oauth: 'wait' as 'wait' | 'ok' | 'error',
}
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const route = `${req.method} ${url.pathname.replace('/v8/management', '')}`
    const sent = body ? JSON.parse(body) : {}
    const answer = (json: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
    if (route === 'GET /credentials') return answer({ files: cpa.files })
    if (route === 'GET /credentials/download') return answer(cpa.disk[url.searchParams.get('name') ?? ''] ?? {})
    if (route === 'GET /oauth/status') return answer({ status: cpa.oauth })
    if (route === 'PATCH /credentials/status') {
      Object.assign(cpa.files.find((f) => f.name === sent.name) ?? {}, { disabled: sent.disabled })
      return answer({ status: 'ok' })
    }
    if (route === 'PATCH /credentials/fields') {
      const { name, ...fields } = sent
      cpa.disk[name] = { ...cpa.disk[name], ...fields }
      return answer({ status: 'ok' })
    }
    if (route === 'POST /routing/cooldown/reset') return answer({ status: 'ok' })
    answer({ error: `no ${route}` }, 404)
  })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
after(() => server.close())

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-sign-in-test-'))
process.env.CPA_CONSOLE_DATA = data
fs.writeFileSync(path.join(data, 'config.yaml'), 'management:\n  secret-key: test-key\n')
fs.writeFileSync(path.join(data, 'console.json'), JSON.stringify({ managementKey: 'test-key' }))
mock.method(console, 'log', () => {})
mock.method(console, 'error', () => {})
const { app } = await import('../server/app.ts')
const { rows, saveRow } = await import('../server/reserve.ts')
const { supervisor } = await import('../server/supervisor.ts')
supervisor.state = 'running'
supervisor.port = (server.address() as AddressInfo).port
after(() => fs.rmSync(data, { recursive: true, force: true }))

// Over HTTP: the console reads the caller's address from the connection.
const consoleServer = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
await new Promise((resolve) => consoleServer.once('listening', resolve))
after(() => consoleServer.close())
const base = `http://127.0.0.1:${(consoleServer.address() as AddressInfo).port}`

const call = (method: string, url: string, body?: unknown) =>
  fetch(`${base}${url}`, {
    method,
    headers: { Authorization: 'Bearer test-key', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })

describe('Sign in again', () => {
  test('puts a signed-out Antigravity account back in rotation with its fields kept', async () => {
    const name = 'antigravity-someone@example.com.json'
    cpa.files = [{ name, provider: 'antigravity', disabled: true, modtime: new Date(Date.now() - 3_600_000).toISOString(), auth_index: 'ag1' }]
    cpa.disk[name] = { type: 'antigravity', email: 'someone@example.com', access_token: 'old-token', note: 'team seat', priority: 3 }
    saveRow({ name, until: 0, windows: [], overridden: false, pending: false, reason: 'signed-out', detail: 'The provider rejected its refresh token.', heldAt: Date.now() - 60_000 })

    const started = await call('POST', '/console/api/sign-in', { state: 'state-ag-1', provider: 'antigravity', name })
    assert.equal(started.status, 202, await started.clone().text())

    // CPA's login writes a new file with a new token and without the fields the user set.
    cpa.disk[name] = { type: 'antigravity', email: 'someone@example.com', access_token: 'new-token' }
    cpa.files[0].modtime = new Date().toISOString()
    cpa.oauth = 'ok'

    let result: { status: string; account?: { signedIn: boolean; enabled: boolean; restored: string[] } } = { status: 'wait' }
    for (let i = 0; i < 50 && result.status === 'wait'; i++) {
      await new Promise((r) => setTimeout(r, 200))
      result = await (await call('GET', '/console/api/sign-in?state=state-ag-1')).json()
    }
    assert.equal(result.status, 'done')
    assert.equal(result.account?.signedIn, true)
    assert.equal(result.account?.enabled, true)
    assert.deepEqual(result.account?.restored.sort(), ['note', 'priority'])
    assert.equal(cpa.files[0].disabled, false)
    assert.equal(cpa.disk[name].note, 'team seat')
    assert.equal(rows().get(name), undefined)
  })

  test('refuses a provider it cannot sign in', async () => {
    const res = await call('POST', '/console/api/sign-in', { state: 'state-x', provider: 'gemini', name: 'x.json' })
    assert.equal(res.status, 400)
  })
})

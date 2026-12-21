import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, mock, test } from 'node:test'
import YAML from 'yaml'

// Mythos access: the console keeps CPA's model catalog with the Mythos models added, points CPA at
// it unless the user set their own, and excludes the Mythos models on every other Claude OAuth
// account, touching only what it added itself.

const fable = (id: string) => ({ id, object: 'model', owned_by: 'anthropic', type: 'claude', display_name: id })
const astra62 = {
  id: 'gpt-6.2-astra',
  object: 'model',
  created: 1794942000,
  owned_by: 'openai',
  type: 'openai',
  display_name: 'GPT 6.2 Astra',
  version: 'gpt-6.2',
  description: 'GPT-6.2 Astra is our most capable model for your hardest projects, from start to finish.',
  context_length: 272_000,
  max_completion_tokens: 128_000,
  supported_parameters: ['tools'],
  thinking: { levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  supportedInputModalities: ['text', 'image'],
  supportedOutputModalities: ['text'],
  native_capabilities: { web_search: true },
  support_configuration_update: true,
}
const upstream = {
  claude: [fable('claude-opus-4-6'), fable('claude-fable-5'), fable('claude-fable-5-1'), fable('claude-sonnet-4-6')],
  'codex-free': [{ id: 'gpt-6-luna' }],
  'codex-team': [astra62, { id: 'gpt-6.2-sol' }],
  'codex-plus': [astra62],
  'codex-pro': [astra62],
}

// CPA's management API as Mythos access uses it, and the official catalog it is built from.
const cpa = {
  files: [] as Record<string, unknown>[],
  disk: {} as Record<string, Record<string, unknown>>,
  writes: [] as [string, unknown][],
  refreshes: 0,
  upstream: upstream as unknown,
  upstreamStatus: 200,
}
let configPath = ''
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const answer = (json: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
    if (url.pathname === '/models.json') return answer(cpa.upstream, cpa.upstreamStatus)
    const route = `${req.method} ${url.pathname.replace('/v8/management', '')}`
    const sent = body ? JSON.parse(body) : {}
    if (route === 'GET /credentials') return answer({ files: cpa.files })
    if (route === 'GET /credentials/download') return answer(cpa.disk[url.searchParams.get('name') ?? ''] ?? {})
    if (route === 'PATCH /credentials/fields') {
      const { name, ...fields } = sent
      cpa.writes.push([name, fields.excluded_models])
      cpa.disk[name] = { ...cpa.disk[name], ...fields }
      // CPA rewrites the file, so its modtime moves.
      Object.assign(cpa.files.find((f) => f.name === name) ?? {}, { modtime: `t${cpa.writes.length}` })
      return answer({ status: 'ok' })
    }
    if (route === 'PATCH /config/models') {
      const doc = YAML.parse(fs.readFileSync(configPath, 'utf8'))
      doc.models = { ...doc.models, ...sent }
      writeConfig(doc)
      return answer({ status: 'ok' })
    }
    if (route === 'POST /models/refresh') {
      cpa.refreshes++
      return answer({ ok: true })
    }
    answer({ error: `no ${route}` }, 404)
  })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
after(() => server.close())
const port = (server.address() as AddressInfo).port

// paths and env are fixed when env.ts loads, so set them before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-mythos-test-'))
process.env.CPA_CONSOLE_DATA = data
process.env.CPA_CONSOLE_MODELS_URL = `http://127.0.0.1:${port}/models.json`
configPath = path.join(data, 'config.yaml')
/** Writes config.yaml with a new mtime, so the cached summary is read again. */
function writeConfig(doc: Record<string, unknown>) {
  fs.writeFileSync(configPath, YAML.stringify(doc))
  const t = new Date(Date.now() + Math.random() * 1e6)
  fs.utimesSync(configPath, t, t)
}
const config = (catalog?: string) => ({ management: { 'secret-key': 'test-key' }, ...(catalog === undefined ? {} : { models: { catalog } }) })
writeConfig(config())
fs.writeFileSync(path.join(data, 'console.json'), JSON.stringify({ managementKey: 'test-key' }))
mock.method(console, 'log', () => {})
mock.method(console, 'error', () => {})

const { applyMythos, mergeCatalog, mythosAdded, mythosStatus, refreshCatalog, setMythos } = await import('../server/mythos.ts')
const { paths } = await import('../server/env.ts')
const { readCpaConfig } = await import('../server/cpa-config.ts')
const { updateState } = await import('../server/state.ts')
const { supervisor } = await import('../server/supervisor.ts')
const { db } = await import('../server/usage.ts')
supervisor.state = 'running'
supervisor.port = port
after(() => fs.rmSync(data, { recursive: true, force: true }))

const ids = (catalog: { claude?: { id: string }[] }) => catalog.claude!.map((m) => m.id)
const onDisk = () => JSON.parse(fs.readFileSync(paths.catalog, 'utf8'))
const excluded = (name: string) => cpa.disk[name].excluded_models ?? null

describe('the merged catalog', () => {
  test('adds the three Mythos models after Fable, with its capabilities', () => {
    const merged = mergeCatalog(upstream)
    assert.deepEqual(ids(merged), [
      'claude-opus-4-6',
      'claude-fable-5',
      'claude-fable-5-1',
      'claude-mythos-5',
      'claude-mythos-5-1',
      'claude-mythos-5-2',
      'claude-sonnet-4-6',
    ])
    const m = (merged.claude as Record<string, unknown>[])[4]
    assert.deepEqual(
      [m.display_name, m.owned_by, m.type, m.context_length, m.max_completion_tokens, (m.thinking as { levels: string[] }).levels],
      ['Claude Mythos 5.1', 'anthropic', 'claude', 1_000_000, 128_000, ['low', 'medium', 'high', 'xhigh', 'max']],
    )
  })

  test('copies Claude 5.5 specs without Mythos and defers to upstream 5.6 entries', () => {
    const opus = { ...fable('claude-opus-5-5'), thinking: { zero_allowed: false } }
    const sonnet = { ...fable('claude-sonnet-5-5'), thinking: { zero_allowed: true } }
    const merged = mergeCatalog({ claude: [opus, sonnet] }, { mythos: false })
    assert.deepEqual(merged.claude, [
      opus,
      { ...opus, id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
      sonnet,
      { ...sonnet, id: 'claude-sonnet-5-6', display_name: 'Claude Sonnet 5.6' },
    ])
    const official = [opus, { id: 'claude-opus-5-6' }, sonnet, { id: 'claude-sonnet-5-6' }]
    assert.deepEqual(mergeCatalog({ claude: official }, { mythos: false }).claude, official)
  })

  test('adds gpt-6.3-astra where gpt-6.2-astra is listed, and drops out once upstream lists it', () => {
    const merged = mergeCatalog(upstream, { mythos: false })
    assert.equal(ids(merged).includes('claude-mythos-5'), false)
    assert.deepEqual(merged['codex-free'], upstream['codex-free'])
    for (const tier of ['codex-team', 'codex-plus', 'codex-pro'] as const) {
      const list = merged[tier] as Record<string, unknown>[]
      assert.equal(list[0].id, 'gpt-6.3-astra')
      assert.equal(list[0].display_name, 'GPT 6.3 Astra')
      assert.equal(list[0].version, 'gpt-6.3')
      assert.deepEqual(
        [list[0].context_length, list[0].max_completion_tokens, list[0].thinking, list[0].native_capabilities],
        [astra62.context_length, astra62.max_completion_tokens, astra62.thinking, astra62.native_capabilities],
      )
    }

    // Once upstream lists gpt-6.3-astra in a tier, upstream's own entry wins untouched.
    const official = { id: 'gpt-6.3-astra', display_name: 'Official GPT 6.3 Astra', context_length: 400_000 }
    const withUpstream = mergeCatalog({ ...upstream, 'codex-pro': [official, astra62] }, { mythos: false })
    const pro = withUpstream['codex-pro'] as Record<string, unknown>[]
    assert.deepEqual(pro.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.2-astra'])
    assert.equal(pro[0], official)
    // Tiers where upstream hasn't added it yet still get the extra.
    assert.equal((withUpstream['codex-team'] as Record<string, unknown>[])[0].id, 'gpt-6.3-astra')
  })

  test('keeps a Mythos model upstream already lists as it is', () => {
    const own = { id: 'claude-mythos-5', display_name: 'Upstream Mythos' }
    const merged = mergeCatalog({ claude: [own, fable('claude-fable-5')] })
    assert.deepEqual(ids(merged), ['claude-mythos-5', 'claude-fable-5', 'claude-mythos-5-1', 'claude-mythos-5-2'])
    assert.equal(merged.claude![0], own)
  })

  test('refuses what CPA would refuse', () => {
    assert.throws(() => mergeCatalog([]), /not a model catalog/)
    assert.throws(() => mergeCatalog({ codex: [{ id: 'gpt-5.5' }] }), /no Claude models/)
    assert.throws(() => mergeCatalog({ claude: [{ id: 'a' }], codex: [{ id: 'x' }, { id: 'x' }] }), /codex lists x twice/)
    assert.throws(() => mergeCatalog({ claude: [{ id: ' ' }] }), /without an id/)
  })

  test('restarting with a Mythos-free catalog on disk keeps Claude models without a description', async () => {
    writeConfig(config(paths.catalog))
    fs.writeFileSync(paths.catalog, `${JSON.stringify(mergeCatalog(upstream, { mythos: false }), null, 2)}\n`)
    cpa.refreshes = 0
    await applyMythos([{ name: 'plain.json', provider: 'claude', modtime: 't0' }] as never, Date.now(), false)
    assert.deepEqual(ids(onDisk()), upstream.claude.map((m) => m.id))
    assert.equal(cpa.refreshes, 0)
  })

  test('is written whole, and a failed refresh keeps the last file', async () => {
    await refreshCatalog()
    assert.ok(ids(onDisk()).includes('claude-mythos-5-2'))
    assert.deepEqual(fs.readdirSync(data).filter((f) => f.endsWith('.tmp')), [])

    cpa.upstreamStatus = 503
    await assert.rejects(refreshCatalog(), /HTTP 503/)
    cpa.upstreamStatus = 200
    cpa.upstream = { claude: [{ id: 'dup' }, { id: 'dup' }] }
    await assert.rejects(refreshCatalog(), /claude lists dup twice/)
    assert.ok(ids(onDisk()).includes('claude-mythos-5-2'))
    assert.match(mythosStatus().catalog.error ?? '', /dup twice/)

    cpa.upstream = upstream
    await refreshCatalog()
    assert.equal(mythosStatus().catalog.error, undefined)
  })
})

describe('Mythos access', () => {
  const listed = (name: string, extra: Record<string, unknown> = {}) => ({ name, provider: 'claude', modtime: 't0', ...extra })
  beforeEach(() => {
    db.exec('DELETE FROM mythos_exclusion')
    db.exec('DELETE FROM fable_hold')
    updateState({ mythos: [] })
    writeConfig(config())
    cpa.writes = []
    cpa.files = [
      listed('cyber.json'),
      listed('plain.json'),
      listed('own.json'),
      listed('fable.json'),
      listed('key.json', { account_type: 'api_key' }),
      { name: 'codex.json', provider: 'codex', modtime: 't0' },
    ]
    cpa.disk = {
      'cyber.json': { type: 'claude', access_token: 'secret' },
      'plain.json': { type: 'claude', excluded_models: ['claude-haiku-*'] },
      // The user excluded Mythos here themselves.
      'own.json': { type: 'claude', excluded_models: ['Claude-Mythos-*'] },
      // The Fable reserve holds this one.
      'fable.json': { type: 'claude', excluded_models: ['claude-fable-*'] },
      'key.json': { type: 'claude' },
      'codex.json': { type: 'codex' },
    }
    db.prepare('INSERT INTO fable_hold (name, until, added) VALUES (?, ?, ?)').run('fable.json', Date.now() + 3_600_000, JSON.stringify(['claude-fable-*']))
  })

  test('on one account: the catalog goes in, and every other Claude OAuth account excludes Mythos', async () => {
    const status = await setMythos('cyber.json', true)
    assert.deepEqual(status.accounts, ['cyber.json'])
    assert.equal(readCpaConfig()?.modelsCatalog, paths.catalog)
    assert.equal(status.catalog.managed, true)
    assert.equal(status.catalog.custom, undefined)

    assert.equal(excluded('cyber.json'), null)
    assert.deepEqual(excluded('plain.json'), ['claude-haiku-*', 'claude-mythos-*'])
    assert.deepEqual(excluded('fable.json'), ['claude-fable-*', 'claude-mythos-*'])
    // Already excluded by the user: left alone, and not the console's to remove later.
    assert.deepEqual(excluded('own.json'), ['Claude-Mythos-*'])
    assert.deepEqual(mythosAdded('own.json'), [])
    // API keys and other providers aren't touched.
    assert.equal(excluded('key.json'), null)
    assert.equal(excluded('codex.json'), null)
    assert.deepEqual(status.excluded.sort(), ['fable.json', 'plain.json'])

    // A Claude account signed in later is excluded on the next pass; the ones already done aren't read or written again.
    cpa.files.push(listed('new.json'))
    cpa.disk['new.json'] = { type: 'claude' }
    cpa.writes = []
    await applyMythos(cpa.files as never)
    assert.deepEqual(cpa.writes, [['new.json', ['claude-mythos-*']]])
  })

  test('off on every account: Mythos exclusions and entries go, while ahead-of-upstream models stay managed', async () => {
    await setMythos('cyber.json', true)
    assert.ok(ids(onDisk()).includes('claude-mythos-5'))
    cpa.refreshes = 0
    const status = await setMythos('cyber.json', false)
    assert.deepEqual(status.accounts, [])
    assert.deepEqual(status.excluded, [])
    assert.deepEqual(excluded('plain.json'), ['claude-haiku-*'])
    assert.deepEqual(excluded('fable.json'), ['claude-fable-*'])
    assert.deepEqual(excluded('own.json'), ['Claude-Mythos-*'])
    assert.equal(readCpaConfig()?.modelsCatalog, paths.catalog)
    assert.equal(status.catalog.managed, true)
    assert.equal(ids(onDisk()).includes('claude-mythos-5'), false)
    assert.equal(onDisk()['codex-team'][0].id, 'gpt-6.3-astra')
    assert.equal(cpa.refreshes, 1)
  })

  test('without Mythos: still builds and points at the managed catalog for ahead-of-upstream models', async () => {
    fs.rmSync(paths.catalog, { force: true })
    await applyMythos(cpa.files as never, Date.now(), true)
    assert.equal(readCpaConfig()?.modelsCatalog, paths.catalog)
    assert.equal(ids(onDisk()).includes('claude-mythos-5'), false)
    assert.equal(onDisk()['codex-team'][0].id, 'gpt-6.3-astra')
  })

  test('turning Mythos off while upstream is down or removing the last account on poll still drops Mythos before clearing exclusions', async () => {
    await setMythos('cyber.json', true)
    assert.ok(ids(onDisk()).includes('claude-mythos-5'))
    // Upstream unreachable when turning off: local catalog still drops Mythos and keeps gpt-6.3-astra.
    cpa.upstreamStatus = 503
    try {
      await setMythos('cyber.json', false)
      assert.equal(ids(onDisk()).includes('claude-mythos-5'), false)
      assert.ok(ids(onDisk()).includes('claude-sonnet-4-6'))
      assert.equal(onDisk()['codex-team'][0].id, 'gpt-6.3-astra')
      assert.deepEqual(excluded('plain.json'), ['claude-haiku-*'])

      // Removing the last Mythos account on the 5-second poll (wait = false) drops Mythos before clearing exclusions.
      await setMythos('cyber.json', true)
      assert.ok(ids(onDisk()).includes('claude-mythos-5'))
      const withoutCyber = cpa.files.filter((f) => f.name !== 'cyber.json')
      await applyMythos(withoutCyber as never)
      assert.equal(ids(onDisk()).includes('claude-mythos-5'), false)
      assert.ok(ids(onDisk()).includes('claude-sonnet-4-6'))
      assert.deepEqual(excluded('plain.json'), ['claude-haiku-*'])
    } finally {
      cpa.upstreamStatus = 200
    }
  })

  test('turning it on for a second account allows Mythos there, removing only its exclusion', async () => {
    await setMythos('cyber.json', true)
    await setMythos('plain.json', true)
    assert.deepEqual(excluded('plain.json'), ['claude-haiku-*'])
    assert.deepEqual(excluded('fable.json'), ['claude-fable-*', 'claude-mythos-*'])
  })

  test('leaves a catalog the user set alone and says so', async () => {
    writeConfig(config('https://example.com/my-models.json'))
    const status = await setMythos('cyber.json', true)
    assert.equal(readCpaConfig()?.modelsCatalog, 'https://example.com/my-models.json')
    assert.deepEqual([status.catalog.managed, status.catalog.custom], [false, 'https://example.com/my-models.json'])
    await setMythos('cyber.json', false)
    assert.equal(readCpaConfig()?.modelsCatalog, 'https://example.com/my-models.json')
  })

  test('only for Claude accounts signed in with OAuth', async () => {
    await assert.rejects(setMythos('key.json', true), /not a Claude account signed in with OAuth/)
    await assert.rejects(setMythos('codex.json', true), /not a Claude account signed in with OAuth/)
    assert.deepEqual(mythosStatus().accounts, [])
  })
})

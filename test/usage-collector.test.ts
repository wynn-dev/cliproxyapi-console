import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, mock, test } from 'node:test'

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-collector-test-'))
process.env.CPA_CONSOLE_DATA = data
const { paths } = await import('../server/env.ts')
const { updateState } = await import('../server/state.ts')
const { supervisor } = await import('../server/supervisor.ts')
const { clearUsage, collector, db, startCollector } = await import('../server/usage.ts')
const { accessLog, startAccessLog } = await import('../server/access-log.ts')
const managementKey = randomUUID()
updateState({ managementKey })
fs.writeFileSync(paths.config, `management:\n  secret-key: ${managementKey}\n`)
supervisor.state = 'running'
supervisor.port = 12345

function interval(start: () => void) {
  const timers = mock.method(globalThis, 'setInterval', () => {})
  start()
  timers.mock.restore()
  return timers.mock.calls[0].arguments[0]
}
const poll = interval(startCollector)
const readLog = interval(startAccessLog)
const spool = path.join(data, 'usage-spool')
beforeEach(clearUsage)
after(() => fs.rmSync(data, { recursive: true, force: true }))

const timestamp = new Date().toISOString()
const attempts = [
  { timestamp, request_id: 'request', execution_id: 'first', failed: true },
  { timestamp, request_id: 'request', execution_id: 'retry' },
]
const rows = () => db.prepare('SELECT execution_id FROM requests ORDER BY id').all().map(row => row.execution_id)

test('a rollback after CPA pops a batch recovers both attempts exactly once on the next poll', async (t) => {
  const queue = [...attempts]
  t.mock.method(globalThis, 'fetch', async () => Response.json(queue.splice(0)))
  db.exec(`CREATE TRIGGER reject_retry BEFORE INSERT ON requests WHEN NEW.execution_id = 'retry'
    BEGIN SELECT RAISE(ABORT, 'rollback'); END`)
  await poll()
  assert.equal(queue.length, 0)
  assert.ok(collector.lastError)
  assert.deepEqual(rows(), [])
  db.exec('DROP TRIGGER reject_retry')
  await poll()
  assert.deepEqual(rows(), ['first', 'retry'])
  queue.push(...attempts)
  await poll()
  assert.deepEqual(rows(), ['first', 'retry'])
  const polls = db.prepare('SELECT replay, fetched, committed, error IS NOT NULL AS failed FROM usage_polls ORDER BY rowid').all()
  assert.deepEqual(polls.map(row => Object.values(row)), [
    [0, 2, 0, 1], [1, 2, 2, 0], [0, 0, 0, 0], [0, 2, 0, 0],
  ])
})

test('a late body error leaves received bytes for startup, even across a crash just after commit', async (t) => {
  let written = false
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      if (written) throw new Error('connection reset')
      written = true
      controller.enqueue(Buffer.from(JSON.stringify(attempts)))
    },
  })))
  await poll()
  assert.match(collector.lastError!, /read or spool/)
  assert.deepEqual(rows(), [])
  const files = fs.readdirSync(spool)
  assert.equal(files.length, 1)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(spool, files[0])).mode & 0o777, 0o600)

  const restart = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { startCollector, onUsageRecords } from './server/usage.ts'
    globalThis.setInterval = () => {}
    onUsageRecords(() => process.exit(42))
    startCollector()
  `]).status
  assert.equal(restart(), 42)
  assert.deepEqual(rows(), ['first', 'retry'])
  assert.deepEqual(fs.readdirSync(spool), files)
  assert.equal(restart(), 0)
  assert.deepEqual(rows(), ['first', 'retry'])
  assert.deepEqual(fs.readdirSync(spool), [])
})

test('a failed spool preflight never pops the queue', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(attempts))
  const open = fs.openSync
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (path.dirname(String(file)) === spool) throw new Error('disk full')
    return open(file, ...args)
  })
  await poll()
  assert.match(collector.lastError!, /create a usage spool/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('a partial disk write holds the entire response and pauses further pops until the spool recovers', async (t) => {
  const raw = Buffer.from(JSON.stringify(attempts))
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(raw.subarray(0, 10))
      controller.enqueue(raw.subarray(10))
      controller.close()
    },
  })))
  const write = fs.writeFileSync
  const failure = t.mock.method(fs, 'writeFileSync', (file, chunk, ...args) => {
    if (typeof file !== 'number') return write(file, chunk, ...args)
    write(file, chunk.subarray(0, 5))
    throw new Error('disk full')
  })
  await poll()
  await poll()
  assert.equal(fetch.mock.callCount(), 1)
  assert.match(collector.lastError!, /spool/)
  assert.deepEqual(rows(), [])
  failure.mock.restore()
  fetch.mock.mockImplementation(async () => Response.json([]))
  await poll()
  assert.deepEqual(rows(), ['first', 'retry'])
  assert.deepEqual(fs.readdirSync(spool), [])
})

test('shutdown flushes a failed spool write before the next poll so a restart recovers it', async (t) => {
  const { shutdown } = await import('../server/shutdown.ts')
  t.after(() => { supervisor.state = 'running' })
  const exit = t.mock.method(process, 'exit', () => {})
  t.mock.method(globalThis, 'fetch', async () => Response.json(attempts))
  const failure = t.mock.method(fs, 'writeFileSync', () => { throw new Error('disk full') })
  await poll()
  assert.match(collector.lastError!, /spool/)
  failure.mock.restore()
  await shutdown()
  assert.equal(exit.mock.callCount(), 1)
  const restart = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { startCollector } from './server/usage.ts'
    globalThis.setInterval = () => {}
    startCollector()
  `])
  assert.equal(restart.status, 0)
  assert.deepEqual(rows(), ['first', 'retry'])
})

test('stopping CPA waits for the current response and skips the next page of a full batch', async (t) => {
  const batch = Buffer.from(JSON.stringify(Array.from({ length: 500 }, (_, index) => ({ timestamp, execution_id: String(index) }))))
  let stream: ReadableStreamDefaultController<Uint8Array>
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      stream = controller
      controller.enqueue(batch.subarray(0, 8))
    },
  })))
  const kill = t.mock.fn()
  Object.assign(supervisor, { child: { kill }, exited: Promise.resolve() })
  t.after(() => Object.assign(supervisor, { child: undefined, exited: undefined, state: 'running' }))
  const running = poll()
  await new Promise(resolve => setImmediate(resolve))
  fetch.mock.mockImplementation(async () => Response.json([]))
  const stopping = supervisor.stop()
  await new Promise(resolve => setImmediate(resolve))
  const premature = kill.mock.callCount()
  stream!.enqueue(batch.subarray(8))
  stream!.close()
  await Promise.all([stopping, running])
  assert.equal(premature, 0)
  assert.equal(kill.mock.callCount(), 1)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(rows().length, 500)
})

test('a truncated array replays complete records but never a fragment or nested object', async (t) => {
  const raw = JSON.stringify([...attempts, { timestamp, execution_id: 'partial', nested: [{ timestamp, execution_id: 'nested' }] }])
  const prefix = JSON.stringify(attempts).slice(0, -1)
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const body of [prefix, raw.slice(0, -2)]) {
    clearUsage()
    let written = false
    fetch.mock.mockImplementation(async () => new Response(new ReadableStream({
      pull(controller) {
        if (written) throw new Error('interrupted')
        written = true
        controller.enqueue(Buffer.from(body))
      },
    })))
    await poll()
    fetch.mock.mockImplementation(async () => Response.json([]))
    await poll()
    await poll()
    assert.deepEqual(rows(), ['first', 'retry'])
    assert.match(collector.lastError!, /parse/)
    assert.equal(fs.readFileSync(path.join(spool, fs.readdirSync(spool)[0]), 'utf8'), body)
  }
})

test('a slow response has no short abort and legacy records dedupe without collapsing distinct attempts', async (t) => {
  const first = { timestamp, request_id: 'same', failed: true }
  const second = { timestamp, request_id: 'same', failed: false }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const timer = new AbortController()
    setTimeout(() => timer.abort(), ms)
    return timer.signal
  })
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const raw = JSON.stringify([first, second, { failed: true, request_id: 'same', timestamp }])
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('['))
        init.signal?.addEventListener('abort', () => controller.error(new Error('timeout')))
      },
      pull(controller) {
        t.mock.timers.tick(11_000)
        controller.enqueue(Buffer.from(raw.slice(1)))
        controller.close()
      },
    }))
  })
  await poll()
  assert.equal(collector.lastError, undefined)
  assert.equal(rows().length, 2)
})

test('an unreadable batch stays private and replayable without blocking later batches', async (t) => {
  const payloads = ['[invalid', JSON.stringify([attempts[0]]), '[]']
  t.mock.method(globalThis, 'fetch', async () => new Response(payloads.shift()))
  await poll()
  assert.match(collector.lastError!, /parse/)
  assert.doesNotMatch(collector.lastError!, /invalid/)
  await poll()
  assert.match(collector.lastError!, /parse/)
  assert.deepEqual(rows(), ['first'])
  const [file] = fs.readdirSync(spool)
  assert.equal(fs.readFileSync(path.join(spool, file), 'utf8'), '[invalid')
  fs.writeFileSync(path.join(spool, file), JSON.stringify(attempts))
  await poll()
  assert.equal(collector.lastError, undefined)
  assert.deepEqual(rows(), ['first', 'retry'])
  assert.deepEqual(fs.readdirSync(spool), [])
})

test('only a cluster of unmatched generation successes warns after grace, and late usage clears it', async (t) => {
  const now = new Date(2026, 11, 16, 14, 12, 50).getTime()
  t.mock.timers.enable({ apis: ['Date'], now })
  const line = (id: string, endpoint = '/v1/messages') =>
    `[2026-12-16 14:12:49] [${id}] [info ] [gin_logger.go:106] 200 | 2m3s | 127.0.0.1 | POST    "${endpoint}"`
  const lines = [line('12345670'), line('12345671'), line('12345672'), line('12345673'), line('12345674', '/v1/models')]
  t.mock.method(globalThis, 'fetch', async () => Response.json({ lines: lines.splice(0) }))
  const add = db.prepare('INSERT INTO requests (ts, request_id, failed, endpoint) VALUES (?, ?, 1, ?)')
  add.run(now - 124_000, 'long-12345670', 'POST /v1/messages')
  add.run(now - 400_000, 'old-12345671', 'POST /v1/messages')
  add.run(now - 1000, 'other-12345672', 'POST /v1/responses')
  await readLog()
  assert.equal(accessLog.lastError, undefined)
  assert.equal(accessLog.usageGap, 0)
  t.mock.timers.tick(61_000)
  await readLog()
  assert.equal(accessLog.usageGap, 3)
  add.run(now - 1000, 'late-12345673', 'POST /v1/messages')
  await readLog()
  assert.equal(accessLog.usageGap, 0)
  t.mock.timers.tick(3600_000)
  await readLog()
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usage_pending').get()?.n, 0)
})

test('Gemini streaming generation successes with a query string count toward gaps', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 16, 14, 15).getTime() })
  const lines = ['12345670', '12345671', '12345672'].map(id =>
    `[2026-12-16 14:12:49] [${id}] [info ] [gin_logger.go:106] 200 | 2m3s | 127.0.0.1 | POST    "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"`)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ lines }))
  await readLog()
  assert.equal(accessLog.usageGap, 3)
})

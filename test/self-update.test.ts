import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import zlib from 'node:zlib'

// paths are fixed when env.ts loads, so point the data dir at a scratch dir before importing.
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cpa-self-update-test-'))
process.env.CPA_CONSOLE_DATA = data
const { appDirs, commandIn, installNext, resetProgress, rollback, startRollback, startUpdate, swap, updateProgress, versionIn } = await import(
  '../server/self-update.ts'
)
const { launchdPlist, repointPlist, repointUnit, systemdUnit } = await import('../server/service.ts')
const { DOWN_MS, pollsDown } = await import('../src/lib/update-poll.ts')

const dirs = appDirs(data)
after(() => fs.rmSync(data, { recursive: true, force: true }))

const ASSET = 'cliproxyui-linux-x64.gz'
const script = (body: string) => `#!/bin/sh\n${body}\n`
const reports = (version: string) => script(`echo ${version}`)

/** A console binary in an app directory, as an update or service install leaves it. */
function fakeBinary(dir: string, version: string, body = reports(version)) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'cliproxyui'), body, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'version'), `${version}\n`)
}

/** An npm install of the console from before the binary, with the record of its Node an update leaves. */
function fakeNpm(dir: string, version: string, { node = process.execPath, broken = false } = {}) {
  const pkg = path.join(dir, 'node_modules/cliproxyui')
  fs.mkdirSync(path.join(pkg, 'dist-server'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'cliproxyui', version }))
  fs.writeFileSync(path.join(pkg, 'dist-server/cli.js'), broken ? 'throw new Error("boom")\n' : `console.log(${JSON.stringify(version)})\n`)
  if (node) fs.writeFileSync(path.join(dir, 'node'), `${node}\n`)
}

/** An edge release serving a binary, with SHA256SUMS listing `sum` for it (its own by default). */
function release(body: string, { sum, files = {} }: { sum?: string; files?: Record<string, Buffer> } = {}) {
  const gz = zlib.gzipSync(body)
  const sums = `${sum ?? crypto.createHash('sha256').update(gz).digest('hex')}  ${ASSET}\n`
  const all: Record<string, Buffer> = { SHA256SUMS: Buffer.from(sums), [ASSET]: gz, ...files }
  return async (name: string) => {
    if (!all[name]) throw new Error(`${name}: HTTP 404`)
    return all[name]
  }
}

const opts = (body = reports('0.1.0-edge.2'), r: Parameters<typeof release>[1] = {}) => ({ data, asset: ASSET, download: release(body, r) })

/** The service, as the repoint hook sees it: the command it was last pointed at. */
let pointed: string[] | undefined
const hooks = (restart = () => {}) => ({ repoint: (command: string[]) => void (pointed = command), restart })

beforeEach(() => {
  for (const d of Object.values(dirs)) fs.rmSync(d, { recursive: true, force: true })
  fakeBinary(dirs.app, '0.1.0-edge.1')
  pointed = undefined
  resetProgress()
})

describe('update', () => {
  test('downloads beside the running version, checks it, then swaps keeping the old one', async () => {
    assert.equal(await installNext(opts()), '0.1.0-edge.2')
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1', 'the running version is untouched until the swap')
    assert.equal(versionIn(dirs.next), '0.1.0-edge.2')
    assert.equal(fs.statSync(path.join(dirs.next, 'cliproxyui')).mode & 0o111, 0o111, 'executable')
    swap(data)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.2')
    assert.equal(versionIn(dirs.prev), '0.1.0-edge.1')
    assert.ok(!fs.existsSync(dirs.next))
  })

  test('the full update swaps, points the service at app, and restarts on the version it got', async () => {
    let restarted = false
    // The UI offered edge.2, but edge.3 was published since.
    startUpdate('0.1.0-edge.2', hooks(() => (restarted = true)), opts(reports('0.1.0-edge.3')))
    await waitFor(() => restarted || updateProgress()?.phase === 'failed')
    assert.equal(updateProgress()?.phase, 'restarting')
    assert.equal(updateProgress()?.version, '0.1.0-edge.3', 'Reconnecting waits for the version actually installed')
    assert.deepEqual(pointed, [path.join(dirs.app, 'cliproxyui')])
    assert.equal(versionIn(dirs.prev), '0.1.0-edge.1')
  })
})

describe('failure before the swap leaves the running version', () => {
  const cases: [string, ReturnType<typeof opts>, RegExp][] = [
    ['download fails', { data, asset: ASSET, download: async () => Promise.reject(new Error('HTTP 502')) }, /Could not download the console: HTTP 502/],
    ['checksum differs', opts(undefined, { sum: '0'.repeat(64) }), /does not match SHA256SUMS/],
    ['SHA256SUMS lists no binary for this system', { ...opts(), asset: 'cliproxyui-darwin-arm64.gz' }, /404|lists no/],
    ['does not start', opts(script('echo boom >&2; exit 1')), /does not start: boom/],
    ['reports no version', opts(script('echo nope')), /reports no version \("nope"\)/],
  ]
  for (const [name, o, error] of cases) {
    test(name, async () => {
      await assert.rejects(installNext(o), error)
      assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
      assert.ok(!fs.existsSync(dirs.next), 'app-next is cleaned up')
      assert.ok(!fs.existsSync(dirs.prev))
    })
  }

  test('a failed full update reports the error and does not restart', async () => {
    let restarted = false
    startUpdate('0.1.0-edge.2', hooks(() => (restarted = true)), opts(undefined, { sum: '0'.repeat(64) }))
    await waitFor(() => updateProgress()?.phase === 'failed')
    assert.match(updateProgress()?.error ?? '', /does not match SHA256SUMS/)
    assert.ok(!restarted && !pointed)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
  })

  test('a service that cannot be pointed at the new version keeps the old one', async () => {
    let restarted = false
    const repoint = () => {
      throw new Error('daemon-reload failed')
    }
    startUpdate('0.1.0-edge.2', { repoint, restart: () => (restarted = true) }, opts())
    await waitFor(() => updateProgress()?.phase === 'failed')
    assert.match(updateProgress()?.error ?? '', /Could not point the service at the new version: daemon-reload failed/)
    assert.ok(!restarted)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
    assert.ok(!fs.existsSync(dirs.swap))
  })
})

describe('an npm install moves onto the binary, and back', () => {
  beforeEach(() => {
    fs.rmSync(dirs.app, { recursive: true, force: true })
    fakeNpm(dirs.app, '0.1.0-nightly.54')
  })

  test('the update swaps in the binary, points the service at it, and keeps npm for a rollback', async () => {
    startUpdate('0.1.0-edge.2', hooks(), opts())
    await waitFor(() => updateProgress()?.phase === 'restarting' || updateProgress()?.phase === 'failed')
    assert.equal(updateProgress()?.phase, 'restarting')
    assert.deepEqual(pointed, [path.join(dirs.app, 'cliproxyui')])
    assert.equal(versionIn(dirs.prev), '0.1.0-nightly.54')
    assert.deepEqual(commandIn(dirs.prev, dirs.app), [process.execPath, path.join(dirs.app, 'node_modules/cliproxyui/dist-server/cli.js')])
  })

  test('a rollback to npm points the service back at its Node', async () => {
    await installNext(opts())
    swap(data)
    assert.equal(await rollback(hooks().repoint, opts()), '0.1.0-nightly.54')
    assert.deepEqual(pointed, [process.execPath, path.join(dirs.app, 'node_modules/cliproxyui/dist-server/cli.js')])
    assert.equal(versionIn(dirs.prev), '0.1.0-edge.2')
    // And forward again, as the npm console's Roll back does.
    assert.equal(await rollback(hooks().repoint, opts()), '0.1.0-edge.2')
    assert.deepEqual(pointed, [path.join(dirs.app, 'cliproxyui')])
  })

  test('the last npm build rolls back to an npm install without the record of its Node, on its own Node', async () => {
    fakeNpm(dirs.prev, '0.1.0-nightly.50', { node: '' })
    assert.equal(await rollback(hooks().repoint, opts()), '0.1.0-nightly.50')
    assert.deepEqual(pointed, [process.execPath, path.join(dirs.app, 'node_modules/cliproxyui/dist-server/cli.js')])
  })
})

describe('rollback', () => {
  test('restores app-prev and keeps the newer one, so it can be undone', async () => {
    await installNext(opts())
    swap(data)
    assert.equal(await rollback(hooks().repoint, opts()), '0.1.0-edge.1')
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
    assert.equal(versionIn(dirs.prev), '0.1.0-edge.2')
    assert.ok(!fs.existsSync(dirs.swap))
    assert.equal(await rollback(hooks().repoint, opts()), '0.1.0-edge.2')
    assert.equal(versionIn(dirs.app), '0.1.0-edge.2')
  })

  test('refuses without a previous version', async () => {
    await assert.rejects(rollback(hooks().repoint, opts()), /no previous version/)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
  })

  test('refuses a previous version that no longer starts', async () => {
    fakeNpm(dirs.prev, '0.1.0-nightly.50', { broken: true })
    await assert.rejects(rollback(hooks().repoint, opts()), /does not start/)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
    assert.equal(versionIn(dirs.prev), '0.1.0-nightly.50')
  })

  test('undoes itself when the service cannot be pointed back', async () => {
    fakeNpm(dirs.prev, '0.1.0-nightly.50')
    const repoint = () => {
      throw new Error('no unit')
    }
    await assert.rejects(rollback(repoint, opts()), /no unit/)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.1')
    assert.equal(versionIn(dirs.prev), '0.1.0-nightly.50')
  })

  test('refuses a rollback or an update while a rollback checks app-prev', async () => {
    fakeBinary(dirs.prev, '0.1.0-edge.0')
    let restarts = 0
    const first = startRollback(hooks(() => restarts++), opts())
    // The first is still running app-prev's --version.
    await assert.rejects(startRollback(hooks(() => restarts++), opts()), /already in progress/)
    assert.throws(() => startUpdate('0.1.0-edge.2', hooks(() => restarts++), opts()), /already in progress/)
    assert.equal((await first).phase, 'restarting')
    assert.equal(restarts, 1)
    assert.equal(versionIn(dirs.app), '0.1.0-edge.0')
    assert.equal(versionIn(dirs.prev), '0.1.0-edge.1')
  })
})

describe('service', () => {
  const bin = ['/home/me/.cpa-console/app/cliproxyui']
  const npm = ['/opt/node/bin/node', '/home/me/.cpa-console/app/node_modules/cliproxyui/dist-server/cli.js']

  test('a systemd unit is repointed in place, keeping edits made to it', () => {
    const unit = systemdUnit(npm).replace('Restart=on-failure', 'Restart=on-failure\nEnvironment=GITHUB_TOKEN=x')
    const next = repointUnit(unit, bin)
    assert.match(next, /^ExecStart=\/home\/me\/\.cpa-console\/app\/cliproxyui start --no-open$/m)
    assert.match(next, /^Environment=GITHUB_TOKEN=x$/m)
    assert.equal(next.split('\n').length, unit.split('\n').length)
    assert.equal(repointUnit(next, bin), next, 'unchanged when already pointed there')
  })

  test('a path with a space is quoted for systemd', () => {
    assert.match(systemdUnit(['/Users/a b/app/cliproxyui']), /^ExecStart="\/Users\/a b\/app\/cliproxyui" start --no-open$/m)
  })

  test('a launchd plist is repointed in place', () => {
    const plist = launchdPlist(npm)
    const next = repointPlist(plist, bin)
    assert.match(next, /<array>\s*<string>\/home\/me\/\.cpa-console\/app\/cliproxyui<\/string>\s*<string>start<\/string>\s*<string>--no-open<\/string>\s*<\/array>/)
    assert.ok(!next.includes('/opt/node'))
    assert.equal(repointPlist(next, bin), next)
  })
})

describe('the update dialog takes failing polls as the restart', () => {
  test('after installing or verifying, once they fail for a while', () => {
    assert.equal(pollsDown('installing', true, DOWN_MS, 0), true)
    assert.equal(pollsDown('verifying', true, DOWN_MS, 0), true)
  })

  test('not on a single failed poll', () => {
    assert.equal(pollsDown('installing', true, 1000, 0), false)
    assert.equal(pollsDown('verifying', true, 1000, 0), false)
  })

  test('not once a poll answers again', () => {
    assert.equal(pollsDown('installing', false, DOWN_MS, 0), false)
  })

  test('not after the update failed or before one ran', () => {
    assert.equal(pollsDown('failed', true, DOWN_MS, 0), false)
    assert.equal(pollsDown(undefined, true, DOWN_MS, 0), false)
  })
})

async function waitFor(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10))
}

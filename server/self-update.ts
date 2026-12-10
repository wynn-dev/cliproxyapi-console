import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { EDGE_URL, PACKAGE, env, paths } from './env.ts'
import { inBinary, root } from './version.ts'

/**
 * Updates the console installed as a service from its own UI. The service runs the binary in <data>/app
 * (see service.ts). A new build is downloaded beside it into <data>/app-next, checked against the edge
 * release's SHA256SUMS and run with `--version`, so a failed download or check leaves the running
 * version untouched. Only then are the directories swapped, keeping the old one as <data>/app-prev for
 * a rollback, and the console exits non-zero so the service manager starts it again on the new version.
 *
 * An app directory holds either the binary (`cliproxyui`, with its version in `version`) or, from
 * before the console shipped as a binary, an npm install (node_modules/cliproxyui) with the Node that
 * ran it in `node`. Moving between the two points the service at the other one (`repoint`), so an npm
 * install updates onto the binary in place, and rolls back to npm the same way.
 */

const run = promisify(execFile)

export interface UpdateProgress {
  version: string
  phase: 'installing' | 'verifying' | 'restarting' | 'failed'
  startedAt: number
  error?: string
}

export interface Options {
  /** The data directory holding app, app-next and app-prev. */
  data?: string
  /** Downloads a file of the edge release. */
  download?: (name: string) => Promise<Buffer>
  /** The binary for this system in the edge release. */
  asset?: string
  onPhase?: (phase: 'installing' | 'verifying') => void
}

export interface Hooks {
  /** Points the service at the console in an app directory, if it runs something else. */
  repoint: (command: string[]) => void
  /** Restarts the console, now that app holds the version to run. */
  restart: () => void
}

export const BIN = 'cliproxyui'

export const appDirs = (data = paths.data) => ({
  app: path.join(data, 'app'),
  next: path.join(data, 'app-next'),
  prev: path.join(data, 'app-prev'),
  swap: path.join(data, 'app-swap'),
})

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v)

/** The release asset with the binary for a system, or undefined where none is built. */
export function assetFor(platform: string = process.platform, arch: string = process.arch) {
  if ((platform !== 'linux' && platform !== 'darwin') || (arch !== 'x64' && arch !== 'arm64')) return undefined
  return `${BIN}-${platform}-${arch}.gz`
}

const npmCli = (dir: string) => path.join(dir, 'node_modules', PACKAGE, 'dist-server/cli.js')

/**
 * How to run the console in an app directory, as installed at `at`: the binary, or Node with the npm
 * install's entry point. Undefined when the directory holds neither, or an npm install without the
 * record of its Node (`node`) that the binary can't run. An npm console runs one without it on its own
 * Node, as npm builds updated each other before the binary: so the last npm build can still roll back
 * to the one it replaced.
 */
export function commandIn(dir: string, at = dir): string[] | undefined {
  if (fs.existsSync(path.join(dir, BIN))) return [path.join(at, BIN)]
  if (!fs.existsSync(npmCli(dir))) return undefined
  const node = read(path.join(dir, 'node')) ?? (inBinary ? undefined : process.execPath)
  return node ? [node, npmCli(at)] : undefined
}

function read(file: string) {
  try {
    return fs.readFileSync(file, 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

/** The version installed in an app directory, if one is. */
export function versionIn(dir: string) {
  if (fs.existsSync(path.join(dir, BIN))) return read(path.join(dir, 'version'))
  try {
    return (JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', PACKAGE, 'package.json'), 'utf8')) as { version: string }).version
  } catch {
    return undefined
  }
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

/** Whether this process is the console the service runs from <data>/app: its binary, or its npm install. */
function runsFromApp() {
  const { app } = appDirs()
  return inBinary ? real(process.execPath) === real(path.join(app, BIN)) : real(root) === real(path.join(app, 'node_modules', PACKAGE))
}

/** Why the console can't update itself from the UI, or undefined when it can. */
export function unsupportedReason() {
  if (env.updateDisabled) return 'In-UI updates are turned off (CPA_CONSOLE_DISABLE_UPDATE).'
  if (!env.service) return 'The console is not running as a service.'
  if (!runsFromApp()) return 'The console is not running from its service install.'
  if (!assetFor()) return `There is no console build for ${process.platform}/${process.arch}.`
  return undefined
}

async function fetchEdge(name: string) {
  // no-store and no-cache: a check right after a release is published must see it, not a cached copy.
  const res = await fetch(`${EDGE_URL}/${name}`, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(5 * 60_000) })
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

/** The version of the newest edge build. */
export async function latestEdge(download = fetchEdge) {
  const version = String(await download('VERSION')).trim()
  if (!isVersion(version)) throw new Error(`The edge release names no version (${JSON.stringify(String(version).slice(0, 40))})`)
  return version
}

/** The last lines a failed command wrote, for an error message that says what went wrong. */
function failure(what: string, err: unknown) {
  const e = err as Error & { stderr?: string; killed?: boolean }
  // Without stack frames and Node's own version line, which say nothing about the cause.
  const lines = e.stderr?.split('\n').filter((l) => l.trim() && !/^\s+at /.test(l) && !/^Node\.js v/.test(l))
  const detail = e.killed ? 'timed out' : lines?.slice(-5).join('\n') || e.message
  return new Error(`${what}: ${detail}`)
}

/** Runs a console with `--version`, and returns what it reports. */
async function reportedVersion(command: string[], what: string) {
  let out: string
  try {
    out = (await run(command[0], [...command.slice(1), '--version'], { timeout: 30_000 })).stdout.trim()
  } catch (err) {
    throw failure(`${what} does not start`, err)
  }
  if (!isVersion(out)) throw new Error(`${what} reports no version ("${String(out).slice(0, 80)}")`)
  return out
}

/** Checks that `data` is the file SHA256SUMS lists for `name`. */
export function checkSum(sums: string, name: string, data: Buffer) {
  const expected = sums
    .split('\n')
    .map((l) => l.trim().split(/\s+\*?/))
    .find(([, file]) => file === name)?.[0]
  if (!expected) throw new Error(`SHA256SUMS lists no ${name}`)
  const actual = crypto.createHash('sha256').update(data).digest('hex')
  // A rolling release is replaced file by file, so a download during a publish can mix two builds.
  if (actual !== expected) throw new Error(`${name} does not match SHA256SUMS (a new build may be publishing; try again in a minute)`)
}

/**
 * Downloads the edge binary into app-next, checks it against SHA256SUMS and that it starts, and returns
 * the version it reports. On any failure app-next is removed and app is untouched.
 */
export async function installNext(opts: Options = {}) {
  const asset = opts.asset ?? assetFor()
  if (!asset) throw new Error(`There is no console build for ${process.platform}/${process.arch}`)
  const download = opts.download ?? fetchEdge
  const { next } = appDirs(opts.data)
  fs.rmSync(next, { recursive: true, force: true })
  try {
    opts.onPhase?.('installing')
    let sums: Buffer, gz: Buffer
    try {
      ;[sums, gz] = await Promise.all([download('SHA256SUMS'), download(asset)])
    } catch (err) {
      throw new Error(`Could not download the console: ${(err as Error).message}`)
    }
    checkSum(String(sums), asset, gz)
    fs.mkdirSync(next, { recursive: true })
    const bin = path.join(next, BIN)
    fs.writeFileSync(bin, zlib.gunzipSync(gz), { mode: 0o755 })
    opts.onPhase?.('verifying')
    const version = await reportedVersion([bin], 'The downloaded console')
    fs.writeFileSync(path.join(next, 'version'), `${version}\n`)
    return version
  } catch (err) {
    fs.rmSync(next, { recursive: true, force: true })
    throw err
  }
}

/** Moves app-next into place, keeping the current app as app-prev. Restores app if the move fails. */
export function swap(data?: string) {
  const { app, next, prev } = appDirs(data)
  if (!fs.existsSync(next)) throw new Error('Nothing installed to switch to')
  fs.rmSync(prev, { recursive: true, force: true })
  fs.renameSync(app, prev)
  try {
    fs.renameSync(next, app)
  } catch (err) {
    fs.renameSync(prev, app)
    throw err
  }
}

/** Switches app and app-prev back, as after a swap. */
function swapBack(data?: string) {
  const { app, prev, swap } = appDirs(data)
  fs.rmSync(swap, { recursive: true, force: true })
  fs.renameSync(app, swap)
  try {
    fs.renameSync(prev, app)
  } catch (err) {
    fs.renameSync(swap, app)
    throw err
  }
  fs.renameSync(swap, prev)
}

/**
 * Points the service at app, now holding `version`. When that fails, the swap is undone, so the
 * service keeps starting the version it ran.
 */
function repointOrUndo(repoint: Hooks['repoint'], data?: string) {
  const { app } = appDirs(data)
  try {
    repoint(commandIn(app)!)
  } catch (err) {
    swapBack(data)
    throw new Error(`Could not point the service at the new version: ${(err as Error).message}`)
  }
}

/**
 * Switches app and app-prev, after checking app-prev still runs. Swapping rather than deleting keeps
 * the rollback itself undoable. Returns the version now in app.
 */
export async function rollback(repoint: Hooks['repoint'], opts: Options = {}) {
  const { prev } = appDirs(opts.data)
  const version = versionIn(prev)
  const command = commandIn(prev)
  if (!version || !command) throw new Error('There is no previous version to roll back to')
  const reported = await reportedVersion(command, version)
  if (reported !== version) throw new Error(`${version} reports its version as "${reported}"`)
  swapBack(opts.data)
  repointOrUndo(repoint, opts.data)
  return version
}

// --- The update the running console is doing ----------------------------------------------------

let progress: UpdateProgress | undefined

export const updateProgress = () => progress

/** Forgets the last update, as a restart does. */
export const resetProgress = () => void (progress = undefined)

/** A rollback checking app-prev starts, before it reports progress. */
let rollingBack = false

const busy = () => rollingBack || (progress && progress.phase !== 'failed')

/**
 * Starts installing the newest edge build in the background (`version` is what the UI offered; the
 * release may have moved on since); `hooks.restart` runs once it is in place. Progress and any error are
 * reported by updateProgress().
 */
export function startUpdate(version: string, hooks: Hooks, opts: Options = {}) {
  if (busy()) throw new Error('An update is already in progress')
  const p: UpdateProgress = { version, phase: 'installing', startedAt: Date.now() }
  progress = p
  void (async () => {
    try {
      p.version = await installNext({ ...opts, onPhase: (phase) => (p.phase = phase) })
      // An npm install keeps the Node it ran on, so a rollback can start it again.
      if (!inBinary) fs.writeFileSync(path.join(appDirs(opts.data).app, 'node'), `${process.execPath}\n`)
      swap(opts.data)
      repointOrUndo(hooks.repoint, opts.data)
      p.phase = 'restarting'
      console.log(`Updated the console to ${p.version}; restarting.`)
      hooks.restart()
    } catch (err) {
      p.phase = 'failed'
      p.error = (err as Error).message
      console.error(`Console update to ${p.version} failed: ${p.error}`)
    }
  })()
  return p
}

/** Rolls back to app-prev, then restarts. */
export async function startRollback(hooks: Hooks, opts: Options = {}) {
  if (busy()) throw new Error('An update is already in progress')
  // Busy while app-prev is checked, so another rollback or an update can't move the directories meanwhile.
  rollingBack = true
  let version: string
  try {
    version = await rollback(hooks.repoint, opts)
  } finally {
    rollingBack = false
  }
  progress = { version, phase: 'restarting', startedAt: Date.now() }
  console.log(`Rolled the console back to ${version}; restarting.`)
  hooks.restart()
  return progress
}

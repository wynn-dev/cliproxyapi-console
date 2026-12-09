import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { env, paths } from './env.ts'
import { BIN, appDirs, commandIn, installNext, rollback } from './self-update.ts'
import { consoleUrls } from './urls.ts'
import { VERSION, inBinary } from './version.ts'

/** Installs the console as a background service: systemd on Linux, launchd on macOS. */

const NAME = 'cpa-console'
const LABEL = 'com.github.wynn-dev.cliproxyapi-console'

const run = (cmd: string, args: string[], quiet = false) => execFileSync(cmd, args, { stdio: quiet ? 'ignore' : 'inherit' })

const isRoot = () => process.getuid?.() === 0
const systemctl = (...args: string[]) => run('systemctl', isRoot() ? args : ['--user', ...args])
const unitPath = () =>
  isRoot() ? `/etc/systemd/system/${NAME}.service` : path.join(os.homedir(), '.config/systemd/user', `${NAME}.service`)
const plistPath = () => path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`)
const launchdTarget = () => `gui/${process.getuid?.()}`

/**
 * The service runs its own copy of the binary in <data>/app, which in-UI updates replace (see
 * self-update.ts): this binary, or, run from a source checkout or the old npm package, the newest edge
 * build.
 */
async function installApp() {
  const { app, next, prev } = appDirs()
  fs.rmSync(next, { recursive: true, force: true })
  if (inBinary) {
    console.log(`  Copying cliproxyui ${VERSION} into the data directory…`)
    fs.mkdirSync(next, { recursive: true })
    fs.copyFileSync(process.execPath, path.join(next, BIN))
    fs.chmodSync(path.join(next, BIN), 0o755)
    fs.writeFileSync(path.join(next, 'version'), `${VERSION}\n`)
  } else {
    console.log('  Downloading the latest edge build into the data directory…')
    console.log(`  Installed ${await installNext()}.`)
  }
  fs.rmSync(app, { recursive: true, force: true })
  // A version kept by an earlier in-UI update is not the one this install replaces, so Roll back must not offer it.
  fs.rmSync(prev, { recursive: true, force: true })
  fs.renameSync(next, app)
  return commandIn(app)!
}

function environment(): Record<string, string> {
  const vars: Record<string, string> = { CPA_CONSOLE_DATA: paths.data, PORT: String(env.port), HOST: env.host, CPA_CONSOLE_SERVICE: '1' }
  // Carried into the service, so `CPA_CONSOLE_DISABLE_UPDATE=1 cliproxyui service install` keeps it off.
  if (env.updateDisabled) vars.CPA_CONSOLE_DISABLE_UPDATE = '1'
  if (process.env.CPA_CONSOLE_DOWNLOAD_URL) vars.CPA_CONSOLE_DOWNLOAD_URL = process.env.CPA_CONSOLE_DOWNLOAD_URL
  return vars
}

/** systemd splits ExecStart on spaces, so a path with one is quoted. */
const execStart = (command: string[]) =>
  `ExecStart=${[...command, 'start', '--no-open'].map((a) => (/[\s"\\]/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a)).join(' ')}`

export function systemdUnit(command: string[]) {
  const vars = Object.entries(environment())
    .map(([k, v]) => `Environment=${k}=${v}`)
    .join('\n')
  return `[Unit]
Description=CPA Console (CLIProxyAPI)
After=network-online.target
Wants=network-online.target

[Service]
${execStart(command)}
${vars}
Restart=on-failure
RestartSec=3
# Let the console stop CLIProxyAPI itself before anything is killed.
KillMode=mixed
TimeoutStopSec=20

[Install]
WantedBy=${isRoot() ? 'multi-user.target' : 'default.target'}
`
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

const programArguments = (command: string[]) =>
  `<key>ProgramArguments</key>
  <array>
${[...command, 'start', '--no-open'].map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>`

export function launchdPlist(command: string[]) {
  const vars = Object.entries(environment())
    .map(([k, v]) => `    <key>${k}</key><string>${esc(v)}</string>`)
    .join('\n')
  const log = esc(path.join(paths.data, 'console.log'))
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  ${programArguments(command)}
  <key>EnvironmentVariables</key>
  <dict>
${vars}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`
}

/** A systemd unit running `command` instead, everything else (and any edits made to it) kept. */
export const repointUnit = (unit: string, command: string[]) => unit.replace(/^ExecStart=.*$/m, () => execStart(command))

/** A launchd plist running `command` instead, everything else kept. */
export const repointPlist = (plist: string, command: string[]) =>
  plist.replace(/<key>ProgramArguments<\/key>\s*<array>[\s\S]*?<\/array>/, () => programArguments(command))

/**
 * Points the installed service at `command`, for an update or rollback that moves between the binary
 * and an npm install. Nothing changes when it already runs it. systemd starts the new command on the
 * console's restart; launchd only reads a plist when it is loaded, so the job is reloaded from outside
 * once the console is down.
 */
export function repointService(command: string[]) {
  assertSupported()
  if (process.platform === 'linux') {
    const unit = fs.readFileSync(unitPath(), 'utf8')
    const next = repointUnit(unit, command)
    if (next === unit) return
    fs.writeFileSync(unitPath(), next)
    systemctl('daemon-reload')
  } else {
    const plist = fs.readFileSync(plistPath(), 'utf8')
    const next = repointPlist(plist, command)
    if (next === plist) return
    fs.writeFileSync(plistPath(), next)
    // Its own session, so launchd stopping the console does not stop this too.
    spawn('/bin/sh', ['-c', `sleep 2; launchctl bootout "$1/$2"; launchctl bootstrap "$1" "$3"`, 'sh', launchdTarget(), LABEL, plistPath()], {
      detached: true,
      stdio: 'ignore',
    }).unref()
  }
}

function assertSupported() {
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new Error('Service install supports Linux (systemd) and macOS (launchd). On other systems, run `cliproxyui start` with your own supervisor.')
  }
}

export async function installService() {
  assertSupported()
  uninstallService(true)
  fs.mkdirSync(paths.data, { recursive: true })
  const command = await installApp()

  if (process.platform === 'linux') {
    fs.mkdirSync(path.dirname(unitPath()), { recursive: true })
    fs.writeFileSync(unitPath(), systemdUnit(command))
    systemctl('daemon-reload')
    systemctl('enable', '--now', NAME)
    if (!isRoot()) {
      // Keep user services running after logout and start them at boot.
      try {
        run('loginctl', ['enable-linger', os.userInfo().username], true)
      } catch {
        console.warn(`Could not enable lingering. Run \`sudo loginctl enable-linger ${os.userInfo().username}\` so the service starts at boot.`)
      }
    }
  } else {
    fs.mkdirSync(path.dirname(plistPath()), { recursive: true })
    fs.writeFileSync(plistPath(), launchdPlist(command))
    run('launchctl', ['bootstrap', launchdTarget(), plistPath()])
  }

  console.log(`\n  Installed ${NAME} as a ${process.platform === 'linux' ? 'systemd' : 'launchd'} service.`)
  await printWhenReady()
}

export function uninstallService(quiet = false) {
  assertSupported()
  if (process.platform === 'linux') {
    if (!fs.existsSync(unitPath())) return quiet || console.log('Service is not installed.')
    try {
      systemctl('disable', '--now', NAME)
    } catch {
      /* already stopped */
    }
    fs.rmSync(unitPath())
    systemctl('daemon-reload')
  } else {
    if (!fs.existsSync(plistPath())) return quiet || console.log('Service is not installed.')
    try {
      run('launchctl', ['bootout', `${launchdTarget()}/${LABEL}`], true)
    } catch {
      /* not loaded */
    }
    fs.rmSync(plistPath())
  }
  if (!quiet) console.log(`Removed the ${NAME} service. Your data in ${paths.data} was kept.`)
}

const installed = () => fs.existsSync(process.platform === 'linux' ? unitPath() : plistPath())

/** Switches the service back to the console version it ran before its last update, and restarts it. */
export async function rollbackService() {
  assertSupported()
  const version = await rollback((command) => installed() && repointService(command))
  console.log(`  Switched the service's install to ${version}.`)
  if (!installed()) return console.log('  The service is not installed, so nothing was restarted.')
  if (process.platform === 'linux') systemctl('restart', NAME)
  else run('launchctl', ['kickstart', '-k', `${launchdTarget()}/${LABEL}`])
  console.log(`  Restarted ${NAME}.`)
  await printWhenReady()
}

export function serviceStatus() {
  assertSupported()
  try {
    if (process.platform === 'linux') systemctl('status', NAME, '--no-pager')
    else run('launchctl', ['print', `${launchdTarget()}/${LABEL}`])
  } catch {
    process.exitCode = 1
  }
}

async function printWhenReady() {
  const base = `http://127.0.0.1:${env.port}`
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${base}/console/api/state`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) {
        let token = ''
        try {
          token = fs.readFileSync(path.join(paths.data, 'setup-token'), 'utf8').trim()
        } catch {
          /* already set up */
        }
        console.log(`  Running at:\n`)
        for (const url of consoleUrls(env.port)) console.log(`    ${url}${token ? `/setup?token=${token}` : ''}`)
        console.log()
        return
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.warn(`  The service did not respond on port ${env.port} yet. Check \`cliproxyui service status\`.`)
}

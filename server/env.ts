import os from 'node:os'
import path from 'node:path'
import { root } from './version.ts'

export const defaults = { data: path.join(os.homedir(), '.cpa-console'), host: '0.0.0.0', port: 8320 }

const data = path.resolve(process.env.CPA_CONSOLE_DATA ?? defaults.data)

export const paths = {
  root,
  data,
  dist: path.join(root, 'dist'),
  bin: path.join(data, 'bin'),
  config: path.join(data, 'config.yaml'),
  auths: path.join(data, 'auths'),
  state: path.join(data, 'console.json'),
  usageDb: path.join(data, 'usage.db'),
  /** The merged model catalog the console points CPA's models.catalog at (mythos.ts). */
  catalog: path.join(data, 'models.json'),
}

export const env = {
  host: process.env.HOST ?? defaults.host,
  port: Number(process.env.PORT ?? defaults.port),
  /** Days of request and limit history to keep; unset or 0 keeps it forever. */
  usageRetentionDays: Number(process.env.USAGE_RETENTION_DAYS ?? 0),
  /** Behind a reverse proxy: rate-limit by the X-Forwarded-For client address instead of the socket. */
  trustProxy: ['1', 'true'].includes(process.env.TRUST_PROXY ?? ''),
  githubToken: process.env.GITHUB_TOKEN?.trim() || undefined,
  dev: process.env.NODE_ENV === 'development',
  /** Set by `service install`, so the UI can tell how this console is updated. */
  service: process.env.CPA_CONSOLE_SERVICE === '1',
  /** Turns off updating the console from its UI: the button is hidden and the endpoints refuse. */
  updateDisabled: ['1', 'true'].includes(process.env.CPA_CONSOLE_DISABLE_UPDATE ?? ''),
  /** Where the merged catalog's base comes from instead of CPA's official models.json (comma-separated, tried in order). */
  modelsUrls: process.env.CPA_CONSOLE_MODELS_URL?.split(',').map((u) => u.trim()).filter(Boolean),
}

export const CPA_REPO = 'router-for-me/CLIProxyAPI'
/** The console's own repo, whose rolling `edge` release carries the binaries. */
export const REPO = 'wynn-dev/cliproxyapi-console'
/** Where updates come from; CPA_CONSOLE_DOWNLOAD_URL replaces it, for a mirror. */
export const EDGE_URL = process.env.CPA_CONSOLE_DOWNLOAD_URL?.replace(/\/+$/, '') || `https://github.com/${REPO}/releases/download/edge`
/** Serves this repo's install.sh to curl and wget, and sends browsers to the repo. */
export const INSTALL_URL = 'https://cliproxyui.weish.me'
/** The npm package the console shipped as before the binary; installs from then still run from it. */
export const PACKAGE = 'cliproxyui'

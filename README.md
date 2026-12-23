# CPA Console

A self-contained web console for [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). One command downloads
CPA, runs it as a supervised process and gives you a polished UI to manage it. You don't install CPA separately.

- **Process management**: installs the latest CPA release for your platform (checksum-verified), restarts it if it
  crashes or stops answering, and updates it in one click. `/console/health` is there for uptime monitors.
- **Usage analytics**: CPA only keeps per-request usage for a few minutes. The console drains it continuously into
  SQLite, so you get history by model, credential, client key and provider, with tokens, latency, failures, requests
  turned away before reaching an account, and what the traffic would have cost at API prices.
- **Accounts at a glance**: every Claude and Codex account with its 5-hour, weekly and Fable limits, how much of each is left
  and when it resets, plus each provider's weekly limit and Claude's Fable limit added up across accounts. A reserve (5% by default) turns an account off before its limit runs out and back on when it resets,
  so people who use the account directly keep some room. Accounts that start billing paid extra usage are held too, and
  signed-out accounts are taken out of rotation until you sign them in again. A Claude account's panel says whether its
  once-a-week reset of the 5-hour limit is left and how many Fable resets it has, and lets you use them. **Gauges** on
  the Overview picks which limits it shows (for all browsers); account panels still show every limit.
- **Smart account order**: with fill first, among accounts of the same priority, the one whose weekly limit resets soonest is used first, and
  accounts close to their reserve stop taking new conversations while ongoing ones keep their prompt cache.
- **Wrapped**: each month, or all time, as images to post (tokens, models, value at API prices, weekly rhythm, the month
  before, conversations and your GitHub contributions), in a choice of looks and sized for X, feeds or stories. They also
  play full screen as a story.
- **Insights**: when each pool will reach its reserve at the current pace, which conversations lost their prompt cache
  and why, and a plain summary of the last 7 days.
- **Credentials**: Claude, Codex and Gemini (Antigravity) sign-in, file uploads, enable/disable, cooldowns, per-credential traffic and bulk actions.
- **API providers & client keys**: structured editors instead of raw YAML. Each upstream API key shows its spend at API
  prices, its rate limits and, once you enter your balance, the credits it has left. It is flagged when the provider
  says it is out of credits.
- **API key fallback**: mark a Claude or Codex API key group as a fallback and it only takes traffic while none of that
  provider's accounts can (all held back, cooling down or signed out). It leaves rotation a minute after an account is
  back, so conversations move back to the account instead of staying on the billed key.
- **Limits and usage for agents over MCP**: coding agents connected through CPA can check remaining account and pool
  limits and inspect token usage, cache efficiency, sessions, cache breaks, and API-equivalent costs through a read-only
  MCP server on the console (see [Agents: limits and usage over MCP](#agents-limits-and-usage-over-mcp)).
- **Settings**: documented forms for routing, retries, networking and logging, plus a YAML editor with diff review.
- **Logs**: live log tail, CPA process output, and request and error logs.

## Preview

![Overview: CPA status, the run-out forecast, accounts available and each account's limits](docs/screenshots/overview.png)

<table>
  <tr>
    <td width="50%"><a href="docs/screenshots/account-panel.png"><img src="docs/screenshots/account-panel.png" alt="Account panel"></a><br>An account's panel: why it is held back, its limits and its last 24 hours.</td>
    <td width="50%"><a href="docs/screenshots/usage.png"><img src="docs/screenshots/usage.png" alt="Usage page"></a><br>Usage: requests, tokens, latency and value at API prices, by model, account and client key.</td>
  </tr>
  <tr>
    <td><a href="docs/screenshots/insights.png"><img src="docs/screenshots/insights.png" alt="Insights page"></a><br>Insights: when the pool runs out, conversations that lost their prompt cache, and the last 7 days.</td>
    <td><a href="docs/screenshots/settings-routing.png"><img src="docs/screenshots/settings-routing.png" alt="Routing settings"></a><br>Settings → Routing: strategy, sticky sessions, the account reserve and smart account order.</td>
  </tr>
  <tr>
    <td><a href="docs/screenshots/overview-dark.png"><img src="docs/screenshots/overview-dark.png" alt="Overview in dark mode"></a><br>Dark mode.</td>
    <td><a href="docs/screenshots/overview-phone.png"><img src="docs/screenshots/overview-phone.png" alt="Overview on a phone" width="260"></a><br>On a phone.</td>
  </tr>
</table>

The screenshots show a demo setup with made-up accounts and traffic.

## Quick start

```sh
curl -fsSL https://raw.githubusercontent.com/wynn-dev/cliproxyapi-console/main/install.sh | sh
cliproxyui
```

The first line installs `cliproxyui`, a single binary for Linux and macOS (x64 and arm64) with nothing else to install,
into `~/.local/bin` (no sudo; `CPA_CONSOLE_INSTALL_DIR` picks another directory). It downloads the newest build from
the [edge release](https://github.com/wynn-dev/cliproxyapi-console/releases/tag/edge) and checks it against the
release's `SHA256SUMS`. The second starts the console.

The console prints a setup link (and opens it if it can). Open it and pick the proxy port. The management key is
pre-generated, so save it, then click **Start CLIProxyAPI**. CPA is already downloading in the background while you
fill in the form.

Clients then connect straight to CPA, e.g. `http://<server>:8317/v1`, using the client key shown on the Overview page.
The Connect page has ready-to-run setup for Claude Code, Codex, the Antigravity CLI and other clients, with the address and key of your choice
filled in, and checks from your browser that both work. For Codex it gives one command that adds the proxy to
`~/.codex/config.toml` and keeps your other settings, so plain `codex` uses it; removing the `model_provider` line goes
back to your ChatGPT account.

### Gemini subscriptions

Gemini subscriptions sign in through CLIProxyAPI's Antigravity provider (**Credentials → Add → Antigravity**). All of
their traffic goes out through CLIProxyAPI as the Antigravity app. The console never sends a request to Google itself,
and offers no Gemini CLI or Gemini API key sign-in for subscriptions.

Antigravity accounts show their quota when the official Antigravity CLI (`agy`) is installed on the console's machine
(on `PATH` or in `~/.local/bin`; `CPA_CONSOLE_AGY` names another place). CLIProxyAPI learns nothing about their quota,
so every 5 minutes the console runs `agy usage --json` for each account, the CLI's own command, and shows its 5-hour and
weekly limits for Gemini models, and for the other model groups it reports. The console still sends nothing to Google
itself. agy reports the account it is signed in to, so each account gets an agy home of its own in the console's data
folder (`agy/`) holding the account's current access token, and runs without the system keychain so it never falls
back to your own agy login. agy is never given the refresh token, so it can't refresh or rotate CLIProxyAPI's sign-in;
while the access token has expired, the console waits for CLIProxyAPI to refresh it. Linux only: on macOS and Windows
agy keeps its sign-in in the keychain.

There is no reserve for these accounts and their limits aren't added up. When a model runs out, CLIProxyAPI cools it
down on that account and moves on, as long as cooldowns are on (**Settings → Routing → Disable cooldowns** off, the
default, with no provider or credential turning them off); with cooldowns off it keeps sending to the used-up account.
Signed-out accounts are taken out of rotation like Claude and Codex ones. Smart account order, the run-out forecast and
API key fallback cover Claude and Codex only.

Their traffic shows in Usage like any other account's. Claude models served through Antigravity get their API price;
Gemini models have none in the console yet. Clients reach Gemini models at the usual addresses; Connect → Other
clients has a Gemini-format request too.

### Agents: limits and usage over MCP

The console serves a read-only MCP server at `http://<console-host>:8320/console/mcp` (Streamable HTTP). It changes
nothing, never sends requests to providers, and exposes five tools:

- **`my_limits`**: how much is left on the account serving this client key (each limit's % left, reset time, reading
  age, and the reserve), plus its provider's pool. Can narrow to one model.
- **`pool_limits`**: every account's limits and availability across Claude, Codex, and Antigravity. Can narrow to one
  provider.
- **`usage_summary`**: request counts, success rate, token breakdown (input, uncached, cached, cache write, output,
  reasoning), cache hit rate, average latency/TTFT, API-equivalent USD cost, conversation stats, and top breakdowns by
  model, provider, account, and masked client key (plus an optional time series).
- **`usage_sessions`**: top or most recent conversations with peak and average prompt size, token breakdown, cache hit
  rate, compactions, forks, API-equivalent cost, and a summary of prompt cache breaks and their causes.
- **`usage_requests`**: individual request drill-down, filterable by session, model, provider, account, status, or
  caller key, and sortable by recency, cost, tokens, input/output size, or latency.

All three usage tools accept preset time windows (`1h`, `6h`, `24h`, `7d`, `30d`, `all`) or explicit ISO `from`/`to`
timestamps, and filter by `mineOnly`, `provider`, `model`, `account` (resolved to credential names), plus `status` or
`sessionId` where applicable. Client keys are always masked in outputs.

It takes the client key your harness already sends to CPA, and finds the account from that key's requests of the last
6 hours: the account that answered the newest one is the current one. When none did, or other sessions share the key,
it says so, and returns the pool. Connect with the same key the harness uses for CPA, so `my_limits` and `mineOnly`
usage queries reflect its own traffic, and give each harness a key of its own. **Connect → Limits and usage for agents**
in the console shows these with the address and a key filled in; here, replace `<console-host>` and `<client key>` (the
Overview shows the keys).

Claude Code (`--scope user` adds it for every project):

```sh
claude mcp add --scope user --transport http cpa-limits http://<console-host>:8320/console/mcp --header "Authorization: Bearer <client key>"
```

Codex, at the end of `~/.codex/config.toml`:

```toml
[mcp_servers.cpa-limits]
url = "http://<console-host>:8320/console/mcp"
http_headers = { Authorization = "Bearer <client key>" }
```

To keep the key out of the file, use `bearer_token_env_var = "CPA_CLIENT_KEY"` instead of `http_headers`, with the key
in that environment variable.

The Antigravity CLI:

```sh
agy mcp add --header "Authorization: Bearer <client key>" cpa-limits http://<console-host>:8320/console/mcp
```

The Antigravity app, in `mcp_config.json` (**MCP Servers → Manage MCP Servers → View raw config**):

```json
{
  "mcpServers": {
    "cpa-limits": {
      "serverUrl": "http://<console-host>:8320/console/mcp",
      "headers": { "Authorization": "Bearer <client key>" }
    }
  }
}
```

Other MCP clients connect the same way: the URL, with the key as a Bearer token or an `X-Api-Key` header. Anyone with a
client key can read every account's name, limits, and usage history (with client keys masked) this way; wrong keys count
towards the console's lockout.

### Keep it running

```sh
cliproxyui service install
```

This installs a background service that starts at boot: systemd on Linux (a user service, or a system service when
run as root) and launchd on macOS. It copies the binary into the data directory (`app/cliproxyui`) and runs that copy,
so the service updates itself from the UI and doesn't change when the one in `~/.local/bin` does. `service status` and
`service uninstall` do what you'd expect; uninstalling keeps your data.

The console restarts CLIProxyAPI when it exits, and also when it is still running but has stopped answering for about a
minute. The Overview page says when that happened.

For an uptime monitor such as Uptime Kuma, use `GET /console/health` (for example `http://your-host:8320/console/health`).
It needs no key and returns only states, times, counts and the console version, never keys, paths or account names:

- `200` with `"status": "ok"` when CLIProxyAPI is running and answered its last check (every 15 seconds).
- `503` otherwise, with `status` saying why: `stopped` (stopped from the console), `starting`, `stopping`, `crashed`,
  `unresponsive`, `not-installed` or `not-set-up`.

`usage.stale` turns `true` when request records have not been collected for 10 minutes while CLIProxyAPI runs.
CLIProxyAPI drops records it holds for more than an hour, so act on it before then. In Uptime Kuma, an HTTP(s) monitor
alerts on the status code (set retries to 1, so one slow check doesn't alert); to also alert on stale usage, use an **HTTP(s) - Json Query** monitor with the query
`status = "ok" and usage.stale = false` and expected value `true`.

**Possible usage gap** on Usage, or `usage.gap: true` on the health endpoint, means at least three successful
generation requests in a minute in the last hour still have no matching usage after a minute's grace. This needs
CPA's file logging. The console compares short request IDs, endpoints and times against all attempts, including
retries. Late records can clear the warning. Access logs alone can't confirm token counts or reconstruct costs.

CPA removes each batch before sending it. The console streams replies without a short timeout to private files in
`usage-spool/` in its data directory, then parses them and commits to `usage.db` before removing the files. It retries
leftovers on startup and before each poll, deduplicating by execution ID (or a hash of the record for older CPA).
Treat the spool like the database: raw replies can include client keys and headers. Clearing usage history also
removes pending batches. Normal stops wait for the active poll. If a spool write fails, the console holds that
batch in memory and pauses new fetches until it can write it. Graceful shutdown retries the write before exiting.
A broken connection can still lose bytes CPA never delivered. The console retains incomplete replies and recovers
complete records before a truncated tail. The `usage_polls` table keeps a day of poll and replay attempts, with
times, counts fetched and newly committed, and errors by stage, without response bodies.

### Updating

Every merge to `main` publishes a new build to the rolling `edge` release on GitHub, as `0.1.0-edge.N`. When a newer
build exists, the console's sidebar shows **Update available**.

Running as a service, the dialog updates in one click. The console downloads the newest build beside the running one,
into `app-next` in the data directory, and checks it before switching: it must match the release's `SHA256SUMS` and
start and report its `--version`. If the download or a check fails, the console keeps running the current version and
the dialog shows why. Otherwise it moves the new build to `app`, keeps the old one as `app-prev`, and exits so the
service manager starts it again on the new build. The console and CLIProxyAPI are down for a few seconds; the dialog
reconnects and reloads the page once the new version answers.

**Roll back** in the same dialog (open it from the console version in the sidebar) switches back to `app-prev` and
restarts. A rollback keeps the version it replaced as `app-prev`, so it can be undone the same way. If the new build
doesn't come up, roll back on the server:

```sh
cliproxyui service rollback [--data <dir>]
```

To turn off updating from the UI, set `CPA_CONSOLE_DISABLE_UPDATE=1` when installing the service
(`CPA_CONSOLE_DISABLE_UPDATE=1 cliproxyui service install`, which writes it into the service) or in the service's
environment. The dialog then shows the command instead, and the update and rollback endpoints refuse.

A foreground run, and a service with in-UI updates turned off, show the exact command instead, including any `--data`,
`--port` or `--host` options the console runs with: the install line above, which replaces the binary in
`~/.local/bin`, followed by `service install` for a service (it installs that build and keeps your data). For a
foreground run, stop the console and start it again after.

#### Moving from npm

The console used to ship on npm (`npx cliproxyui`, builds named `0.1.0-nightly.N`). Its last npm build moves a service
installed from npm onto the binary: click **Update available** to get that build, then **Update** again. The second
update installs the edge binary into `app` in the same data directory and points the service (its systemd unit's
`ExecStart`, or the launchd plist) at it; your data, settings and accounts stay as they are. **Roll back** goes back to
the npm build the same way. Or, from a shell, run the install line and then `~/.local/bin/cliproxyui service install`
with the options the service ran with; it keeps the data too. A foreground `npx cliproxyui` moves by running the
install line and starting `cliproxyui` instead.

CLIProxyAPI updates separately, from the Overview page; the binary it replaces is kept as `bin/cli-proxy-api.old` in
the data directory, so you can stop CPA and move it back if a release misbehaves.

### Options

```
cliproxyui [start] [--port 8320] [--host 0.0.0.0] [--data ~/.cpa-console] [--no-open]
cliproxyui service install|uninstall|status|rollback [same options]
```

| Flag | Env | Default | |
| --- | --- | --- | --- |
| `--port` | `PORT` | `8320` | Console port |
| `--host` | `HOST` | `0.0.0.0` | Bind address. Use `127.0.0.1` behind a reverse proxy or SSH tunnel |
| `--data` | `CPA_CONSOLE_DATA` | `~/.cpa-console` | CPA binary, `config.yaml`, auth files, logs, usage database |
| | `TRUST_PROXY` | | Set to `1` behind a reverse proxy, so failed-login limits apply per client (from `X-Forwarded-For`) |
| | `USAGE_RETENTION_DAYS` | | Days of request and limit history to keep; unset or `0` keeps it forever |
| | `GITHUB_TOKEN` | | Optional; avoids GitHub API rate limits when checking for CPA releases |
| | `CPA_CONSOLE_DISABLE_UPDATE` | | Set to `1` to turn off updating the console from its UI (see [Updating](#updating)) |
| | `CPA_CONSOLE_DOWNLOAD_URL` | | A mirror of the edge release's files, for updates and `install.sh` |

## Security notes

- The setup link contains a one-time token. Until setup is done, anyone with the link can claim the instance, so
  finish setup right away.
- The console serves plain HTTP. To reach it over the internet, put it behind a TLS-terminating reverse proxy
  (Caddy, nginx), with `HOST=127.0.0.1` and `TRUST_PROXY=1`, or use an SSH tunnel.
- Five wrong keys from one address lock that address out for 15 minutes.
- The console checks the management key itself before forwarding anything to CPA. CPA's remote management stays
  disabled, because the console reaches it over localhost.

## Development

```sh
pnpm install
CPA_CONSOLE_DATA=/tmp/cpa-dev pnpm dev
```

`pnpm dev` runs the console server on `:8320` in watch mode and Vite on `:5173`. Open the Vite URL; the setup link
printed by the server works there too if you change its port to 5173.

Stack: Vite, React 19, TanStack Router / Query / Table, shadcn/ui (Radix, Tailwind v4) and Recharts; the server is
Hono on Node, with `node:sqlite` for usage history. `pnpm test` runs the tests in `test/` with `node --test`; CI runs
them on every pull request.

`pnpm build` builds the SPA and the binary for this machine into `release/` (`node scripts/build.ts --all` builds every
platform, from any of them). The binary is a Node single executable application: the server bundled into one file, the
SPA embedded beside it, injected into a pinned Node 24.

## License

MIT

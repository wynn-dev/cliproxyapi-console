# Running the console

## As a service

```sh
cliproxyui service install
```

This installs a background service. On Linux it is a systemd user service, or a system service when run as root, and starts
at boot. If a user service isn't allowed to start before you log in, the install prints the `loginctl` command that allows
it. On macOS it is a launchd agent and starts when you log in.

The install copies the binary into the data directory (`app/cliproxyui`) and runs that copy, so the service
[updates itself from the UI](updating.md) and doesn't change when the one in `~/.local/bin` does.

`cliproxyui service status` shows its state. `cliproxyui service uninstall` removes it and keeps your data.

The service keeps the data directory, port and host it was installed with, and `CPA_CONSOLE_DISABLE_UPDATE` and
`CPA_CONSOLE_DOWNLOAD_URL` if they were set. Add any other [variable](#options) to the service yourself: on Linux with
`systemctl --user edit cpa-console`, or `sudo systemctl edit cpa-console` for a system service, then restart it.

```ini
[Service]
Environment=TRUST_PROXY=1
```

The console restarts CLIProxyAPI when it exits, and also when it is still running but has stopped answering for about a
minute. The Overview says when that happened.

## Health checks

For an uptime monitor such as Uptime Kuma, use `GET /console/health`, for example `http://your-host:8320/console/health`.
It needs no key and returns only states, times, counts and the console version, never keys, paths or account names.

- `200` with `"status": "ok"` when CLIProxyAPI is running and answered its last check (every 15 seconds).
- `503` otherwise, with `status` saying why: `stopped` (stopped from the console), `starting`, `stopping`, `crashed`,
  `unresponsive`, `not-installed` or `not-set-up`.

`usage.stale` turns `true` when request records have not been collected for 10 minutes while CLIProxyAPI runs.
CLIProxyAPI drops records it has held for more than an hour, so act on it before then. `usage.gap` is explained under
[Possible usage gap](usage.md#possible-usage-gap).

In Uptime Kuma, an HTTP(s) monitor alerts on the status code; set retries to 1, so one slow check doesn't alert. To also
alert on stale usage, use an **HTTP(s) - Json Query** monitor with the query `status = "ok" and usage.stale = false` and
the expected value `true`.

## Options

```
cliproxyui [start] [--port 8320] [--host 0.0.0.0] [--data ~/.cpa-console] [--no-open]
cliproxyui service install|uninstall|status|rollback [same options]
```

`-p` and `-d` are short for `--port` and `--data`. `--no-open` starts without opening a browser on the first run.
`--version` prints the version and `--help` this list.

| Flag | Variable | |
| --- | --- | --- |
| `--port` | `PORT` | Console port. Default `8320` |
| `--host` | `HOST` | Address to listen on. Default `0.0.0.0`; use `127.0.0.1` behind a reverse proxy or SSH tunnel |
| `--data` | `CPA_CONSOLE_DATA` | Where everything lives: the CLIProxyAPI binary, `config.yaml`, sign-ins, logs, usage database. Default `~/.cpa-console` |
| | `TRUST_PROXY` | `1` behind a reverse proxy, so failed logins are limited per client (from `X-Forwarded-For`) |
| | `USAGE_RETENTION_DAYS` | Days of request and limit history to keep. Unset or `0` keeps it forever |
| | `GITHUB_TOKEN` | Avoids GitHub API rate limits when checking for CLIProxyAPI releases |
| | `CPA_CONSOLE_AGY` | Path to the Antigravity CLI, for [Gemini quota](gemini.md#quota) |
| | `CPA_CONSOLE_DISABLE_UPDATE` | `1` turns off [updating](updating.md) the console from its UI |
| | `CPA_CONSOLE_DOWNLOAD_URL` | A mirror of the edge release's files, for updates and `install.sh` |
| | `CPA_CONSOLE_MODELS_URL` | Where to get CLIProxyAPI's model list instead of its official address, for a mirror. Several, separated by commas, are tried in order |

`install.sh` also reads `CPA_CONSOLE_INSTALL_DIR`, the directory to put the binary in instead of `~/.local/bin`.

## Settings and logs

**Settings** has documented forms for routing, retries and cooldown, networking, logging and server access. **Settings →
Config file** edits CLIProxyAPI's `config.yaml` directly and shows a diff to review before you save.

**Logs** has a live tail of the log, CLIProxyAPI's process output, and its request and error logs.

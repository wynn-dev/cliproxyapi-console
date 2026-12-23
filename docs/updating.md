# Updating

Every merge to `main` publishes a new build to the rolling
[`edge` release](https://github.com/wynn-dev/cliproxyapi-console/releases/tag/edge), as `0.1.0-edge.N`. When there is a
newer build, the console's sidebar shows **Update available**. To look for one right away, open the version in the sidebar
and choose **Check for updates**.

CLIProxyAPI [updates separately](#cliproxyapi).

## A service

The dialog updates in one click. The console downloads the newest build beside the running one, into `app-next` in the
data directory, and checks it before switching: it must match the release's `SHA256SUMS`, and start and report its
`--version`. If the download or a check fails, the console keeps running the current version and the dialog shows why.

Otherwise it moves the new build to `app`, keeps the old one as `app-prev`, and exits so the service manager starts it
again on the new build. The console and CLIProxyAPI are down for a few seconds. The dialog reconnects, and reloads the page
once the new version answers.

### Roll back

**Roll back** in the same dialog switches back to `app-prev` and restarts. The version it replaced becomes `app-prev`, so a
rollback can be undone the same way.

If the new build doesn't come up, roll back on the server:

```sh
cliproxyui service rollback [--data <dir>]
```

### Turn off updates from the UI

Set `CPA_CONSOLE_DISABLE_UPDATE=1` when installing the service, which writes it into the service, or in the service's
environment:

```sh
CPA_CONSOLE_DISABLE_UPDATE=1 cliproxyui service install
```

The dialog then shows the command instead, and the update and rollback endpoints refuse.

## From a shell

A foreground run, and a service with updates from the UI turned off, show the exact command to run, including any
`--data`, `--port` or `--host` the console runs with. It is the install line, which replaces the binary in `~/.local/bin`:

```sh
curl -fsSL https://cliproxyui.weish.me | sh
```

For a service, `service install` follows; it installs that build and keeps your data. For a foreground run, stop the
console first and start it again after.

The same script is at
[`raw.githubusercontent.com/wynn-dev/cliproxyapi-console/main/install.sh`](https://raw.githubusercontent.com/wynn-dev/cliproxyapi-console/main/install.sh).

## CLIProxyAPI

CLIProxyAPI updates from the Overview. The binary it replaces is kept as `bin/cli-proxy-api.old` in the data directory, so
you can stop CLIProxyAPI and move it back if a release misbehaves.

## Moving from npm

The console used to ship on npm (`npx cliproxyui`, builds named `0.1.0-nightly.N`). Its last npm build moves a service
installed from npm onto the binary:

1. Click **Update available** to get that build.
2. Click **Update** again. This installs the edge binary into `app` in the same data directory and points the service (its
   systemd unit's `ExecStart`, or the launchd plist) at it.

Your data, settings and accounts stay as they are, and **Roll back** goes back to the npm build the same way.

From a shell, run the install line above and then `~/.local/bin/cliproxyui service install` with the options the service
ran with. It keeps the data too. A foreground `npx cliproxyui` moves by running the install line and starting `cliproxyui`
instead.
